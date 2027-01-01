// The judgements the panel makes from a sample: how a machine is doing, what deserves attention,
// which agent is using most, and what may safely be ended. No herdr or gpui-kit imports.
import { fmtAge, fmtHot, fmtMem, shareOf, visibleRows } from "./procs.js";

/** How long a sparkline looks back, s, and how long a core must be held before it is worth saying. */
export const HISTORY_S = 300;
export const HOT_AFTER_S = 30;

/**
 * Adds a reading to a machine's history and returns the new list, oldest first. Times are the
 * machine's uptime, so a restart (time running backwards) starts again.
 */
export function addHistory(history, snap) {
  if (snap.uptime === null) return history;
  const last = history.at(-1);
  const kept = last && snap.uptime <= last.at ? [] : history.filter((h) => snap.uptime - h.at <= HISTORY_S);
  kept.push({ at: snap.uptime, cpu: snap.cpu, mem: shareOf(snap.memUsed, snap.memTotal) });
  return kept;
}

/** `count` slots over the last HISTORY_S, newest last; a slot with no reading is null. */
export function slots(history, key, count) {
  const out = Array.from({ length: count }, () => null);
  const end = history.at(-1)?.at;
  for (const h of history) {
    const i = count - 1 - Math.floor(((end - h.at) / HISTORY_S) * count);
    if (i >= 0 && h[key] !== null) out[i] = Math.max(out[i] ?? 0, h[key]);
  }
  return out;
}

/** The CPU share over the last half minute, so one busy sample doesn't change the verdict. */
export function settledCpu(snap, history = []) {
  const near = history.filter((h) => h.cpu !== null && snap.uptime !== null && snap.uptime - h.at <= 30);
  return near.length ? near.reduce((a, h) => a + h.cpu, 0) / near.length : snap.cpu;
}

/** How much of the machine the processes in this reading account for. */
function seenShare(snap) {
  if (!snap.procs) return null;
  let cores = 0;
  for (const p of snap.procs.values()) cores += p.cores;
  return shareOf(cores, snap.ncpu);
}

const RANK = { ok: 0, watch: 1, bad: 2 };

/**
 * One machine's verdict: { level: "ok" | "watch" | "bad", word, mem, cpu, disk, issues }. `mem`,
 * `cpu` and `disk` are each a level of their own, for the meters. Memory goes by what is
 * available (reclaimable cache is not "used") and by the kernel's stall figure; swap being full
 * on its own is not trouble.
 */
export function health(snap, history = []) {
  const issues = [];
  const note = (part, level, word, detail) => issues.push({ part, level, word, detail });
  if (snap.memUsed !== null && snap.memTotal) {
    const free = 100 - shareOf(snap.memUsed, snap.memTotal);
    const stall = snap.psiMem ?? 0;
    const why = `${fmtMem(snap.memTotal - snap.memUsed)} available${stall >= 1 ? `, programs stalled ${Math.round(stall)}% of the last minute` : ""}`;
    if (free < 7 || stall >= 20) note("mem", "bad", "Memory full", why);
    else if (free < 15 || stall >= 5) note("mem", "watch", "Memory tight", why);
  }
  const cpu = settledCpu(snap, history);
  if (cpu !== null && cpu >= 90) note("cpu", "bad", "CPU full", null);
  else if (cpu !== null && cpu >= 70) note("cpu", "watch", "CPU busy", null);
  // Builds and test runs start and end between readings: the machine counts them, no row can.
  const seen = seenShare(snap);
  const busy = issues.find((i) => i.part === "cpu");
  if (busy && seen !== null && seen < cpu / 2) busy.detail = "mostly processes too short-lived to list, as in a build or test run";
  const disk = snap.disk ? shareOf(snap.disk.used, snap.disk.total) : null;
  const room = snap.disk ? `${fmtMem(snap.disk.total - snap.disk.used)} free for your home folder` : "";
  if (disk !== null && disk >= 97) note("disk", "bad", "Disk full", room);
  else if (disk !== null && disk >= 90) note("disk", "watch", "Disk filling", room);
  issues.sort((a, b) => RANK[b.level] - RANK[a.level]);
  const of = (part) => issues.find((i) => i.part === part)?.level ?? "ok";
  return { level: issues[0]?.level ?? "ok", word: issues[0]?.word ?? "Calm", mem: of("mem"), cpu: of("cpu"), disk: of("disk"), issues };
}

/** The colour of a CPU figure in a row, on the meters' own steps, with a core held flat out flagged too. */
export const cpuLevel = (share, hot) => (share !== null && share >= 90 ? "bad" : hot > 0 || (share !== null && share >= 70) ? "watch" : "ok");

/**
 * Every terminal in one machine's tree with what its own processes use (a worker it started is
 * counted as its own entry), and where it sits, for naming it.
 */
export function consumers(tree) {
  const out = [];
  const walk = (n, trail) => {
    if (n.kind === "term") {
      const own = (n.children ?? []).filter((c) => c.kind === "proc");
      out.push({
        node: n, where: trail.join(" / "), mem: own.reduce((a, c) => a + c.mem, 0),
        cores: own.reduce((a, c) => a + c.cores, 0), procs: own,
      });
    }
    const next = n.kind === "space" || n.kind === "tab" ? [...trail, n.label] : trail;
    for (const c of n.children ?? []) if (c.kind !== "proc") walk(c, next);
  };
  for (const n of tree) walk(n, []);
  return out;
}

/** Processes that have held a core for HOT_AFTER_S or more, anywhere under these rows. */
function held(nodes, out = []) {
  for (const n of nodes) {
    if (n.kind === "proc" && n.own.hotFor !== null && n.own.hotFor >= HOT_AFTER_S) out.push(n);
    // A terminal started from another has its own line.
    held((n.children ?? []).filter((c) => c.kind !== "term"), out);
  }
  return out;
}

/** What Services and Detached hold that no terminal does: the leftovers. */
export function leftovers(tree) {
  const group = tree.find((n) => n.group === "detached" || n.id === "space:detached");
  if (!group?.children?.length) return null;
  const roots = group.children.flatMap((n) => (n.kind === "group" ? n.children : [n]));
  return { node: group, count: roots.length, mem: group.mem, oldestS: Math.max(0, ...roots.map((n) => n.ageS ?? 0)) };
}

/**
 * What is worth a look on one machine, worst first: runaways, a terminal holding a quarter of
 * the memory, and leftovers that are large or old. Each: { level, node, title, detail }.
 */
export function attention(tree, memTotal) {
  const items = [];
  const hotItem = (node, title, where, procs) => {
    const cores = procs.reduce((a, p) => a + p.own.cores, 0);
    const since = Math.max(...procs.map((p) => p.own.hotFor));
    items.push({
      level: "watch", node, title,
      detail: [`Holding ${fmtHot(cores)} for ${since < 60 ? `${Math.round(since)}s` : fmtAge(since)}`, where].filter(Boolean).join(" · "),
    });
  };
  for (const c of consumers(tree)) {
    const hot = held(c.procs);
    if (hot.length) hotItem(c.node, c.node.label, c.where, hot);
    if (memTotal && c.mem >= memTotal / 4) {
      items.push({ level: "watch", node: c.node, title: c.node.label, detail: [`${fmtMem(c.mem)}, over a quarter of memory`, c.where].filter(Boolean).join(" · ") });
    }
  }
  for (const group of tree.filter((n) => ["services", "detached"].includes(n.group ?? n.id.split(":").pop()))) {
    for (const p of held(group.children ?? [])) hotItem(p, p.label, group.label.toLowerCase(), [p]);
  }
  const left = leftovers(tree);
  if (left && (left.mem >= 500 * 1024 ** 2 || left.oldestS >= 86400)) {
    items.push({
      level: "ok", node: left.node, title: `${left.count} left running without a terminal`,
      detail: `${fmtMem(left.mem)} · oldest ${fmtAge(left.oldestS)}`,
    });
  }
  return items;
}

/**
 * The terminals using most memory across machines, biggest first. Bytes compare; CPU shares stay
 * per machine, so where a machine is short of CPU (`busy`) its hardest worker is added by cores.
 */
export function topConsumers(parts, count = 3) {
  const all = parts.map(({ label, tree, ncpu = null, busy = false }) => ({
    busy, list: consumers(tree).map((c) => ({ ...c, machine: label, cpu: shareOf(c.cores, ncpu) })),
  }));
  const top = all.flatMap((m) => m.list).filter((c) => c.mem > 0).sort((a, b) => b.mem - a.mem || String(a.node.id).localeCompare(String(b.node.id))).slice(0, count);
  for (const m of all.filter((x) => x.busy)) {
    const hardest = [...m.list].sort((a, b) => b.cores - a.cores)[0];
    if (hardest?.cores >= 0.5 && !top.includes(hardest)) top.push(hardest);
  }
  return top;
}

/** The row ids from the top of the tree down to `id`, or null. */
export function pathTo(tree, id) {
  for (const n of tree) {
    if (n.id === id) return [n.id];
    const below = pathTo(n.children ?? [], id);
    if (below) return [n.id, ...below];
  }
  return null;
}

/** Where the keyboard goes next: { select?, open?, close? } for an arrow key over the drawn rows. */
export function step(tree, expanded, selected, key) {
  const rows = visibleRows(tree, expanded);
  if (!rows.length) return {};
  const at = rows.findIndex((r) => r.node.id === selected);
  if (key === "down") return { select: rows[Math.min(rows.length - 1, at + 1)].node.id };
  if (key === "up") return { select: rows[Math.max(0, at - 1)].node.id };
  if (at < 0) return {};
  const row = rows[at];
  if (key === "right" && !row.leaf) return row.open ? { select: rows[at + 1]?.node.id } : { open: row.node.id };
  if (key === "left") {
    if (row.open && !row.leaf) return { close: row.node.id };
    for (let i = at - 1; i >= 0; i--) if (rows[i].depth < row.depth) return { select: rows[i].node.id };
  }
  return {};
}

/**
 * Whether the panel offers to end this row, and what to warn. Only one of your own processes
 * that came from a Herdr terminal: one still in a terminal, or one left behind in the unit
 * herdr-core gave that terminal. Never pid 1, herdr itself, a service (systemd would start it
 * again) or anything the person started outside Herdr.
 */
export function endable(n, snap) {
  // The Windows reader deliberately collects no user identity. A pair
  // of unknown UIDs cannot establish ownership for a stop request.
  if (snap?.os === "windows" || !(snap?.uid >= 0) || n?.kind !== "proc" || !(n.pid > 1) || n.uid !== snap.uid) return null;
  if (/^(herdr|hc$)/.test(n.key)) return null;
  const left = !n.owner && /^hc-hold-.*\.service$/.test(n.unit ?? "");
  if (!n.owner && !left) return null;
  const below = (node) => (node.children ?? []).reduce((a, c) => a + (c.kind === "proc" ? 1 : 0) + below(c), 0);
  const kids = below(n);
  return [
    n.root ? "It is the terminal's own program, so the terminal closes." : "",
    kids ? `${kids} process${kids === 1 ? "" : "es"} under it may keep running.` : "",
  ].filter(Boolean).join(" ");
}

/**
 * Ends one process after checking, on its own machine and in the same script, that the pid still
 * belongs to the process the person saw: by start time on Linux, by parent and age on macOS.
 * Everything arrives as arguments, never inside the script text.
 * $1 pid, $2 TERM|KILL, $3 start ticks or "-", $4 parent pid, $5 least age in seconds now.
 */
export const END_SCRIPT = `
pid=$1 sig=$2 start=$3 ppid=$4 age=$5
case "$pid" in ''|*[!0-9]*|0|1) echo "not a process id"; exit 2 ;; esac
case "$sig" in TERM|KILL) ;; *) echo "not a signal"; exit 2 ;; esac
if [ "$start" != "-" ]; then
  line=$(cat "/proc/$pid/stat" 2>/dev/null) || { echo gone; exit 3; }
  set -f
  set -- \${line##*) }
  [ "\${20}" = "$start" ] || { echo changed; exit 4; }
else
  line=$(ps -o ppid=,etime= -p "$pid" 2>/dev/null) || { echo gone; exit 3; }
  echo "$line" | awk -v ppid="$ppid" -v age="$age" '{ n = split($2, t, "[-:]"); s = t[n] + 60 * t[n-1]; if (n > 2) s += 3600 * t[n-2]; if (n > 3) s += 86400 * t[n-3]; exit !($1 == ppid && s >= age) }' || { echo changed; exit 4; }
fi
kill -s "$sig" "$pid"
`;

/** How far a whole-second age may be out before two readings can't be the same process, s. */
const AGE_SLACK = 3;

/**
 * Records on every row when its reading arrived (`at`) and how long that took (`lag`), both ms
 * on this computer's clock. A row outlives its sample (an open question, "Force end…"), and its
 * age only means something against its own time, never the latest sample's.
 */
export function stampRows(tree, at, lag) {
  for (const n of tree) {
    n.at = at; n.lag = lag;
    if (n.children?.length) stampRows(n.children, at, lag);
  }
  return tree;
}

/**
 * END_SCRIPT's arguments for a row, asked for at `now` (ms), or null when it can't be checked
 * safely. `n` is the row the person saw, with the age and time of its own reading.
 */
export function endArgs(n, now, signal = "TERM") {
  if (n.start !== null && n.start !== undefined) return [String(n.pid), signal, String(n.start), "0", "0"];
  const since = (now - n.at) / 1000;
  // Without a start time, a successor is told apart only by being younger. That needs a row
  // old enough to outlast the slack and the time its reading spent on the way here, and a clock
  // that hasn't gone back since.
  if (!(since >= 0) || !(n.ageS > AGE_SLACK + (n.lag ?? 0) / 1000)) return null;
  return [String(n.pid), signal, "-", String(n.ppid), String(Math.floor(n.ageS + since - AGE_SLACK))];
}

/**
 * Whether `p`, from a later reading asked for at `askedAt` (ms), is still the process of row `n`.
 * By start time where there is one; otherwise the same parent, and at least as old as the row's
 * process must be by now.
 */
export function sameProcess(n, p, askedAt) {
  if (!p) return false;
  if (n.start !== null && n.start !== undefined) return p.start === n.start;
  return p.ppid === n.ppid && p.ageS >= n.ageS + Math.max(0, askedAt - n.at) / 1000 - AGE_SLACK;
}

/** What END_SCRIPT's result means, in words. Null when the signal was sent. */
export function endFailure(result) {
  if (result.code === 0) return null;
  const said = result.stdout.trim();
  if (said === "gone") return "It had already exited.";
  if (said === "changed") return "That process id now belongs to something else, so nothing was ended.";
  return (result.stderr.trim() || said || `exit ${result.code}`).slice(0, 200);
}

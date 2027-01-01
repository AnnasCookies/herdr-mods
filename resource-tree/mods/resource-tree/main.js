// Resources: is a machine struggling, what is causing it, which agent is it, and what can be done.
// One calm summary per machine, then what needs attention, then machine › space › tab › terminal ›
// process. Every machine Herdr knows is sampled on that machine (exec with `on`), so a remote space
// shows the remote host's processes, and a slow or dead machine never holds up the others.
// CPU is always a share of one machine (100% = the whole of it); machines are never added together.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { appHome, checking, exec, hc, machines, notify, panes, run, spaces, terminals, theme, window } from "herdr";
import {
  powershellArgs, readProcessSample, SORT_KEYS, ageLevel, allIds, buildTree, filterTree, fmtAge, fmtCores, fmtCpu, fmtHot, fmtMem,
  byMachine, jumpOf, parseSample, shareOf, sortTree, tagMachine, termsOn, visibleRows,
} from "./procs.js";
import {
  END_SCRIPT, addHistory, attention, cpuLevel, endArgs, endFailure, endable, health, pathTo, sameProcess, slots, stampRows, step, topConsumers,
} from "./health.js";
import { TEXT, PAD, alpha, badge, button, header, iconButton, levelColour, meter, onScreen, panel, row, section, segments, statusDot, stop } from "./kit.js";

// Data, not animation: this computer every few seconds, each other machine less often (a remote
// sample is a round trip carrying a couple of hundred KB), and nothing while the mod is off screen
// (Herdr keeps a hidden copy's timers running). The tick is shorter than either, so a panel that
// comes back into view fills at once.
const TICK_MS = 1000;
const POLL_MS = 3000;
const FAR_MS = 10000;
const MISS_BACKOFF_MS = 30000;
const SLOW_MS = 6000;
// How long a machine that stops answering keeps its last figures on screen, marked as old.
const STALE_MS = 60000;
// A sample more than three of its machine's intervals old is too old to diff against: after a
// hidden spell, CPU starts again rather than averaging over the whole gap.
const everyOf = (machine) => (machine ? FAR_MS : POLL_MS);
const MAX_ROWS = 2000;
const NAME = "resource-tree";
const ASSETS = `mods/${NAME}`;
const CHROME = "mods/workspace-chrome";
const LOCAL = "\u0000local";
const BIG = 100 * 1024 ** 2;
const SHOW = [["all", "All"], ["sessions", "Terminals"], ["services", "Services"], ["detached", "Detached"]];
// Below these widths the memory bar, then the age column and sparklines, go so names keep their room.
const NARROW = 440;
const TIGHT = 340;
const INDENT = 12;
const COLS = { jump: 20, bar: 40, mem: 54, cpu: 34, age: 28 };
const SPARK = 24;
const ICON_CHECK = "cd icons && ls *.svg && echo '<<colour>>' && grep -lE 'fill=\"#|fill:#|stop-color|fill=\"url' *.svg";

const WINDOWS_ICONS = String.raw`
$ErrorActionPreference = 'Stop'
$icons = Get-ChildItem -LiteralPath 'icons' -Filter '*.svg' -File
$icons.Name
'<<colour>>'
foreach ($icon in $icons) {
  if ([IO.File]::ReadAllText($icon.FullName) -match '(fill="|fill:|stop-color)\s*#|fill="url') { $icon.Name }
}
`;

const keyOf = (machine) => machine ?? LOCAL;
const nameOf = (machine) => machine ?? "This computer";
const short = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const levelInk = (t, level) => (level === "bad" ? t.blocked : level === "watch" ? t.working : null);

export default class Resources extends View {
  init(_props, cx) {
    /** Per machine: { snap, prev, at, tried, tree, seq, error, busy, history }; one dead machine never blanks another. */
    this.state = new Map();
    /** address → shell pid, from `hc get` when terminals() carries no pid. */
    this.pids = new Map();
    /** address → when `hc get` last failed to give a live pid. */
    this.misses = new Map();
    this.expanded = new Set();
    this.opened = new Set(); // machines whose rows have been opened once
    this.icons = new Set();    // icons/<key>.svg that exist
    this.coloured = new Set(); // of those, the full-colour ones (drawn as pictures, not tinted)
    this.width = 368;
    this.selected = null;
    this.confirm = null; // the process waiting for a yes
    this.asked = null;   // the last one asked to stop, to say if it didn't
    this.note = null;    // why an action failed
    this.typing = false;
    this.searching = false;
    this.handle = cx.focus_handle();
    // Sort, filters and which summaries are open are remembered; the search box starts empty.
    let view = {};
    try { view = JSON.parse(localStorage.getItem("view") ?? "{}") ?? {}; } catch (e) { console.log(`resource-tree: saved view unreadable: ${e}`); }
    this.sort = SORT_KEYS.includes(view.sort) ? view.sort : "mem";
    this.reverse = Boolean(view.reverse);
    this.show = SHOW.some(([k]) => k === view.show) ? view.show : "all";
    this.big = Boolean(view.big);
    this.folded = new Map(Object.entries(view.folded ?? {}));
    this.search = InputState.new({ placeholder: "Name, pid or program" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.search.on("focus", () => { this.typing = true; });
    this.search.on("blur", () => { this.typing = false; });
    if (checking()) return;
    // Herdr's program icons live in this computer's app home, whichever machine is shown.
    cx.spawn(async (cx) => {
      try {
        const options = { cwd: appHome(), timeout: 5000 };
        const r = window()?.platform === "windows"
          ? await exec("powershell.exe", powershellArgs(WINDOWS_ICONS), options)
          : await exec("sh", ["-c", ICON_CHECK], options);
        if (r.code !== 0) throw new Error("Could not read program icons");
        const [names = "", colour = ""] = r.stdout.split("<<colour>>");
        const keys = (s) => s.split("\n").map((l) => l.trim().replace(/\.svg$/, "")).filter(Boolean);
        this.icons = new Set(keys(names));
        this.coloured = new Set(keys(colour));
      } catch (e) {
        console.log(`resource-tree: no program icons (${e}); tiles show without glyphs`);
      }
      cx.notify();
    });
    cx.timer.every(TICK_MS, (cx) => this.refresh(cx));
    this.refresh(cx);
  }

  /** Every machine Herdr knows, this computer (null) first, whether or not it has terminals. */
  machineList() {
    const names = [null];
    for (const m of machines()) if (m.name && !names.includes(m.name)) names.push(m.name);
    for (const s of spaces()) if (s.machine && !names.includes(s.machine)) names.push(s.machine);
    return names;
  }

  remember() {
    localStorage.setItem("view", JSON.stringify({ sort: this.sort, reverse: this.reverse, show: this.show, big: this.big, folded: Object.fromEntries(this.folded) }));
  }

  /** Fills missing shell pids from `hc get`, and refetches any pid that has left the table. */
  async resolvePids(terms, snap) {
    const now = Date.now();
    await Promise.all(terms.map(async (t) => {
      if (t.pid && snap.procs.has(Number(t.pid))) return;
      // A terminal whose program has gone keeps missing; ask again at most every 30 s.
      const missed = this.misses.get(t.address) ?? 0;
      if (now >= missed && now - missed < MISS_BACKOFF_MS) return;
      try {
        const r = await hc(["get", t.address, "--json"]);
        const pid = r.code === 0 ? JSON.parse(r.stdout)?.pid : null;
        if (pid && snap.procs.has(Number(pid))) { this.pids.set(t.address, pid); t.pid = pid; this.misses.delete(t.address); }
        else { this.pids.delete(t.address); this.misses.set(t.address, now); }
      } catch (e) {
        this.misses.set(t.address, now);
        console.log(`resource-tree: hc get ${t.address} failed: ${e}`);
      }
    }));
  }

  stateOf(k) {
    let st = this.state.get(k);
    if (!st) {
      st = { snap: null, prev: null, at: 0, tried: 0, tree: [], seq: 0, error: null, busy: false, slow: false, history: [] };
      this.state.set(k, st);
    }
    return st;
  }

  /** Sets an error that needs no sample, redrawing only when it changes. */
  fail(st, message, cx) {
    if (st.error === message) return;
    st.error = message; st.snap = null; st.tree = []; st.seq++;
    cx.notify();
  }

  /** Starts a sample on every machine that is due: this computer each poll, the others every FAR_MS. */
  refresh(cx) {
    if (!onScreen(NAME)) return;
    const now = Date.now();
    for (const machine of this.machineList()) {
      const k = keyOf(machine);
      const st = this.stateOf(k);
      // A wall clock set backwards must not stop the sampling until it catches up.
      if (now < st.tried) st.tried = 0;
      if (st.busy) {
        if (!st.slow && now - st.tried >= SLOW_MS) { st.slow = true; st.seq++; cx.notify(); }
        continue;
      }
      // The first reading has no CPU yet, so the second follows quickly.
      const every = st.snap && st.snap.cpu === null && !st.history.some((h) => h.cpu !== null) ? 2000 : everyOf(machine);
      if (now - st.tried < every - 500) continue;
      if (machine && machines().find((m) => m.name === machine)?.layout === "unavailable") {
        this.fail(st, "Herdr can't reach it. Check it with hc machine ls.", cx);
        continue;
      }
      this.sample(machine, k, st, cx);
    }
  }

  sample(machine, k, st, cx) {
    st.busy = true;
    st.tried = Date.now();
    cx.spawn(async (cx) => {
      try {
        const data = await readProcessSample(exec, machine, window()?.platform, st.prev?.os);
        const arrived = Date.now();
        const snap = parseSample(data, st.prev, { maxGap: (everyOf(machine) * 3) / 1000 });
        if (!snap.procs.size) throw new Error("The process reader returned no usable rows.");
        const terms = termsOn(terminals(), machine, this.pids);
        await this.resolvePids(terms, snap);
        // Tagged with the machine so its ids can't collide with another machine's (pids repeat).
        st.tree = tagMachine(buildTree(snap, terms, spaces().filter((s) => (s.machine ?? null) === machine)), k);
        stampRows(st.tree, arrived, arrived - st.tried);
        st.history = addHistory(st.history, snap);
        st.snap = st.prev = snap; st.at = Date.now(); st.error = null;
        this.stillThere(k, snap, st.tried);
        // On first sight of a machine its row and spaces start open; after that it's the person's call.
        if (!this.opened.has(k)) {
          this.opened.add(k);
          this.expanded.add(`machine:${k}`);
          for (const n of st.tree) if (n.kind === "space" && n.spaceId) this.expanded.add(n.id);
        }
      } catch (e) {
        st.error = short(e instanceof Error ? e.message : String(e), 160);
        // One missed reading keeps the last figures, marked old; a machine that stays away loses them.
        if (Date.now() - st.at > STALE_MS) { st.snap = null; st.tree = []; }
      } finally {
        st.seq++;
        st.busy = false;
        st.slow = false;
        cx.notify();
      }
    });
  }

  /**
   * On each reading: closes the question if its process has gone or been replaced, and after a
   * request to stop, says so only while that same process is still there.
   */
  stillThere(k, snap, askedAt) {
    const c = this.confirm;
    // A reading asked for before the row's own arrived says nothing newer about it.
    if (c && c.k === k && askedAt > c.node.at && !sameProcess(c.node, snap.procs.get(c.node.pid), askedAt)) {
      this.confirm = null;
      this.note = `${c.label} has exited or been replaced, so nothing was ended.`;
    }
    const a = this.asked;
    if (!a || a.k !== k || askedAt <= a.node.at) return;
    if (sameProcess(a.node, snap.procs.get(a.node.pid), askedAt)) a.still = true;
    else this.asked = null;
  }

  end(cx) {
    const c = this.confirm;
    this.confirm = null;
    if (!c) return;
    const st = this.state.get(c.k);
    if (!st?.snap || st.error || endable(c.node, st.snap) === null) {
      this.note = "Cannot verify this process. Nothing was ended.";
      cx.notify();
      return;
    }
    const args = endArgs(c.node, Date.now(), c.signal);
    if (!args) { this.note = `${c.label} is too new to check safely. Select it again in a few seconds.`; cx.notify(); return; }
    cx.spawn(async (cx) => {
      try {
        const failure = endFailure(await exec("sh", ["-c", END_SCRIPT, "sh", ...args], { on: c.machine, timeout: 8000 }));
        if (failure) this.note = `${c.label}: ${failure}`;
        else {
          this.note = null;
          // The row goes with its own reading's time, which "Force end…" checks against again.
          this.asked = c.signal === "TERM" ? { k: c.k, machine: c.machine, node: c.node, label: c.label, still: false } : null;
          notify({ title: `${c.signal === "TERM" ? "Asked to stop" : "Ended"}: ${c.label}`, level: "info", timeout: 2000 });
        }
      } catch (e) {
        this.note = `Couldn't end ${c.label}: ${short(e instanceof Error ? e.message : String(e), 160)}`;
      }
      if (st) st.tried = 0;
      cx.notify();
      this.refresh(cx);
    });
    cx.notify();
  }

  ask(node, machine, warn, signal, cx) {
    this.note = null;
    this.confirm = { k: keyOf(machine), machine, node, signal, warn, label: `${short(node.label, 60)} (pid ${node.pid})` };
    cx.notify();
  }

  toggle(id, cx) {
    if (this.expanded.has(id)) this.expanded.delete(id); else this.expanded.add(id);
    cx.notify();
  }

  copy(text, label, cx) {
    cx.write_to_clipboard(text);
    notify({ title: `Copied ${label}`, level: "info", timeout: 1500 });
  }

  go(j) {
    for (const [name, args] of j.run) run(name, args);
  }

  /** Opens the tree at one row, clearing whatever would hide it. */
  reveal(id, cx) {
    this.show = "all"; this.big = false;
    this.search.set_value("");
    for (const x of (pathTo(this.full, id) ?? []).slice(0, -1)) this.expanded.add(x);
    this.selected = id;
    // The arrows carry on from the row just found, instead of typing into a terminal.
    this.handle.focus();
    this.remember();
    cx.notify();
  }

  folds(k, count) {
    return this.folded.get(k) ?? (k !== LOCAL && count > 2);
  }

  sparkline(t, history, key, colour) {
    return h_flex().flex_none().h(14).w(SPARK * 2 + SPARK - 1).gap(1).items_end()
      .children(slots(history, key, SPARK).map((v) => div().w(2).h(v === null ? 1 : Math.max(1, Math.round((v / 100) * 14))).bg(v === null ? t.raised : alpha(colour, 0.7))));
  }

  metric(t, id, label, pct, colour, detail, tip, history, key) {
    return v_flex().id(id).flex_none().pl(PAD + 18).pr(PAD).pb(3).tooltip(tip).accessibility_label(`${label} ${fmtCpu(pct)}, ${detail}`)
      .child(h_flex().h(16).gap(8).items_center().text_size(TEXT.small)
        .child(div().w(48).flex_none().text_color(t.muted).child(label))
        .child(meter(t, pct ?? 0, colour, { height: 4 }))
        .when(this.width >= TIGHT, (el) => el.child(this.sparkline(t, history, key, colour)))
        .child(div().w(32).flex_none().text_right().font_medium().child(fmtCpu(pct))))
      .child(div().pl(56).min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim).child(detail));
  }

  /** One machine: its verdict on one line, and unless folded, its meters. */
  summary(t, machine, st, count, cx) {
    const k = keyOf(machine);
    const folded = count > 1 && this.folds(k, count);
    const snap = st.snap;
    const h = snap ? health(snap, st.history) : null;
    const mem = snap ? shareOf(snap.memUsed, snap.memTotal) : null;
    const disk = snap?.disk ? shareOf(snap.disk.used, snap.disk.total) : null;
    const old = snap && st.error ? `Last read ${Math.round((Date.now() - st.at) / 1000)}s ago` : null;
    const state = st.error ? "Not answering" : st.slow ? "Slow to answer" : h ? h.word : "Reading…";
    const ink = st.error ? t.blocked : st.slow ? t.working : h ? levelInk(t, h.level) ?? t.dim : t.dim;
    const head = row(t, `rt-m-${k}`, { height: 26 })
      .accessibility_label(`${nameOf(machine)}: ${state}`)
      .when(count > 1, (el) => el.tooltip(folded ? "Show its figures" : "Fold it away")
        .on_click((_e, cx) => { this.folded.set(k, !folded); this.remember(); cx.notify(); }))
      // Alone there is nothing to fold, so the line doesn't light up as if there were.
      .when(count === 1, (el) => el.hover((s) => s.bg(alpha(t.hover, 0))))
      .child(svg(count > 1 ? `${CHROME}/chevron-${folded ? "right" : "down"}.svg` : `${ASSETS}/machine.svg`).size(12).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().font_medium().child(short(nameOf(machine), 48)))
      .when(folded && Boolean(snap), (el) => el.child(div().flex_none().text_size(TEXT.small).text_color(t.muted)
        .child(`CPU ${fmtCpu(snap.cpu)} · Mem ${fmtCpu(mem)}`)))
      .child(h && !st.error && h.level !== "ok" ? badge(t, state, ink) : div().flex_none().text_size(TEXT.small).text_color(ink).child(state));
    const box = v_flex().flex_none().pb(folded ? 0 : 6).child(head);
    if (folded) return box;
    if (st.error) {
      box.child(div().pl(PAD + 18).pr(PAD).pb(4).text_size(TEXT.small).text_color(t.muted)
        .child(`${st.error.replace(/[.\s]*$/, ".")} ${old ? `${old}. ` : ""}Trying again every ${everyOf(machine) / 1000}s.`));
    }
    if (!snap) return box;
    const cores = snap.cpu === null ? null : (snap.cpu / 100) * (snap.ncpu ?? 0);
    const limit = snap.limited && snap.ncpu !== snap.hostCpus ? ` A container limits it to ${fmtCores(snap.ncpu, null)} of ${snap.hostCpus}.` : "";
    const extras = [
      snap.swapTotal && snap.swapUsed !== null ? `Swap ${fmtMem(snap.swapUsed)} of ${fmtMem(snap.swapTotal)}` : "",
      // Inside a limit the load average is the whole host's, which would read against the wrong cores.
      snap.load && !snap.limited ? `Load ${snap.load[0].toFixed(1)}` : "",
      disk !== null ? `Disk ${Math.round(disk)}% full` : "",
      snap.os === "windows" ? "Windows · read-only" : "",
    ].filter(Boolean).join(" · ");
    return box
      .child(this.metric(t, `rt-mem-${k}`, "Memory", mem, h.mem === "ok" ? t.accent : levelInk(t, h.mem),
        snap.memUsed === null ? `${fmtMem(snap.memTotal)} installed` : `${fmtMem(snap.memUsed)} of ${fmtMem(snap.memTotal)} · ${fmtMem(snap.memTotal - snap.memUsed)} available`,
        "In use is everything that isn't available. Cache the system would give back counts as available.", st.history, "mem"))
      .child(this.metric(t, `rt-cpu-${k}`, "CPU", snap.cpu, levelColour(t, snap.cpu ?? 0),
        snap.cpu === null ? "Measuring…" : `${fmtCores(cores, snap.ncpu)} busy`,
        `Share of this whole machine: 100% is every logical CPU busy (each hyper-thread, performance core and efficiency core counts as one). One program flat out on one core reads ${fmtCpu(shareOf(1, snap.ncpu))} here.${limit}`,
        st.history, "cpu"))
      .when(Boolean(extras), (el) => el.child(div().id(`rt-x-${k}`).pl(PAD + 18).pr(PAD).min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim)
        .tooltip(snap.os === "windows"
          ? "Disk is the one holding your home folder. Use Task Manager to end a Windows process."
          : "Load is the number of programs running or waiting, averaged over a minute. Disk is the one holding your home folder.").child(extras)))
      .children(h.issues.filter((i) => i.detail).map((i) => div().pl(PAD + 18).pr(PAD).text_size(TEXT.small).text_color(levelInk(t, i.level)).child(`${i.word}: ${i.detail}`)));
  }

  /** A line in "Needs attention" or "Using most": click to find it in the tree, or jump to it. */
  lead(t, id, node, title, detail, right, mark, paneTerms) {
    return row(t, id, { height: 36 }).tooltip("Show it in the list below").accessibility_label(`${title}, ${detail}`)
      .on_click((_e, cx) => this.reveal(node.id, cx))
      .child(mark)
      .child(v_flex().flex_1().min_w(0)
        .child(div().min_w(0).truncate().child(short(title, 80)))
        .child(div().min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim).child(short(detail, 160))))
      .when(Boolean(right), (el) => el.child(right))
      .child(this.jump(node, t, paneTerms));
  }

  /** The row's tile: Herdr's own program tile for a terminal, a glyph for a space or tab, the process's colour and icon otherwise. */
  tile(n, t) {
    const box = (bg) => div().size(18).flex_none().rounded(5).bg(bg).flex().items_center().justify_center();
    if (n.kind === "term") {
      const g = n.program;
      return box(g?.tile ?? t.raised).when(Boolean(g?.icon), (el) =>
        el.child(g.tint ? svg(g.icon).size(11).text_color(g.color ?? "#ffffff") : image(g.icon).size(11)));
    }
    if (n.kind === "machine") return box(t.raised).child(svg(`${ASSETS}/machine.svg`).size(11).text_color(t.muted));
    if (n.kind === "space" || n.kind === "tab") return box(t.raised).child(svg(`${ASSETS}/${n.kind}.svg`).size(11).text_color(t.muted));
    const icon = n.key === "mcp" ? `${ASSETS}/mcp.svg` : this.icons.has(n.key) ? `icons/${n.key}.svg` : "icons/program.svg";
    return box(n.colour).child(this.coloured.has(n.key) ? image(icon).size(11) : svg(icon).size(11).text_color("#ffffff"));
  }

  /** The jump button: an arrow for a space, tab or terminal in a pane, an eye to peek at a terminal with no pane. */
  jump(n, t, paneTerms) {
    const j = jumpOf(n, paneTerms);
    if (!j) return div().w(COLS.jump).h(20).flex_none();
    const tip = j.kind === "peek" ? "Peek at its terminal" : n.kind === "space" ? "Show this space" : n.kind === "tab" ? "Show this tab" : "Go to its pane";
    return iconButton(t, `rt-j-${n.id}`, `${ASSETS}/${j.kind === "peek" ? "peek" : "go"}.svg`, tip, () => this.go(j), { size: COLS.jump });
  }

  row({ node: n, depth, open, leaf }, t, memMax, paneTerms) {
    const level = cpuLevel(n.cpu, n.hot);
    const lvl = ageLevel(n.ageS ?? 0);
    const ageColour = lvl === "old" ? t.blocked : lvl === "day" ? t.working : t.dim;
    const share = memMax ? Math.max(0.01, Math.min(1, n.mem / memMax)) : 0;
    const strong = n.kind === "machine" || n.kind === "space" || n.kind === "term";
    const status = n.status && n.status !== "idle" ? n.status : null;
    // A process says so itself; anything folded shut says what it is hiding.
    const flag = n.kind === "proc" ? (n.own.cores >= 0.9 || n.own.hotFor !== null ? n.own.cores : 0) : !open || leaf ? n.hot : 0;
    // In a narrow panel the flag takes the second line, so it never squeezes the name away.
    const tight = this.width < TIGHT;
    const indent = tight ? 8 : INDENT;
    const tip = [
      n.cpu === null ? "" : `CPU: ${fmtCores(n.cores, n.ncpu)}, ${fmtCpu(n.cpu)} of this machine`,
      n.args ? short(n.args, 400) : "",
    ].filter(Boolean).join("\n");
    return h_flex().id(`rt-r-${n.id}`).flex_none().h(n.sub || (tight && flag > 0) ? 34 : 26).pl(4 + depth * indent).pr(6).mx(6).gap(5).items_center().rounded(6).cursor_pointer()
      .when(this.selected === n.id, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .accessibility_label(`${n.label}, ${fmtMem(n.mem)}, CPU ${fmtCpu(n.cpu)}`)
      .on_mouse_down("left", stop)
      .on_click((e, cx) => {
        this.handle.focus();
        // Double-click a terminal to go to it; a single click selects the row and opens or closes it.
        const j = e.click_count === 2 && n.kind === "term" ? jumpOf(n, paneTerms) : null;
        if (j) return this.go(j);
        this.selected = n.id;
        if (!leaf) this.toggle(n.id, cx); else cx.notify();
      })
      .child(div().flex_none().size(12).when(!leaf, (el) => el.child(svg(`${CHROME}/chevron-${open ? "down" : "right"}.svg`).size(12).text_color(t.dim))))
      .child(this.tile(n, t))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(5).items_center().min_w(0)
          .child(div().min_w(0).truncate().text_size(TEXT.body).text_color(n.kind === "space" && !n.spaceId ? t.muted : t.foreground).when(strong, (el) => el.font_medium()).child(short(n.label, 80)))
          .when(Boolean(status), (el) => el.child(statusDot(t, status, 6)))
          .when(flag > 0 && !tight, (el) => el.child(badge(t, fmtHot(flag), t.working))))
        .when(Boolean(n.sub) || (tight && flag > 0), (el) => el.child(h_flex().gap(4).items_center().min_w(0)
          .when(tight && flag > 0, (e) => e.child(badge(t, fmtHot(flag), t.working)))
          .child(div().min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim).child(short(n.sub ?? "", 160))))))
      .child(this.jump(n, t, paneTerms))
      .when(this.width >= NARROW, (el) => el.child(div().relative().w(COLS.bar).h(4).flex_none().rounded(2).bg(t.raised)
        .child(div().absolute().top(0).left(0).h(4).rounded(2).bg(alpha(n.colour ?? t.accent, 0.85)).w(`${Math.round(share * 100)}%`).transition("width", 300))))
      .child(div().w(COLS.mem).flex_none().text_size(TEXT.small).text_right().child(fmtMem(n.mem)))
      .child(div().w(COLS.cpu).flex_none().text_size(TEXT.small).text_color(levelInk(t, level) ?? t.muted).text_right().child(fmtCpu(n.cpu)))
      .when(this.width >= TIGHT, (el) => el.child(div().w(COLS.age).flex_none().text_size(TEXT.small).text_color(ageColour).text_right().child(n.ageS ? fmtAge(n.ageS) : "")));
  }

  /** What can be done with the selected row, directly under it. */
  actions(n, depth, t, paneTerms, machine, st) {
    const j = jumpOf(n, paneTerms);
    const warn = st && !st.error ? endable(n, st.snap) : null;
    const copy = n.pid ? [`Copy PID`, String(n.pid), `PID ${n.pid}`] : n.address ? ["Copy read command", `hc read ${n.address}`, `hc read ${n.address}`] : null;
    if (!j && !copy && warn === null) return null;
    return h_flex().id("rt-actions").flex_none().pl(10 + depth * (this.width < TIGHT ? 8 : INDENT) + 35).pr(PAD).py(3).gap(5).flex_wrap()
      .when(Boolean(j), (el) => el.child(button(t, "rt-a-go", j.kind === "peek" ? "Peek" : "Go to it", () => this.go(j), { tip: "Enter" })))
      .when(Boolean(copy), (el) => el.child(button(t, "rt-a-copy", copy[0], (cx) => this.copy(copy[1], copy[2], cx), { tip: copy[1] })))
      .when(warn !== null, (el) => el.child(button(t, "rt-a-end", "End process…", (cx) => this.ask(n, machine, warn, "TERM", cx), { tip: "Asks first, then sends SIGTERM" })));
  }

  /** The question before anything is ended, or what came of it. Stays at the top, whatever is scrolled. */
  banner(t) {
    const c = this.confirm;
    const block = (id, colour, text, buttons) => v_flex().id(id).flex_none().mx(PAD - 6).mb(4).p(8).gap(6).rounded(7).bg(alpha(colour, 0.12)).text_size(TEXT.small)
      .child(div().child(text))
      .child(h_flex().gap(6).flex_wrap().children(buttons));
    const cancel = (id, label, action) => button(t, id, label, action);
    if (c) {
      const yes = h_flex().id("rt-end-yes").h(24).px(9).items_center().rounded(6).bg(t.blocked).text_color(t.background).text_size(TEXT.small).font_medium().cursor_pointer()
        .accessibility_label(`${c.signal === "KILL" ? "Force end" : "End"} ${c.label}`).hover((s) => s.opacity(0.88)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.end(cx)).child(c.signal === "KILL" ? "Force end" : "End it");
      return block("rt-confirm", t.blocked,
        `${c.signal === "KILL" ? "Force end" : "End"} ${c.label} on ${c.machine ?? "this computer"}? ${c.signal === "KILL" ? "It gets no chance to save. " : ""}${c.warn}`,
        [yes, cancel("rt-end-no", "Cancel", (cx) => { this.confirm = null; cx.notify(); })]);
    }
    if (this.note) return block("rt-note", t.working, this.note, [cancel("rt-note-ok", "Dismiss", (cx) => { this.note = null; cx.notify(); })]);
    const a = this.asked;
    if (a?.still) {
      return block("rt-still", t.working, `${a.label} is still running.`, [
        button(t, "rt-force", "Force end…", (cx) => this.ask(a.node, a.machine, "", "KILL", cx)),
        cancel("rt-leave", "Leave it", (cx) => { this.asked = null; cx.notify(); }),
      ]);
    }
    return null;
  }

  /** A column heading: click to sort by it, again to flip the order. */
  heading(t, k, label, width) {
    const on = this.sort === k;
    const el = h_flex().id(`rt-h-${k}`).gap(2).items_center().cursor_pointer()
      .text_color(on ? t.foreground : t.dim).hover((s) => s.text_color(t.foreground))
      .accessibility_label(`Sort by ${label}`).tooltip(`Sort by ${label.toLowerCase()}`)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        if (on) this.reverse = !this.reverse; else { this.sort = k; this.reverse = false; }
        this.remember(); cx.notify();
      })
      .child(label)
      .when(on, (e) => e.child(svg(`${CHROME}/chevron-${this.reverse !== (k === "name") ? "right" : "down"}.svg`).size(9)));
    return width ? el.w(width).flex_none().justify_end() : el;
  }

  key(e, rows, paneTerms, cx) {
    if (e.key === "escape") {
      if (this.confirm) this.confirm = null;
      else if (this.searching) { this.searching = false; this.search.set_value(""); this.handle.focus(); }
      else if (this.selected) this.selected = null;
      else return;
    } else if (this.typing) return;
    else if (["up", "down", "left", "right"].includes(e.key)) {
      const move = step(this.view.tree, this.view.expanded, this.selected, e.key);
      if (move.select) this.selected = move.select;
      if (move.open) this.expanded.add(move.open);
      if (move.close) this.expanded.delete(move.close);
    } else if (e.key === "enter") {
      const n = rows.find((r) => r.node.id === this.selected)?.node;
      const j = n ? jumpOf(n, paneTerms) : null;
      if (j) this.go(j);
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  /** Everything that only changes when a sample lands: the joined tree and what stands out in it. */
  derive(states) {
    const key = JSON.stringify(states.map(([m, st]) => [keyOf(m), st.seq]));
    if (key === this.fullKey) return;
    this.fullKey = key;
    // Alone, this computer's rows sit at the top level; with other machines each gets a heading row.
    this.full = states.length === 1
      ? states[0][1].tree
      : byMachine(states.map(([m, st]) => ({ key: keyOf(m), label: nameOf(m), sub: st.error ? "not answering" : "", cpu: st.snap?.cpu ?? null, ncpu: st.snap?.ncpu ?? null, mem: st.snap?.memUsed ?? null, tree: st.tree })));
    this.alerts = states.flatMap(([m, st]) => (st.snap ? attention(st.tree, st.snap.memTotal) : [])
      .map((a) => (states.length > 1 ? { ...a, detail: `${nameOf(m)} · ${a.detail}` } : a)));
    this.top = topConsumers(states.map(([m, st]) => ({
      label: states.length > 1 ? nameOf(m) : "", tree: st.tree, ncpu: st.snap?.ncpu,
      busy: Boolean(st.snap) && health(st.snap, st.history).cpu !== "ok",
    })));
  }

  render(cx) {
    const t = theme();
    const list = this.machineList();
    const states = list.map((m) => [m, this.stateOf(keyOf(m))]);
    this.derive(states);
    const full = this.full;
    const query = this.search.value().trim();
    // Filtering and sorting is the costly part under QuickJS, so it runs once per sample and
    // again only when the view settings change, not on every redraw.
    const viewKey = JSON.stringify([this.fullKey, this.sort, this.reverse, this.show, this.big, query]);
    if (viewKey !== this.viewKey) {
      const groups = new Set(this.show === "all" ? ["sessions", "services", "detached"] : [this.show]);
      const { tree, open } = filterTree(full, { groups, minMem: this.big ? BIG : 0, query });
      this.view = { tree: sortTree(tree, this.sort, this.reverse), open };
      this.viewKey = viewKey;
    }
    const { tree, open } = this.view;
    // While searching, the path to every match opens by itself; clearing the search puts back what was open.
    this.view.expanded = query ? new Set([...this.expanded, ...open]) : this.expanded;
    const all = visibleRows(tree, this.view.expanded);
    const rows = all.slice(0, MAX_ROWS);
    // Bars compare like with like: under machine rows, against the biggest row beneath any machine.
    const memMax = Math.max(0, ...tree.flatMap((n) => (n.kind === "machine" ? n.children : [n])).map((n) => n.mem));
    const paneTerms = new Set(panes().map((p) => p.terminal).filter(Boolean));
    const sampled = states.some(([, st]) => st.snap);
    const opened = this.expanded.size > 1;
    const empty = !full.length
      ? (sampled ? "No terminals running here." : states.every(([, st]) => st.error) ? "Nothing to list until a machine answers." : "Reading processes…")
      : "Nothing matches. Clear the search or show All.";

    const lines = [];
    let machine = null;
    for (const r of rows) {
      if (r.node.kind === "machine") machine = r.node.id.slice("machine:".length);
      lines.push(this.row(r, t, memMax, paneTerms));
      if (r.node.id === this.selected) {
        const k = list.length === 1 ? LOCAL : machine;
        const name = k === LOCAL ? null : k;
        const bar = this.actions(r.node, r.depth, t, paneTerms, name, this.state.get(k));
        if (bar) lines.push(bar);
      }
    }

    const body = v_flex().id("rt-scroll").flex_1().min_h(0).overflow_y_scrollbar()
      .children(states.map(([m, st]) => this.summary(t, m, st, list.length, cx)))
      .when(this.alerts.length > 0, (el) => el
        .child(section(t, "rt-att", "Needs attention", String(this.alerts.length)))
        .children(this.alerts.slice(0, 6).map((a, i) => this.lead(t, `rt-att-${i}`, a.node, a.title, a.detail, null,
          div().w(14).flex_none().flex().justify_center().child(div().size(7).rounded_full().bg(levelInk(t, a.level) ?? t.dim)), paneTerms))))
      .when(this.top.length > 0, (el) => el
        .child(section(t, "rt-top", "Using most"))
        .children(this.top.map((c) => this.lead(t, `rt-top-${c.node.id}`, c.node, c.node.label, [c.where, c.machine].filter(Boolean).join(" · ") || c.node.address,
          v_flex().flex_none().items_end().text_size(TEXT.small).child(div().child(fmtMem(c.mem)))
            .child(div().text_size(TEXT.micro).text_color(t.dim).child(`${fmtCpu(c.cpu)} CPU`)), this.tile(c.node, t), paneTerms))))
      .child(h_flex().flex_none().h(28).mt(6).pl(PAD).pr(8).gap(2).items_center().text_size(TEXT.small).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().font_medium().child("All processes"))
        .child(iconButton(t, "rt-search-toggle", `${CHROME}/search.svg`, this.searching ? "Close search" : "Search", (cx) => {
          this.searching = !this.searching;
          if (this.searching) this.search.focus(); else { this.search.set_value(""); this.handle.focus(); }
          cx.notify();
        }, { on: this.searching, size: 22 }))
        .child(iconButton(t, "rt-big", `${ASSETS}/filter.svg`, this.big ? "Showing 100 MB and over" : "Only 100 MB and over", (cx) => { this.big = !this.big; this.remember(); cx.notify(); }, { on: this.big, size: 22 }))
        .child(iconButton(t, "rt-fold", `${ASSETS}/${opened ? "collapse" : "expand"}.svg`, opened ? "Collapse all" : "Expand all", (cx) => {
          this.expanded = opened ? new Set() : allIds(tree);
          cx.notify();
        }, { size: 22 })))
      .child(h_flex().flex_none().px(PAD - 6).pb(4).child(segments(t, "rt-show", SHOW, this.show, (k, cx) => { this.show = k; this.remember(); cx.notify(); })))
      .when(this.searching, (el) => el.child(h_flex().id("rt-search").flex_none().mx(PAD - 6).mb(4).h(26).px(8).items_center().rounded(6).bg(t.raised).cursor_text()
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.search.focus(); })
        .child(Input.new(this.search).flex_1().h_full().text_size(TEXT.body).text_color(t.foreground))))
      .when(rows.length > 0, (el) => el.child(h_flex().flex_none().pl(PAD - 4).pr(12).gap(5).items_center().h(18).text_size(TEXT.micro).text_color(t.dim)
        .child(div().flex_1().min_w(0).pl(35).child(this.heading(t, "name", "Name")))
        .child(div().w(COLS.jump).flex_none())
        .when(this.width >= NARROW, (e) => e.child(div().w(COLS.bar).flex_none()))
        .child(this.heading(t, "mem", "Memory", COLS.mem))
        .child(this.heading(t, "cpu", "CPU", COLS.cpu))
        .when(this.width >= TIGHT, (e) => e.child(this.heading(t, "age", "Age", COLS.age)))))
      .when(!rows.length, (el) => el.child(div().px(PAD).py(8).text_color(t.dim).child(empty)))
      .children(lines)
      .when(all.length > rows.length, (el) => el.child(div().px(PAD).py(6).text_size(TEXT.small).text_color(t.dim).child(`${all.length - rows.length} more rows not shown. Search to narrow.`)))
      .child(div().flex_none().h(12));

    return panel(t, "resource-tree")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, rows, paneTerms, cx))
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) >= 1) { this.width = size.width; cx.notify(); } })
      .child(header(t, { name: NAME, title: "Resources", note: list.length > 1 ? `${list.length} machines` : null }))
      .when(Boolean(this.confirm || this.note || this.asked?.still), (el) => el.child(this.banner(t)))
      .child(body);
  }
}

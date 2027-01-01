// SPDX-License-Identifier: MIT
// A terminal can reopen as a shell, or a different process can reuse its address.
// A match here can only mean the same terminal still shows the same kind of agent.
export const SNAPSHOT = "session-recovery.snapshot";
export const LIMIT = 400;
const ADDRESS = /^(?:[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}\/)?t[0-9a-z]{1,20}$/;
const STATES = new Set(["working", "blocked", "done", "idle"]);

// The clipboard only receives a fixed command to list sessions or open a chooser.
// No part of a terminal record is interpolated into a command.
const programmes = new Map([
  ["claude", ["Claude Code", "claude --resume"]],
  ["codex", ["Codex", "codex resume"]],
  ["pi", ["Pi", "pi --resume"]],
  ["omp", ["OMP", "omp --resume"]],
  ["gemini", ["Gemini", "gemini --list-sessions"]],
  ["grok", ["Grok", "grok sessions list"]],
  ["agy", ["Agy (Antigravity)", "agy conversations list"]],
  ["other", ["Agent", null]],
]);

const timestamp = (ms) => Number.isSafeInteger(ms) && ms > 0 && ms <= 8_640_000_000_000_000;
const valid = (address) => typeof address === "string" && ADDRESS.test(address);

export function readSnapshot(value) {
  if (value == null) return null;
  const broken = () => { throw new Error("The saved snapshot is unreadable. Clear it to start again."); };
  if (value.version !== 1 || !timestamp(value.at) || !Array.isArray(value.rows)
      || !value.rows.length || value.rows.length > LIMIT) broken();
  const seen = new Set();
  const rows = value.rows.map((row) => {
    if (!valid(row?.address) || seen.has(row.address) || !programmes.has(row.kind)
        || (row.born !== null && !timestamp(row.born))) broken();
    seen.add(row.address);
    return { address: row.address, kind: row.kind, born: row.born };
  });
  return { version: 1, at: value.at, rows };
}

const agy = /^(?:agy|antigravity(?:-cli)?)(?:\.exe)?$/i;
const shell = /^(?:pwsh|powershell|cmd|bash|sh|zsh|fish)(?:\.exe)?$/i;

// Herdr can retain the launching shell as the program while Agy owns the
// foreground and reports "antigravity". Only use live identity fields, never
// titles, prompts or command arguments. A returned shell ends the match.
export function liveHarness(term) {
  const program = term?.program;
  const status = term?.status;
  const report = term?.report?.app || term?.app || status?.app;
  const fg = term?.foreground?.name ?? term?.foreground;
  const exe = typeof fg === "string" ? fg.split(/[\\/]/).pop() : "";
  if (agy.test(exe)) return "agy";
  if (typeof report === "string" && agy.test(report)) {
    return shell.test(exe) || status === "shell" ? "" : "agy";
  }
  if (program?.shell) return "";
  const key = report || program?.key || program?.name;
  if (typeof key === "string" && agy.test(key)) return shell.test(exe) ? "" : "agy";
  if (!report && !program?.agent && !STATES.has(status?.state ?? status)) return "";
  const raw = typeof key === "string" ? key.toLowerCase() : "";
  return raw === "claude-code" ? "claude" : raw || "agent";
}

function classify(term) {
  const harness = liveHarness(term);
  const kind = !harness ? null : programmes.has(harness) ? harness : "other";
  const state = term.status?.state ?? term.status;
  const status = state === "error" ? "blocked" : state;
  return {
    address: term.address, kind, born: timestamp(term.created_ms) ? term.created_ms : null,
    status: STATES.has(status) ? status : null, keep: typeof term.keep === "boolean" ? term.keep : null,
  };
}

/** Copy only these fields across the storage boundary, even if the live row later grows. */
export function snapshot(live, now) {
  return readSnapshot({ version: 1, at: now, rows: live.map(({ address, kind, born }) => ({ address, kind, born })) });
}

export function compare(terminals, machines, saved = null) {
  const ready = new Set(machines.filter((m) => m.layout === "ready").map((m) => m.name));
  // A live local terminal can arrive before the local layout is listed.
  // Never infer a linked machine's availability, or override an explicit
  // loading/offline state with cached terminal data.
  if (!machines.some((m) => m.name === null) && terminals.some((t) =>
    valid(t?.address) && !t.address.includes("/") && (t.state === "live" || t.state === "running"))) {
    ready.add(null);
  }
  const connected = (address) => ready.has(address.includes("/") ? address.split("/")[0] : null);
  const current = new Map();
  for (const term of terminals) {
    if (!valid(term?.address) || !connected(term.address)) continue;
    if (term.state === "live" || term.state === "running") current.set(term.address, classify(term));
  }
  const live = [...current.values()].filter((term) => term.kind);
  const groups = { changed: [], uncertain: [], same: [], fresh: [] };
  const savedRows = saved?.rows ?? [];
  for (const old of savedRows) {
    const now = current.get(old.address);
    const [label, command] = programmes.get(old.kind);
    const item = { address: old.address, label };
    if (!connected(old.address)) {
      groups.uncertain.push({ ...item, note: "Machine unavailable" });
    } else if (!now?.kind) {
      groups.changed.push({ ...item, note: now ? "No agent here" : "Terminal absent", command });
    } else if (now.kind !== old.kind || (old.born && now.born && old.born !== now.born)) {
      // Keep the replacement in the live list. It must never inherit a saved identity.
      groups.changed.push({ ...item, note: old.kind !== now.kind ? "Agent changed" : "Address reused" });
    } else {
      current.delete(old.address);
      if (!old.born || !now.born || old.kind === "other") {
        groups.uncertain.push({ ...item, live: now, note: "Check identity" });
      } else {
        groups.same.push({ ...item, live: now });
      }
    }
  }
  for (const now of current.values()) {
    if (now.kind) groups.fresh.push({ address: now.address, label: programmes.get(now.kind)[0], live: now });
  }
  return { live, groups };
}

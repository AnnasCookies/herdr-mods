import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compare, LIMIT, readSnapshot, snapshot } from "../mods/session-recovery/recovery.js";

const machines = [{ name: null, layout: "ready" }, { name: "studio", layout: "ready" }];
const terminal = (address: string, key = "codex", created_ms = 100) => ({
  address, created_ms, state: "live", keep: true, status: "working", program: { key, agent: true },
});
const saved = snapshot(compare([terminal("t1"), terminal("studio/t1", "claude")], machines).live, 200);

test("a snapshot keeps only the address, recognised agent and start time for each live agent", () => {
  const record = {
    ...terminal("studio/t10r", "claude-code"),
    title: "sample", cwd: "project", name: "example", argv: ["tool", "run"], session: "anything",
    report: { app: "claude-code", content: "body" },
  };
  const other = terminal("t5", "unknown-program");
  const { live } = compare([record, other, { ...terminal("t3"), state: "exited" }, { ...terminal("t6"), program: { shell: true } }], machines);
  expect(snapshot(live, 300)).toEqual({
    version: 1, at: 300, rows: [{ address: "studio/t10r", kind: "claude", born: 100 }, { address: "t5", kind: "other", born: 100 }],
  });
});

test("Agy is recognised inside PowerShell locally and over a link, even before its report arrives", () => {
  const shell = { key: "shell", shell: true, agent: false };
  const base = { ...terminal("t1"), program: shell, report: { app: "antigravity" } };
  const result = compare([
    { ...base, foreground: { name: "agy.exe" } },
    { ...base, address: "studio/t10r", report: null, foreground: { name: "C:\\Tools\\AGY.EXE" } },
    { ...base, address: "t3", report: { app: "antigravity-cli" } },
    terminal("t4", "antigravity"),
    { ...terminal("t5"), status: null, program: { key: "agy", agent: false } },
  ], machines);
  expect(result.live.map((r) => r.kind)).toEqual(["agy", "agy", "agy", "agy", "agy"]);
  expect(result.groups.fresh.every((r) => r.label === "Agy (Antigravity)")).toBe(true);
  const before = snapshot(result.live, 200);
  expect(before.rows[0]).toEqual({ address: "t1", kind: "agy", born: 100 });
  const after = compare([base], machines, before);
  expect(after.groups.same[0].address).toBe("t1");
  expect(after.groups.changed[0].command).toBe("agy conversations list");
  expect(compare([{ ...base, created_ms: 300 }], machines, before).groups.changed[0].note).toBe("Address reused");
});

test("returning to the shell drops Agy and arguments or a title cannot impersonate it", () => {
  const base = { ...terminal("t1"), program: { key: "shell", shell: true }, title: "agy.exe", argv: ["pwsh.exe", "agy"] };
  const old = snapshot([{ address: "t1", kind: "agy", born: 100 }], 200);
  const result = compare([
    { ...base, report: { app: "antigravity" }, foreground: { name: "pwsh.exe" } },
    { ...base, address: "t2", foreground: { name: "not-agy.exe", argv: ["agy"] } },
    { ...base, address: "t3", report: { app: "antigravity-fake" } },
    { ...base, address: "t4", state: "exited", foreground: { name: "agy.exe" } },
  ], machines, old);
  expect(result.live).toEqual([]);
  expect(result.groups.changed[0]).toMatchObject({ note: "No agent here", command: "agy conversations list" });
});

test("a live local terminal can precede its layout without reviving an unavailable machine", () => {
  const local = { ...terminal("t1"), report: { app: "antigravity" } };
  const linked = { ...local, address: "studio/t1" };
  expect(compare([local, linked], []).live.map((r) => r.address)).toEqual(["t1"]);
  for (const layout of ["unavailable", "loading"]) {
    expect(compare([local, linked], [{ name: null, layout }]).live).toEqual([]);
  }
});

test("a stale machine never looks like a lost agent, even with cached terminal data", () => {
  for (const layout of ["loading", "unavailable"]) {
    const routes = [{ name: null, layout: "ready" }, { name: "studio", layout }];
    const { groups } = compare([terminal("t1"), terminal("studio/t1", "claude")], routes, saved);
    expect(groups.same).toHaveLength(1);
    expect(groups.same[0].address).toBe("t1");
    expect(groups.uncertain).toEqual([{ address: "studio/t1", label: "Claude Code", note: "Machine unavailable" }]);
    expect(groups.changed).toEqual([]);
  }
  expect(compare([], [], saved).groups.uncertain).toHaveLength(2);
});

test("an absent terminal and a returned shell offer only fixed picker commands", () => {
  const shell = { ...terminal("studio/t1"), program: { shell: true } };
  const { groups } = compare([shell], machines, saved);
  expect(groups.changed).toEqual([
    { address: "t1", label: "Codex", note: "Terminal absent", command: "codex resume" },
    { address: "studio/t1", label: "Claude Code", note: "No agent here", command: "claude --resume" },
  ]);
  expect(groups.fresh).toEqual([]);
});

test("reused addresses and changed programs never inherit the old agent identity", () => {
  const { groups } = compare([terminal("t1", "codex", 300), terminal("studio/t1", "pi")], machines, saved);
  expect(groups.same).toEqual([]);
  expect(groups.fresh).toHaveLength(2);
  expect(groups.changed).toEqual([
    { address: "t1", label: "Codex", note: "Address reused" },
    { address: "studio/t1", label: "Claude Code", note: "Agent changed" },
  ]);
});

test("a missing start time or an unknown agent type cannot confirm a match", () => {
  const generic = terminal("studio/t1", "anything");
  const previous = snapshot(compare([terminal("t1"), generic], machines).live, 200);
  const { groups } = compare([{ ...terminal("t1"), created_ms: null }, generic], machines, previous);
  expect(groups.uncertain).toHaveLength(2);
  expect(groups.same).toEqual([]);
  expect(compare([], machines, previous).groups.changed[1].command).toBeNull();
});

test("malformed and oversized snapshots fail closed, while extra fields never become commands", () => {
  expect(readSnapshot(null)).toBeNull();
  const row = { address: "t1", kind: "codex", born: 10 };
  const bad = [
    { ...row, address: "t1\nother" }, { ...row, address: "bad/route/t2" },
    { ...row, kind: "constructor" }, { ...row, born: -1 }, null,
  ];
  for (const rows of [[], [row, row], ...bad.map((item) => [item]), Array(LIMIT + 1).fill(row)]) {
    expect(() => readSnapshot({ version: 1, rows, at: 200 })).toThrow("unreadable");
  }
  expect(() => readSnapshot({ ...saved, version: 2 })).toThrow();
  expect(readSnapshot({ ...saved, rows: [{ ...row, command: "untrusted" }] }).rows).toEqual([row]);
});

test("the panel has no process, file, network or terminal content API", () => {
  for (const file of ["main.js", "recovery.js", "snapshot-view.js", "snapshot.js", "kit.js"]) {
    const source = readFileSync(join(import.meta.dir, "..", "mods", "session-recovery", file), "utf8");
    expect(source).not.toMatch(/\b(exec|hc|fetch|readTextFile|writeTextFile|terminalRows|sessionStorage)\b|fs\/promises/);
  }
});

import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTO_REMOTE, COLLECT_SCRIPT, PROBES, readSources } from "../mods/usage-view/sources.js";
import { attentionOf, keepLast, mergeSnapshots, providerView, rankProviders, summary } from "../mods/usage-view/usage.js";

const at = Date.parse("2027-01-01T12:00:00Z");
const hour = 3_600_000;
const window = (usedPct: number, hours = 2) => ({ lengthMinutes: 300, usedPct, resetsAt: new Date(at + hours * hour).toISOString() });
const sample = (usedPct: number) => ({ at, windows: [window(usedPct)] });
const read = (fields: object) => readSources(JSON.stringify(fields)).readings;

test("a first launch has no provider commands, no automatic remote reads and no invented values", () => {
  expect(AUTO_REMOTE).toBe(false);
  expect(PROBES).toEqual({});
  const own = read({});
  expect(providerView(own.openai, { nowMs: at })).toMatchObject({ reason: "no-source", windows: [] });
  expect(summary([providerView(own.anthropic, { nowMs: at })], at).title).toBe("No current readings");
});

test("the reader uses the machine's state folder, refuses links and caps the snapshot", () => {
  const home = mkdtempSync(join(tmpdir(), "usage-view-"));
  const state = join(home, "test state");
  const readFile = (xdg = "") => spawnSync("sh", ["-c", COLLECT_SCRIPT], {
    encoding: "utf8", env: { HOME: home, XDG_STATE_HOME: xdg, PATH: process.env.PATH },
  });
  const put = (dir: string, used: number) => {
    const folder = join(dir, "herdr-usage");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "usage.json");
    writeFileSync(file, JSON.stringify({ google: sample(used) }));
    return file;
  };
  expect(readSources(readFile().stdout).readings.google.reason).toBe("no-source");
  const fallback = put(join(home, ".local", "state"), 7);
  const file = put(state, 31);
  expect(readSources(readFile().stdout).readings.google.windows[0].usedPct).toBe(7);
  expect(readSources(readFile(state).stdout).readings.google.windows[0].usedPct).toBe(31);
  writeFileSync(file, "{}" + " ".repeat(65535));
  expect(readFile(state)).toMatchObject({ status: 4, stdout: "" });
  const linked = join(home, "linked");
  mkdirSync(join(linked, "herdr-usage"), { recursive: true });
  symlinkSync(fallback, join(linked, "herdr-usage", "usage.json"));
  expect(readFile(linked)).toMatchObject({ status: 2, stdout: "" });
});

test("malformed snapshots do not disclose input or discard another provider's figures", () => {
  for (const bad of ["garbage", '{"unknown":"bad"}', "null", "[]"]) {
    expect(() => readSources(bad)).toThrow("Check the provider names and JSON in usage.json");
  }
  const before = read({ google: sample(12) });
  for (const faulty of [
    sample(101), sample(-1), { at: "today", windows: [] }, { at, windows: Array(17).fill(window(50)) },
    { at, windows: [{ ...window(40), lengthMinutes: 0 }] }, { at, windows: [{ ...window(40), resetsAt: "tomorrow" }] },
  ]) {
    const after = keepLast(before, read({ google: faulty, openai: sample(25) }));
    expect(after.google).toMatchObject({ failed: "unparseable", windows: [{ usedPct: 12 }] });
    expect(after.openai.windows[0].usedPct).toBe(25);
  }
});

test("one model's limit does not exhaust the subscription and labels are safe to draw", () => {
  const openai = { at, plan: "Plus\n\u202e", windows: [window(21), { ...window(99), model: "Model\tA" }] };
  const card = providerView(read({ openai }).openai, { nowMs: at });
  expect(card).toMatchObject({ status: "ok", plan: "Plus", exhausted: false });
  expect(card.windows[1]).toMatchObject({ scoped: true, scopeLabel: "Model A", capped: true });
  expect(attentionOf([card]).mark).toBe("working");
});

test("compare fresh figures, predict fast spend, and drop a cap after reset", () => {
  const readings = read({ google: sample(16), anthropic: sample(84), openai: sample(31), xai: sample(39) });
  const views = Object.values(readings).map((r) => providerView(r, { nowMs: at }));
  expect(summary(views, at)).toMatchObject({ kind: "risk", provider: "anthropic", room: { provider: "google" } });
  const full = read({ anthropic: sample(100) }).anthropic;
  expect(attentionOf([providerView(full, { nowMs: at })])).toEqual({ mark: "blocked", untilMs: at + 2 * hour });
  expect(attentionOf([providerView(full, { nowMs: at + 2 * hour })]).mark).toBeNull();
  expect(rankProviders([providerView(readings.google, { nowMs: at + hour })])).toEqual([]);
});

test("a current remote reading can fill a gap without summing two machines", () => {
  const selected = mergeSnapshots([
    { machine: null, readings: read({ openai: sample(32) }) },
    { machine: "workstation", readings: read({ google: sample(84), openai: sample(32) }) },
  ], at);
  expect(selected.google.machine).toBe("workstation");
  expect(selected.openai.machine).toBeNull();
  expect(selected.openai.reading.windows[0].usedPct).toBe(32);
});

const statusLine = (home: string, input: string) => spawnSync(process.execPath, [
  "--no-env-file", join(import.meta.dir, "..", "mods", "usage-view", "claude-statusline.js"),
], { cwd: home, encoding: "utf8", input, env: { HOME: home, XDG_STATE_HOME: home, PATH: process.env.PATH } });

test("the optional Claude command saves only quota fields, keeping the original time on redraw", () => {
  const home = mkdtempSync(join(tmpdir(), "usage-input-"));
  const dir = join(home, "herdr-usage");
  const file = join(dir, "claude.json");
  expect(statusLine(home, "{}")).toMatchObject({ status: 0, stdout: "Claude\n" });
  expect(existsSync(file)).toBe(false);
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const limits = { five_hour: { used_percentage: 27.4, resets_at: reset }, seven_day: { used_percentage: 42, resets_at: reset + 86400 } };
  const input = JSON.stringify({ unrelated: "synthetic", rate_limits: { ...limits, extra: "synthetic" } });
  expect(statusLine(home, input)).toMatchObject({ status: 0, stdout: "5h 27% · 7d 42%\n", stderr: "" });
  const text = readFileSync(file, "utf8");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(text)).toEqual({
    anthropic: { at: expect.any(Number), windows: [
      { lengthMinutes: 300, usedPct: 27.4, resetsAt: new Date(reset * 1000).toISOString() },
      { lengthMinutes: 10080, usedPct: 42, resetsAt: new Date((reset + 86400) * 1000).toISOString() },
    ] },
  });
  expect(statusLine(home, input).status).toBe(0);
  expect(readFileSync(file, "utf8")).toBe(text);
  writeFileSync(join(dir, "usage.json"), JSON.stringify({ google: sample(36), anthropic: sample(12) }));
  const result = spawnSync("sh", ["-c", COLLECT_SCRIPT], { encoding: "utf8", env: { HOME: home, XDG_STATE_HOME: home, PATH: process.env.PATH } });
  expect(result.status).toBe(0);
  const { readings } = readSources(result.stdout);
  expect(readings.anthropic.windows[0].usedPct).toBe(27.4);
  expect(readings.google.windows[0].usedPct).toBe(36);
});

test("the Claude command keeps errors generic and refuses an existing link", () => {
  const home = mkdtempSync(join(tmpdir(), "usage-guard-"));
  const dir = join(home, "herdr-usage");
  mkdirSync(dir);
  const other = join(home, "other");
  writeFileSync(other, "preserve");
  symlinkSync(other, join(dir, "claude.json"));
  const result = statusLine(home, JSON.stringify({ rate_limits: { five_hour: { used_percentage: 0, resets_at: Math.floor(Date.now() / 1000) + 90 } } }));
  expect(result.status).toBe(1);
  expect(readFileSync(other, "utf8")).toBe("preserve");
  const broken = statusLine(home, "synthetic-private-field");
  expect(broken.status).toBe(1);
  expect(broken.stderr).not.toContain("synthetic-private-field");
});

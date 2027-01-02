import { expect, mock, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MACHINE, ROSTER_MODELS, AUTO_REMOTE, BACKGROUND_PROBES, COLLECT_SCRIPT, WIN_COLLECT, PROBES, readSources } from "../mods/usage-view/sources.js";
import { HARNESS, attentionOf, displayOrder, moveCard, keepLast, mergeSnapshots, otherAccount, providerView, rankProviders, recommendation, summary } from "../mods/usage-view/usage.js";

import { WIN_MODELS, windowsCall } from "../mods/usage-view/windows.js";

const nativeRead = (home: string, program: string, state = home) => spawnSync(process.execPath, ["--no-env-file", "-e", program], {
  cwd: home, encoding: "utf8", env: { USERPROFILE: home, HOME: home, LOCALAPPDATA: state, XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: state, PATH: home, SystemRoot: process.env.SystemRoot },
});

const at = Date.parse("2027-01-01T12:00:00Z");
const hour = 3_600_000;
const window = (usedPct: number, hours = 2) => ({ lengthMinutes: 300, usedPct, resetsAt: new Date(at + hours * hour).toISOString() });
const sample = (usedPct: number) => ({ at, windows: [window(usedPct)] });
const read = (fields: object) => readSources(JSON.stringify(fields)).readings;

test("reading files needs no provider commands, remote machines or invented values", () => {
  expect(AUTO_REMOTE).toBe(false);
  expect(DEFAULT_MACHINE).toBeNull();
  expect(ROSTER_MODELS).toBeNull();
  expect(BACKGROUND_PROBES).toEqual(["google", "xai"]);
  expect(Object.keys(PROBES).sort()).toEqual(["google", "xai"]);
  expect(COLLECT_SCRIPT).not.toMatch(/\b(?:bun|agy|grok)\s+--/);
  const own = read({});
  expect(providerView(own.openai, { nowMs: at })).toMatchObject({ reason: "no-source", windows: [] });
  expect(summary([providerView(own.anthropic, { nowMs: at })], at).title).toBe("No current readings");
});

test("the public controller needs separate consent for automatic checks and remote reads", async () => {
  const storage = new Map<string, string>();
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const calls: string[] = [];
  const tasks: Promise<unknown>[] = [];
  const cx = { notify() {}, spawn(fn: Function) { tasks.push(fn(cx)); }, timer: { every() {} } };
  const settle = async () => { while (tasks.length) await tasks.shift(); return calls.splice(0); };
  const noop = () => null;
  let visible = true;
  let localFailed = false;
  let remoteQuota = "{}";
  mock.module("gpui-kit", () => ({ View: class {}, div: noop, svg: noop, image: noop }));
  mock.module("gpui-base", () => ({ v_flex: noop, h_flex: noop }));
  mock.module("herdr", () => ({
    appHome: () => tmpdir(), checking: () => false, hc: () => ({ code: 0, stdout: '{"machines":[]}' }), window: () => ({ visible }), props: () => ({ overlay: "demo" }),
    closeOverlay: noop, openOverlay: noop, focused: noop, layout: noop, panes: noop, settings: noop, theme: noop,
    shared: noop, setShared: noop, machines: () => [{ name: "other", layout: "ready" }, { name: "spare", layout: "unavailable" }],
    async exec(_command: string, [, script]: string[], options: { on: string | null }) {
      const command = script === COLLECT_SCRIPT ? "read" : script === PROBES.google.script ? "Agy" : script === PROBES.xai.script ? "Grok" : "unexpected";
      calls.push(command + (options.on ? " remote" : ""));
      if (!options.on && command === "read" && localFailed) return { code: 3, stdout: "" };
      return { code: 0, stdout: options.on ? remoteQuota : "{}" };
    },
  }));
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    });
    const { default: Usage } = await import("../mods/usage-view/main.js");
    const panel = new Usage();
    panel.init({}, cx);
    expect(await settle()).toEqual(["read"]);
    visible = false;
    panel.poll(cx);
    expect(await settle()).toEqual([]);
    panel.remember({ autoRefresh: true });
    panel.poll(cx);
    expect(await settle()).toEqual(["read", "Agy", "Grok", "read"]);
    visible = true;
    panel.remember({ autoRefresh: false, estateFallback: true });
    panel.poll(cx);
    expect(await settle()).toEqual(["read", "read remote"]);
    panel.remember({ estateFallback: false, checkMachine: "other" });
    panel.poll(cx);
    expect(await settle()).toEqual(["read remote", "read"]);
    expect(panel.preferred).toBe("other");
    panel.probe(["google"], cx);
    expect(await settle()).toEqual(["Agy remote", "read remote", "Agy", "read"]);
    panel.remember({ checkMachine: "spare" });
    panel.poll(cx);
    expect(await settle()).toEqual(["read"]);
    panel.remember({ checkMachine: null });
    panel.probe(["google"], cx);
    expect(await settle()).toEqual(["Agy", "read"]);

    // A bad local fallback must not block the selected computer. The
    // public build has no selector switches to read from the local file.
    panel.remember({ checkMachine: "other" });
    const now = Date.now();
    remoteQuota = JSON.stringify({ google: { at: now, windows: [
      { lengthMinutes: 10080, usedPct: 5, resetsAt: new Date(now + 24 * 3600000).toISOString() },
    ] } });
    localFailed = true;
    panel.poll(cx);
    expect(await settle()).toEqual(["read remote", "read"]);
    const capacity = () => panel.capacity(panel.viewsOf(panel.entries(), now), now);
    expect(capacity().map((v: any) => v.provider)).toEqual(["google"]);
    expect(JSON.parse(storage.get("usage-view:snapshots:last-pick")!).at).toBe(now);
    panel.remember({ checkMachine: null });
    expect(capacity()).toEqual([]);
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else Reflect.deleteProperty(globalThis, "localStorage");
    mock.restore();
  }
});

test("recommend the harness with headroom, keeping failed, stale and incomplete readings out", () => {
  const readings = read({ google: sample(16), anthropic: sample(98), openai: sample(31), xai: sample(39) });
  const views = Object.values(readings).map((r) => providerView(r, { nowMs: at }));
  const { first, ranked } = recommendation(views, at);
  expect(HARNESS[first.provider]).toBe("Agy");
  expect(ranked.map((v) => HARNESS[v.provider])).toEqual(["Agy", "Codex", "Grok"]);
  expect(recommendation([first], at + hour).first).toBeNull();
  for (const problem of [{ failed: "unparseable" }, { otherAccount: "elsewhere" }, { sourceFailed: true }, { readAtMs: null }]) {
    expect(recommendation([{ ...first, ...problem }], at).first).toBeNull();
  }
  const missingReset = read({ google: { at, windows: [{ ...window(2), resetsAt: null }] } }).google;
  expect(recommendation([providerView(missingReset, { nowMs: at })], at).first).toBeNull();
});

test("a 90% weekly allowance cannot win by being fresher than three stale alternatives", () => {
  const weekly = (usedPct: number, ageHours: number, resetHours: number) => ({
    at: at - ageHours * hour,
    windows: [{ ...window(usedPct, resetHours), lengthMinutes: 10080 }],
  });
  const readings = read({
    anthropic: weekly(90, 2 / 60, 151), google: weekly(79, 1, 14),
    openai: weekly(1, 1, 151), xai: weekly(3, 23, 104),
  });
  const cards = () => Object.values(readings).map((r) => providerView(r, { nowMs: at }));
  expect(recommendation(cards(), at)).toEqual({ first: null, ranked: [] });
  readings.openai.readAtMs = at;
  expect(recommendation(cards(), at).first.provider).toBe("openai");
  readings.google.readAtMs = at;
  expect(recommendation(cards(), at).ranked.map((v) => v.provider)).toEqual(["google", "openai"]);
});

test("fast spending in a short window overrides a comfortable week, scoped limits do not", () => {
  const fast = window(73, 4);
  const week = { ...window(10, 60), lengthMinutes: 10080 };
  const choose = (w: object) => {
    const { google } = read({ google: { at, windows: [week, w] } });
    return recommendation([providerView(google, { nowMs: at })], at).first;
  };
  expect(choose(fast)).toBeNull();
  expect(choose({ ...fast, model: "extra" }).provider).toBe("google");
});

test("automatic order follows a new winner in both directions, custom order stays put", () => {
  const views = Object.values(read({})).map((r) => providerView(r, { nowMs: at }));
  const [a, b, c, d] = views;
  const manual = moveCard(views.map((v) => v.provider), a.provider, c.provider);
  expect(displayOrder(views, [c, a], "first")).toEqual([c, a, b, d]);
  expect(displayOrder(views, [c, a], "last")).toEqual([d, b, a, c]);
  expect(displayOrder(views, [b, c], "last")).toEqual([d, a, c, b]);
  expect(displayOrder(views, [c, a], "manual", manual)).toEqual([b, c, a, d]);
  expect(displayOrder(views, [a, c], "manual", [b.provider, "bad", b.provider])).toEqual([b, a, c, d]);
});

test("example quotas cannot drive real recommendations, cross-machine conflicts or attention marks", () => {
  const demo = read({ google: { ...sample(2), plan: "Demo" }, openai: { ...sample(99), plan: "Sample" } });
  const real = read({ google: { at, windows: [window(49, 1)] }, xai: sample(39) });
  const examples = Object.values(demo).map((r) => providerView(r, { nowMs: at }));
  expect(recommendation(examples, at).first).toBeNull();
  expect(recommendation(examples, at, { demo: true }).first.provider).toBe("google");
  expect(recommendation([...examples, providerView(real.xai, { nowMs: at })], at).first.provider).toBe("xai");
  expect(attentionOf(examples).mark).toBeNull();
  const entries = [{ machine: null, readings: demo }, { machine: "other", readings: real }];
  const selected = mergeSnapshots(entries, at).google;
  expect(selected.machine).toBe("other");
  expect(otherAccount(entries, selected, at)).toBeNull();
});

test("Windows reads local quotas and the model list without a shell or a provider process", () => {
  const home = mkdtempSync(join(tmpdir(), "usage native-"));
  const dir = join(home, "herdr-usage");
  mkdirSync(dir);
  const file = join(dir, "usage.json");
  writeFileSync(file, "\uFEFF" + JSON.stringify({ openai: sample(16) }));
  const local = nativeRead(home, WIN_COLLECT);
  expect(local.status).toBe(0);
  expect(readSources(local.stdout.replace(/\r?\n/g, "\r\n")).readings.openai.windows[0].usedPct).toBe(16);
  const [command, args, opts] = windowsCall(WIN_COLLECT, [], null, 6000, home);
  expect(command).toBe("bun.exe");
  expect(args).toEqual(["--no-env-file", "-e", WIN_COLLECT]);
  expect(opts).toMatchObject({ on: null, timeout: 6000, cwd: home });
  writeFileSync(file, "x".repeat(65537));
  expect(nativeRead(home, WIN_COLLECT).status).toBe(4);
  const config = { models: [{ harness: "codex", model: "gpt-test" }] };
  mkdirSync(join(home, "crewdesk"));
  writeFileSync(join(home, "crewdesk", "models.json"), JSON.stringify(config));
  expect(JSON.parse(nativeRead(home, WIN_MODELS).stdout)).toEqual({ config, installed: [] });
  const linked = join(home, "linked");
  mkdirSync(linked);
  symlinkSync(dir, join(linked, "herdr-usage"), process.platform === "win32" ? "junction" : "dir");
  expect(nativeRead(home, WIN_COLLECT, linked).status).toBe(2);
});

test.skipIf(process.platform === "win32")("the reader uses the machine's state folder, refuses links and caps the snapshot", () => {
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
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(text)).toEqual({
    anthropic: { at: expect.any(Number), windows: [
      { lengthMinutes: 300, usedPct: 27.4, resetsAt: new Date(reset * 1000).toISOString() },
      { lengthMinutes: 10080, usedPct: 42, resetsAt: new Date((reset + 86400) * 1000).toISOString() },
    ] },
  });
  expect(statusLine(home, input).status).toBe(0);
  expect(readFileSync(file, "utf8")).toBe(text);
  writeFileSync(join(dir, "usage.json"), JSON.stringify({ google: sample(36), anthropic: { ...sample(12), plan: "Demo" } }));
  const result = process.platform === "win32" ? nativeRead(home, WIN_COLLECT) : spawnSync("sh", ["-c", COLLECT_SCRIPT], { encoding: "utf8", env: { HOME: home, XDG_STATE_HOME: home, PATH: process.env.PATH } });
  expect(result.status).toBe(0);
  const { readings } = readSources(result.stdout);
  expect(readings.anthropic.windows[0].usedPct).toBe(27.4);
  expect(readings.google.windows[0].usedPct).toBe(36);
});

test.skipIf(process.platform === "win32")("the Claude command keeps errors generic and refuses an existing link", () => {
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

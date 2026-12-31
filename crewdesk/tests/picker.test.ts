import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { launch, parseArgs, preferredSnapshot } from "../crewdesk.js";
import { planCrew, parseConfig, harnesses } from "../../usage-view/mods/usage-view/picker.js";
import { readSources } from "../../usage-view/mods/usage-view/sources.js";

const nowMs = Date.parse("2030-01-01T10:30:00Z");
const read = (
  usedPct: number,
  minutesAgo = 1,
  lengthMinutes: number | null = 300,
  reset: number | null = 120,
) => ({
  at: nowMs - minutesAgo * 60000,
  windows: [
    { lengthMinutes, usedPct, resetsAt: reset === null ? null : new Date(nowMs + reset * 60000).toISOString() },
  ],
});
const models = [
  { harness: "codex", model: "gpt-demo" },
  { harness: "claude", model: "claude-demo" },
  { harness: "agy", model: "gemini-demo" },
  { harness: "grok", model: "grok-demo" },
];
const plan = (data: object, options: object = {}, allowUnknown = false, installed = harnesses) =>
  planCrew({ models, ...options }, readSources(JSON.stringify(data)), installed, { nowMs, allowUnknown });
const fresh = { openai: read(12), anthropic: read(26), google: read(40), xai: read(60) };
const families = (result: any) => result.seats.map((s: any) => s.provider);

test("a named CLI source reads only linked quota files with per-provider local fallback", () => {
  const args = ["--config", "models.json", "--check-on"];
  expect(parseArgs([...args, "workstation"])["--check-on"]).toBe("workstation");
  expect(() => parseArgs([...args, "../project"])).toThrow();
  expect(() => parseArgs(["--demo", "--check-on", "workstation"])).toThrow();
  const now = Date.now();
  const quota = (usedPct: number, age = 0) => ({ at: now - age, windows: [{
    lengthMinutes: 300, usedPct, resetsAt: new Date(now + 3600000).toISOString(),
  }] });
  const own = readSources(JSON.stringify({ openai: quota(17), xai: quota(26), anthropic: quota(99) }));
  const calls: string[][] = [];
  const connect = () => (a: string[]) => {
    calls.push(a);
    if (a[0] === "machine") return { machines: [{name:"workstation",state:"connected"}] };
    const data = { openai: quota(31, 90000), xai: quota(4, 3600000), anthropic: quota(17) };
    return { code: 0, stdout: Buffer.from(JSON.stringify(data)).toString("base64") };
  };
  expect(preferredSnapshot(own, null, connect)).toBe(own);
  expect(calls).toEqual([]);
  const result = preferredSnapshot(own, "workstation", connect);
  expect(result.remoteProviders).toEqual(["openai"]);
  expect(result.readings.openai.windows[0].usedPct).toBe(31);
  expect(result.readings.xai.windows[0].usedPct).toBe(26);
  expect(result.readings.anthropic.windows[0].usedPct).toBe(99);
  expect(calls[1].slice(0, 8)).toEqual(["exec", "--json", "--on", "workstation", "--timeout", "6", "sh", "-c"]);
  expect(preferredSnapshot(own, "missing", connect).remoteProviders).toEqual([]);
  expect(calls).toHaveLength(3);
  const failed = preferredSnapshot(own, "workstation", () => { throw new Error("PRIVATE"); });
  expect(failed.readings).toBe(own.readings);
  expect(JSON.stringify(failed)).not.toContain("PRIVATE");
});

test("ranks fresh quota and reserves the only eligible reviewer before picking the implementer", () => {
  expect(families(plan(fresh, { preset: "panel" }))).toEqual(["openai", "anthropic", "google"]);
  const roles = [models[0], { ...models[1], roles: ["implementer"] }];
  expect(families(plan(fresh, { models: roles }))).toEqual(["anthropic", "openai"]);
  expect(families(plan(fresh, {}, false, ["agy", "grok"]))).toEqual(["google", "xai"]);
});

test("shared reviewers require an explicit policy and always show their actual family", () => {
  const scarce = { openai: read(20), google: read(100) };
  expect(plan(scarce).seats).toEqual([]);
  expect(plan(scarce, { mode: "fallback" })).toMatchObject({
    diversity: "shared provider",
    seats: [{ provider: "openai" }, { provider: "openai" }],
  });
  expect(families(plan(scarce, { mode: "fallback" }, true))).toEqual(["openai", "openai"]);
  expect(families(plan({ ...scarce, anthropic: read(55) }, { mode: "fallback", preset: "panel" }))).toEqual([
    "openai",
    "anthropic",
    "anthropic",
  ]);
  expect(families(plan(fresh, { mode: "same" }))).toEqual(["openai", "openai"]);
  expect(families(plan(fresh, { mode: "fallback" }))).toEqual(["openai", "anthropic"]);
});

test("failed refreshes need opt-in and cannot turn old data into a fresh recommendation", () => {
  const snapshot = { ...readSources(JSON.stringify(fresh)), refreshFailed: ["anthropic", "xai"] };
  const crew = { models, preset: "panel", mode: "strict" };
  const strict = planCrew(crew, snapshot, harnesses, { nowMs });
  expect(strict).toMatchObject({ seats: [], canFallback: true, problem: "Distinct needs 3 providers. 2 are available." });
  const allowed = planCrew(crew, snapshot, harnesses, { nowMs, allowUnknown: true });
  expect(families(allowed)).toEqual(["openai", "google", "anthropic"]);
  expect(allowed.seats[2]).toMatchObject({ reason: "refresh failed", unknown: true });
  expect(allowed.diversity).toBe("distinct providers");
  expect(allowed.canFallback).toBe(false);
  const fallback = planCrew({ ...crew, mode: "fallback" }, snapshot, harnesses, { nowMs, allowUnknown: true });
  expect(fallback.seats.every((s: any) => !s.unknown)).toBe(true);
});

test("a failed refresh cannot hide a live cap, disabled harness, pending check or invalid data", () => {
  for (const pct of [95, 100, 101]) {
    const snapshot = { ...readSources(JSON.stringify({ ...fresh, anthropic: read(pct, 30) })),
      refreshFailed: ["anthropic","xai","google"], unavailable: ["google"] };
    snapshot.local = { ...snapshot.local, disabled: ["xai"] };
    const result = planCrew({models, preset: "panel"}, snapshot, harnesses, {nowMs, allowUnknown:true});
    expect(result.seats).toEqual([]);
    expect(result.excluded.map((c: any) => c.reason)).toEqual([
      pct === 101 ? "invalid quota reading" : "limit or reserve reached", "checking quota", "disabled in settings",
    ]);
  }
  const role = plan({}, {models: [{...models[0], roles: ["implementer"]}]}, true);
  expect(role.canFallback).toBe(false);
  expect(role.problem).toBe("No eligible model for the reviewer role.");
});

test("stale, incomplete and absent readings never masquerade as spare quota", () => {
  const data = { openai: read(4, 25), google: read(1, 1, 300, null), xai: read(15, 1, null, null) };
  expect(plan(data, { mode: "fallback" }).seats).toEqual([]);
  expect(families(plan({}, { mode: "same" }, true))).toEqual(["openai", "openai"]);
  expect(plan(data, { mode: "same" }, true).seats[0]).toMatchObject({ unknown: true, reason: "stale" });
  expect(families(plan({ openai: read(30, 30), anthropic: read(28) }, {}, true))).toEqual(["anthropic", "openai"]);
});

test("even explicit missing-data consent cannot bypass a cap, reserve, malformed or future reading", () => {
  const data = {
    openai: read(100, 25),
    google: read(100, 1, null, null),
    xai: read(95),
    anthropic: read(45, -10),
  };
  for (const mode of ["strict", "fallback", "same"]) expect(plan(data, { mode }, true).seats).toEqual([]);
  expect(plan({ openai: read(89) }, { models: [models[0]], preset: "solo", reservePct: 11 }, true).seats).toEqual(
    [],
  );
  expect(plan({ openai: read(101) }, { models: [models[0]], preset: "solo" }, true).seats).toEqual([]);
  const bad = { ...read(10), windows: [...read(10).windows, { ...read(100).windows[0], model: "gpt-demo" }] };
  expect(plan({ openai: bad }, { models: [models[0]], preset: "solo" }, true).seats).toEqual([]);
});

test("Agy and Grok quota snapshots can fill a review without an active conversation", () => {
  const weekly = (used: number) => read(used, 1, 10080, 5040);
  const google = { ...weekly(10), windows: [...read(10).windows, ...weekly(10).windows] };
  const get = (used: number) =>
    readSources(
      [
        "{}",
        "@claude",
        "{}",
        "@agy",
        JSON.stringify({ google }),
        "@grok",
        JSON.stringify({ xai: weekly(used) }),
      ].join("\n"),
    );
  const pair = { models: models.slice(2) };
  expect(families(planCrew(pair, get(35), harnesses, { nowMs }))).toEqual(["google", "xai"]);
  expect(planCrew(pair, get(100), harnesses, { nowMs, allowUnknown: true }).seats).toEqual([]);
});

test("a demonstration snapshot cannot unlock a crew even with explicit unknown consent", () => {
  for (const label of ["Demo", "DEMO - test only", "Example", "sample quota", "Synthetic"]) {
    const result = plan({ openai: { ...read(2), plan: label } }, { models: [models[0]], mode: "same" }, true);
    expect(result.seats).toEqual([]);
    expect(result.excluded[0]?.reason).toBe("sample reading");
  }
});

test("unstarted Agy week leaves a live five-hour window usable, an invalid amount never authorises spending", () => {
  const google = { ...read(20), windows: [...read(20).windows, ...read(0, 1, 10080, null).windows] };
  const snapshot = readSources(["{}", "@claude", "{}", "@agy", JSON.stringify({google}), "@grok", "{}"].join("\n"), nowMs);
  const config = { models: [models[2]], preset: "solo" };
  expect(planCrew(config, snapshot, harnesses, { nowMs }).seats[0]).toMatchObject({ harness: "agy", unknown: false });
  snapshot.readings.google.windows[0].usedPct = NaN;
  expect(planCrew(config, snapshot, harnesses, { nowMs, allowUnknown: true }).seats).toEqual([]);
});

test("older evidence of a stricter reserve or model cap survives an optimistic second writer", () => {
  for (const prior of [read(85, 2), { ...read(1, 2), windows: [...read(1).windows, { ...read(100).windows[0], model: "grok-test" }] }]) {
    const snapshot = readSources([JSON.stringify({xai: prior}), "@claude", "{}", "@agy", "{}", "@grok", JSON.stringify({ xai: read(7, 1, 10080) })].join("\n"), nowMs);
    expect(planCrew({ models: [models[3]], preset: "solo", reservePct: 20 }, snapshot, harnesses, { nowMs, allowUnknown: true }).seats).toEqual([]);
  }
});

test("an ineligible leader cannot split the near-tie between the two installed options", () => {
  const data = { google: read(10), openai: read(11), anthropic: read(22.7, 1, 300, 90) };
  const installed = ["claude", "codex"];
  const select = (d: object) => families(plan(d, {preset: "solo"}, false, installed));
  expect(select(data)).toEqual(select({openai: data.openai, anthropic: data.anthropic}));
  expect(select(data)).toEqual(["anthropic"]);
});

test("role and model policy rejects arbitrary commands, flags and mismatched model families", () => {
  const valid = models[0]!;
  for (const option of [
    { ...valid, harness: "bash" },
    { ...valid, model: "--help" },
    { ...valid, model: "gemini-demo" },
    { ...valid, model: "gpt-test\nrun" },
    { ...valid, roles: ["lead"] },
    { ...valid, argv: ["--version"] },
  ]) {
    expect(() => parseConfig({ models: [option] })).toThrow();
  }
  expect(() => parseConfig({ models, reservePct: 1 })).toThrow();
  expect(() => parseConfig({ models, allowUnknown: true })).toThrow();
  for (const args of [
    ["--demo", "--launch"],
    ["--config", "foo", "--launch"],
    ["--config", "foo", "--launch", "--lead", "box/t1", "--run", "sample"],
    ["--config", "foo", "--launch", "--dry-run", "--lead", "t10r", "--run", "sample"],
    ["--config", "foo", "--launch", "--lead", "t10r", "--run", "BadName"],
    ["--demo", "--shell"],
    ["--demo", "--demo"],
  ]) {
    expect(() => parseArgs(args)).toThrow();
  }
});

test("a local alphanumeric lead and child get fixed agent argv, parent linkage and crew labels", () => {
  const p = plan(fresh);
  const calls: string[][] = [];
  const lead = "t10r";
  const args = parseArgs(["--config", "foo", "--launch", "--lead", lead, "--run", "example"]);
  expect(args["--lead"]).toBe(lead);
  const hc = (a: string[]) => {
    calls.push(a);
    if (a[0] === "run") return { address: a.includes("crew.role=reviewer") ? "t12a" : "t11z" };
    return {
      address: a[1],
      state: "live",
      created_ms: 54,
      parent: lead,
      name: a[1] === "t12a" ? "example-review-1" : "example-build",
      argv:
        a[1] === "t12a"
          ? ["/tools/claude", "--model", "claude-demo"]
          : ["/tools/codex", "--no-daemon", "--model", "gpt-demo"],
      labels: {
        "crew.run": "example",
        "crew.lead": lead,
        "crew.role": a[1] === "t12a" ? "reviewer" : "implementer",
      },
    };
  };
  const request = {
    lead,
    run: "example",
    cwd: "/work folder",
    programs: { codex: "/tools/codex", claude: "/tools/claude" },
    hc,
    recheck: () => p,
  };
  const result = launch(p, request);
  expect(result.error).toBeUndefined();
  expect(result.started).toEqual([
    { name: "example-build", address: "t11z" },
    { name: "example-review-1", address: "t12a" },
  ]);
  const commands = calls.filter((a) => a[0] === "run");
  expect(commands[0]).toEqual([
    "run",
    "--bg",
    "--json",
    "--name",
    "example-build",
    "--cwd",
    "/work folder",
    "--parent",
    "t10r",
    "--label",
    "crew.run=example",
    "--label",
    "crew.role=implementer",
    "--label",
    "crew.lead=t10r",
    "--",
    "/tools/codex",
    "--no-daemon",
    "--model",
    "gpt-demo",
  ]);
  expect(commands[1]?.slice(-4)).toEqual(["--", "/tools/claude", "--model", "claude-demo"]);
  expect(new Set(calls.map((a) => a[0]))).toEqual(new Set(["get", "run"]));

  calls.length = 0;
  let count = 0;
  const partial = launch(p, { ...request, recheck: () => (++count === 1 ? p : plan({})) });
  expect(partial.started).toHaveLength(1);
  expect(partial.error).toContain("changed");
  expect(calls.filter((a) => a[0] === "run")).toHaveLength(1);

  calls.length = 0;
  const changed = launch(p, { ...request, hc: (a: string[]) => ({ ...hc(a), created_ms: calls.length }) });
  expect(changed.error).toContain("Lead changed");
  expect(calls.filter((a) => a[0] === "run")).toHaveLength(0);

  for (const wrong of [{ parent: "t20" }, { argv: [] }, { labels: {} }]) {
    calls.length = 0;
    const mismatch = launch(p, { ...request, hc: (a: string[]) => ({ ...hc(a), ...wrong }) });
    expect(mismatch.error).toContain("Unexpected terminal");
    expect(calls.filter((a) => a[0] === "run")).toHaveLength(1);
  }
});

test("offline demo and real planner cannot accidentally start the core or any provider", () => {
  const home = mkdtempSync(join(tmpdir(), "picker-"));
  const bin = join(home, "bin");
  const marker = join(home, "unexpected");
  const config = join(home, "models.json");
  const project = join(home, "project");
  const state = join(home, ".local", "state", "herdr-usage");
  mkdirSync(project);
  mkdirSync(state, { recursive: true });
  mkdirSync(bin);
  for (const name of ["hc", ...harnesses])
    writeFileSync(join(bin, process.platform === "win32" ? name + ".exe" : name), '#!/bin/sh\necho invoked > "$HOME/unexpected"\n', { mode: 0o700 });
  writeFileSync(config, JSON.stringify({ models }));
  const run = (args: string[]) =>
    spawnSync(process.execPath, ["--no-env-file", join(import.meta.dir, "..", "crewdesk.js"), ...args], {
      cwd: project,
      encoding: "utf8",
      env: { HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, ".local", "state"), SystemRoot: process.env.SystemRoot, PATH: bin },
    });
  const sample = run(["--demo", "--json"]);
  expect(sample.status).toBe(0);
  expect(JSON.parse(sample.stdout).demo).toBe(true);
  const real = run(["--config", config, "--dry-run", "--json"]);
  expect(real.status).toBe(1);
  expect(JSON.parse(real.stdout).seats).toEqual([]);
  const usage = join(state, "usage.json");
  const at = Date.now();
  const resetsAt = new Date(at + 2 * 3600000).toISOString();
  const quota = (usedPct: number) => ({ at, windows: [{ usedPct, lengthMinutes: 300, resetsAt }] });
  writeFileSync(usage, JSON.stringify({ openai: quota(35), anthropic: quota(55), google: quota(100) }));
  const verified = run(["--config", config, "--json"]);
  expect(verified.status).toBe(0);
  expect(families(JSON.parse(verified.stdout))).toEqual(["openai", "anthropic"]);
  writeFileSync(usage, JSON.stringify({ openai: quota(100) }));
  const fallback = run(["--config", config, "--mode", "same", "--allow-unknown", "--json"]);
  expect(fallback.status).toBe(0);
  expect(families(JSON.parse(fallback.stdout))).toEqual(["anthropic", "anthropic"]);
  const demo = { ...quota(15), plan: "Demo" };
  writeFileSync(usage, JSON.stringify({ openai: demo, anthropic: demo, google: demo, xai: demo }));
  const refused = run([
    "--config",
    config,
    "--launch",
    "--lead",
    "t10r",
    "--run",
    "example",
    "--allow-unknown",
    "--json",
  ]);
  expect(refused.status).toBe(1);
  expect(JSON.parse(refused.stdout).seats).toEqual([]);
  writeFileSync(usage, "SENSITIVE_EXAMPLE");
  const bad = run(["--config", config, "--allow-unknown"]);
  expect(bad.status).toBe(2);
  expect(bad.stderr).not.toContain("SENSITIVE_EXAMPLE");
  expect(existsSync(marker)).toBe(false);
  writeFileSync(config, "PRIVATE_TEST");
  expect(run(["--config", config]).stderr).not.toContain("PRIVATE_TEST");
});

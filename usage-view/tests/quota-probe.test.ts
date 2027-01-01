import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerView, recommendation } from "../mods/usage-view/usage.js";
import { BACKGROUND_PROBES, COLLECT_SCRIPT, PROBES, readSources } from "../mods/usage-view/sources.js";

const reset = new Date(Date.now() + 3_600_000).toISOString();
const bucket = (window: string, remaining_fraction: number, prefix = "gemini") =>
  ({ id: prefix + "-" + window, window, remaining_fraction, reset_time: reset });
const agy = (buckets: object[]) => ({
  num_turns: 0, usage: { total_tokens: 0 }, conversation_id: "discard",
  command: { name: "usage", data: { groups: [{ buckets }, { buckets: [bucket("5h", 0, "3p"), bucket("weekly", 0, "3p")] }] } },
});
const grok = { status: "ok", period: "weekly", usedPercent: 77.5, resetsAt: reset, partialFailure: null, plan: "discard" };

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "quota ' test-"));
  const bin = join(home, "bin");
  const dir = join(home, "herdr-usage");
  const calls = join(home, "calls");
  const workspace = join(home, "workspace");
  mkdirSync(bin);
  mkdirSync(workspace);
  writeFileSync(join(workspace, "bunfig.toml"), 'preload = ["./preload.ts"]');
  writeFileSync(join(workspace, "preload.ts"), 'throw new Error("project preload");');
  // Only these binaries exist in the test PATH. A missing fixture cannot invoke a real provider.
  symlinkSync(process.execPath, join(bin, "bun"));
  for (const name of ["wc", "head"]) symlinkSync(Bun.which(name)!, join(bin, name));
  for (const cli of ["agy", "grok"]) {
    writeFileSync(join(bin, cli), `#!/bin/sh
[ "$PWD" = / ] || exit 97
echo "${cli} $*" >> "$HOME/calls"
case "${cli} $*" in
  "agy --help") printf '  --no-server\\n  usage    Show account quota usage\\n' >&2 ;;
  "grok --version") echo "grok $VERSION" ;;
  "grok --help") echo "  usage    Show plan usage" ;;
  "agy --no-server usage --json"|"grok usage --json")
    if [ "$EXIT" = 19 ]; then echo "Not signed in. Run grok login. PRIVATE" >&2; exit 1; fi
    echo "discard" >&2; printf '%s' "$OUTPUT"; exit "$EXIT" ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  }
  const run = (script: string, output: object = {}, version = "2.1.0", code = "0") =>
    spawnSync(Bun.which("sh")!, ["-c", script], {
      cwd: workspace, encoding: "utf8",
      env: { HOME: home, PATH: bin, XDG_STATE_HOME: home, OUTPUT: JSON.stringify(output), VERSION: version, EXIT: code },
    });
  return { bin, dir, calls, run, read: () => readSources(run(COLLECT_SCRIPT).stdout).readings };
}

test.skipIf(process.platform === "win32")("quota reads are passive and only explicit probes call fixed usage commands", () => {
  const { dir, calls, run, read } = fixture();
  expect(BACKGROUND_PROBES).toEqual(["google", "xai"]);
  expect(read().google.reason).toEqual("no-source");
  expect(existsSync(calls)).toBe(false);
  const ok = { status: 0, stdout: "", stderr: "" };
  expect(run(PROBES.google.script, agy([bucket("weekly", 0.4), bucket("5h", 0.75)]))).toMatchObject(ok);
  expect(run(PROBES.xai.script, grok)).toMatchObject(ok);
  expect(read().google.windows).toMatchObject([{ lengthMinutes: 300, usedPct: 25 }, { lengthMinutes: 10080, usedPct: 60 }]);
  expect(read().xai.windows).toMatchObject([{ lengthMinutes: 10080, usedPct: 77.5 }]);
  expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
    "agy --help", "agy --no-server usage --json", "grok --version", "grok --help", "grok usage --json",
  ]);
  for (const name of ["agy.json", "grok.json"]) {
    expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, name), "utf8")).not.toContain("discard");
  }
});

test("a Grok allowance with no period displays its percentage and reset without claiming a week", () => {
  const source = (lengthMinutes: number | null, usedPct: number, resetsAt: string | null) =>
    readSources(["{}", "@claude", "{}", "@agy", "{}", "@grok", JSON.stringify({
      xai: { at: Date.now(), windows: [{ lengthMinutes, usedPct, resetsAt }] },
    })].join("\n")).readings.xai;
  const actual = source(null, 42.5, reset);
  expect(actual.windows).toMatchObject([{ lengthMinutes: null, usedPct: 42.5, resetsAtMs: Date.parse(reset) }]);
  const nowMs = Date.now();
  const v = providerView(actual, { nowMs });
  expect(v.stale).toBe(false);
  expect(v.windows[0].elapsedPct).toBeNull();
  expect(recommendation([v], nowMs).first).toBeNull();
  expect(providerView(source(null, 99, reset), { nowMs }).exhausted).toBe(true);
  expect(source(83, 10, reset).reason).toBe("unparseable");
  expect(source(null, 10, null).reason).toBe("unparseable");
  expect(source(null, 125, reset).reason).toBe("unparseable");
});

test.skipIf(process.platform === "win32")("Grok 2 can report complete plan usage with an explicitly null period", () => {
  const { dir, run, read } = fixture();
  const result = run(PROBES.xai.script, { ...grok, period: null, payAsYouGo: { ignored: true } }, "2.0.31");
  expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
  const saved = JSON.parse(readFileSync(join(dir, "grok.json"), "utf8"));
  expect(saved).toEqual({ xai: { at: expect.any(Number), windows: [
    { lengthMinutes: null, usedPct: 77.5, resetsAt: reset },
  ] } });
  expect(read().xai.windows[0].lengthMinutes).toBeNull();
  expect(run(PROBES.xai.script, { ...grok, period: null, partialFailure: true }).status).toBe(6);
  expect(run(PROBES.xai.script, { ...grok, period: null, resetsAt: null }).status).toBe(6);
  expect(run(PROBES.xai.script, { ...grok, period: undefined }).status).toBe(6);
  expect(JSON.parse(readFileSync(join(dir, "grok.json"), "utf8"))).toEqual(saved);
});

test.skipIf(process.platform === "win32")("old Grok, incomplete or malformed data and provider errors cannot refresh a snapshot", () => {
  const { dir, calls, run } = fixture();
  expect(run(PROBES.xai.script, grok, "1.0.116")).toMatchObject({ status: 8, stdout: "", stderr: "" });
  expect(readFileSync(calls, "utf8").trim()).toBe("grok --version");
  expect(existsSync(dir)).toBe(false);
  expect(run(PROBES.xai.script, grok).status).toBe(0);
  const saved = () => readFileSync(join(dir, "grok.json"), "utf8");
  const first = saved();
  expect(run(PROBES.xai.script, grok, "2.0.31", "19")).toMatchObject({ status: 9, stdout: "", stderr: "" });
  expect(run(PROBES.xai.script, grok, "2.0.0", "1")).toMatchObject({ status: 5, stdout: "", stderr: "" });
  for (const invalid of [
    { usedPercent: null }, { usedPercent: 101 }, { partialFailure: "unavailable" }, { period: "unknown" },
    { status: "error" }, { resetsAt: "2020-01-01T00:00:00Z" }, { resetsAt: "not a date" },
  ]) expect(run(PROBES.xai.script, { ...grok, ...invalid }).status).toBe(6);
  expect(saved()).toBe(first);
});

test.skipIf(process.platform === "win32")("Agy requires both Gemini windows and never infers a missing percentage from a reset", () => {
  const { dir, run, read } = fixture();
  const five = bucket("5h", 0.6);
  const week = bucket("weekly", 1);
  for (const invalid of [
    agy([]), agy([five]), agy([five, five]), agy([five, { ...week, remaining_fraction: null }]),
    agy([{ ...five, reset_time: null }, week]), { ...agy([five, week]), num_turns: 1 },
  ]) expect(run(PROBES.google.script, invalid).status).toBe(6);
  expect(existsSync(dir)).toBe(false);
  expect(run(PROBES.google.script, agy([five, { ...week, reset_time: undefined }])).status).toBe(0);
  expect(read().google.windows[1]).toMatchObject({ usedPct: 0, resetsAtMs: null });
});

test.skipIf(process.platform === "win32")("a writable CLI or a command without a usage verb is never used to check quota", () => {
  const { bin, calls, run } = fixture();
  const path = join(bin, "grok");
  chmodSync(path, 0o777);
  expect(run(PROBES.xai.script, grok).status).toBe(4);
  expect(existsSync(calls)).toBe(false);
  writeFileSync(path, '#!/bin/sh\necho "$*" >> "$HOME/calls"\necho "grok 2.0.0"\n');
  chmodSync(path, 0o700);
  expect(run(PROBES.xai.script, grok).status).toBe(8);
  expect(readFileSync(calls, "utf8")).toBe("--version\n--help\n");
});

test.skipIf(process.platform === "win32")("a linked destination is never read or replaced by a probe", () => {
  const { dir, run } = fixture();
  mkdirSync(dir);
  const target = join(dir, "usage.json");
  writeFileSync(target, "preserve");
  symlinkSync(target, join(dir, "grok.json"));
  expect(run(PROBES.xai.script, grok)).toMatchObject({ status: 7, stdout: "", stderr: "" });
  expect(readFileSync(target, "utf8")).toBe("preserve");
  expect(run(COLLECT_SCRIPT).status).toBe(2);
});

test("a live cap wins across writers until reset, then the newest real snapshot wins", () => {
  const at = Date.now();
  const snapshot = (usedPct: number, when: number, resetsAt: string = reset) =>
    ({ at: when, windows: [{ lengthMinutes: 10080, usedPct, resetsAt }] });
  const read = (base: object, helper: object, now = at) => {
    const text = [JSON.stringify({ anthropic: base, xai: base }), "@claude", JSON.stringify({ anthropic: helper }),
      "@agy", "{}", "@grok", JSON.stringify({ xai: helper })].join("\n");
    return readSources(text, now).readings;
  };
  const fresh = snapshot(15, at, new Date(at + 86400000).toISOString());
  const old = snapshot(25, at - 1000);
  const cap = snapshot(96, at - 1000);
  for (const id of ["anthropic", "xai"]) {
    expect(read(fresh, old)[id].windows[0].usedPct).toBe(15);
    expect(read(cap, fresh)[id].windows[0].usedPct).toBe(96);
    expect(read(fresh, cap)[id].windows[0].usedPct).toBe(96);
    expect(read(fresh, cap, Date.parse(reset))[id].windows[0].usedPct).toBe(15);
    expect(read({ ...fresh, plan: "Demo" }, old)[id].windows[0].usedPct).toBe(25);
    expect(read(cap, { ...fresh, plan: "Demo" })[id].windows[0].usedPct).toBe(96);
  }
  expect(read(fresh, {}).xai.failed).toBe("unparseable");
  expect(read(fresh, snapshot(7, at + 600_000)).xai.readAtMs).toBe(at);
  expect(read({}, { ...fresh, plan: "Demo" }).xai.reason).toBe("unparseable");
});

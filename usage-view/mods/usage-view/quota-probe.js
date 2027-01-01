// Herdr can run a probe on another machine without the mod installed there. Send a fixed
// program over the same shell channel as the reader. Only its exit status comes back.
// Bun and the CLIs start outside the workspace, so local project settings cannot affect them.
import { isDemo as demo, CLOCK_SKEW_MS, DEFAULT_POLICY, WEEK, isObject, isPct, json, meter, providerSlack, reading, timeOf, withWindows } from "./usage.js";

export const BACKGROUND_PROBES = ["google", "xai"];
export const GEMINI_HINT = "Agy can check Gemini quota without a conversation.";
export const PROBE_TIP = {
  google: "Check Gemini quota with Agy. No prompt or open conversation needed.",
  xai: "Check plan usage with Grok 2 or later. No prompt or open conversation needed.",
};

export const PROGRAM = String.raw`
import { closeSync, constants, statSync, realpathSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, delimiter } from "node:path";
import { env } from "node:process";
import { homedir } from "node:os";

const [, id, supplied] = Bun.argv;
const windows = process.platform === "win32";
const state = env.XDG_STATE_HOME || (windows && env.LOCALAPPDATA) || join(homedir(), ".local", "state");
const dir = supplied || join(state, "herdr-usage");
const paths = (env.PATH || "").split(delimiter).filter(p => isAbsolute(p) && !/node_modules/i.test(p)).join(delimiter);
const google = id === "google";
const cli = google ? "agy" : "grok";
const bin = Bun.which(windows ? cli + ".exe" : cli, { PATH: paths });
if (!bin) process.exit(4);
try {
  for (const path of [bin, realpathSync(bin)]) {
    for (const st of [statSync(path), statSync(dirname(path))]) {
      if (!windows && ((st.mode & 0o022) || (st.uid !== 0 && st.uid !== process.getuid()))) process.exit(4);
    }
  }
} catch { process.exit(4); }
if (!isAbsolute(dir)) process.exit(7);

function run(args, check) {
  const result = Bun.spawnSync([bin, ...args], {
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
    timeout: check ? 3000 : google ? 10000 : 20000, maxBuffer: 262144,
  });
  if (!result.success) {
    // Never echo provider diagnostics. Only a specific sign-in refusal warrants
    // asking the user to log in. A cold background service can also time out.
    if (result.signalCode || result.error?.code === "ETIMEDOUT") process.exit(10);
    if (!google && !check && /\bnot signed in\b/i.test(result.stderr.toString())) process.exit(9);
    process.exit(5);
  }
  return result.stdout.toString() + (check ? result.stderr.toString() : "");
}

// Some older CLIs treat an unknown subcommand as a prompt. Only proceed if supported.
// Grok 1 advertises plan usage but cannot return it outside the interactive UI.
function getQuota() {
  if (google) {
    const help = run(["--help"], true);
    if (!/^\s*usage\s+Show account quota usage\b/m.test(help) || !help.includes("--no-server")) process.exit(8);
  } else {
    const version = /^(?:grok\s+)?v?(\d+)\.\d+\.\d+\b/i.exec(run(["--version"], true).trim());
    if (!version || Number(version[1]) < 2 || !/^\s*usage\s+/m.test(run(["--help"], true))) process.exit(8);
  }
  const at = Date.now();
  const out = run(google ? ["--no-server", "usage", "--json"] : ["usage", "--json"], false);
  const data = JSON.parse(out);
  const windows = [];
  function add(lengthMinutes, usedPct, reset) {
    if (!Number.isFinite(usedPct) || usedPct < 0 || usedPct > 100) process.exit(6);
    let resetsAt = null;
    if (reset != null || usedPct !== 0 || !google) {
      if (typeof reset !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(reset)) process.exit(6);
      const ms = Date.parse(reset);
      if (!(ms > at && ms <= at + 35 * 86400000)) process.exit(6);
      resetsAt = new Date(ms).toISOString();
    }
    windows.push({ lengthMinutes, usedPct, resetsAt });
  }
  if (google) {
    if (data.num_turns !== 0 || data.usage?.total_tokens !== 0 || data.command?.name !== "usage") process.exit(6);
    // Agy also meters third-party models. Never attribute those limits to Gemini.
    const buckets = data.command.data.groups.flatMap(g => g.buckets).filter(b => b.id.startsWith("gemini-"));
    if (buckets.length !== 2) process.exit(6);
    for (const [period, minutes] of [["5h", 300], ["weekly", 10080]]) {
      const bucket = buckets.find(b => b.id === "gemini-" + period && b.window === period);
      const left = bucket?.remaining_fraction;
      if (!Number.isFinite(left) || left < 0 || left > 1) process.exit(6);
      add(minutes, 100 - left * 100, bucket.reset_time);
    }
  } else {
    if (data.status !== "ok" || data.partialFailure != null) process.exit(6);
    // Grok 2.0.31 also supplies a measured allowance with a reset but no
    // duration. A reset alone does not tell us when the period started.
    if (data.period !== "weekly" && data.period !== null) process.exit(6);
    add(data.period === "weekly" ? 10080 : null, data.usedPercent, data.resetsAt);
  }
  return { at, windows };
}

function previous(file) {
  let fd;
  try {
    if (lstatSync(file).isSymbolicLink()) process.exit(7);
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 65536) process.exit(7);
    const saved = JSON.parse(readFileSync(fd, "utf8"));
    if (Object.keys(saved).length !== 1 || !Array.isArray(saved[id]?.windows) || !Number.isSafeInteger(saved[id].at)) process.exit(7);
    return saved[id].at;
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function save(result) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || (!windows && (st.uid !== process.getuid() || (st.mode & 0o022)))) process.exit(7);
  const file = join(dir, cli + ".json");
  if (previous(file) >= result.at) return;
  const tmp = join(dir, ".quota-" + crypto.randomUUID());
  writeFileSync(tmp, JSON.stringify({ [id]: result }), { mode: 0o600, flag: "wx" });
  try {
    renameSync(tmp, file);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

let result;
try {
  result = getQuota();
} catch {
  process.exit(6);
}
try {
  save(result);
} catch {
  process.exit(7);
}
`;

// Remove relative and project-local entries before resolving either Bun or a CLI.
export const TOOL_PATH = `here=$PWD
cd / || exit 1
set -f
old_ifs=$IFS
IFS=:
safe=
for entry in $PATH; do
  case "$entry" in
    "$here"|"$here"/node_modules/*|*/node_modules/.bin|*/node_modules/.bin/) continue ;;
    /*) safe=\${safe:+$safe:}$entry ;;
  esac
done
IFS=$old_ifs
set +f
[ -n "$safe" ] || exit 127
PATH=$safe
export PATH`;

const probe = (id) => ({
  afresh: true,
  timeout: id === "xai" ? 28_000 : 18_000,
  script: `${TOOL_PATH}
bun --no-env-file -e '${PROGRAM.replace(/'/g, "'\\''")}' ${id} "\${XDG_STATE_HOME:-$HOME/.local/state}/herdr-usage" >/dev/null 2>&1`,
});
export const QUOTA_PROBES = { google: probe("google"), xai: probe("xai") };

/** Only the named, unscoped account windows can come from these two files. */
export function quotaReading(provider, text, base) {
  const source = provider === "google" ? "agy.json" : "grok.json";
  const bad = () => reading(provider, source, { reason: "unparseable" });
  if (text == null) return base;
  const data = json(text).value;
  if (!isObject(data)) return bad();
  if (!Object.keys(data).length) return base;
  const quota = data[provider];
  if (Object.keys(data).length !== 1 || !isObject(quota) || Object.keys(quota).length !== 2 || !Number.isSafeInteger(quota.at) || quota.at <= 0 || quota.at > 8.64e15) return bad();
  if (!Array.isArray(quota.windows)) return bad();
  const lengths = provider === "google" ? [300, WEEK] : [quota.windows[0]?.lengthMinutes === null ? null : WEEK];
  if (quota.windows.length !== lengths.length) return bad();
  const windows = [];
  for (const length of lengths) {
    const w = quota.windows.find((v) => isObject(v) && v.lengthMinutes === length);
    if (!w || Object.keys(w).length !== 3 || !isPct(w.usedPct)) return bad();
    let reset = null;
    if (w.resetsAt !== null || provider !== "google" || w.usedPct !== 0) {
      if (typeof w.resetsAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(w.resetsAt)) return bad();
      reset = timeOf(w.resetsAt);
      if (!Number.isFinite(reset) || reset <= quota.at) return bad();
    }
    // An unused Agy window may have no clock. The other live window still counts.
    windows.push(meter(String(length), length, w.usedPct, reset, { unstarted: reset === null }));
  }
  return withWindows(reading(provider, source, { readAtMs: quota.at }), windows);
}

// A real cap remains evidence until its reset. Never let a different writer's more
// optimistic figures (or a newer sample) open a capped provider to the crew.
export function preferQuota(base, other, nowMs, policy = DEFAULT_POLICY) {
  if (!other || other === base) return base;
  const broken = (r) => ["unparseable", "reset-out-of-bounds"].includes(r.reason);
  // Keep an existing warning visible but never rank an incomplete set of sources.
  if (broken(other)) return base.reason ? other : { ...base, failed: other.reason };
  if (broken(base)) return other.reason ? base : { ...other, failed: base.reason };
  if (other.reason) return base.reason === "no-source" ? other : base;
  if (base.reason) return other;
  if (demo(base) !== demo(other)) return demo(base) ? other : base;
  const future = (r) => r.readAtMs > nowMs + CLOCK_SKEW_MS;
  const capped = (r) => providerSlack(r.windows, { nowMs, exhaustedAt: policy.exhaustedAt }).exhausted;
  const takeBase = future(base) !== future(other) ? !future(base)
    : capped(base) !== capped(other) ? capped(base) : base.readAtMs > other.readAtMs;
  const chosen = takeBase ? base : other;
  const alternate = takeBase ? other : base;
  // A newer writer can lack another writer's model limits or stricter reserve.
  return { ...chosen, otherLimits: alternate.windows.filter((w) => !w.dropped)
    .map(({ usedPct, resetsAtMs, scoped }) => ({ usedPct, resetsAtMs, scoped })) };
}

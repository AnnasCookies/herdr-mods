import { WIN_FILES } from "./windows.js";
import { DEFAULT_POLICY, EMPTY_LOCAL, PROVIDERS, clean, isObject, isPct, json, meter, reading, timeOf, withWindows } from "./usage.js";

import { preferQuota, quotaReading } from "./quota-probe.js";
export { BACKGROUND_PROBES, GEMINI_HINT, QUOTA_PROBES as PROBES, PROBE_TIP } from "./quota-probe.js";

export const AUTO_REMOTE = false;
export const DEFAULT_MACHINE = null;
export const AUTO_DEFAULT = false;
export const ROSTER_MODELS = null;
export const SETUP_HINT = "Check Agy or Grok 2 with Refresh, or add a quota snapshot in herdr-usage/usage.json. See the Usage recipe.";
export const REFRESH_TIP = "Check Agy and Grok 2 with their CLIs, and reread quota files. No prompts or model turns.";

// Reading local snapshots never runs a provider command.
// Refuse an oversized file, and cap output independently in case a writer is still appending.
export const COLLECT_SCRIPT = `set -eu
dir="\${XDG_STATE_HOME:-$HOME/.local/state}/herdr-usage"
case "$dir" in /*) ;; *) exit 3 ;; esac
read_snapshot() {
  file="$dir/$1"
  if [ -L "$dir" ] || [ -L "$file" ]; then exit 2; fi
  if [ ! -e "$file" ]; then echo '{}'; return 0; fi
  [ -f "$file" ] && [ -r "$file" ] || exit 3
  [ "$(wc -c < "$file")" -le 65536 ] || exit 4
  head -c 65536 < "$file"
}
read_snapshot usage.json
echo
echo '@claude'
read_snapshot claude.json
echo
echo '@agy'
read_snapshot agy.json
echo
echo '@grok'
read_snapshot grok.json`;

function parseProvider(provider, data) {
  const unavailable = (reason) => reading(provider, "usage.json", { reason });
  if (data === undefined) return unavailable("no-source");
  if (!isObject(data) || !Number.isSafeInteger(data.at) || data.at <= 0 || data.at > 8.64e15
    || !Array.isArray(data.windows) || data.windows.length > 16) return unavailable("unparseable");
  const windows = [];
  for (const w of data.windows) {
    if (!isObject(w) || !isPct(w.usedPct) ||
      !(w.lengthMinutes === null || (Number.isInteger(w.lengthMinutes) && w.lengthMinutes >= 1 && w.lengthMinutes <= 35 * 1440))) {
      return unavailable("unparseable");
    }
    const resetsAtMs = w.resetsAt === null ? null : typeof w.resetsAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(w.resetsAt)
      ? timeOf(w.resetsAt) : NaN;
    if (resetsAtMs !== null && !Number.isFinite(resetsAtMs)) return unavailable("unparseable");
    const scopeLabel = clean(w.model, 18);
    if (w.model !== undefined && !scopeLabel) return unavailable("unparseable");
    windows.push(meter(String(windows.length), w.lengthMinutes, w.usedPct, resetsAtMs, { scoped: Boolean(scopeLabel), scopeLabel }));
  }
  return withWindows(reading(provider, "usage.json", { readAtMs: data.at, plan: clean(data.plan) }), windows);
}

export function readSources(stdout, nowMs = Date.now()) {
  stdout = stdout.replace(/\r\n/g, "\n");
  const [beforeGrok, grok, ...moreGrok] = stdout.split("\n@grok\n");
  const [beforeAgy, agy, ...moreAgy] = beforeGrok.split("\n@agy\n");
  const [snapshot, statusLine, ...extra] = beforeAgy.split("\n@claude\n");
  if (moreGrok.length || moreAgy.length || (agy === undefined) !== (grok === undefined)) {
    throw new Error("Incomplete quota snapshots");
  }
  const data = json(snapshot).value;
  // JSON.parse errors may quote the input. Only send a fixed message to the UI and log.
  if (!isObject(data) || !Object.keys(data).every((id) => PROVIDERS.includes(id))) {
    throw new Error("Check the provider names and JSON in usage.json");
  }
  const helper = statusLine === undefined ? {} : json(statusLine).value;
  if (extra.length || !isObject(helper) || !Object.keys(helper).every((id) => id === "anthropic")) {
    throw new Error("Check the quota snapshot in claude.json");
  }
  const readings = Object.fromEntries(PROVIDERS.map((id) => [id, parseProvider(id, data[id])]));
  if (helper.anthropic !== undefined) {
    readings.anthropic = preferQuota(readings.anthropic, parseProvider("anthropic", helper.anthropic), nowMs);
  }
  readings.google = preferQuota(readings.google, quotaReading("google", agy, readings.google), nowMs);
  readings.xai = preferQuota(readings.xai, quotaReading("xai", grok, readings.xai), nowMs);
  return { readings, policy: DEFAULT_POLICY, local: EMPTY_LOCAL };
}

export const WIN_ROSTER = null;
export const WIN_HELPER = null;
export const WIN_COLLECT = WIN_FILES + String.raw`
for (const name of ["usage", "claude", "agy", "grok"]) {
  if (name !== "usage") console.log("@" + name);
  console.log(bounded(join(quota, name + ".json")) ?? "{}");
}
`;

// Read only the two small quota snapshots. Their writers own any provider sign-in.
// This module never runs that writer or sends the file to a provider.
import { DEFAULT_POLICY, EMPTY_LOCAL, PROVIDERS, clean, isObject, isPct, json, meter, reading, timeOf, withWindows } from "./usage.js";

export const AUTO_REMOTE = false;
export const PROBES = {};
export const PROBE_TIP = {};
export const GEMINI_HINT = null;
export const SETUP_HINT = "Add a quota snapshot in herdr-usage/usage.json under your state folder. See the Usage recipe for an example.";
export const REFRESH_TIP = "Read the quota files again on the selected machines.";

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
read_snapshot claude.json`;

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

export function readSources(stdout) {
  const [snapshot, statusLine, ...extra] = stdout.split("\n@claude\n");
  const data = json(snapshot).value;
  // JSON.parse errors may quote the input. Only send a fixed message to the UI and log.
  if (!isObject(data) || !Object.keys(data).every((id) => PROVIDERS.includes(id))) {
    throw new Error("Check the provider names and JSON in usage.json");
  }
  const helper = statusLine === undefined ? {} : json(statusLine).value;
  if (extra.length || !isObject(helper) || !Object.keys(helper).every((id) => id === "anthropic")) {
    throw new Error("Check the quota snapshot in claude.json");
  }
  // Prefer live status line data over sample figures while both are installed.
  if (helper.anthropic !== undefined) data.anthropic = helper.anthropic;
  const readings = Object.fromEntries(PROVIDERS.map((id) => [id, parseProvider(id, data[id])]));
  return { readings, policy: DEFAULT_POLICY, local: EMPTY_LOCAL };
}

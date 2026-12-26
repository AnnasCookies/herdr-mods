// Pure planning logic. The picker and the panel use the same clocks, caps and headroom maths.
import { PROVIDERS, isDemo, isPct, primaryWindow, providerView, recommendation } from "./usage.js";

import { TOOL_PATH } from "./quota-probe.js";

const services = {
  anthropic: { harness: "claude", model: /^(?:claude-|opus|sonnet|haiku)/ },
  openai: { harness: "codex", model: /^(?:gpt-|codex-|o[0-9])/ },
  google: { harness: "agy", model: /^gemini-/ },
  xai: { harness: "grok", model: /^grok-/ },
};

export const presets = {
  solo: ["implementer"],
  review: ["implementer", "reviewer"],
  panel: ["implementer", "reviewer", "reviewer"],
};
export const modes = ["strict", "fallback", "same"];
export const harnesses = PROVIDERS.map((id) => services[id].harness);

export class PickerError extends Error {}
function requireRule(valid, message) {
  if (!valid) throw new PickerError(message);
}

const keys = (value, allowed) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => allowed.includes(key));

export function parseConfig(raw) {
  requireRule(
    keys(raw, ["models", "preset", "mode", "reservePct"]),
    "Unrecognised configuration. See models.example.json.",
  );
  const { models, preset = "review", mode = "strict", reservePct = 5 } = raw;
  requireRule(typeof preset === "string" && Object.hasOwn(presets, preset), "Choose solo, review or panel.");
  requireRule(modes.includes(mode), "Choose strict, fallback or same.");
  requireRule(
    Number.isInteger(reservePct) && reservePct >= 5 && reservePct <= 99,
    "reservePct must be an integer from 5 to 99.",
  );
  requireRule(Array.isArray(models) && models.length >= 1 && models.length <= 32, "Configure 1 to 32 models.");
  const options = models.map((entry, i) => {
    const problem = "Check model " + (i + 1) + ". Use an exact model ID for the named harness and valid roles.";
    requireRule(keys(entry, ["harness", "model", "roles"]), problem);
    const { harness, model, roles = ["implementer", "reviewer"] } = entry;
    const provider = PROVIDERS.find((id) => services[id].harness === harness);
    requireRule(
      provider &&
        typeof model === "string" &&
        /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(model) &&
        services[provider].model.test(model) &&
        !model.includes("REPLACE") &&
        !model.endsWith("-"),
      problem,
    );
    requireRule(
      Array.isArray(roles) &&
        roles.length > 0 &&
        roles.length <= 2 &&
        roles.every((role) => ["implementer", "reviewer"].includes(role)),
      problem,
    );
    return { harness, model, roles, provider };
  });
  return { options, preset, mode, reservePct };
}

export function modelArgs({ harness, model }) {
  return [harness, ...(harness === "codex" ? ["--no-daemon"] : []), "--model", model];
}

// These outcomes convey missing information, never evidence of headroom.
const missingQuota = new Set(["no-source", "no-windows", "no-percentage", "meter-3p", "meter-missing"]);

// A stale cap still rules a provider out until its reset. Check hard exclusions
// before considering the user's opt-in, even if a later refresh failed.
function assess(view, reservePct, allowUnknown, nowMs, limits) {
  if (isDemo(view)) {
    return { reason: "sample reading", blocked: true };
  }
  const windows = [...view.windows, ...limits.map((w) => ({ ...w, rolled: w.resetsAtMs !== null && w.resetsAtMs <= nowMs }))];
  if (windows.some((w) => !isPct(w.usedPct) || (w.resetsAtMs !== null && !Number.isFinite(w.resetsAtMs)))) {
    return { reason: "invalid quota window", blocked: true };
  }
  const capped = windows.filter((w) => !w.rolled && (w.capped || w.usedPct >= 100 - reservePct));
  if (view.exhausted || capped.length) {
    // The panel's model labels may be shortened. Without a reliable exact match, stay
    // conservative and hold this family even if only a model-specific window is full.
    return { reason: capped.some((w) => w.scoped) ? "model limit" : "limit or reserve reached", blocked: true };
  }
  if (view.disabled) return { reason: "disabled in settings", blocked: true };
  if (view.sourceFailed) return { reason: "checking quota", blocked: true };
  if (view.otherAccount) return { reason: "conflicting accounts", blocked: true };
  if (view.ahead) return { reason: "reading dated in the future", blocked: true };
  if (view.reason === "probe-off") return { reason: "quota check switched off", blocked: true };
  if ([view.failed, view.reason].some((reason) => reason && !missingQuota.has(reason))) {
    return { reason: "invalid quota reading", blocked: true };
  }
  if (view.refreshFailed || view.failed) {
    return { reason: "refresh failed", blocked: !allowUnknown, unknown: true };
  }
  const w = primaryWindow(view);
  if (!view.stale && !view.reason && view.status === "ok" && Number.isFinite(view.slack)
      && Number.isFinite(view.readAtMs) && view.readAtMs > 0 && w && !w.rolled
      && w.lengthMinutes > 0 && w.resetsAtMs > nowMs) {
    return { reason: "fresh", unknown: false };
  }
  return { reason: view.stale ? "stale" : "unknown", blocked: !allowUnknown, unknown: true };
}

/**
 * Prioritise known capacity, then diversity and separation from the implementer, then Usage order.
 * Enumerating at most 4³ assignments avoids taking the only eligible reviewer as builder.
 */
export function planCrew(config, snapshot, installed, { nowMs = Date.now(), allowUnknown = false } = {}) {
  const { options, preset, mode, reservePct } = parseConfig(config);
  const { readings, policy, local, unavailable = [], refreshFailed = [] } = snapshot;
  const views = PROVIDERS.map((id) => ({
    ...providerView(readings[id], { nowMs, policy, local }),
    sourceFailed: unavailable.includes(id),
    refreshFailed: refreshFailed.includes(id),
  }));
  requireRule(!local.problem && (!policy.problem || policy.problem === "no-source") && !local.off, "Usage settings are unavailable or switched off.");
  const quota = new Map(
    views.map((view) => [view.provider, assess(view, reservePct, allowUnknown, nowMs, readings[view.provider].otherLimits ?? [])]),
  );
  // Near ties are grouped from the best score. A missing or ineligible harness
  // must not move a group boundary and change the winning implementer.
  const available = views.filter((v) => {
    const q = quota.get(v.provider);
    return !q.blocked && !q.unknown && options.some((c) => c.provider === v.provider && installed.includes(c.harness));
  });
  const order = recommendation(available, nowMs, { local, policy }).ranked.map((v) => v.provider);
  const candidates = options.map((entry, index) => {
    const { harness, provider } = entry;
    const q = quota.get(provider);
    const unavailable = !installed.includes(harness);
    return {
      ...entry,
      index,
      rank: q.unknown ? PROVIDERS.length + index : order.indexOf(provider),
      reason: unavailable ? "harness missing" : q.reason,
      blocked: unavailable || q.blocked || (!q.unknown && !order.includes(provider)),
      unknown: Boolean(q.unknown),
    };
  });
  const eligible = candidates.filter((c) => !c.blocked).sort((a, b) => a.rank - b.rank || a.index - b.index);
  const groups = presets[preset].map((role) => {
    const family = new Map();
    for (const c of eligible) if (c.roles.includes(role) && !family.has(c.provider)) family.set(c.provider, c);
    return [...family.values()];
  });
  let best = null;
  function visit(seats, used, unknown) {
    if (seats.length === groups.length) {
      const separate = seats.filter((s) => s.provider !== seats[0].provider).length;
      if (
        !best ||
        unknown < best.unknown ||
        (unknown === best.unknown &&
          (used.size > best.families || (used.size === best.families && separate > best.separate)))
      ) {
        best = { seats, unknown, families: used.size, separate };
      }
      return;
    }
    for (const c of groups[seats.length]) {
      if (mode === "strict" && used.has(c.provider)) continue;
      if (mode === "same" && used.size && !used.has(c.provider)) continue;
      visit([...seats, c], new Set([...used, c.provider]), unknown + Number(c.unknown));
    }
  }
  visit([], new Set(), 0);

  // With sharing allowed, each role only needs one eligible candidate. Offer
  // that change explicitly without silently relaxing the user's chosen policy.
  const empty = groups.findIndex((group) => !group.length);
  const canFallback = !best && empty === -1 && mode !== "fallback";
  let problem = null;
  if (!best) {
    const count = new Set(groups.flat().map((c) => c.provider)).size;
    if (!count) problem = "No providers are eligible for this crew.";
    else if (empty >= 0) problem = "No eligible model for the " + presets[preset][empty] + " role.";
    else if (mode === "same") problem = "No single provider covers every role.";
    else if (count < groups.length) problem = "Distinct needs " + groups.length + " providers. " + count + (count === 1 ? " is" : " are") + " available.";
    else problem = "The eligible models cannot cover these roles on separate providers.";
  }
  const seats = (best?.seats ?? []).map(({ harness, model, provider, unknown, reason }, i) => ({
    role: presets[preset][i],
    harness,
    model,
    provider,
    unknown,
    reason,
  }));
  return {
    preset,
    mode,
    reservePct,
    allowUnknown,
    seats,
    problem,
    canFallback,
    explanation:
      "Keep at least " +
      reservePct +
      "% of each live allowance in reserve. " +
      (mode === "same"
        ? "Use one provider for all roles."
        : mode === "fallback"
          ? "Prefer verified capacity, then provider diversity."
          : "Require a different provider per seat.") +
      " " +
      (allowUnknown ? "Unknown usage is allowed last." : "Missing or stale usage is excluded."),
    diversity: !best
      ? "unfilled"
      : seats.length === 1
        ? "solo"
        : best.families === seats.length
          ? "distinct providers"
          : "shared provider",
    excluded: candidates
      .filter((c) => c.blocked)
      .map(({ harness, provider, model, reason }) => ({ harness, provider, model, reason })),
  };
}

// A deliberate click reads one local file. Never execute configured model IDs, load a
// project's environment file or send paths and diagnostics to the UI.
export const READ_MODELS = `${TOOL_PATH}
bun --no-env-file -e '
import { constants, openSync, lstatSync, fstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
try {
  const base = Bun.argv[1];
  if (!isAbsolute(base)) process.exit(2);
  const dir = lstatSync(join(base, "crewdesk"));
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o022)) process.exit(2);
  const fd = openSync(join(base, "crewdesk", "models.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const st = fstatSync(fd);
  if (!st.isFile() || st.size > 65536 || st.uid !== process.getuid() || (st.mode & 0o022)) process.exit(2);
  const config = JSON.parse(readFileSync(fd, "utf8"));
  const installed = ["claude", "codex", "agy", "grok"].filter(name => Bun.which(name));
  console.log(JSON.stringify({ config, installed }));
} catch (error) {
  process.exit(error.code === "ENOENT" ? 3 : 2);
}
' "\${XDG_CONFIG_HOME:-$HOME/.config}" 2>/dev/null`;

export const modelExample = {
  preset: "review",
  mode: "strict",
  reservePct: 5,
  models: ["codex", "claude", "agy", "grok"].map((harness, i) => ({
    harness, model: ["gpt", "claude", "gemini", "grok"][i] + "-REPLACE",
  })),
};

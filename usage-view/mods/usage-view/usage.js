// The logic behind the Usage panel, with no `herdr` or `gpui-kit` imports so `bun test` can run it.
// The installed data source owns file paths, provider-specific formats and refresh commands.

export const WEEK = 7 * 24 * 60;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MAX_RESET_MS = 35 * DAY_MS;
/** Two readings this close are the same reading; the one on this computer wins. */
const SAME_READING_MS = 60_000;
/** A reading dated further ahead than this comes from a wrong clock and could never go stale. */
export const CLOCK_SKEW_MS = 5 * MINUTE_MS;

/** Display order, and what each provider is called. */
export const PROVIDERS = ["google", "anthropic", "openai", "xai"];
export const NAMES = { google: "Gemini", anthropic: "Claude", openai: "OpenAI", xai: "Grok" };
/** The program to run. An Agy reading is for its Gemini models only. */
export const HARNESS = { google: "Agy", anthropic: "Claude Code", openai: "Codex", xai: "Grok" };
/** The recipe's example file must never steer a real run or crowd out a live reading. */
export const isDemo = (v) => /\b(?:demo|sample|example|synthetic|fixture)\b/i.test(v.plan ?? "");
/** The last tie-break when two providers have the same headroom and the same reset. */
const TIE_ORDER = ["anthropic", "openai", "google", "xai"];
const TIE_SLACK = 0.02;
const PACE_BAND = 0.1;

// ── Parsing ─────────────────────────────────────────────────────────────────────────────────────

export const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export const isPct = (v) => typeof v === "number" && v >= 0 && v <= 100;
const round1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
/** Text from a cache file, safe to draw: one line, no control characters, bounded. */
export const clean = (v, max = 40) => {
  if (typeof v !== "string") return null;
  const text = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, max);
  return text || null;
};
/** An ISO time in ms, NaN when unreadable. Fractions beyond ms are cut: not every engine reads them. */
export const timeOf = (text) => Date.parse(text.replace(/(\.\d{3})\d+/, "$1"));

export function json(text) {
  if (text === null || text === undefined) return { reason: "no-source" };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { reason: "unparseable" };
  }
}

export function windowLabel(lengthMinutes) {
  if (lengthMinutes === null) return "allowance";
  if (lengthMinutes < 60) return `${Math.round(lengthMinutes)}m`;
  if (lengthMinutes < 2 * 24 * 60) return `${Math.round(lengthMinutes / 60)}h`;
  return `${Math.round(lengthMinutes / 1440)}d`;
}

/**
 * One meter. `meterPct` is the figure the selector reads and is what the headroom maths uses;
 * `usedPct` is the most precise figure there is, for show. A scoped window (one model, one tier) is
 * shown but never counts towards the provider's headroom.
 */
export const meter = (id, lengthMinutes, meterPct, resetsAtMs, extra = {}) => {
  const scopeLabel = extra.scopeLabel ?? null;
  return {
    id,
    label: scopeLabel ? `${windowLabel(lengthMinutes)} · ${scopeLabel}` : windowLabel(lengthMinutes),
    lengthMinutes,
    meterPct,
    usedPct: round1(isPct(extra.precise) ? extra.precise : meterPct),
    resetsAtMs,
    scoped: Boolean(extra.scoped),
    ...(extra.unstarted ? { unstarted: true } : {}),
    scopeLabel,
  };
};

export const reading = (provider, source, fields = {}) => ({ provider, source, plan: null, readAtMs: null, windows: [], reason: null, ...fields });

/** Where a reset falls against its own reading: within 35 days ahead, already passed, or nonsense. */
function resetPlace(resetsAtMs, readAtMs) {
  if (resetsAtMs === null) return "bounded";
  if (!Number.isFinite(resetsAtMs) || resetsAtMs > readAtMs + MAX_RESET_MS) return "out";
  if (resetsAtMs >= readAtMs - MINUTE_MS) return "bounded";
  return resetsAtMs >= readAtMs - MAX_RESET_MS ? "rolled" : "out";
}

/**
 * Applies the selector's rule for resets: a nonsense one voids the reading, and a window that had
 * already reset when it was read is left out of the maths (`dropped`) but still shown as reset.
 */
export function withWindows(base, windows) {
  const kept = [];
  for (const w of windows) {
    const place = resetPlace(w.resetsAtMs, base.readAtMs);
    if (place === "out") {
      if (w.scoped) continue;
      return { ...base, windows: [], reason: "reset-out-of-bounds" };
    }
    kept.push({ ...w, dropped: place === "rolled" });
  }
  kept.sort((a, b) => Number(a.scoped) - Number(b.scoped) || (a.lengthMinutes ?? Infinity) - (b.lengthMinutes ?? Infinity));
  return { ...base, windows: kept, reason: kept.some((w) => !w.scoped) ? null : "no-windows" };
}

export const DEFAULT_POLICY = {
  exhaustedAt: 0.95,
  shortDeadBand: 0.15,
  staleMinutes: { anthropic: 10, openai: 10, xai: 15, google: 10 },
  codexProbe: false,
  /** Why the defaults are in use, null when the machine's own policy was read. */
  problem: null,
};

export const EMPTY_LOCAL = { off: false, disabled: [], exhausted: {}, codexProbe: null, problem: null };

// ── Headroom ────────────────────────────────────────────────────────────────────────────────────

const isLive = (w, nowMs) => !w.dropped && (w.resetsAtMs === null || w.resetsAtMs > nowMs);

/** How far through its window the clock is, 0..1; null without a length or a reset still to come. */
function elapsedOf(w, nowMs) {
  if (w.dropped || w.lengthMinutes === null || w.resetsAtMs === null || w.resetsAtMs <= nowMs) return null;
  return clamp(1 - (w.resetsAtMs - nowMs) / (w.lengthMinutes * MINUTE_MS), 0, 1);
}

const slackOf = (w, nowMs) => {
  const elapsed = elapsedOf(w, nowMs);
  return elapsed === null ? null : elapsed - w.meterPct / 100;
};

/** The longest account-wide window the selector would balance on, or null. */
function longestOf(windows) {
  const usable = windows.filter((w) => !w.scoped && !w.dropped && w.lengthMinutes !== null && !w.unstarted);
  return usable.length ? usable.reduce((a, b) => (b.lengthMinutes > a.lengthMinutes ? b : a)) : null;
}

/**
 * The provider's headroom, as the selector's evaluateProvider: the longest window's elapsed share
 * minus its used share, less whatever a shorter window runs ahead of pace beyond the dead band. A
 * reading at the cap proves exhaustion even when stale; a stale one never proves spare quota.
 */
export function providerSlack(windows, { nowMs, stale = false, recordedUntilMs = null, exhaustedAt = DEFAULT_POLICY.exhaustedAt, shortDeadBand = DEFAULT_POLICY.shortDeadBand }) {
  const none = { slack: null, exhausted: false, untilMs: null };
  if (recordedUntilMs !== null && recordedUntilMs > nowMs) return { slack: null, exhausted: true, untilMs: recordedUntilMs };
  const account = windows.filter((w) => !w.scoped && !w.dropped);
  const capped = account.filter((w) => isLive(w, nowMs) && w.meterPct / 100 >= exhaustedAt);
  if (capped.length) {
    const resets = capped.map((w) => w.resetsAtMs).filter((at) => at !== null);
    return { slack: null, exhausted: true, untilMs: resets.length ? Math.max(...resets) : null };
  }
  if (!account.length || stale) return none;
  const longest = longestOf(account);
  // Only an allowance with no length: it can prove exhaustion and nothing else.
  if (!longest) return { ...none, slack: 0 };
  let slack = slackOf(longest, nowMs);
  if (slack === null) return none;
  for (const w of account) {
    if (w === longest || w.lengthMinutes === null) continue;
    const short = slackOf(w, nowMs);
    if (short !== null) slack += Math.min(0, short + shortDeadBand);
  }
  return { ...none, slack: Math.round(slack * 1000) / 1000 };
}

/** Whether a reading is too old to rank on, or (`ahead`) dated by a clock that can't be trusted. */
function ageOf(read, nowMs, policy) {
  if (read.readAtMs === null) return { stale: false, ahead: false };
  const age = nowMs - read.readAtMs;
  const ahead = age < -CLOCK_SKEW_MS;
  return { stale: ahead || age > policy.staleMinutes[read.provider] * MINUTE_MS, ahead };
}

/** Below this share of a window gone, or of the allowance used, the average rate so far says nothing. */
const PACE_MIN = 0.1;

/**
 * When a window runs out if use goes on at the average rate it has had so far, or null: when there
 * isn't enough to go on, or it lasts until its reset. The rate is measured at the time of the
 * reading, not now, so an ageing reading doesn't look slower than it was.
 */
export function runOutAt(w, readAtMs, nowMs) {
  if (w.dropped || w.lengthMinutes === null || w.resetsAtMs === null || w.resetsAtMs <= nowMs) return null;
  const length = w.lengthMinutes * MINUTE_MS;
  const gone = Math.min(readAtMs, nowMs) - (w.resetsAtMs - length);
  const used = w.usedPct / 100;
  if (gone < PACE_MIN * length || gone > length || used < PACE_MIN || used >= 1) return null;
  // Within the pace band of the clock it is as likely to last as not, so nothing is said.
  if (used - gone / length < PACE_BAND) return null;
  return Math.min(readAtMs, nowMs) + (gone * (1 - used)) / used;
}

function windowView(w, { nowMs, readAtMs, stale, exhaustedAt }) {
  const rolled = !isLive(w, nowMs);
  const elapsed = elapsedOf(w, nowMs);
  // A cap may have reset before the scheduled time. An old reading can warn but never reassure.
  const capped = !rolled && w.meterPct / 100 >= exhaustedAt;
  return {
    ...w,
    remainingPct: round1(100 - w.usedPct),
    rolled,
    elapsedPct: elapsed === null ? null : elapsed * 100,
    slack: slackOf(w, nowMs),
    capped,
    runOutAtMs: stale || rolled || capped ? null : runOutAt(w, readAtMs, nowMs),
  };
}

/**
 * One provider: its reading, judged at `nowMs` with this machine's policy and switches. Built on
 * every redraw, so countdowns and staleness move without another read.
 */
export function providerView(read, { nowMs, policy = DEFAULT_POLICY, local = EMPTY_LOCAL, machine = null }) {
  const id = read.provider;
  const { stale, ahead } = ageOf(read, nowMs, policy);
  const disabled = local.disabled.includes(id);
  const verdict = providerSlack(read.windows, {
    nowMs, stale, recordedUntilMs: local.exhausted[id] ?? null, exhaustedAt: policy.exhaustedAt, shortDeadBand: policy.shortDeadBand,
  });
  const account = read.windows.filter((w) => !w.scoped);
  const longest = longestOf(account);
  let status = "ok";
  let reason = read.reason;
  if (disabled) status = "disabled";
  else if (verdict.exhausted) status = "exhausted";
  else if (!account.length) status = reason === "meter-3p" || reason === "meter-missing" ? "meter-3p" : "unavailable";
  else if (!account.some((w) => isLive(w, nowMs)) || (longest && !isLive(longest, nowMs))) status = "rolled";
  else if (stale) status = "stale";
  if (read.source === "codex-app-server" && reason === "no-source" && !(local.codexProbe ? local.codexProbe === "on" : policy.codexProbe)) reason = "probe-off";
  if (ahead) reason = "clock-ahead";
  return {
    provider: id,
    displayName: NAMES[id],
    plan: read.plan ?? (id === "openai" ? "Codex" : null),
    status,
    readAtMs: read.readAtMs,
    stale,
    ahead,
    source: read.source,
    sourceMachine: machine,
    windows: read.windows.map((w) => windowView(w, { nowMs, readAtMs: read.readAtMs, stale, exhaustedAt: policy.exhaustedAt })),
    slack: disabled ? null : verdict.slack,
    exhausted: verdict.exhausted,
    exhaustedUntilMs: verdict.untilMs,
    disabled,
    reason,
    failed: read.failed ?? null,
    xLinked: read.xLinked ?? null,
    breakdown: read.breakdown ?? [],
    extraUsage: read.extraUsage ?? null,
  };
}

/** The window a card's summary speaks for: the longest account-wide one that counts, else one still running. */
export function primaryWindow(view) {
  const account = view.windows.filter((w) => !w.scoped);
  return longestOf(account) ?? account.find((w) => !w.rolled) ?? account[0] ?? null;
}

const WHY = {
  "no-source": "No reading yet",
  "probe-off": "The Codex probe is off in the selector",
  unparseable: "The cache can't be read, or holds a figure outside 0–100%",
  "usage-shape": "The cache holds no usage figures",
  "no-percentage": "The provider gave no percentage",
  "no-windows": "The cache holds no usage figures",
  "reset-out-of-bounds": "The cache holds an impossible reset time",
  "meter-3p": "The last agy turn used another maker's model, so Gemini's quota isn't known",
  "meter-missing": "The cache doesn't say whose quota it holds",
};

/** Why a provider has no figures, in words. */
export const whyText = (reason) => WHY[reason] ?? "No reading";

/** A window in words: `5-hour`, `Weekly`, a model's own `Fable`, or `Spark 5-hour`. */
export function windowName(w) {
  const length = w.lengthMinutes;
  const span = length === null ? "Allowance" : length === WEEK ? "Weekly" : length >= 28 * 1440 && length <= 31 * 1440 ? "Monthly"
    : length < 60 ? `${Math.round(length)}-minute` : length < 2 * 1440 ? `${Math.round(length / 60)}-hour` : `${Math.round(length / 1440)}-day`;
  if (!w.scoped) return span;
  return length === WEEK || length === null ? w.scopeLabel : `${w.scopeLabel} ${span}`;
}

// ── Machines ────────────────────────────────────────────────────────────────────────────────────

/** Whether other machines are worth asking: some provider has no usable reading here. */
export const hasGap = (views) => views.some((v) => !v.disabled && (v.stale || ["unavailable", "rolled", "meter-3p"].includes(v.status) || (v.status === "ok" && v.slack === null && !v.windows.every((w) => w.unstarted))));

/**
 * How much a reading can say, by the same rules as its card. 3: fresh enough to rank, or fresh and at
 * its cap; 2: figures for a window still running; 1: figures whose windows have all reset; 0: only a
 * reason. This machine's switches play no part: they apply whichever reading is picked.
 */
function worth(read, nowMs, policy) {
  const account = read.windows.filter((w) => !w.scoped);
  if (!account.length) return 0;
  const { stale } = ageOf(read, nowMs, policy);
  const { slack, exhausted } = providerSlack(read.windows, { nowMs, stale, exhaustedAt: policy.exhaustedAt, shortDeadBand: policy.shortDeadBand });
  // The selector gives a neutral score to an allowance with no duration. A timed
  // snapshot from another machine is more useful for the recommendation.
  if (!stale && ((slack !== null && longestOf(account)) || exhausted)) return 3;
  return account.some((w) => isLive(w, nowMs)) ? 2 : 1;
}

/**
 * Picks each provider's reading across machines, since a subscription's quota is the same wherever
 * it is read. Readings that say most come first (see `worth`); among those the newest wins, or this
 * computer's when it is as new. With no figures anywhere, this computer's reason stands unless it has
 * nothing to say.
 * `entries`: `[{ machine: null | name, readings }]`.
 */
export function mergeSnapshots(entries, nowMs, policy = DEFAULT_POLICY) {
  const merged = {};
  for (const id of PROVIDERS) {
    const readings = entries.map((e) => ({ machine: e.machine ?? null, reading: e.readings[id] })).filter((c) => c.reading);
    const real = readings.filter((c) => !isDemo(c.reading) && c.reading.windows.length);
    const all = real.length ? real : readings;
    const own = all.find((c) => c.machine === null) ?? null;
    // A clock running ahead would make its machine the newest for ever, so its readings come last.
    const at = (c) => (c.reading.readAtMs > nowMs + CLOCK_SKEW_MS ? -Infinity : c.reading.readAtMs);
    const worths = all.map((c) => worth(c.reading, nowMs, policy));
    const best = Math.max(0, ...worths);
    if (best > 0) {
      const alike = all.filter((_, i) => worths[i] === best);
      const newest = alike.reduce((a, b) => (at(b) > at(a) ? b : a));
      merged[id] = own && alike.includes(own) && at(own) >= at(newest) - SAME_READING_MS ? own : newest;
    } else {
      const telling = all.find((c) => c.reading.reason !== "no-source");
      merged[id] = own && own.reading.reason !== "no-source" ? own : telling ?? own ?? all[0] ?? { machine: null, reading: reading(id, "none", { reason: "no-source" }) };
    }
  }
  return merged;
}

/** A preferred machine is authoritative per provider, even if a local file
 * has a later timestamp. Never replace a live cap with a more optimistic
 * answer or treat an untimed allowance as proof of capacity. */
export function selectSource(entries, preferred, nowMs, policy = DEFAULT_POLICY) {
  if (!preferred) return mergeSnapshots(entries, nowMs, policy);
  const own = entries.find((entry) => entry.machine === null);
  const remote = entries.find((entry) => entry.machine === preferred);
  const selected = {};
  for (const id of PROVIDERS) {
    const here = own?.readings[id] ?? reading(id, "none", { reason: "no-source" });
    const there = remote?.readings[id];
    const local = { machine: null, reading: here };
    if (!there) { selected[id] = local; continue; }
    const away = { machine: preferred, reading: there };
    const usable = (r) => !r.failed && !isDemo(r) && (worth(r, nowMs, policy) === 3 ||
      (!ageOf(r, nowMs, policy).stale && r.readAtMs > 0 && r.windows.some((w) =>
        !w.scoped && !w.dropped && w.lengthMinutes === null && w.resetsAtMs > nowMs)));
    const capped = (r) => !isDemo(r) && providerSlack(r.windows, { nowMs, exhaustedAt: policy.exhaustedAt }).exhausted;
    const ready = !remote.failed?.includes(id) && usable(there);
    // Keep the last useful figures for display when neither side can confirm them.
    if (capped(there)) selected[id] = away;
    else if (capped(here)) selected[id] = local;
    else if (ready) selected[id] = away;
    else if (usable(here) || remote.failed?.includes(id)) selected[id] = local;
    else selected[id] = worth(there, nowMs, policy) > worth(here, nowMs, policy) ? away : local;

    // The crew's stricter reserve and model-specific caps must survive a change of source.
    const other = selected[id] === away ? here : there;
    if (!isDemo(other) && (other.windows.length || other.otherLimits?.length)) {
      const current = selected[id].reading;
      const limits = other.windows.filter((w) => !w.dropped).map(({ usedPct, resetsAtMs, scoped }) => ({ usedPct, resetsAtMs, scoped }));
      selected[id].reading = { ...current, otherLimits: [...(current.otherLimits ?? []), ...limits, ...(other.otherLimits ?? [])] };
    }
  }
  return selected;
}

/** How many computers one click asks for one provider. */
const MAX_ASKED = 3;

/**
 * Which computers to ask for a provider's reading, likeliest first: the newest reading came from one that
 * is signed in and in use, which this one need not be. This computer is always among them, last when it
 * has nothing. Asking stops at the first that answers.
 */
export function askOrder(entries, id, nowMs) {
  const at = (e) => {
    const read = e.readings?.[id]?.readAtMs ?? null;
    return read === null || read > nowMs + CLOCK_SKEW_MS ? -Infinity : read;
  };
  const others = entries.filter((e) => e.machine !== null && at(e) > -Infinity).sort((a, b) => at(b) - at(a));
  const own = entries.find((e) => e.machine === null);
  // Readings this close are one reading, and this computer is the quickest to ask.
  const newer = others.filter((e) => !own || at(e) > at(own) + SAME_READING_MS);
  return [...newer.slice(0, MAX_ASKED - 1).map((e) => e.machine), null, ...others.slice(newer.length).map((e) => e.machine)].slice(0, MAX_ASKED);
}

/** Providers whose sign-in only their own program renews, so a computer it isn't used on stops answering. */
const RENEWED_BY = { anthropic: "Claude Code" };

/**
 * Why asking gave nothing, in words. `failures`: `[{ machine, why }]` in the order asked, `why` null when
 * the refresher ran but brought nothing new. Several computers failing are named together, since no one's
 * reason speaks for the rest.
 */
export function askedInVain(id, failures) {
  if (failures.length === 1 && failures[0].why) return failures[0].why;
  if (id === "xai" && failures.some((f) => f.why)) {
    return failures.map((f) => (f.machine ?? "Local") + " · " + (f.why || "No fresh quota")).join("\n");
  }
  const names = failures.map((f) => f.machine ?? "this computer");
  const from = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0];
  const program = RENEWED_BY[id];
  return `No new reading from ${from}.${program ? ` Its sign-in may have lapsed; opening ${program} renews it.` : ""}`;
}

// ── Ranking ──────────────────────────────────────────────────────────────────────────────────────

const eligible = (v) => v.status === "ok" && !v.stale && !v.exhausted && !v.disabled && v.slack !== null;
const resetOrNever = (v) => primaryWindow(v)?.resetsAtMs ?? Infinity;

/**
 * The providers worth using now, best first: most headroom, then (within 0.02) whichever resets
 * soonest. Ties are settled in groups led by the best remaining provider, because "within 0.02" is
 * not transitive and would make a plain sort depend on the input order.
 */
export function rankProviders(views) {
  const rest = views.filter(eligible).sort((a, b) => b.slack - a.slack || TIE_ORDER.indexOf(a.provider) - TIE_ORDER.indexOf(b.provider));
  const ranked = [];
  while (rest.length) {
    const lead = rest[0].slack;
    // Slack has 3 decimals; the margin keeps float error from splitting an exact 0.02.
    const size = rest.filter((v) => lead - v.slack <= TIE_SLACK + 1e-9).length;
    const group = rest.splice(0, size);
    group.sort((a, b) => {
      const [x, y] = [resetOrNever(a), resetOrNever(b)];
      return x === y ? TIE_ORDER.indexOf(a.provider) - TIE_ORDER.indexOf(b.provider) : x - y;
    });
    ranked.push(...group);
  }
  return ranked;
}

/**
 * Rank only the readings we can act on. A retained snapshot or an un-timed allowance can still
 * warn about a limit, but neither establishes that a harness has room now. Keep the selector's
 * pace maths and tie breaks intact, and filter before grouping near ties.
 */
export function rankedCapacity(views, nowMs, { local = EMPTY_LOCAL, policy = DEFAULT_POLICY, demo = false } = {}) {
  const paused = local.off || local.problem || (policy.problem && policy.problem !== "no-source");
  const ranked = paused ? [] : rankProviders(views.filter((v) => {
    if (isDemo(v) !== demo) return false;
    if (v.failed || v.otherAccount || v.sourceFailed || !Number.isFinite(v.slack)) return false;
    if (!Number.isFinite(v.readAtMs) || v.readAtMs <= 0 || ageOf(v, nowMs, policy).stale) return false;
    if (local.disabled.includes(v.provider) || local.exhausted[v.provider] > nowMs) return false;
    const w = primaryWindow(v);
    return w && !w.rolled && w.lengthMinutes > 0 && w.resetsAtMs > nowMs;
  }));
  // Keep a verified but strained provider behind healthier options for crew
  // planning. The picker still enforces its own configurable hard reserve.
  return ranked.sort((a, b) => Number(underPressure(a)) - Number(underPressure(b)));
}

// A short window can be limiting even when the weekly budget looks healthy.
// Use the pace band even early in a window, before we can forecast a run-out time.
export function underPressure(view) {
  return view.windows.some((w) => !w.scoped && !w.rolled && (
    w.usedPct >= 90 || w.runOutAtMs != null ||
    (Number.isFinite(w.elapsedPct) && w.usedPct - w.elapsedPct >= PACE_BAND * 100)
  ));
}

export function recommendation(views, nowMs, options) {
  const ranked = rankedCapacity(views, nowMs, options).filter((v) => !underPressure(v));
  return { first: ranked[0] ?? null, ranked };
}

// Manual order is independent of quota rank. Stored lists can come from an
// older installation, so discard unknown IDs and restore any missing cards.
export function displayOrder(views, ranked, mode, saved) {
  const byId = new Map(views.map((v) => [v.provider, v]));
  const first = mode === "manual" ? (Array.isArray(saved) ? saved : []) : ranked.map((v) => v.provider);
  const order = [...new Set([...first, ...byId.keys()])].filter((id) => byId.has(id));
  return (mode === "last" ? order.reverse() : order).map((id) => byId.get(id));
}

export function moveCard(order, from, to) {
  const next = [...order];
  const start = next.indexOf(from), end = next.indexOf(to);
  if (start >= 0 && end >= 0 && start !== end) {
    next.splice(start, 1);
    next.splice(end, 0, from);
  }
  return next;
}

// ── The answer ──────────────────────────────────────────────────────────────────────────────────

/** Which provider the answer leads with: the worst state first. */
const RANK = { out: 3, risk: 2, high: 1, fine: 0 };
const HIGH_PCT = 80;

function standing(w) {
  if (w.capped) return "out";
  if (w.runOutAtMs !== null) return "risk";
  return w.usedPct >= HIGH_PCT ? "high" : "fine";
}

/**
 * Every limit still running, worst first; an account-wide one comes before one model's. Those read too
 * long ago to go by (`old`) come after every current warning: they say what was, and may have changed.
 */
function limits(views) {
  const all = [];
  for (const v of views) {
    if (v.disabled) continue;
    for (const w of v.windows) if (!w.rolled) all.push({ view: v, window: w, state: standing(w), old: v.stale });
    // The selector's own record of a refusal holds even when no window here shows it, and doesn't age.
    if (v.exhausted && !v.windows.some((w) => w.capped && !w.scoped)) all.push({ view: v, window: null, state: "out", old: false });
  }
  const quiet = (l) => l.state === "fine";
  return all.sort((a, b) => Number(quiet(a)) - Number(quiet(b))
    || Number(a.old) - Number(b.old)
    || RANK[b.state] - RANK[a.state]
    || Number(a.window?.scoped ?? false) - Number(b.window?.scoped ?? false)
    || (a.state === "risk" ? a.window.runOutAtMs - b.window.runOutAtMs : (b.window?.usedPct ?? 100) - (a.window?.usedPct ?? 100)));
}

const limitName = ({ view, window: w }) => (w === null ? view.displayName
  : `${view.displayName} ${w.scoped ? windowName(w) : windowName(w).toLowerCase()}`);

/**
 * The top of the panel: the tightest limit now in words, or that all is well, and never more than
 * the readings carry. An old reading may still warn, in the past tense and only where nothing current
 * does, but never reassures. `clock` fixes the time zone for tests.
 */
export function summary(views, nowMs, clock = {}) {
  const current = (v) => !v.disabled && !v.stale && (v.status === "ok" || v.status === "exhausted");
  const all = limits(views);
  // An old reading says nothing reassuring, so it counts only when it warns.
  const worst = all.find((l) => l.state !== "fine") ?? all.find((l) => current(l.view) && !l.window.scoped);
  const others = all.filter((l) => l !== worst && l.state !== "fine").slice(0, 2);
  // An old limit the answer already names with its age needn't be said to be missing as well.
  const told = [worst, ...others].filter((l) => l?.old).map((l) => l.view);
  const absent = views.filter((v) => !v.disabled && !current(v));
  const missing = absent.filter((v) => !told.includes(v)).map((v) => v.displayName);
  // A healthy alternative is useful even when the other current reading is
  // under pressure. Never direct the user towards a strained provider.
  const available = rankedCapacity(views, nowMs);
  const room = available.length > 1 && !underPressure(available[0]) ? available[0] : null;
  const roomWindow = room ? primaryWindow(room) : null;
  const tail = {
    missing: missing.length ? `No current reading for ${missing.join(", ")}` : null,
    room: room && roomWindow ? {
      provider: room.provider,
      text: `Most room: ${room.displayName}, ${Math.round(roomWindow.remainingPct)}% of its ${windowName(roomWindow).toLowerCase()} left`,
    } : null,
  };
  if (!worst) {
    const off = views.length > 0 && views.every((v) => v.disabled);
    return { kind: "none", title: off ? "Every provider is turned off" : "No current readings", detail: off ? "Turned off in this machine's selector" : null, ...tail };
  }
  const { view: v, window: w, state } = worst;
  const old = worst.old ? `read ${formatAge(v.readAtMs, nowMs)}` : null;
  const resetsAt = w ? w.resetsAtMs : v.exhaustedUntilMs;
  const resets = resetsAt === null ? null : `resets ${formatWhen(resetsAt, nowMs, clock)}, in ${formatDuration(resetsAt - nowMs)}`;
  const used = w ? `${Math.round(w.usedPct)}% used` : null;
  const sentence = (...parts) => {
    const text = parts.filter(Boolean).join(" · ");
    return text ? text[0].toUpperCase() + text.slice(1) : null;
  };
  const count = all.filter((l) => l !== worst && l.state !== "fine").length;
  const brief = (l) => `${limitName(l)}${l.window ? ` ${Math.round(l.window.usedPct)}%` : ""}${l.old ? ` (${formatAge(l.view.readAtMs, nowMs)})` : ""}`;
  const more = count ? `Also tight: ${others.map(brief).join(", ")}${count > others.length ? ` and ${count - others.length} more` : ""}` : null;
  const base = { provider: v.provider, state, more, ...tail };
  if (state === "out" && old) {
    return { ...base, kind: "was", title: `${limitName(worst)} was ${w.usedPct >= 99.5 ? "used up" : "nearly used up"}`, detail: sentence(`${used} when ${old}`, resets) };
  }
  if (state === "out") {
    return { ...base, kind: "out", title: `${limitName(worst)} is ${w && w.usedPct >= 99.5 || !w ? "used up" : "nearly used up"}`, detail: sentence(used, resets) };
  }
  if (state === "risk") {
    return { ...base, kind: "risk", title: `${limitName(worst)} may run out ${formatWhen(w.runOutAtMs, nowMs, clock, true)}`, detail: sentence(used, resets) };
  }
  if (state === "high") {
    return { ...base, kind: "high", title: `${limitName(worst)} is ${old ? "high" : `${Math.round(w.usedPct)}% used`}`, detail: sentence(old ? `${used} when ${old}` : null, resets) };
  }
  return {
    ...base, kind: "calm", title: absent.length ? "Nothing current is near a limit" : "All calm",
    detail: sentence(`highest is ${limitName(worst)}, ${used}`, resets),
  };
}

/**
 * The mark other mods may draw: `blocked` when a whole provider is at its cap, `working` when any
 * limit is nearly there, else null. It comes from what was last read; `untilMs` is when the last of
 * the limits behind it resets, so it can lapse without another read (null: no reset is known).
 */
export function attentionOf(views) {
  const blocked = [];
  const near = [];
  for (const v of views) {
    if (v.disabled || isDemo(v)) continue;
    if (v.exhausted) blocked.push(v.exhaustedUntilMs);
    for (const w of v.windows) if (!w.rolled && (w.capped || w.usedPct >= 90)) near.push(w.resetsAtMs);
  }
  const causes = blocked.length ? blocked : near;
  if (!causes.length) return { mark: null, untilMs: null };
  return { mark: blocked.length ? "blocked" : "working", untilMs: causes.includes(null) ? null : Math.max(...causes) };
}

/** Reset times further apart than this aren't two looks at one allowance. */
const SAME_RESET_MS = 10 * MINUTE_MS;

/**
 * Another machine whose running window resets at a different time from the one shown: most likely
 * signed in to a second account, which one row can't stand for. Null when they agree, and unless both
 * are current: a provider can start a week early, and then an older reading of the same account differs.
 */
export function otherAccount(entries, chosen, nowMs, policy = DEFAULT_POLICY) {
  const id = chosen.reading.provider;
  if (ageOf(chosen.reading, nowMs, policy).stale) return null;
  for (const e of entries) {
    const other = e.readings[id];
    if (!other || other === chosen.reading || isDemo(other) !== isDemo(chosen.reading) || ageOf(other, nowMs, policy).stale) continue;
    const differs = other.windows.some((w) => !w.scoped && isLive(w, nowMs) && w.resetsAtMs !== null && chosen.reading.windows.some((mine) =>
      !mine.scoped && mine.lengthMinutes === w.lengthMinutes && isLive(mine, nowMs) && mine.resetsAtMs !== null && Math.abs(mine.resetsAtMs - w.resetsAtMs) > SAME_RESET_MS));
    if (differs) return e.machine ?? "this computer";
  }
  return null;
}

/** Readings saved by an earlier copy of the panel, or null when what was saved isn't whole. */
export function savedReadings(text) {
  const raw = json(text);
  if (raw.reason || !isObject(raw.value)) return null;
  const whole = PROVIDERS.every((id) => {
    const r = raw.value[id];
    return isObject(r) && r.provider === id && Array.isArray(r.windows) && r.windows.every(isObject);
  });
  return whole ? raw.value : null;
}

/**
 * The reading to keep after a new one arrives. A cache caught half-written, or emptied by a refresher
 * that failed, mustn't blank figures already read: they stay, ageing, marked with what went wrong.
 */
export function keepLast(before, after) {
  if (!before) return after;
  const out = {};
  for (const id of PROVIDERS) {
    const was = before[id];
    const now = after[id];
    const lost = now.windows.length === 0 && now.reason !== "no-source" && was?.windows.length > 0;
    out[id] = lost ? { ...was, failed: now.reason } : now;
  }
  return out;
}

// ── Words for times ─────────────────────────────────────────────────────────────────────────────

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");

/**
 * `00:54` today, `Tue 00:54` within a week, else `Tue 19 Jan 00:54`, in this computer's time zone or
 * at a fixed `offsetMinutes` from UTC. It avoids Intl, which the app's script engine need not have.
 * `rough` rounds a projection, to the quarter hour or a day or more out to the hour, so it doesn't
 * claim more than it knows.
 */
export function formatWhen(ms, nowMs, { offsetMinutes } = {}, rough = false) {
  const local = (at) => new Date(at + (offsetMinutes ?? -new Date(at).getTimezoneOffset()) * MINUTE_MS);
  const far = ms - nowMs >= DAY_MS;
  const step = far ? HOUR_MS : 15 * MINUTE_MS;
  const at = local(rough ? Math.round(ms / step) * step : ms);
  const time = `${rough ? "about " : ""}${two(at.getUTCHours())}:${two(at.getUTCMinutes())}`;
  const days = Math.floor(at.getTime() / DAY_MS) - Math.floor(local(nowMs).getTime() / DAY_MS);
  if (days === 0) return time;
  if (days > 0 && days < 7) return `${DAYS[at.getUTCDay()]} ${time}`;
  return `${DAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${time}`;
}

export function formatDuration(ms) {
  if (ms < MINUTE_MS) return "under 1m";
  if (ms < HOUR_MS) return `${Math.floor(ms / MINUTE_MS)}m`;
  if (ms < DAY_MS) return `${Math.floor(ms / HOUR_MS)}h ${Math.floor((ms % HOUR_MS) / MINUTE_MS)}m`;
  return `${Math.floor(ms / DAY_MS)}d ${Math.floor((ms % DAY_MS) / HOUR_MS)}h`;
}

export function formatAge(readAtMs, nowMs) {
  if (readAtMs === null || readAtMs === undefined) return "never";
  const age = nowMs - readAtMs;
  if (age < MINUTE_MS) return "just now";
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)}m ago`;
  if (age < 2 * DAY_MS) return `${Math.floor(age / HOUR_MS)}h ago`;
  return `${Math.floor(age / DAY_MS)}d ago`;
}

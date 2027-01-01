// Usage recommends a harness from current quota readings and flags limits that need attention.
// The installed data source supplies the collector and any optional refresh commands.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, exec, machines, setShared, settings, shared, theme, window } from "herdr";
import { PAD, TEXT, alpha, badge, button, header, iconButton, levelColour, meter, notice, onScreen, panel, segments, statusDot } from "./kit.js";
import {
  DEFAULT_POLICY, EMPTY_LOCAL, HARNESS, PROVIDERS, askOrder, askedInVain, attentionOf, formatAge, formatDuration, formatWhen, hasGap,
  displayOrder, isDemo, keepLast, selectSource, moveCard, otherAccount, primaryWindow, providerView, rankedCapacity, savedReadings, summary, underPressure,
  whyText, windowName,
} from "./usage.js";
import { WIN_COLLECT, WIN_HELPER, AUTO_DEFAULT, AUTO_REMOTE, DEFAULT_MACHINE, BACKGROUND_PROBES, COLLECT_SCRIPT, GEMINI_HINT, PROBES, PROBE_TIP, REFRESH_TIP, SETUP_HINT, readSources } from "./sources.js";

import { windowsCall, missingShell } from "./windows.js";
import { PROGRAM as QUOTA_PROGRAM } from "./quota-probe.js";
import { crewPanel, toggleCrew } from "./crew-panel.js";

const NAME = "usage-view";
// A public installation must not inherit the personal collector’s remote opt-in or readings.
const STORE = AUTO_REMOTE ? NAME : "usage-view:snapshots";
const PREFS = `${STORE}:prefs`;
/** This computer's last good figures, so a new window or a reload doesn't lose them. */
const LAST = `${STORE}:last`;
/** What other mods read, and when the limit behind it resets. */
const MARK = "panel.attention.usage";
const MARK_UNTIL = `${NAME}.markUntil`;
const POLL_MS = 45_000;
const COLLECT_TIMEOUT_MS = 6_000;
// A panel shown again after a hidden spell reads at once, unless it only just did.
const RESHOW_MS = 5_000;
// How often to notice that the panel came back: it asks the app, and reads nothing.
const WATCH_MS = 2_000;
const FAR_BACKOFF_MS = 120_000;
const PROBE_COOLDOWN_MS = 60_000;
const AUTO_COOLDOWN_MS = 5 * PROBE_COOLDOWN_MS;
// Claude's refresher reuses a recent reading, so one up to this old still counts as the probe's answer.
const PROBE_REUSE_MS = 90_000;
/** From this width the providers sit two by two. */
const WIDE = 560;
const LOCAL = "\u0000local";
const ICONS = {
  google: { path: "icons/gemini.svg", tint: true },
  anthropic: { path: "icons/claude.svg", tint: false },
  openai: { path: "icons/codex.svg", tint: false },
  xai: { path: "icons/grok.svg", tint: true },
};
const validMachine = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(value);
const keyOf = (machine) => machine ?? LOCAL;
const fastSpend = (v) => v.slack < -0.02 || v.windows.some((w) => !w.scoped && w.runOutAtMs !== null);
/** One bounded line: an error can carry a program's own words. */
const line = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").slice(0, 120);

export default class Usage extends View {
  init(_props, cx) {
    /** Per machine: { readings, error, tried, pending }; a slow or dead machine never holds up another. */
    this.state = new Map();
    this.windows = window()?.platform === "windows";
    this.policy = DEFAULT_POLICY;
    this.local = EMPTY_LOCAL;
    this.polledAt = 0;
    this.wasHidden = false;
    this.probing = new Set();  // provider ids being probed
    this.notices = new Map();  // provider id → { at, text }: why its last probe gave nothing
    this.said = null;          // a word about the last click, until the next poll
    this.width = 368;
    this.drag = null;
    this.sourceOpen = false;
    this.route = null;
    if (checking()) return;
    try { this.slot(null).readings = savedReadings(localStorage.getItem(LAST)); } catch (e) { console.log(`${NAME}: saved readings unreadable: ${e}`); }
    // Herdr need not redraw a panel as it is shown again, so this looks rather than waits for one.
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    cx.timer.every(POLL_MS, (cx) => this.poll(cx));
    this.poll(cx);
  }

  // Copies with the same props share live storage. Re-check both permissions before a timed
  // refresh or a fallback after a slow probe, so another copy can still turn them off.
  preferences() {
    try {
      const value = JSON.parse(localStorage.getItem(PREFS) ?? "{}");
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid preferences");
      return value;
    }
    catch { console.log(`${NAME}: saved preferences unreadable`); return { autoRefresh: false, checkMachine: null }; }
  }

  get preferred() {
    const { checkMachine } = this.preferences();
    if (checkMachine === undefined) return DEFAULT_MACHINE;
    return validMachine(checkMachine) ? checkMachine : null;
  }

  get estate() { return !this.preferred && this.preferences().estateFallback === true; }

  // Only names returned by Herdr are allowed as execution targets. Nothing
  // typed in a preference becomes shell text or creates a machine link.
  linked() { return machines().filter((m) => validMachine(m.name)); }

  activeSource() {
    const name = this.preferred;
    return name && this.linked().some((m) => m.name === name && m.layout === "ready") ? name : null;
  }

  routeId() {
    const preferred = this.preferred;
    return preferred ? "via:" + preferred + ":" + (this.activeSource() ? "ready" : "offline") : this.estate ? "all" : "local";
  }

  get probeStore() { return this.preferred ? STORE + ":" + this.routeId() : STORE; }

  canRead(machine) {
    if (machine === null) return true;
    return this.estate ? this.linked().some((m) => m.name === machine && m.layout === "ready") : machine === this.activeSource();
  }

  chooseSource(machine, all, cx) {
    if (machine !== null && !this.linked().some((m) => m.name === machine)) return;
    this.remember({ checkMachine: machine, estateFallback: all });
    this.sourceOpen = false;
    this.poll(cx);
    cx.notify();
  }
  get automatic() {
    const setting = this.preferences().autoRefresh;
    return setting === undefined ? AUTO_DEFAULT : setting === true;
  }

  get orderMode() {
    const prefs = this.preferences();
    if (["first", "last", "manual"].includes(prefs.orderMode)) return prefs.orderMode;
    return prefs.sortByRank === false ? "manual" : "first";
  }

  remember(change) {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ ...this.preferences(), ...change }));
    } catch {
      this.said = "Couldn't save preferences";
      console.log(`${NAME}: couldn't save preferences`);
    }
  }

  keep(readings) {
    try {
      localStorage.setItem(LAST, JSON.stringify(readings));
    } catch (e) {
      console.log(`${NAME}: couldn't save the readings: ${e}`);
    }
  }

  slot(machine) {
    const k = keyOf(machine);
    if (!this.state.has(k)) this.state.set(k, { readings: null, error: null, tried: 0, pending: null, rejected: new Map() });
    return this.state.get(k);
  }

  /** Reads the caches, only while someone can see the panel. */
  poll(cx) {
    this.lapse();
    if (!onScreen(NAME)) { this.wasHidden = true; this.drag = null; return; }
    this.wasHidden = false;
    this.polledAt = Date.now();
    this.said = null;
    const route = this.routeId();
    if (this.route !== route) this.notices.clear();
    this.route = route;
    const source = this.activeSource();
    const remote = source && this.slot(source);
    const retry = remote && (!remote.error || this.polledAt - remote.tried >= FAR_BACKOFF_MS);
    cx.spawn(async (cx) => {
      // Local settings govern the planner. Read the fallback cache alongside
      // the preferred one, without running a second set of quota commands.
      const reads = retry ? [this.collect(source), this.collect(null)] : [this.collect(null)];
      await Promise.all(reads);
      if (this.routeId() !== route) return;
      cx.notify();
      this.refreshDue(cx);
      if (!onScreen(NAME)) { this.wasHidden = true; this.polledAt = 0; return; }
      if (this.estate) this.collectOthers(cx);
    });
  }

  /** File reads are passive. Only the current adapter’s quota commands can
   * refresh ageing figures. Each copy shares the same per-provider cooldown. */
  refreshDue(cx) {
    const own = this.state.get(LOCAL);
    if (!own?.ready || own.error || !onScreen(NAME) || !this.automatic || this.local.off || this.local.problem) return;
    if (this.policy.problem && this.policy.problem !== "no-source") return;
    const now = Date.now();
    const preferred = this.activeSource();
    const remote = preferred && this.slot(preferred);
    const check = remote?.ready && !remote.error ? remote : own;
    const due = BACKGROUND_PROBES.filter((id) => {
      if ((id === "openai" && this.local.codexProbe === "off") || this.local.exhausted[id] > now) return false;
      const v = providerView(check.readings[id], { nowMs: now, local: this.local, policy: this.policy });
      const expires = v.readAtMs + this.policy.staleMinutes[id] * 60_000;
      if (v.disabled || (v.exhausted && !v.stale && v.exhaustedUntilMs > now)) return false;
      return v.failed || isDemo(v) || hasGap([v]) || expires <= now + POLL_MS || now - v.readAtMs >= AUTO_COOLDOWN_MS;
    });
    if (due.length) this.probe(due, cx, false, true);
  }

  /** Back on screen after a hidden spell: read now rather than at the next tick. */
  watch(cx) {
    if (!onScreen(NAME)) { this.wasHidden = true; this.drag = null; }
    else if ((this.route !== null && this.route !== this.routeId()) || (this.wasHidden && Date.now() - this.polledAt > RESHOW_MS)) this.poll(cx);
  }

  /** Takes the mark down once its limit has reset. Needs no read, so a hidden copy does it too. */
  lapse() {
    const until = shared(MARK_UNTIL) ?? null;
    if (until !== null && until <= Date.now()) { setShared(MARK, null); setShared(MARK_UNTIL, null); }
  }

  publish() {
    const entries = this.entries();
    if (!entries.length) return;
    const { mark, untilMs } = attentionOf(this.viewsOf(entries, Date.now()));
    if ((shared(MARK) ?? null) !== mark) setShared(MARK, mark);
    if ((shared(MARK_UNTIL) ?? null) !== untilMs) setShared(MARK_UNTIL, untilMs);
  }

  /** One machine's caches; a read already under way is joined, not repeated. */
  collect(machine) {
    const st = this.slot(machine);
    st.pending ??= this.read(machine, st).finally(() => { st.pending = null; });
    return st.pending;
  }

  /** Pick the runtime of the computer doing the check. The OS of a linked
   * machine is not in machines(), so remember a missing shell on that link. */
  async readFiles(machine, st) {
    const opts = { on: machine, timeout: COLLECT_TIMEOUT_MS };
    if (machine === null ? !this.windows : !st.windows) {
      try {
        const r = await exec("sh", ["-c", COLLECT_SCRIPT], opts);
        if (machine === null || r.code !== 127) return r;
      } catch (e) {
        if (machine === null || !missingShell(e?.message ?? e)) throw e;
      }
    }
    const result = await exec(...windowsCall(WIN_COLLECT, [], machine, opts.timeout, machine ? null : appHome()));
    if (machine && result.code === 0) st.windows = true;
    return result;
  }

  async runProbe(id, machine) {
    const { script, timeout } = PROBES[id];
    if (!(machine === null ? this.windows : this.slot(machine).windows)) {
      return exec("sh", ["-c", script], { on: machine, timeout });
    }
    const run = (program) => exec(...windowsCall(program, [id], machine, timeout, machine ? null : appHome()));
    if (id === "google" || id === "xai") {
      const result = await run(QUOTA_PROGRAM);
      if (id !== "xai" || !WIN_HELPER || ![4, 8].includes(result.code)) return result;
    }
    return WIN_HELPER ? run(WIN_HELPER) : { code: 4 };
  }

  /** On failure the machine's last readings stay: each carries its own age. */
  async read(machine, st) {
    st.tried = Date.now();
    try {
      // A host exception can contain private paths or command output. Only the fixed reader's
      // own validation messages are suitable for the display.
      const r = await this.readFiles(machine, st)
        .catch(() => { throw new Error("the cache read timed out or couldn't start"); });
      if (r.code !== 0) throw new Error(`the cache read exited ${r.code}`);
      const { readings, policy, local } = readSources(r.stdout);
      st.readings = keepLast(st.readings, readings);
      st.error = null;
      st.ready = true;
      if (machine === null) {
        // The selector's switches are per machine, so only this computer's count here.
        this.policy = policy;
        this.local = local;
      }
      this.publish();
      if (machine === null) this.keep(st.readings);
    } catch (e) {
      st.error = line(e instanceof Error ? e.message : e);
      console.log(`${NAME}: ${machine ?? "this computer"}: ${st.error}`);
    }
  }

  /** The optional comparison mode retains the previous multi-machine view. */
  collectOthers(cx) {
    // The panel can be hidden while this computer's read was under way. That poll was cut short, so
    // it doesn't hold off the read when the panel comes back.
    if (!onScreen(NAME)) { this.wasHidden = true; this.polledAt = 0; return; }
    if (!this.estate) return;
    const now = Date.now();
    for (const m of this.linked()) {
      if (m.layout !== "ready") continue;
      const st = this.slot(m.name);
      if (st.pending || (st.error && now - st.tried < FAR_BACKOFF_MS)) continue;
      cx.spawn(async (cx) => { await this.collect(m.name); cx.notify(); });
    }
  }

  /** Runs the refreshers for `ids`, then reads the caches again whatever happened. */
  probe(ids, cx, force = false, automatic = false) {
    if (!onScreen(NAME) || this.local.problem) return;
    const now = Date.now();
    // Shared by every copy of the panel, so a docked one and a window don't each ask.
    const last = shared(`${this.probeStore}.probed`) ?? {};
    const able = ids.filter((id) => PROBES[id] && !this.probing.has(id) && !this.local.disabled.includes(id));
    const cooldown = automatic ? AUTO_COOLDOWN_MS : PROBE_COOLDOWN_MS;
    const due = able.filter((id) => force || now - (last[id] ?? 0) >= cooldown);
    if (!due.length) {
      if (automatic) return;
      this.poll(cx);
      if (able.length) this.said = "Asked under a minute ago";
      cx.notify();
      return;
    }
    setShared(`${this.probeStore}.probed`, { ...last, ...Object.fromEntries(due.map((id) => [id, now])) });
    this.said = null;
    for (const id of due) { this.probing.add(id); this.notices.delete(id); }
    cx.notify();
    const route = this.routeId();
    cx.spawn(async (cx) => {
      try {
        await this.ask(due, cx, automatic, route);
      } finally {
        for (const id of due) this.probing.delete(id);
        cx.notify();
      }
      if (route !== this.routeId()) this.poll(cx);
      else if (!automatic && this.estate) this.collectOthers(cx);
    });
  }

  /**
   * Asks for each provider on one computer at a time, likeliest first, until one brings a new reading. All
   * the providers still waiting are asked side by side, and each computer's caches are read once a round.
   */
  async ask(ids, cx, automatic, route) {
    const entries = this.entries();
    // One that has just failed to answer a read would only hold up the ones behind it.
    const silent = (m) => { const st = this.slot(m.name); return st.error !== null && Date.now() - st.tried < FAR_BACKOFF_MS; };
    const open = new Set(this.linked().filter((m) => m.layout === "ready" && !silent(m)).map((m) => m.name));
    const preferred = this.preferred;
    const orderFor = (id) => {
      if (preferred) return open.has(preferred) ? [preferred, null] : [null];
      if (automatic || !this.estate) return [null];
      return askOrder(entries, id, Date.now()).filter((m) => m === null || open.has(m));
    };
    const waiting = ids.map((id) => ({ id, failures: [], order: orderFor(id) }));
    while (waiting.length) {
      if (!onScreen(NAME) || (automatic && !this.automatic)) break;
      if (route !== this.routeId() || waiting.some((w) => !this.canRead(w.order[0]))) break;
      const round = waiting.map(({ id, order }) => {
        const machine = order.shift();
        return { id, machine, startedAt: Date.now(), readBefore: this.slot(machine).readings?.[id]?.readAtMs ?? null };
      });
      const results = await Promise.allSettled(round.map(({ id, machine }) =>
        this.runProbe(id, machine)));
      if (route !== this.routeId()) break;
      await Promise.all([...new Set(round.map((r) => r.machine))].map((machine) => this.collectFresh(machine)));
      if (route !== this.routeId()) break;
      round.forEach((asked, i) => {
        const wait = waiting.find((w) => w.id === asked.id);
        const failure = this.probeFailure(asked, results[i]);
        if (preferred && asked.machine === preferred) {
          const st = this.slot(preferred);
          if (failure) st.rejected.set(asked.id, st.readings?.[asked.id]?.readAtMs ?? 0);
          else st.rejected.delete(asked.id);
        }
        if (failure) wait.failures.push(failure);
        if (failure && wait.order.length) return;
        if (failure) {
          // Persist only a cut-off time, never a machine name or program output. The last saved
          // figures may appear in another window before anyone can get a fresh reading.
          const at = Math.max(Date.now(), asked.readBefore ?? 0);
          this.notices.set(asked.id, { at, text: askedInVain(asked.id, wait.failures) });
          try { localStorage.setItem(`${this.probeStore}:failed:${asked.id}`, String(at)); }
          catch { console.log(`${NAME}: couldn't save failed refresh time`); }
        }
        this.probing.delete(asked.id);
        waiting.splice(waiting.indexOf(wait), 1);
      });
      cx.notify();
    }
    for (const w of waiting) this.probing.delete(w.id);
    if (waiting.length) cx.notify();
  }

  /** A read that starts after the probe: one already under way may have read the old cache. */
  async collectFresh(machine) {
    await this.slot(machine).pending;
    if (!onScreen(NAME) || !this.canRead(machine)) return;
    await this.collect(machine);
  }

  /** `{ machine, why }` when a probe gave no new reading, in words that never quote the program's own output; null when it did. */
  probeFailure({ id, machine, startedAt, readBefore }, result) {
    const failed = (why) => ({ machine, why });
    if (result.status === "rejected") return failed("Asking timed out or couldn't start");
    const { code } = result.value;
    if (code === 4) return failed("Its refresher isn't installed here");
    if (id === "google" || id === "xai") {
      if (code === 9 && id === "xai") return failed("Grok is signed out. Run grok login on this machine.");
      if (code === 10) return failed("The quota command timed out");
      if (code === 5) return failed(id === "xai" ? "Grok’s quota command failed" : "Check your Agy sign-in and try again");
      if (code === 6) return failed(`${HARNESS[id]} returned no usable quota`);
      if (code === 7) return failed("Couldn't save the quota snapshot");
      if (code === 8) return failed(id === "xai" ? "Quota checks need Grok 2 or later" : "Update Agy to check Gemini quota");
    }
    if (code === 127) return failed("Asking needs bun on this computer");
    if (code !== 0) return failed(`Asking got no reading (exit ${code})`);
    if (this.slot(machine).error) return failed("Couldn't read the refreshed quota");
    const reading = this.slot(machine).readings?.[id];
    // Claude's statusline rewrites its cache without figures when its own request fails, and exits 0.
    if (reading?.failed || (reading && !reading.windows.length && reading.reason)) return failed("Asked, but no figures came back");
    const readAt = reading?.readAtMs ?? null;
    if (this.preferred && machine !== null && reading) {
      const v = providerView(reading, { nowMs: Date.now(), policy: this.policy, local: this.local });
      if (isDemo(v) || v.stale || (!v.exhausted && (!Number.isFinite(v.slack) || hasGap([v])))) return failed("No usable current quota");
    }
    const newer = readAt !== null && (readBefore === null || readAt > readBefore);
    return newer || (readAt !== null && !PROBES[id].afresh && readAt >= startedAt - PROBE_REUSE_MS) ? null : failed(null);
  }

  viewsOf(entries, nowMs, merged = selectSource(entries, this.preferred, nowMs, this.policy)) {
    return PROVIDERS.map((id) => {
      const { reading, machine } = merged[id];
      const view = providerView(reading, { nowMs, policy: this.policy, local: this.local, machine });
      return {
        ...view, otherAccount: this.estate ? otherAccount(entries, merged[id], nowMs, this.policy) : null,
        sourceFailed: Boolean(this.slot(machine).error || this.vain(view)),
      };
    });
  }

  entries() {
    const out = [];
    const own = this.state.get(LOCAL)?.readings;
    if (own) out.push({ machine: null, readings: own });
    for (const [name, st] of this.state) {
      if (name === LOCAL || !st.readings || !this.canRead(name)) continue;
      if (this.preferred && st.error) continue;
      const failed = [...st.rejected].filter(([id, at]) => !(st.readings[id]?.readAtMs > at)).map(([id]) => id);
      out.push({ machine: name, readings: st.readings, failed });
    }
    return out;
  }

  head(t) {
    const actions = [button(t, "uv-crew-toggle", this.crew ? "Close plan" : "Plan crew", (cx) => toggleCrew(this, cx),
      { tip: "Preview local models using the selected quota source. Starts no agents.", strong: Boolean(this.crew) })];
    if (this.probing.size) actions.push(statusDot(t, "working"));
    actions.push(iconButton(t, "uv-refresh", `mods/${NAME}/refresh.svg`, REFRESH_TIP,
      (cx, e) => this.probe(Object.keys(PROBES), cx, Boolean(e?.modifiers?.shift))));
    return header(t, { name: NAME, title: this.width < 410 ? "Usage" : "Crewdesk · Usage", note: this.probing.size ? "Refreshing…" : this.said, actions, popOut: { width: 640, height: 580 } });
  }

  /** A provider's glyph, with a contrasting backing in both light and dark themes. */
  icon(t, id, large = false) {
    const { path, tint } = ICONS[id];
    const size = large ? 32 : 23;
    return div().size(large ? 48 : 32).flex_none().rounded(large ? 12 : 8).bg(large ? t.background : t.raised)
      .flex().items_center().justify_center().child(tint ? svg(path).size(size).text_color(t.foreground) : image(path).size(size));
  }

  noPick(t, views, pressured) {
    const enabled = views.filter((v) => !v.disabled);
    let title = "No current recommendation";
    let detail = "Refresh to compare current quotas with known reset times.";
    if (this.local.off || !enabled.length) {
      title = this.local.off ? "Selector turned off" : "All harnesses turned off";
      detail = "Check this computer’s selector settings to resume recommendations.";
    } else if (this.local.problem || this.state.get(LOCAL)?.error || (this.policy.problem && this.policy.problem !== "no-source")) {
      title = "Recommendation paused";
      detail = "Waiting for a successful read of this computer’s settings and usage.";
    } else if (this.probing.size) {
      title = "Checking quotas…";
      detail = "Waiting for current readings before choosing a harness.";
    } else if (pressured.length) {
      title = pressured.length === 1 ? "Go easy on " + HARNESS[pressured[0].provider] : "No clear first choice";
      detail = pressured.length === 1 && enabled.length > 1
        ? "Quota is running low or ahead of pace. Refresh to check the alternatives."
        : "Current quotas are low or running ahead of pace. Check the reset times below.";
    } else if (enabled.every((v) => v.exhausted && !v.stale && !v.failed && !v.sourceFailed)) {
      title = "No headroom available";
      detail = "Every enabled harness has reached its limit. Check the reset times below.";
    } else if (enabled.some((v) => v.otherAccount)) {
      detail = "The reset times disagree. Check which account is signed in on each machine.";
    }
    return v_flex().id("uv-answer").flex_none().mx(PAD).p(12).gap(4).rounded(10).border(1).border_color(t.border).bg(t.surface)
      .child(div().text_size(16).font_semibold().child(title))
      .child(div().text_color(t.muted).child(detail));
  }

  /** Lead with an action. The amount left and the reset refer to the same account-wide window. */
  answer(t, views, pick, nowMs, wide) {
    const { first, ranked } = pick;
    if (!first) return this.noPick(t, views, pick.pressured);
    const w = primaryWindow(first);
    const left = `${Math.round(w.remainingPct)}%`;
    const span = windowName(w).toLowerCase();
    const resets = `resets in ${formatDuration(w.resetsAtMs - nowMs)}`;
    const caution = fastSpend(first);
    const tone = caution ? t.working : t.accent;
    const title = `Use ${HARNESS[first.provider]} first`;
    const reason = caution ? "Running ahead of pace" : ranked.length === 1 ? "Only eligible harness"
      : ranked[1].slack > first.slack ? "Similar headroom, earlier reset" : "Most headroom";
    const detail = [first.provider === "google" ? "Gemini" : null, reason, wide ? resets : null].filter(Boolean).join(" · ");
    const tip = [
      "Headroom compares the share of quota left with the share of time left. Fast use in a shorter window reduces it.",
      "Close scores favour the earlier reset. Agy covers Gemini models only.",
      this.policy.problem ? "Using the default policy." : null,
    ].filter(Boolean).join(" ");
    return v_flex().id("uv-answer").flex_none().mx(PAD).px(14).py(12).gap(9).rounded(11)
      .border(1).border_color(alpha(tone, 0.46)).bg(alpha(tone, 0.1)).tooltip(tip)
      .when(isDemo(first), (el) => el.child(div().font_semibold().text_color(t.working).child("Demo · Simulated usage")))
      .child(h_flex().gap(11).items_center()
        .child(this.icon(t, first.provider, true))
        .child(v_flex().min_w(0).flex_1().gap(2)
          .child(div().text_size(wide ? 21 : 17).font_semibold().child(title))
          .child(div().text_size(wide ? TEXT.body : TEXT.small).text_color(caution ? tone : t.muted).child(detail)))
        .when(wide, (el) => el.child(v_flex().flex_none().items_end()
          .child(div().text_size(23).font_semibold().text_color(tone).child(left))
          .child(div().text_size(TEXT.small).text_color(t.muted).child(`${windowName(w)} quota left`)))))
      .when(!wide, (el) => el.child(div().font_medium().child(`${left} of ${span} quota left · ${resets}`)))
      .when(ranked.length > 1, (el) => el.child(h_flex().gap(8).pt(8).border_t(1).border_color(alpha(tone, 0.25)).items_center().flex_wrap()
        .child(div().text_size(TEXT.small).text_color(t.muted).child("Next"))
        .children(ranked.slice(1).map((v, i) => h_flex().gap(6).items_center().flex_none()
          .when(i > 0, (row) => row.child(div().text_color(t.dim).child("›")))
          .when(wide, (row) => row.child(this.icon(t, v.provider)))
          .child(div().font_medium().child(HARNESS[v.provider]))))));
  }

  orderControls(t, mode, ids, wide) {
    const modes = [["first", "Best first"], ["last", "Best last"], ["manual", "Manual"]];
    return h_flex().px(PAD).gap(7).items_center().flex_none()
      .child(svg("mods/" + NAME + "/sort.svg").size(14).flex_none().text_color(t.muted))
      .child(segments(t, "uv-sort", modes, mode, (next, cx) => {
        this.drag = null;
        const prefs = this.preferences();
        const change = { orderMode: next };
        if (next === "manual" && !Array.isArray(prefs.manualOrder)) change.manualOrder = ids;
        this.remember(change);
        cx.notify();
      }))
      .when(wide, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).text_color(t.muted)
        .child(mode === "manual" ? "Drag cards to reorder" : "Follows quota changes")));
  }

  dragOver(id, cx) {
    if (!this.drag || this.drag.over === id) return;
    this.drag.over = id;
    cx.notify();
  }

  finishDrag(cx, cancel = false) {
    if (!this.drag) return;
    const { ids, from, over } = this.drag;
    this.drag = null;
    if (!cancel && over && from !== over && this.orderMode === "manual") {
      this.remember({ manualOrder: moveCard(ids, from, over) });
    }
    cx.notify();
  }

  grip(t) {
    return h_flex().gap(2).flex_none().children([0, 1].map(() =>
      v_flex().gap(2).children([0, 1, 2].map(() => div().size(3).rounded_full().bg(t.muted)))));
  }

  sourceControls(t) {
    const name = this.preferred;
    const connected = this.linked();
    const offline = name && (!this.activeSource() || this.slot(name).error);
    const shorten = (s) => s.length <= 21 ? s : s.slice(0, 18) + "…";
    const label = name ? shorten(name) : this.estate ? "All connected" : "This computer";
    const hint = offline ? "Offline · using local" : name ? "Then local" : this.estate ? "Compare readings" : "Local only";
    return v_flex().mx(PAD).flex_none().gap(6)
      .child(h_flex().items_center().gap(7).flex_wrap()
        .child(div().text_size(TEXT.small).text_color(t.muted).child("Check on"))
        .child(button(t, "uv-source", label + (this.sourceOpen ? " ▴" : " ▾"), (cx) => {
          this.sourceOpen = !this.sourceOpen;
          cx.notify();
        }, { icon: "monitor", strong: this.sourceOpen, tip: name ? "Check " + name + " first, then this computer" : "Choose the quota source" }))
        .child(div().text_size(TEXT.small).text_color(offline ? t.working : t.muted).child(hint)))
      .when(this.sourceOpen, (el) => el.child(v_flex().p(10).gap(8).rounded(8).bg(t.surface).border(1).border_color(t.border)
        .child(div().font_medium().child("Quota source"))
        .child(div().text_size(TEXT.small).text_color(t.muted).child(connected.length
          ? "Pick a trusted machine to read quota files and run enabled checks there first. Missing readings fall back here. Agents still launch locally."
          : "Link a trusted machine in Herdr to check quotas there. Until then, checks run locally."))
        .child(h_flex().items_center().gap(6).flex_wrap()
          .child(button(t, "uv-source-local", "This computer", (cx) => this.chooseSource(null, false, cx),
            { strong: !name && !this.estate, tip: "Only read and refresh quotas here" }))
          .children(connected.map((m) => button(t, "uv-source-machine-" + m.name,
            shorten(m.name) + (m.layout === "ready" ? "" : " · offline"), (cx) => this.chooseSource(m.name, false, cx),
            { strong: name === m.name, tip: m.name + " first, then local for each missing provider" })))
          .when(connected.length > 0 || this.estate, (row) => row.child(button(t, "uv-source-all", "All connected",
            (cx) => this.chooseSource(null, true, cx), { strong: this.estate, tip: "Compare linked machines. Automatic probes stay local." }))))));
  }

  /** Keep access to provider commands both visible and reversible. */
  controls(t, wide) {
    const on = this.automatic;
    const label = `Auto refresh ${on ? "on" : "off"}`;
    const where = this.preferred ? " on " + this.preferred + " first, then locally" : " locally";
    const tip = "Check " + BACKGROUND_PROBES.map((id) => HARNESS[id]).join(", ") + where + " while visible. At most once every five minutes per harness.";
    return h_flex().flex_none().px(PAD).gap(8).items_center()
      .child(div().flex_1().min_w(0).font_medium().text_size(TEXT.title).child("Harness limits"))
      .when(wide, (el) => el.child(div().text_size(TEXT.small).text_color(t.muted).child("Every 5 min")))
      .child(h_flex().id("uv-auto").gap(7).px(8).h(25).rounded(7).items_center().flex_none()
        .bg(on ? alpha(t.accent, 0.13) : t.raised).cursor_pointer().hover((el) => el.bg(t.hover))
        .accessibility_label(label).tooltip(tip).on_mouse_down("left", (_ev, cx) => cx.stop_propagation())
        .on_click((_ev, cx) => {
          cx.stop_propagation();
          this.remember({ autoRefresh: !this.automatic });
          if (this.automatic) this.poll(cx);
          cx.notify();
        })
        .child(div().text_size(TEXT.small).font_medium().child(wide ? label : "Auto refresh · 5 min"))
        .child(h_flex().w(22).h(13).rounded(7).px(2).items_center().bg(on ? t.accent : t.dim)
          .when(on, (el) => el.justify_end())
          .child(div().size(9).rounded_full().bg(on ? t.accent_foreground : t.background))));
  }

  /** One window: the bar is what's used, the tick how far through the window the clock is. */
  window(t, v, w, i, nowMs) {
    const old = v.disabled || ((v.stale || v.failed || v.sourceFailed) && !w.capped);
    const colour = old || w.rolled ? alpha(t.dim, 0.6) : w.capped || w.usedPct >= 90 ? t.blocked
      : w.runOutAtMs !== null ? t.working : levelColour(t, w.usedPct);
    const pct = Math.round(w.usedPct);
    const resets = w.resetsAtMs === null ? "no reset time given"
      : w.rolled ? `reset ${formatWhen(w.resetsAtMs, nowMs)}, after this reading`
      : `resets ${formatWhen(w.resetsAtMs, nowMs)}, in ${formatDuration(w.resetsAtMs - nowMs)}`;
    const tip = [
      `${windowName(w)}: ${w.rolled ? `was ${pct}% used before it reset` : `${pct}% used, ${Math.round(w.remainingPct)}% left`}`,
      resets,
      w.elapsedPct === null ? null : `${Math.round(w.elapsedPct)}% of the window gone`,
      w.runOutAtMs === null ? null : `at this rate it runs out ${formatWhen(w.runOutAtMs, nowMs, {}, true)}`,
      w.scoped ? "one model's own limit" : null,
    ].filter(Boolean).join(" · ");
    return h_flex().id(`uv-m-${v.provider}-${i}`).h(18).gap(8).items_center().text_size(TEXT.small).tooltip(tip)
      .child(div().w(72).flex_none().truncate().text_color(w.scoped ? t.dim : t.muted).child(windowName(w)))
      // A window that has reset is empty here: its old figure says nothing about now.
      .child(meter(t, w.rolled ? 0 : w.usedPct, colour, { height: 6, tick: w.rolled || old ? null : w.elapsedPct }))
      .child(div().w(32).flex_none().text_right().text_color(w.rolled || old ? t.dim : t.foreground).child(w.rolled ? "–" : `${pct}%`))
      .child(div().w(50).flex_none().truncate().text_right().text_color(old ? t.dim : t.muted)
        .child(w.resetsAtMs === null ? "" : w.rolled ? "reset" : formatDuration(w.resetsAtMs - nowMs).split(" ").slice(0, 2).join(" ")));
  }

  /** Why the last ask gave nothing, until a newer reading arrives by any road. */
  vain(v) {
    const notice = this.notices.get(v.provider);
    if (notice && !(v.readAtMs > notice.at)) return notice.text;
    if (v.readAtMs !== null) {
      try {
        const at = Number(localStorage.getItem(`${this.probeStore}:failed:${v.provider}`));
        if (v.readAtMs <= at) return "The last refresh failed. Showing the previous reading.";
      } catch { return "Couldn't check the last refresh"; }
    }
    return null;
  }

  /** What needs saying under a provider, most pressing first; quiet providers get nothing. */
  notes(t, v, nowMs, usable) {
    const out = [];
    const say = (text, tone = t.muted) => out.push({ text, tone });
    const id = v.provider;
    if (v.disabled) { say("Turned off in this machine's selector", t.dim); return out; }
    if (this.probing.has(id)) say("Asking for a new reading…");
    const vain = this.vain(v);
    if (vain && !this.probing.has(id)) say(vain, t.working);
    if (v.failed) say(`${whyText(v.failed)}. Showing the last good reading.`, t.working);
    if (v.ahead) say(`Dated in the future: check the clock on ${v.sourceMachine ?? "this computer"}`, t.working);
    if (v.otherAccount) say(`${v.otherAccount} shows other reset times, perhaps a second account`, t.working);
    if (!usable) {
      if (!vain || v.reason !== "no-source") say(whyText(v.reason));
      if (id === "google" && GEMINI_HINT) say(GEMINI_HINT, t.dim);
    } else if (v.status === "rolled") {
      say(id === "google" && GEMINI_HINT ? `Reset since this reading. ${GEMINI_HINT}` : "Reset since this reading", t.muted);
    } else if (v.stale && !v.ahead) {
      const why = v.windows.some((w) => w.capped) ? "Nearly used up when last read, and may have changed since" : "Too old to go by";
      say(id === "google" && GEMINI_HINT ? `${why}. ${GEMINI_HINT}` : why);
    } else if (v.exhausted && !v.windows.some((w) => w.capped)) {
      say(`The selector has it as used up${v.exhaustedUntilMs === null ? "" : ` until ${formatWhen(v.exhaustedUntilMs, nowMs)}`}`, t.blocked);
    } else if (v.status === "ok" && !Number.isFinite(primaryWindow(v)?.elapsedPct)) {
      say(id === "xai" && primaryWindow(v)?.lengthMinutes === null
        ? "Grok supplied no period length. Pace is unavailable."
        : "A window length and reset time are needed to compare pace");
    }
    const running = v.windows.find((w) => w.runOutAtMs !== null);
    if (running) say(`${windowName(running)} runs out ${formatWhen(running.runOutAtMs, nowMs, {}, true)} at this rate`, t.working);
    if (v.xLinked === false) say("X isn't linked, so the paid plan is hidden", t.working);
    return out;
  }

  label(t, v, rank) {
    if (v.disabled) return ["Off", t.muted];
    if (v.ahead) return ["Clock error", t.working];
    if (v.stale) return ["Stale", t.working];
    if (v.exhausted) return ["At limit", t.blocked];
    if (v.sourceFailed || v.failed) return ["Read failed", t.working];
    if (isDemo(v) && !rank) return ["Demo", t.muted];
    if (v.otherAccount) return ["Check account", t.working];
    if (v.status === "rolled") return ["Reset", t.muted];
    if (v.status !== "ok") return ["Unknown", t.muted];
    if (this.probing.has(v.provider)) return ["Checking", t.muted];
    if (underPressure(v)) return ["At risk", t.working];
    if (v.provider === "xai" && primaryWindow(v)?.lengthMinutes === null) return ["Quota only", t.muted];
    if (!rank) return ["Unranked", t.muted];
    return [rank === 1 ? "First choice" : `#${rank}`, rank === 1 ? t.accent : t.muted];
  }

  provider(t, v, nowMs, wide, rank, manual, ids) {
    const id = v.provider;
    const usable = v.windows.length > 0;
    const busy = this.probing.has(id);
    const ask = !busy && !v.disabled && Boolean(PROBES[id]) && (v.failed || v.sourceFailed || hasGap([v]));
    const age = v.readAtMs === null ? null : formatAge(v.readAtMs, nowMs);
    const e = v.extraUsage;
    const more = [
      v.breakdown.length ? v.breakdown.map((b) => `${b.label} ${Math.round(b.pctOfLimit)}%`).join(" · ") : null,
      e ? `Extra usage ${e.currency ? `${e.currency} ` : ""}${e.used.toFixed(2)} of ${e.limit.toFixed(2)}` : null,
    ].filter(Boolean);
    const [label, colour] = this.label(t, v, rank);
    const plan = [id === "google" ? "Gemini" : id === "openai" ? "OpenAI" : null, v.plan === HARNESS[id] ? null : v.plan].filter(Boolean).join(" · ");
    const source = [v.sourceMachine ?? (this.preferred ? "Local" : null), age].filter(Boolean).join(" · ");
    const from = [
      plan, age === null ? "No reading" : `Read ${age} on ${v.sourceMachine ?? "this computer"}, ${formatWhen(v.readAtMs, nowMs)}`,
      this.vain(v), ...more,
    ].filter(Boolean).join(" · ");
    const best = rank === 1;
    const dragging = manual && this.drag?.from === id;
    const target = manual && this.drag?.over === id && !dragging;
    const fast = fastSpend(v);
    const pace = fast ? "Ahead of pace" : v.slack > 0.02 ? "Below pace" : "On pace";
    const showPace = rank || (v.status === "ok" && Number.isFinite(primaryWindow(v)?.elapsedPct) && !v.failed && !v.sourceFailed && !v.otherAccount && !busy && underPressure(v));
    return v_flex().id(`uv-card-${id}`).min_w(0).p(11).gap(4).rounded(9).border(1)
      .bg(target ? alpha(t.accent, 0.17) : best ? alpha(t.accent, 0.045) : t.surface)
      .border_color(target ? t.accent : best ? alpha(t.accent, 0.46) : t.border)
      .when(manual, (el) => el.cursor_grab()
        .when(dragging, (e) => e.opacity(0.6).cursor_grabbing())
        .on_mouse_down("left", (_event, cx) => {
          cx.stop_propagation();
          this.drag = { from: id, over: id, ids };
          cx.notify();
        })
        .on_mouse_move((event, cx) => {
          if (this.drag && event.pressed_button === "left") this.dragOver(id, cx);
        })
        .on_hover((inside, cx) => {
          if (!inside && this.drag?.over === id) this.dragOver(null, cx);
        }))
      .when(wide, (el) => el.flex_1().flex_basis(0))
      .when(!wide, (el) => el.flex_none().mx(PAD))
      .child(h_flex().id(`uv-head-${id}`).h(33).gap(7).items_center().min_w(0).tooltip(manual ? "Drag this card to another position" : from)
        .when(manual, (el) => el.child(this.grip(t)))
        .child(this.icon(t, id))
        .child(div().flex_none().font_semibold().text_size(13).child(HARNESS[id]))
        .child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).text_color(t.muted).child(plan))
        .child(badge(t, target ? "Drop here" : label, target ? t.accent : colour)))
      .children(v.windows.map((w, i) => this.window(t, v, w, i, nowMs)))
      .when(Boolean(source || ask || showPace), (el) => el.child(h_flex().gap(6).items_center().mt(2).text_size(TEXT.small)
        .when(Boolean(showPace), (row) => row
          .child(div().size(6).rounded_full().bg(fast ? t.working : t.done))
          .child(div().text_color(fast ? t.working : t.muted).child(pace)))
        .child(div().flex_1().min_w(0).truncate().text_right().text_color(v.stale ? t.working : t.muted).child(source))
        .when(ask, (row) => row.child(button(t, `uv-probe-${id}`, "Read now", (cx, ev) => this.probe([id], cx, Boolean(ev?.modifiers?.shift)), { tip: PROBE_TIP[id] })))))
      .children(this.notes(t, v, nowMs, usable).map((n) => div().min_w(0).text_size(TEXT.small).text_color(n.tone).child(n.text)))
      .when(wide, (el) => el.children(more.map((text) => div().min_w(0).truncate().text_size(TEXT.micro).text_color(t.muted).child(text))));
  }

  problems(t) {
    const own = this.state.get(LOCAL);
    const known = new Set(machines().map((m) => m.name).filter(Boolean));
    const silent = [...this.state].filter(([k, st]) => k !== LOCAL && known.has(k) && st.error).map(([k]) => k);
    const out = [];
    if (SETUP_HINT && own?.readings && !this.entries().some((entry) => Object.values(entry.readings).some((r) => r.windows.length))) {
      out.push(notice(t, "uv-setup", SETUP_HINT, t.muted));
    }
    if (own?.error) out.push(notice(t, "uv-own", `Couldn't read this computer's caches: ${own.error}. Trying again shortly.`, t.blocked));
    if (this.local.problem) out.push(notice(t, "uv-local", "The selector's switches can't be read, so none apply. Check local.json in its state folder."));
    if (this.estate && silent.length) out.push(notice(t, "uv-far", line(`No answer from ${silent.join(", ")}. Their last readings are kept.`)));
    return out;
  }

  render(cx) {
    this.watch(cx);
    const t = theme();
    const nowMs = Date.now();
    const wide = this.width >= WIDE;
    const own = this.state.get(LOCAL);
    // The saved cache can be newer than the local settings we have read. Wait for both before
    // suggesting a harness, including when a window opens while the selector has been turned off.
    const remote = this.activeSource();
    const firstRead = remote && this.slot(remote);
    const waiting = (!own?.ready && !own?.error) || (firstRead && !firstRead.ready && !firstRead.error);
    const entries = this.entries();
    const selected = selectSource(entries, this.preferred, nowMs, this.policy);
    const views = this.viewsOf(entries, nowMs, selected);
    // A named source is explicit. Comparison mode can span unrelated accounts,
    // so only the named mode supplies remote quota to a local crew.
    const crewReadings = this.preferred
      ? Object.fromEntries(PROVIDERS.map((id) => [id, selected[id].reading]))
      : own?.readings;
    const readings = views.filter((v) => v.windows.length);
    const demo = readings.length > 0 && readings.every(isDemo);
    const capacity = rankedCapacity(own?.error ? [] : views, nowMs, { local: this.local, policy: this.policy, demo });
    const ranked = this.probing.size ? [] : capacity.filter((v) => !underPressure(v));
    const pick = { first: ranked[0], ranked, pressured: capacity.filter(underPressure) };
    const mode = this.orderMode;
    const manual = mode === "manual";
    const order = displayOrder(views, capacity, mode, this.preferences().manualOrder);
    const ids = order.map((v) => v.provider);
    const blocks = order.map((v) => this.provider(t, v, nowMs, wide, ranked.indexOf(v) + 1, manual, ids));
    const alert = summary(views.filter((v) => demo || !isDemo(v)), nowMs);
    return panel(t, "usage-view")
      .when(manual, (el) => el
        .on_window_mouse_up("left", (_event, cx) => this.finishDrag(cx))
        .on_window_mouse_move((event, cx) => {
          if (this.drag && event.pressed_button !== "left") this.finishDrag(cx, true);
        }))
      .on_size_change((size, cx) => {
        // Reported in window pixels, so the zoom comes off before it is compared with ours.
        const width = size.width / (settings().zoom || 1);
        if (Math.abs(width - this.width) >= 1) { this.width = width; cx.notify(); }
      })
      .child(this.head(t))
      .when(waiting, (el) => el.child(div().px(PAD).py(8).text_color(t.dim).child("Reading usage caches…")))
      .when(!waiting, (el) => el.child(v_flex().id("uv-cards").flex_1().min_h(0).overflow_y_scrollbar().pt(5).pb(12).gap(9)
        .when(Boolean(this.crew), (el) => el.child(crewPanel(t, this.crew, own?.ready && !own.error ? {
          readings: crewReadings, local: this.local, policy: this.policy,
          // A completed refresh with no new figures leaves quota unknown. A refresh
          // still running may return a cap, so wait before offering that provider.
          unavailable: [...this.probing],
          refreshFailed: PROVIDERS.filter((id) => this.vain(crewReadings[id])),
        } : null, nowMs, wide)))
        .child(this.answer(t, views, pick, nowMs, wide))
        .when(!["calm", "none"].includes(alert.kind), (e) => e.child(notice(t, "uv-warning",
          [alert.title, alert.detail, alert.more].filter(Boolean).join(" · "), alert.kind === "out" ? t.blocked : t.working)))
        .children(this.problems(t))
        .child(this.controls(t, wide))
        .child(this.sourceControls(t))
        .child(this.orderControls(t, mode, ids, wide))
        .when(!wide, (e) => e.children(blocks))
        .when(wide, (e) => e
          .child(h_flex().flex_none().mx(PAD).gap(9).items_stretch().children(blocks.slice(0, 2)))
          .child(h_flex().flex_none().mx(PAD).gap(9).items_stretch().children(blocks.slice(2))))
        .child(div().flex_none().px(PAD).text_size(TEXT.small).text_color(t.muted)
          .child("Bars show usage. Ticks mark time elapsed. Countdowns show time to reset."))));
  }
}

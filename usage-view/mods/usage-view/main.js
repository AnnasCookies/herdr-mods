// Usage recommends a harness from current quota readings and flags limits that need attention.
// The installed data source supplies the collector and any optional refresh commands.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, exec, hc, layout, machines, props, setShared, settings, shared, theme, window } from "herdr";
import { PAD, TEXT, alpha, button, header, iconButton, levelColour, meter, notice, onScreen, panel, segments, statusDot } from "./kit.js";
import {
  DEFAULT_POLICY, EMPTY_LOCAL, HARNESS, PROVIDERS, askOrder, askedInVain, attentionOf, formatAge, formatDuration, formatWhen, hasGap,
  displayOrder, isDemo, keepLast, selectSource, moveCard, otherAccount, primaryWindow, providerView, rankedCapacity, savedReadings, underPressure,
  whyText, windowName,
} from "./usage.js";
import { WIN_COLLECT, WIN_HELPER, AUTO_DEFAULT, AUTO_REMOTE, DEFAULT_MACHINE, BACKGROUND_PROBES, COLLECT_SCRIPT, GEMINI_HINT, PROBES, REFRESH_TIP, SETUP_HINT, readSources } from "./sources.js";

import { windowsCall, missingShell } from "./windows.js";
import { PROGRAM as QUOTA_PROGRAM } from "./quota-probe.js";
import { crewPanel, toggleCrew } from "./crew-panel.js";

const NAME = "usage-view";
// A public installation must not inherit the personal collector’s remote opt-in or readings.
const STORE = AUTO_REMOTE ? NAME : "usage-view:snapshots";
const PREFS = `${STORE}:prefs`;
/** This computer's last good figures, so a new window or a reload doesn't lose them. */
const LAST = `${STORE}:last`;
const LAST_PICK = `${STORE}:last-pick`;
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
    /** Each machine retains its last readings across a failed refresh. */
    this.state = new Map();
    this.windows = window()?.platform === "windows";
    this.policy = DEFAULT_POLICY;
    this.local = EMPTY_LOCAL;
    this.polledAt = 0;
    this.wasHidden = false;
    this.probing = new Set();  // provider ids being probed
    this.notices = new Map();  // provider id → { at, text }: why its last probe gave nothing
    this.said = null;          // a word about the last click, until the next poll
    this.retryAt = 0;
    this.width = 368;
    this.drag = null;
    this.sourceOpen = false;
    this.route = null;
    this.connected = null;
    this.pollId = 0;
    if (checking()) return;
    // Herdr starts a layout block only once it has been shown. Sheet includes
    // a zero-width copy with identical props so it shares the user's private
    // preferences and can refresh from launch, before the first tab switch.
    const context = props();
    this.inSheet = !context?.overlay && !context?.pane && layout()?.children?.some((n) => n.id === "usage-timer");
    this.measured = !this.inSheet;
    try { this.slot(null).readings = savedReadings(localStorage.getItem(LAST)); } catch (e) { console.log(`${NAME}: saved readings unreadable: ${e}`); }
    // Herdr need not redraw a panel as it is shown again, so this looks rather than waits for one.
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    cx.timer.every(POLL_MS, (cx) => this.poll(cx));
    this.poll(cx);
  }

  visible() {
    if (!this.inSheet) return onScreen(NAME);
    if (!this.measured || window()?.visible === false) return false;
    // The zero-width timer is always mounted. Count only the actual panel.
    const drawn = (n) => n && !n.hidden && n.id !== "usage-timer" &&
      (n.content?.mod === NAME || n.children?.some((child) => (n.type !== "stack" || n.active === child.id) && drawn(child)));
    return Boolean(drawn(layout()));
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
  linked() { return machines().filter((m) => !m.temporary && validMachine(m.name)); }

  // A layout may still be loading, even though its core already answers
  // commands. Verify the configured name against the same list as Spaces.
  async verifyLink(name) {
    try {
      const result = await hc(["machine", "ls", "--json"]);
      return result?.code === 0 && JSON.parse(result.stdout).machines.some((m) =>
        !m.temporary && m.name === name && m.state === "connected");
    } catch { return false; } // No confirmed link. Stay local.
  }

  activeSource() {
    const name = this.preferred;
    return name && (this.connected === name || this.linked().some((m) => m.name === name && m.layout === "ready")) ? name : null;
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
    this.connected = null;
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

  // Only the enabled background job may wake a hidden panel. Share its
  // schedule across windows. The normal 45-second file poll stays visible-only.
  poll(cx, manual = false, force = false) {
    this.lapse();
    const visible = this.visible();
    this.wasHidden = !visible;
    const name = this.preferred;
    const now = Date.now();
    const key = STORE + ".background";
    const last = shared(key);
    const scheduled = last?.name === name && now >= last.at && now - last.at < AUTO_COOLDOWN_MS;
    if (!visible) {
      this.drag = null;
      if (!this.automatic || manual || scheduled) return;
    }
    if (this.automatic && !scheduled) setShared(key, { name, at: now });
    this.polledAt = now;
    this.said = null;
    const id = ++this.pollId;
    cx.spawn(async (next) => {
      if (name && !this.linked().some((m) => m.name === name && m.layout === "ready")) {
        const ok = await this.verifyLink(name);
        if (id !== this.pollId || name !== this.preferred) return;
        this.connected = ok ? name : null;
      } else this.connected = null;
      if (!this.visible() && !this.automatic) return;
      const route = this.routeId();
      if (this.route !== route) this.notices.clear();
      this.route = route;
      const source = this.activeSource();
      const remote = source && this.slot(source);
      const retry = remote && (manual || !remote.error || now - remote.tried >= FAR_BACKOFF_MS);
      await Promise.all(retry ? [this.collect(source), this.collect(null)] : [this.collect(null)]);
      if (id !== this.pollId || this.routeId() !== route) return;
      if (!this.visible() && !this.automatic) { this.wasHidden = true; this.polledAt = 0; return; }
      if (manual) this.probe(Object.keys(PROBES), next, force);
      else this.refreshDue(next);
      this.saveChoice();
      if (this.visible()) {
        next.notify();
        if (this.estate && !manual) this.collectOthers(next);
      }
    });
  }

  /** File reads are passive. Only the current adapter’s quota commands can
   * refresh ageing figures. Each copy shares the same per-provider cooldown. */
  refreshDue(cx) {
    const own = this.state.get(LOCAL);
    if (!own || !this.automatic || this.local.off || this.local.problem) return;
    if (this.policy.problem && this.policy.problem !== "no-source") return;
    const now = Date.now();
    const preferred = this.activeSource();
    const remote = preferred && this.slot(preferred);
    const check = remote?.ready && !remote.error ? remote : own;
    // The public adapter has no selector files. The personal adapter must
    // read the user's switches at least once before starting timed commands.
    if (!check.ready || check.error || (AUTO_REMOTE && !own.ready)) return;
    const due = BACKGROUND_PROBES.filter((id) => {
      if ((id === "openai" && this.local.codexProbe === "off") || this.local.exhausted[id] > now) return false;
      const v = providerView(check.readings[id], { nowMs: now, local: this.local, policy: this.policy });
      const expires = v.readAtMs + this.policy.staleMinutes[id] * 60_000;
      if (v.disabled || (v.exhausted && !v.stale && v.exhaustedUntilMs > now)) return false;
      return v.failed || isDemo(v) || hasGap([v]) || expires <= now + POLL_MS || now - v.readAtMs >= AUTO_COOLDOWN_MS - POLL_MS;
    });
    if (due.length) this.probe(due, cx, false, true);
  }

  /** Back on screen after a hidden spell: read now rather than at the next tick. */
  watch(cx) {
    if (checking()) return;
    if (!this.visible()) {
      this.wasHidden = true;
      this.drag = null;
      const last = shared(STORE + ".background");
      if ((!last || Date.now() < last.at || Date.now() - last.at >= AUTO_COOLDOWN_MS) && this.automatic) this.poll(cx);
    }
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
      let r;
      try {
        r = await this.readFiles(machine, st);
      } catch {
        // A transient local launch failure (e.g. during resume) shouldn't
        // hold the pane until the next scheduled refresh. Never retry a
        // provider command here, or a file the reader explicitly refused.
        if (machine !== null) throw new Error("the linked cache reader could not start");
        r = await this.readFiles(null, st)
          .catch(() => { throw new Error("the local cache reader timed out or couldn't start"); });
      }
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
      if (machine === null) this.keep(st.readings);
    } catch (e) {
      st.error = line(e instanceof Error ? e.message : e);
      console.log(`${NAME}: ${machine ?? "this computer"}: ${st.error}`);
      return;
    }
    // The shared tab indicator is optional. A failed publication must not
    // turn a valid quota into a failed read.
    try { this.publish(); }
    catch { console.log("Usage could not update the tab indicator."); }
  }

  /** The optional comparison mode retains the previous multi-machine view. */
  collectOthers(cx) {
    // The panel can be hidden while this computer's read was under way. That poll was cut short, so
    // it doesn't hold off the read when the panel comes back.
    if (!this.visible()) { this.wasHidden = true; this.polledAt = 0; return; }
    if (!this.estate) return;
    const now = Date.now();
    for (const m of this.linked()) {
      if (m.layout !== "ready") continue;
      const st = this.slot(m.name);
      if (st.pending || (st.error && now - st.tried < FAR_BACKOFF_MS)) continue;
      cx.spawn(async (cx) => { await this.collect(m.name); this.saveChoice(); cx.notify(); });
    }
  }

  /** Runs the refreshers for `ids`, then reads the caches again whatever happened. */
  probe(ids, cx, force = false, automatic = false) {
    if ((automatic ? !this.automatic : !this.visible()) || this.local.problem) return;
    const now = Date.now();
    // Shared by every copy of the panel, so a docked one and a window don't each ask.
    const last = shared(`${this.probeStore}.probed`) ?? {};
    const able = ids.filter((id) => PROBES[id] && !this.probing.has(id) && !this.local.disabled.includes(id));
    const cooldown = automatic ? AUTO_COOLDOWN_MS : PROBE_COOLDOWN_MS;
    const due = able.filter((id) => force || now - (last[id] ?? 0) >= cooldown);
    if (!due.length) {
      if (automatic) return;
      if (this.estate) this.collectOthers(cx);
      if (able.length && !this.probing.size) {
        this.said = "Rechecked";
        this.retryAt = Math.min(...able.map((id) => (last[id] ?? 0) + cooldown));
      }
      cx.notify();
      return;
    }
    setShared(`${this.probeStore}.probed`, { ...last, ...Object.fromEntries(due.map((id) => [id, now])) });
    if (this.automatic) setShared(STORE + ".background", { name: this.preferred, at: now });
    this.said = null;
    this.retryAt = 0;
    for (const id of due) { this.probing.add(id); this.notices.delete(id); }
    if (this.visible()) cx.notify();
    const route = this.routeId();
    cx.spawn(async (cx) => {
      try {
        await this.ask(due, cx, automatic, route);
      } finally {
        for (const id of due) this.probing.delete(id);
        if (route === this.routeId()) this.saveChoice();
        if (this.visible()) cx.notify();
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
      if (preferred && this.activeSource() && !silent({ name: preferred })) {
        return this.slot(null).error ? [preferred] : [preferred, null];
      }
      if (preferred) return [null];
      if (automatic || !this.estate) return [null];
      return askOrder(entries, id, Date.now()).filter((m) => m === null || open.has(m));
    };
    const waiting = ids.map((id) => ({ id, failures: [], order: orderFor(id) }));
    while (waiting.length) {
      if (automatic ? !this.automatic : !this.visible()) break;
      if (route !== this.routeId() || waiting.some((w) => !this.canRead(w.order[0]))) break;
      const round = waiting.map(({ id, order }) => {
        const machine = order.shift();
        return { id, machine, startedAt: Date.now(), readBefore: this.slot(machine).readings?.[id]?.readAtMs ?? null };
      });
      const results = await Promise.allSettled(round.map(({ id, machine }) =>
        this.runProbe(id, machine)));
      if (route !== this.routeId()) break;
      await Promise.all([...new Set(round.map((r) => r.machine))].map((machine) => this.collectFresh(machine, automatic)));
      if (route !== this.routeId() || (automatic && !this.automatic)) break;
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
      if (this.visible()) cx.notify();
    }
    for (const w of waiting) this.probing.delete(w.id);
    if (waiting.length && this.visible()) cx.notify();
  }

  /** A read that starts after the probe: one already under way may have read the old cache. */
  async collectFresh(machine, automatic) {
    await this.slot(machine).pending;
    if ((automatic ? !this.automatic : !this.visible()) || !this.canRead(machine)) return;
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
    const tip = REFRESH_TIP + " Always re-reads files. Shift-click to bypass the one-minute provider cooldown.";
    actions.push(iconButton(t, "uv-refresh", `mods/${NAME}/refresh.svg`, tip,
      (cx, e) => this.poll(cx, true, Boolean(e?.modifiers?.shift))));
    return header(t, { name: NAME, title: this.width < 410 ? "Usage" : "Crewdesk · Usage", note: this.said, actions, popOut: { width: 640, height: 580 } });
  }

  /** A provider's glyph, with a contrasting backing in both light and dark themes. */
  icon(t, id, large = false) {
    const { path, tint } = ICONS[id];
    const size = large ? 32 : 23;
    return div().size(large ? 48 : 32).flex_none().rounded(large ? 12 : 8).bg(large ? t.background : t.raised)
      .flex().items_center().justify_center().child(tint ? svg(path).size(size).text_color(t.foreground) : image(path).size(size));
  }

  // A broken fallback does not invalidate a successful read on the named
  // computer. Select first so known local caps still veto remote headroom.
  // Never substitute stored local readings or an unrelated comparison host.
  capacity(views, now, demo = false) {
    const own = this.slot(null);
    if (own.error) {
      const source = this.activeSource();
      if (!source || !this.slot(source).ready || this.slot(source).error) return [];
      views = views.filter((v) => v.sourceMachine === source);
    } else if (!own.ready) return [];
    return rankedCapacity(views, now, { local: this.local, policy: this.policy, demo });
  }

  // Remember only an actual winner and the age of its evidence. Reading
  // the cache again must not make old advice look new. The crew never uses it.
  saveChoice() {
    if (this.probing.size) return;
    const now = Date.now();
    const views = this.viewsOf(this.entries(), now);
    const first = this.capacity(views, now).find((v) => !underPressure(v));
    if (!first) return;
    const value = JSON.stringify({ provider: first.provider, at: Math.min(now, first.readAtMs), source: this.preferred, estate: this.estate });
    try {
      if (localStorage.getItem(LAST_PICK) !== value) localStorage.setItem(LAST_PICK, value);
    } catch { console.log("Usage could not save the last recommendation."); }
  }

  lastChoice(views, now) {
    try {
      const last = JSON.parse(localStorage.getItem(LAST_PICK) ?? "null");
      if (!last || !Number.isFinite(last.at) || last.at <= 0 || last.at > now ||
          last.source !== this.preferred || last.estate !== this.estate) return null;
      const v = views.find((v) => v.provider === last.provider);
      if (!v || v.disabled || v.ahead || v.otherAccount || v.exhausted || isDemo(v) || underPressure(v)) return null;
      return last;
    } catch { return null; } // An unreadable preference grants no recommendation.
  }

  answer(t, views, pick, nowMs, wide) {
    const first = pick.first;
    const enabled = views.filter((v) => !v.disabled);
    const paused = this.local.problem || (this.policy.problem && this.policy.problem !== "no-source");
    const off = this.local.off || !enabled.length;
    const last = !first && !paused && !off && this.lastChoice(views, nowMs);
    const id = first?.provider ?? last?.provider;
    const tone = first ? t.accent : last ? t.working : t.muted;
    let title, detail;
    if (first) {
      const w = primaryWindow(first);
      title = `Use ${HARNESS[id]} first`;
      detail = `${Math.round(w.remainingPct)}% ${windowName(w).toLowerCase()} left · resets in ${formatDuration(w.resetsAtMs - nowMs)}`;
      if (isDemo(first)) title = "Demo · " + title;
    } else if (last) {
      title = "Last pick · " + HARNESS[id];
      const age = formatDuration(nowMs - last.at);
      const action = this.probing.size ? "Refreshing…" : this.retryAt > nowMs ? "Shift-click refresh" : "Refresh to update";
      detail = `${age} old · ${action}`;
    } else {
      title = off ? (this.local.off ? "Selector turned off" : "Harnesses off")
        : paused || this.slot(null).error ? "Recommendation paused"
        : this.probing.size ? "Checking quotas…"
        : enabled.every((v) => v.exhausted) ? "All at limit"
        : pick.pressured.length ? "Low headroom" : "Awaiting quotas";
    }
    const tip = first ? "Ranks current readings by quota left versus time remaining. Close scores favour the earlier reset. Agy covers Gemini models."
      : last ? "Previous recommendation only. Refresh before choosing a harness. Crew planning uses current quotas."
      : "A recommendation needs current quota, known reset times and enough headroom.";
    return h_flex().id("uv-answer").flex_none().mx(PAD).px(12).py(10).gap(11).rounded(10).items_center()
      .border(1).border_color(first || last ? alpha(tone, 0.42) : t.border).bg(first || last ? alpha(tone, 0.08) : t.surface).tooltip(tip)
      .when(Boolean(id), (el) => el.child(this.icon(t, id, true)))
      .child(v_flex().min_w(0).flex_1().gap(3)
        .child(div().text_size(id ? (wide ? 20 : 16) : 13).font_semibold().child(title))
        .when(Boolean(detail), (el) => el.child(div().text_size(wide ? TEXT.body : TEXT.small).text_color(last ? t.working : t.muted).child(detail))));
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
      .when(wide && mode === "manual", (el) => el.child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).text_color(t.muted)
        .child("Drag cards to reorder")));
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

  sourceControls(t, linkedOnly) {
    const name = this.preferred;
    const connected = this.linked();
    const fallback = name && (!this.activeSource() || this.slot(name).error);
    const shorten = (s) => s.length <= 21 ? s : s.slice(0, 18) + "…";
    const label = name ? shorten(name) : this.estate ? "All connected" : "This computer";
    const hint = linkedOnly
      ? `Using ${name} only. Local fallback unavailable. ${this.slot(null).error}. Refresh retries both.`
      : fallback ? (this.activeSource() ? "Quota read failed on " + name : "No active link to " + name) + ". Using local files. Refresh to retry." : null;
    return v_flex().mx(PAD).flex_none().gap(7)
      .child(h_flex().items_center().gap(7).flex_wrap()
        .when(this.width >= 420, (el) => el.child(div().text_size(TEXT.small).text_color(t.muted).child("Check on")))
        .child(button(t, "uv-source", label + (this.sourceOpen ? " ▴" : " ▾"), (cx) => {
          this.sourceOpen = !this.sourceOpen;
          cx.notify();
        }, { icon: "monitor", strong: this.sourceOpen, tip: name ? "Check " + name + " first, then this computer" : "Choose the quota source" }))
        .when(Boolean(hint), (el) => el.child(div().id("uv-fallback").text_color(t.working).font_semibold().tooltip(hint).child("!")))
        .child(div().flex_1().min_w(0))
        .child(this.controls(t)))
      .when(this.sourceOpen, (el) => el.child(v_flex().p(10).gap(8).rounded(8).bg(t.surface).border(1).border_color(t.border)
        .child(div().font_medium().child("Quota source"))
        .child(div().text_size(TEXT.small).text_color(t.muted).child(connected.length
          ? "Pick a trusted machine to read quota files and run enabled checks there first. Missing readings fall back here. Agents still launch locally."
          : "Link a trusted machine in Herdr to check quotas there. Until then, checks run locally."))
        .child(h_flex().items_center().gap(6).flex_wrap()
          .child(button(t, "uv-source-local", "This computer", (cx) => this.chooseSource(null, false, cx),
            { strong: !name && !this.estate, tip: "Only read and refresh quotas here" }))
          .children(connected.map((m) => button(t, "uv-source-machine-" + m.name,
            shorten(m.name), (cx) => this.chooseSource(m.name, false, cx),
            { strong: name === m.name, tip: m.name + " first, then local for each missing provider" })))
          .when(connected.length > 0 || this.estate, (row) => row.child(button(t, "uv-source-all", "All connected",
            (cx) => this.chooseSource(null, true, cx), { strong: this.estate, tip: "Compare linked machines. Automatic probes stay local." }))))));
  }

  /** Keep access to provider commands both visible and reversible. */
  controls(t) {
    const on = this.automatic;
    const label = `Auto refresh ${on ? "on" : "off"}`;
    const where = this.preferred ? " on " + this.preferred + " first, then locally" : " locally";
    const tip = "Check " + BACKGROUND_PROBES.map((id) => HARNESS[id]).join(", ") + where + " every five minutes, even when Usage is hidden.";
    return h_flex().id("uv-auto").gap(7).px(8).h(25).rounded(7).items_center().flex_none()
        .bg(on ? alpha(t.accent, 0.13) : t.raised).cursor_pointer().hover((el) => el.bg(t.hover))
        .accessibility_label(label).tooltip(tip).on_mouse_down("left", (_ev, cx) => cx.stop_propagation())
        .on_click((_ev, cx) => {
          cx.stop_propagation();
          this.remember({ autoRefresh: !this.automatic });
          if (this.automatic) this.poll(cx);
          cx.notify();
        })
        .child(div().text_size(TEXT.small).font_medium().child("Auto · 5 min"))
        .child(h_flex().w(22).h(13).rounded(7).px(2).items_center().bg(on ? t.accent : t.dim)
          .when(on, (el) => el.justify_end())
          .child(div().size(9).rounded_full().bg(on ? t.accent_foreground : t.background)));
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
      .child(div().w(32).flex_none().text_right().text_color(w.rolled || old ? t.muted : t.foreground).child(w.rolled ? "–" : `${pct}%`))
      .child(div().w(50).flex_none().truncate().text_right().text_color(t.muted)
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

  /** Explanations live in the status tooltip, including provider-specific remedies. */
  notes(v, nowMs) {
    const out = [];
    const say = (text) => out.push(text);
    const id = v.provider;
    if (v.disabled) { say("Turned off in this machine's selector"); return out; }
    if (this.probing.has(id)) say("Asking for a new reading…");
    const vain = this.vain(v);
    if (vain && !this.probing.has(id)) say(vain);
    if (v.failed) say(`${whyText(v.failed)}. Showing the last good reading.`);
    if (v.ahead) say(`Dated in the future: check the clock on ${v.sourceMachine ?? "this computer"}`);
    if (v.otherAccount) say(`${v.otherAccount} shows other reset times, perhaps a second account`);
    if (!v.windows.length) {
      if (!vain || v.reason !== "no-source") say(whyText(v.reason));
      if (id === "google" && GEMINI_HINT) say(GEMINI_HINT);
    } else if (v.status === "rolled") {
      say(id === "google" && GEMINI_HINT ? `Reset since this reading. ${GEMINI_HINT}` : "Reset since this reading");
    } else if (v.stale && !v.ahead) {
      const why = v.windows.some((w) => w.capped) ? "The last reading reached the limit. Refresh to confirm" : "Reading expired. Refresh to check the current allowance";
      say(id === "google" && GEMINI_HINT ? `${why}. ${GEMINI_HINT}` : why + ".");
    } else if (v.exhausted && !v.windows.some((w) => w.capped)) {
      say(`The selector has it as used up${v.exhaustedUntilMs === null ? "" : ` until ${formatWhen(v.exhaustedUntilMs, nowMs)}`}`);
    } else if (v.status === "ok" && !Number.isFinite(primaryWindow(v)?.elapsedPct)) {
      say(id === "xai" && primaryWindow(v)?.lengthMinutes === null
        ? "Grok supplied no period length. Pace is unavailable."
        : "A window length and reset time are needed to compare pace");
    }
    const running = v.windows.find((w) => w.runOutAtMs !== null);
    if (running) say(`${windowName(running)} runs out ${formatWhen(running.runOutAtMs, nowMs, {}, true)} at this rate`);
    if (v.xLinked === false) say("X isn't linked, so the paid plan is hidden");
    return out;
  }

  label(t, v) {
    if (v.disabled) return ["Off", t.muted];
    if (v.ahead) return ["Clock error", t.working, true];
    if (v.exhausted) return [v.stale ? "Was at limit" : "At limit", t.blocked, true];
    if (isDemo(v)) return ["Demo", t.muted];
    if (v.otherAccount) return ["Check account", t.working, true];
    if (v.stale) return ["Stale", t.working, true];
    if (v.sourceFailed || v.failed) return ["Read failed", t.working, true];
    if (v.status === "rolled") return ["Reset", t.muted];
    if (v.status !== "ok") return [v.reason === "probe-off" ? "Probe off" : "No data", t.muted];
    if (underPressure(v)) return ["At risk", t.working, true];
    if (!Number.isFinite(primaryWindow(v)?.elapsedPct)) return ["Quota only", t.muted];
    if (fastSpend(v)) return ["Ahead of pace", t.working];
    return [v.slack > 0.02 ? "Below pace" : "On pace", t.accent];
  }

  provider(t, v, nowMs, wide, best, manual, ids) {
    const id = v.provider;
    const age = v.readAtMs === null ? null : formatAge(v.readAtMs, nowMs);
    const e = v.extraUsage;
    const more = [
      v.breakdown.length ? v.breakdown.map((b) => `${b.label} ${Math.round(b.pctOfLimit)}%`).join(" · ") : null,
      e ? `Extra usage ${e.currency ? `${e.currency} ` : ""}${e.used.toFixed(2)} of ${e.limit.toFixed(2)}` : null,
    ].filter(Boolean);
    const [label, colour, warning] = this.label(t, v);
    const capped = !v.disabled && v.exhausted;
    const plan = [id === "google" ? "Gemini" : id === "openai" ? "OpenAI" : null, v.plan === HARNESS[id] ? null : v.plan].filter(Boolean).join(" · ");
    const source = [v.sourceMachine ?? (this.preferred ? "Local" : null), age].filter(Boolean).join(" · ");
    const from = [
      plan, age === null ? "No reading" : `Read ${age} on ${v.sourceMachine ?? "this computer"}, ${formatWhen(v.readAtMs, nowMs)}`,
      ...this.notes(v, nowMs), ...more,
      "Bars show usage. Ticks mark time elapsed. Countdowns show time to reset.",
    ].filter(Boolean).join(" · ");
    const dragging = manual && this.drag?.from === id;
    const target = manual && this.drag?.over === id && !dragging;
    return v_flex().id(`uv-card-${id}`).min_w(0).p(11).gap(4).rounded(9).border(1)
      .bg(target ? alpha(t.accent, 0.17) : capped ? alpha(t.blocked, 0.08) : best ? alpha(t.accent, 0.045) : t.surface)
      .border_color(target ? t.accent : capped ? alpha(t.blocked, 0.5) : best ? alpha(t.accent, 0.46) : t.border)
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
      .child(h_flex().id(`uv-head-${id}`).h(34).gap(8).items_center().min_w(0).tooltip(manual ? "Drag to reorder. " + from : from)
        .when(manual, (el) => el.child(this.grip(t)))
        .child(this.icon(t, id))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().font_semibold().truncate().text_size(13).child(HARNESS[id]))
          .child(div().truncate().text_size(TEXT.micro).text_color(t.muted).child([source, plan].filter(Boolean).join(" · "))))
        .child(h_flex().id("uv-status-" + id).h(21).gap(5).items_center().px(7).rounded(7).flex_none()
          .bg(alpha(colour, 0.11)).text_color(colour).text_size(TEXT.small).font_medium()
          .accessibility_label(label).tooltip([label, from].join(" · "))
          .when(Boolean(warning), (row) => row.child(div().font_bold().child("!")))
          .when(!warning, (row) => row.child(div().size(5).rounded_full().bg(colour)))
          .child(target ? "Drop here" : label)))
      .children(v.windows.map((w, i) => this.window(t, v, w, i, nowMs)));
  }

  problems(t, linkedOnly) {
    const own = this.state.get(LOCAL);
    const known = new Set(machines().map((m) => m.name).filter(Boolean));
    const silent = [...this.state].filter(([k, st]) => k !== LOCAL && known.has(k) && st.error).map(([k]) => k);
    const out = [];
    if (SETUP_HINT && own?.readings && !this.entries().some((entry) => Object.values(entry.readings).some((r) => r.windows.length))) {
      out.push(notice(t, "uv-setup", SETUP_HINT, t.muted));
    }
    const issue = (id, title, detail) => out.push(div().id(id).mx(PAD).text_size(TEXT.small).text_color(t.working)
      .tooltip(detail).child("!  " + title));
    if (own?.error && !linkedOnly) issue("uv-own", "Local read failed", own.error + ". Refresh retries the file read.");
    if (this.local.problem) issue("uv-local", "Check settings", "Could not read the selector settings. Check local.json in the state folder.");
    if (this.estate && silent.length) issue("uv-far", "Missing readings", line(`No answer from ${silent.join(", ")}. Showing previous readings.`));
    return out;
  }

  render(cx) {
    if (this.inSheet && !this.measured) {
      return div().id("uv-measure").size_full().overflow_hidden().on_size_change((size, next) => {
        if (size.width <= 0 || this.measured) return;
        this.measured = true;
        this.poll(next);
        next.notify();
      });
    }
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
    const capacity = this.capacity(views, nowMs, demo);
    const linkedOnly = Boolean(own?.error && capacity.length);
    const pick = { first: this.probing.size ? null : capacity.find((v) => !underPressure(v)), pressured: capacity.filter(underPressure) };
    const mode = this.orderMode;
    const manual = mode === "manual";
    const order = displayOrder(views, capacity, mode, this.preferences().manualOrder);
    const ids = order.map((v) => v.provider);
    const blocks = order.map((v) => this.provider(t, v, nowMs, wide, v === pick.first, manual, ids));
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
        .children(this.problems(t, linkedOnly))
        .child(this.sourceControls(t, linkedOnly))
        .child(this.orderControls(t, mode, ids, wide))
        .when(!wide, (e) => e.children(blocks))
        .when(wide, (e) => e
          .child(h_flex().flex_none().mx(PAD).gap(9).items_stretch().children(blocks.slice(0, 2)))
          .child(h_flex().flex_none().mx(PAD).gap(9).items_stretch().children(blocks.slice(2))))));
  }
}

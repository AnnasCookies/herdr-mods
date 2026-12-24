// Usage shows the tightest limit across subscriptions and the age of each reading.
// The installed data source supplies the collector and any optional refresh commands.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, exec, machines, setShared, settings, shared, theme } from "herdr";
import { PAD, TEXT, alpha, button, header, iconButton, levelColour, meter, notice, onScreen, panel, statusDot } from "./kit.js";
import {
  DEFAULT_POLICY, EMPTY_LOCAL, PROVIDERS, askOrder, askedInVain, attentionOf, formatAge, formatDuration, formatWhen, hasGap,
  keepLast, mergeSnapshots, otherAccount, providerView, rankProviders, savedReadings, summary,
  whyText, windowName,
} from "./usage.js";
import { AUTO_REMOTE, COLLECT_SCRIPT, GEMINI_HINT, PROBES, PROBE_TIP, REFRESH_TIP, SETUP_HINT, readSources } from "./sources.js";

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
const keyOf = (machine) => machine ?? LOCAL;
/** One bounded line: an error can carry a program's own words. */
const line = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").slice(0, 120);

export default class Usage extends View {
  init(_props, cx) {
    /** Per machine: { readings, error, tried, pending }; a slow or dead machine never holds up another. */
    this.state = new Map();
    this.policy = DEFAULT_POLICY;
    this.local = EMPTY_LOCAL;
    this.polledAt = 0;
    this.wasHidden = false;
    this.probing = new Set();  // provider ids being probed
    this.notices = new Map();  // provider id → { at, text }: why its last probe gave nothing
    this.said = null;          // a word about the last click, until the next poll
    this.width = 368;
    let prefs = {};
    try { prefs = JSON.parse(localStorage.getItem(PREFS) ?? "{}") ?? {}; } catch (e) { console.log(`${NAME}: saved view unreadable: ${e}`); }
    this.estate = prefs.estateFallback === true;
    this.byRank = prefs.sortByRank === true;
    if (checking()) return;
    try { this.slot(null).readings = savedReadings(localStorage.getItem(LAST)); } catch (e) { console.log(`${NAME}: saved readings unreadable: ${e}`); }
    // Herdr need not redraw a panel as it is shown again, so this looks rather than waits for one.
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    cx.timer.every(POLL_MS, (cx) => this.poll(cx));
    this.poll(cx);
  }

  remember() {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ estateFallback: this.estate, sortByRank: this.byRank }));
    } catch (e) {
      console.log(`${NAME}: couldn't save the view: ${e}`);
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
    if (!this.state.has(k)) this.state.set(k, { readings: null, error: null, tried: 0, pending: null });
    return this.state.get(k);
  }

  /** Reads the caches, only while someone can see the panel. */
  poll(cx) {
    this.lapse();
    if (!onScreen(NAME)) { this.wasHidden = true; return; }
    this.wasHidden = false;
    this.polledAt = Date.now();
    this.said = null;
    cx.spawn(async (cx) => {
      await this.collect(null);
      cx.notify();
      this.collectOthers(cx);
    });
  }

  /** Back on screen after a hidden spell: read now rather than at the next tick. */
  watch(cx) {
    if (!onScreen(NAME)) this.wasHidden = true;
    else if (this.wasHidden && Date.now() - this.polledAt > RESHOW_MS) this.poll(cx);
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

  /** On failure the machine's last readings stay: each carries its own age. */
  async read(machine, st) {
    st.tried = Date.now();
    try {
      const r = await exec("sh", ["-c", COLLECT_SCRIPT], { on: machine, timeout: COLLECT_TIMEOUT_MS });
      if (r.code !== 0) throw new Error(`the cache read exited ${r.code}`);
      const { readings, policy, local } = readSources(r.stdout);
      st.readings = keepLast(st.readings, readings);
      st.error = null;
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

  /** Asks the other machines when a provider has no usable reading here, or always when told to. */
  collectOthers(cx) {
    // The panel can be hidden while this computer's read was under way. That poll was cut short, so
    // it doesn't hold off the read when the panel comes back.
    if (!onScreen(NAME)) { this.wasHidden = true; this.polledAt = 0; return; }
    const own = this.state.get(LOCAL)?.readings;
    if (!this.estate && (!AUTO_REMOTE || (own && !hasGap(this.viewsOf([{ machine: null, readings: own }], Date.now()))))) return;
    const now = Date.now();
    for (const m of machines()) {
      if (!m.name || m.layout === "unavailable") continue;
      const st = this.slot(m.name);
      if (st.pending || (st.error && now - st.tried < FAR_BACKOFF_MS)) continue;
      cx.spawn(async (cx) => { await this.collect(m.name); cx.notify(); });
    }
  }

  /** Runs the refreshers for `ids`, then reads the caches again whatever happened. */
  probe(ids, cx, force = false) {
    const now = Date.now();
    // Shared by every copy of the panel, so a docked one and a window don't each ask.
    const last = shared(`${NAME}.probed`) ?? {};
    const able = ids.filter((id) => PROBES[id] && !this.probing.has(id) && !this.local.disabled.includes(id));
    const due = able.filter((id) => force || now - (last[id] ?? 0) >= PROBE_COOLDOWN_MS);
    if (!due.length) {
      this.poll(cx);
      if (able.length) this.said = "Asked under a minute ago";
      cx.notify();
      return;
    }
    setShared(`${NAME}.probed`, { ...last, ...Object.fromEntries(due.map((id) => [id, now])) });
    this.said = null;
    for (const id of due) { this.probing.add(id); this.notices.delete(id); }
    cx.notify();
    cx.spawn(async (cx) => {
      await this.ask(due, cx);
      this.collectOthers(cx);
    });
  }

  /**
   * Asks for each provider on one computer at a time, likeliest first, until one brings a new reading. All
   * the providers still waiting are asked side by side, and each computer's caches are read once a round.
   */
  async ask(ids, cx) {
    const entries = this.entries();
    // One that has just failed to answer a read would only hold up the ones behind it.
    const silent = (m) => { const st = this.slot(m.name); return st.error !== null && Date.now() - st.tried < FAR_BACKOFF_MS; };
    const open = new Set(machines().filter((m) => m.name && m.layout !== "unavailable" && !silent(m)).map((m) => m.name));
    const waiting = ids.map((id) => ({ id, failures: [], order: askOrder(entries, id, Date.now()).filter((m) => m === null || open.has(m)) }));
    while (waiting.length) {
      const round = waiting.map(({ id, order }) => {
        const machine = order.shift();
        return { id, machine, startedAt: Date.now(), readBefore: this.slot(machine).readings?.[id]?.readAtMs ?? null };
      });
      const results = await Promise.allSettled(round.map(({ id, machine }) =>
        exec("sh", ["-c", PROBES[id].script], { on: machine, timeout: PROBES[id].timeout })));
      await Promise.all([...new Set(round.map((r) => r.machine))].map((machine) => this.collectFresh(machine)));
      round.forEach((asked, i) => {
        const wait = waiting.find((w) => w.id === asked.id);
        const failure = this.probeFailure(asked, results[i]);
        if (failure) wait.failures.push(failure);
        if (failure && wait.order.length) return;
        if (failure) this.notices.set(asked.id, { at: Date.now(), text: askedInVain(asked.id, wait.failures) });
        this.probing.delete(asked.id);
        waiting.splice(waiting.indexOf(wait), 1);
      });
      cx.notify();
    }
  }

  /** A read that starts after the probe: one already under way may have read the old cache. */
  async collectFresh(machine) {
    await this.slot(machine).pending;
    await this.collect(machine);
  }

  /** `{ machine, why }` when a probe gave no new reading, in words that never quote the program's own output; null when it did. */
  probeFailure({ id, machine, startedAt, readBefore }, result) {
    const failed = (why) => ({ machine, why });
    if (result.status === "rejected") return failed("Asking timed out or couldn't start");
    const { code } = result.value;
    if (code === 4) return failed("Its refresher isn't installed here");
    if (code === 127) return failed("Asking needs bun on this computer");
    if (code !== 0) return failed(`Asking got no reading (exit ${code})`);
    const reading = this.slot(machine).readings?.[id];
    // Claude's statusline rewrites its cache without figures when its own request fails, and exits 0.
    if (reading?.failed || (reading && !reading.windows.length && reading.reason)) return failed("Asked, but no figures came back");
    const readAt = reading?.readAtMs ?? null;
    const newer = readAt !== null && (readBefore === null || readAt > readBefore);
    return newer || (readAt !== null && !PROBES[id].afresh && readAt >= startedAt - PROBE_REUSE_MS) ? null : failed(null);
  }

  viewsOf(entries, nowMs) {
    const merged = mergeSnapshots(entries, nowMs, this.policy);
    return PROVIDERS.map((id) => ({
      ...providerView(merged[id].reading, { nowMs, policy: this.policy, local: this.local, machine: merged[id].machine }),
      otherAccount: otherAccount(entries, merged[id], nowMs, this.policy),
    }));
  }

  /** Every machine's readings, this computer first; machines Herdr no longer knows drop out. */
  entries() {
    const known = new Set(machines().map((m) => m.name).filter(Boolean));
    const out = [];
    const own = this.state.get(LOCAL)?.readings;
    if (own) out.push({ machine: null, readings: own });
    if (!this.estate && !AUTO_REMOTE) return out;
    for (const [k, st] of this.state) if (k !== LOCAL && known.has(k) && st.readings) out.push({ machine: k, readings: st.readings });
    return out;
  }

  head(t, wide) {
    const actions = [];
    if (this.probing.size) actions.push(statusDot(t, "working"));
    if (wide) actions.push(iconButton(t, "uv-sort", `mods/${NAME}/sort.svg`, this.byRank ? "Most room first. Click for a fixed order." : "Fixed order. Click to put the most room first.", (cx) => {
      this.byRank = !this.byRank; this.remember(); cx.notify();
    }, { on: this.byRank }));
    if (machines().some((m) => m.name)) actions.push(iconButton(t, "uv-estate", "monitor",
      !AUTO_REMOTE ? (this.estate ? "Reading all connected machines. Click to read only this computer." : "Reading only this computer. Click to include connected machines.")
        : this.estate ? "Reading every machine each time. Click to ask them only when a reading is missing or old here."
        : "Other machines are asked only when a reading is missing or old here. Click to read them every time.",
      (cx) => {
        this.estate = !this.estate; this.remember(); cx.notify();
        if (this.estate) this.collectOthers(cx);
        else this.publish();
      }, { on: this.estate }));
    actions.push(iconButton(t, "uv-refresh", `mods/${NAME}/refresh.svg`, REFRESH_TIP,
      (cx, e) => this.probe(Object.keys(PROBES), cx, Boolean(e?.modifiers?.shift))));
    return header(t, { name: NAME, title: "Usage", note: this.probing.size ? "Asking…" : this.said, actions, popOut: { width: 640, height: 640 } });
  }

  /** The one thing the panel was opened for. */
  answer(t, views, nowMs) {
    const s = summary(views, nowMs);
    const colour = { out: t.blocked, was: t.working, risk: t.working, high: t.working, calm: t.done, none: t.dim }[s.kind];
    const how = [
      "Pace is the average rate so far in each window.",
      "Most room compares quota left with time left.",
      this.policy.problem ? "The selector's policy wasn't read, so its defaults apply." : null,
      this.local.off ? "The selector is off on this machine." : null,
    ].filter(Boolean).join(" ");
    const small = (text, tone) => div().min_w(0).text_size(TEXT.small).text_color(tone).child(text);
    return v_flex().id("uv-answer").flex_none().px(PAD).pt(4).pb(10).gap(3).tooltip(how)
      .child(h_flex().gap(8).items_start()
        .child(div().flex_none().mt(6).size(8).rounded_full().bg(colour))
        .child(div().flex_1().min_w(0).text_size(14).font_semibold().child(s.title)))
      .child(v_flex().pl(16).gap(3)
        .when(Boolean(s.detail), (el) => el.child(small(s.detail, t.muted)))
        .when(Boolean(s.more), (el) => el.child(small(s.more, t.muted)))
        .when(Boolean(s.room), (el) => el.child(small(s.room.text, t.foreground)))
        .when(Boolean(s.missing), (el) => el.child(small(s.missing, t.dim))));
  }

  /** A provider's glyph on a tile, so the tile still stands where an older app lacks the icon. */
  icon(t, id) {
    const { path, tint } = ICONS[id];
    return div().size(18).flex_none().rounded(5).bg(t.raised).flex().items_center().justify_center()
      .child(tint ? svg(path).size(12).text_color(t.foreground) : image(path).size(12));
  }

  /** One window: the bar is what's used, the tick how far through the window the clock is. */
  window(t, v, w, i, nowMs) {
    const old = v.stale && !w.capped;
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
      .child(meter(t, w.rolled ? 0 : w.usedPct, colour, { tick: w.rolled || v.stale ? null : w.elapsedPct }))
      .child(div().w(32).flex_none().text_right().text_color(w.rolled || old ? t.dim : t.foreground).child(w.rolled ? "–" : `${pct}%`))
      .child(div().w(50).flex_none().truncate().text_right().text_color(t.dim)
        .child(w.resetsAtMs === null ? "" : w.rolled ? "reset" : formatDuration(w.resetsAtMs - nowMs).split(" ").slice(0, 2).join(" ")));
  }

  /** Why the last ask gave nothing, until a newer reading arrives by any road. */
  vain(v) {
    const notice = this.notices.get(v.provider);
    return notice && !(v.readAtMs > notice.at) ? notice.text : null;
  }

  /** What needs saying under a provider, most pressing first; quiet providers get nothing. */
  notes(t, v, nowMs, usable) {
    const out = [];
    const say = (text, tone = t.muted) => out.push({ text, tone });
    const id = v.provider;
    if (v.disabled) { say("Turned off in this machine's selector", t.dim); return out; }
    if (this.probing.has(id)) say("Asking for a new reading…");
    const vain = this.vain(v);
    // A failed ask matters only where there is nothing current to show; else the card's tooltip has it.
    if (vain && (!usable || v.stale || v.status === "rolled")) say(vain, t.working);
    if (v.failed) say(`${whyText(v.failed)}. Showing the last good reading.`, t.working);
    if (v.ahead) say(`Dated in the future: check the clock on ${v.sourceMachine ?? "this computer"}`, t.working);
    if (v.otherAccount) say(`${v.otherAccount} shows other reset times, perhaps a second account`, t.working);
    if (!usable) {
      say(whyText(v.reason));
      if (id === "google" && GEMINI_HINT) say(GEMINI_HINT, t.dim);
    } else if (v.status === "rolled") {
      say(id === "google" && GEMINI_HINT ? `Reset since this reading. ${GEMINI_HINT}` : "Reset since this reading", t.muted);
    } else if (v.stale && !v.ahead) {
      const why = v.windows.some((w) => w.capped) ? "Nearly used up when last read, and may have changed since" : "Too old to go by";
      say(id === "google" && GEMINI_HINT ? `${why}. ${GEMINI_HINT}` : why);
    } else if (v.exhausted && !v.windows.some((w) => w.capped)) {
      say(`The selector has it as used up${v.exhaustedUntilMs === null ? "" : ` until ${formatWhen(v.exhaustedUntilMs, nowMs)}`}`, t.blocked);
    }
    const running = v.windows.find((w) => w.runOutAtMs !== null);
    if (running) say(`${windowName(running)} runs out ${formatWhen(running.runOutAtMs, nowMs, {}, true)} at this rate`, t.working);
    if (v.xLinked === false) say("X isn't linked, so the paid plan is hidden", t.working);
    return out;
  }

  provider(t, v, nowMs, wide) {
    const id = v.provider;
    const usable = v.windows.length > 0;
    const busy = this.probing.has(id);
    // Offered where asking would help: no figures, old ones, reset ones, or a failed read.
    const ask = !busy && !v.disabled && Boolean(PROBES[id]) && (!usable || v.stale || v.status === "rolled" || Boolean(v.failed));
    const age = v.readAtMs === null ? null : formatAge(v.readAtMs, nowMs);
    const stamp = age === null ? null : [v.sourceMachine, v.stale ? `old, ${age}` : age].filter(Boolean).join(" · ");
    const e = v.extraUsage;
    const more = [
      v.breakdown.length ? v.breakdown.map((b) => `${b.label} ${Math.round(b.pctOfLimit)}%`).join(" · ") : null,
      e ? `Extra usage ${e.currency ? `${e.currency} ` : ""}${e.used.toFixed(2)} of ${e.limit.toFixed(2)}` : null,
    ].filter(Boolean);
    const from = [
      age === null ? "No reading" : `Read ${age} on ${v.sourceMachine ?? "this computer"}, ${formatWhen(v.readAtMs, nowMs)}`,
      this.vain(v),
      ...more,
    ].filter(Boolean).join(" · ");
    return v_flex().id(`uv-card-${id}`).min_w(0).px(PAD).py(7).gap(3).when(wide, (el) => el.flex_1().flex_basis(0))
      .child(h_flex().id(`uv-head-${id}`).h(22).gap(7).items_center().min_w(0).tooltip(from)
        .child(this.icon(t, id))
        .child(div().flex_none().font_medium().child(v.displayName))
        .child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).text_color(t.dim).child(v.plan ?? ""))
        .when(stamp !== null, (el) => el.child(div().flex_none().max_w(150).truncate().text_size(TEXT.micro).text_color(v.stale ? t.working : t.dim).child(stamp)))
        .when(ask, (el) => el.child(button(t, `uv-probe-${id}`, "Read now", (cx, ev) => this.probe([id], cx, Boolean(ev?.modifiers?.shift)), { tip: PROBE_TIP[id] }))))
      .children(v.windows.map((w, i) => this.window(t, v, w, i, nowMs)))
      .children(this.notes(t, v, nowMs, usable).map((n) => div().min_w(0).text_size(TEXT.small).text_color(n.tone).child(n.text)))
      .when(wide, (el) => el.children(more.map((text) => div().min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim).child(text))));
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
    if ((AUTO_REMOTE || this.estate) && silent.length) out.push(notice(t, "uv-far", line(`No answer from ${silent.join(", ")}. Their last readings are kept.`)));
    return out;
  }

  render(cx) {
    this.watch(cx);
    const t = theme();
    const nowMs = Date.now();
    const wide = this.width >= WIDE;
    const entries = this.entries();
    const waiting = !entries.length && !this.state.get(LOCAL)?.error;
    const views = this.viewsOf(entries, nowMs);
    const ranked = rankProviders(views);
    const order = wide && this.byRank ? [...ranked, ...views.filter((v) => !ranked.some((r) => r.provider === v.provider))] : views;
    const blocks = order.map((v) => this.provider(t, v, nowMs, wide));
    return panel(t, "usage-view")
      .on_size_change((size, cx) => {
        // Reported in window pixels, so the zoom comes off before it is compared with ours.
        const width = size.width / (settings().zoom || 1);
        if (Math.abs(width - this.width) >= 1) { this.width = width; cx.notify(); }
      })
      .child(this.head(t, wide))
      .children(this.problems(t))
      .when(waiting, (el) => el.child(div().px(PAD).py(8).text_color(t.dim).child("Reading usage caches…")))
      .when(!waiting, (el) => el.child(v_flex().id("uv-cards").flex_1().min_h(0).overflow_y_scrollbar().pb(8)
        .child(this.answer(t, views, nowMs))
        .when(!wide, (e) => e.children(blocks))
        .when(wide, (e) => e
          .child(h_flex().flex_none().items_start().children(blocks.slice(0, 2)))
          .child(h_flex().flex_none().items_start().children(blocks.slice(2))))));
  }
}

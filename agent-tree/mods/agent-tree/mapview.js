// The agent map: the window that draws every agent as a flow chart. The geometry and the words
// are in map.js; this file turns them into elements and handles the pointer and the keys.
import { div, svg, image, PathBuilder } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { closeOverlay, focused, props, setShared, settings, shared, theme } from "herdr";
import { alpha, badge, button, chip, empty, iconButton, statusDot, stop } from "./kit.js";
import {
  SIZE, STATE_WORDS, ZOOM, bounded, curve, doingOf, fitView, folderName, keepNear, layoutMap, mermaid, mix, neighbour,
  onView, passes, reveal, sharedNames, sinceText, stateOf, zoomAbout,
} from "./map.js";
import { collect, goTo } from "./data.js";
import { displayNameOf, fmtAge, leadOf, redundantRole } from "./tree.js";

const NAME = "agent-tree";
const ASSETS = `mods/${NAME}`;
// Shared state, not localStorage: that is kept apart for each set of props, and every window opened
// from the panel has props of its own, so the view would be forgotten each time.
const KEY_MAP = "agentTree.map";
const SAVE_AFTER_MS = 400;
const HEADER_H = 76;
const DETAIL_W = 288;
const WINDOW = { w: 1100, h: 720, minW: 640, minH: 400 };
const SIGNAL_STATES = ["blocked", "working", "done", "idle"];
const LABELS_SHOWN = 8;
const KIDS_SHOWN = 10;

const icon = (name) => `${ASSETS}/${name}.svg`;
const chrome = (name) => `mods/workspace-chrome/${name}.svg`;
const appZoom = () => Number(settings()?.zoom) || 1;
const number = (value, fallback) => (Number.isFinite(value) ? value : fallback);

function readPrefs() {
  const raw = shared(KEY_MAP);
  return raw && typeof raw === "object" ? raw : {};
}

/** The map's own state, kept on the view. */
export function initMap(cx) {
  const saved = readPrefs();
  const m = {
    // `auto`: the person has not moved the view, so it stays fitted to what is there.
    auto: saved.auto !== false,
    at: { zoom: number(saved.zoom, 1), x: number(saved.x, 20), y: number(saved.y, 20) },
    vertical: saved.vertical === true,
    keepOpen: saved.keepOpen === true,
    w: number(saved.w, 0),
    h: number(saved.h, 0),
    state: null,
    machine: undefined,
    group: null,
    selected: null,
    hint: null,
    fitted: "",
    canvas: null,
    drag: null,
    dragged: false,
    resize: null,
    note: null,
    saving: null,
    picture: null,
    search: InputState.new({ placeholder: "Find an agent, crew or tab" }),
    focus: cx.focus_handle(),
    taken: false,
  };
  m.search.on("change", (_e, cx) => cx.notify());
  return m;
}

export function saveMap(m) {
  m.saving?.cancel();
  m.saving = null;
  try {
    setShared(KEY_MAP, { auto: m.auto, ...m.at, vertical: m.vertical, keepOpen: m.keepOpen, w: m.w, h: m.h });
  } catch (error) {
    m.note = { text: `The view could not be saved: ${bounded(error?.message ?? error, 80)}`, bad: true };
  }
}

/** Saves once a run of scrolling has stopped: a save redraws every mod. */
function saveSoon(m, cx) {
  m.saving?.cancel();
  m.saving = cx.timer.after(SAVE_AFTER_MS, () => saveMap(m));
}

/** The window's size: what it was left at, never larger than the app's own window. */
function windowSize(m) {
  let room = { width: WINDOW.w + 80, height: WINDOW.h + 100 };
  const app = globalThis.window?.viewport_size?.();
  if (app?.width > 0) room = { width: app.width / appZoom(), height: app.height / appZoom() };
  return {
    w: Math.round(Math.max(WINDOW.minW, Math.min(m.w || WINDOW.w, room.width - 40))),
    h: Math.round(Math.max(WINDOW.minH, Math.min(m.h || WINDOW.h, room.height - 40))),
  };
}

function canvasSize(m, inWindow) {
  if (m.canvas) return m.canvas;
  const size = inWindow ? windowSize(m) : { w: WINDOW.w, h: WINDOW.h };
  return { w: size.w, h: size.h - HEADER_H };
}

const filtersOf = (m) => ({ state: m.state, machine: m.machine, group: m.group, query: m.search.value() });
const filtering = (m) => Boolean(m.state || m.machine !== undefined || m.group || m.search.value().trim());

function select(m, id) {
  m.selected = id;
  const card = m.picture?.cards.find((c) => c.id === id);
  if (!card) return;
  const box = canvasSize(m, Boolean(props()?.overlay));
  const before = m.at;
  m.at = reveal(m.at, card, box.w - DETAIL_W, box.h);
  if (before.x !== m.at.x || before.y !== m.at.y) m.auto = false;
}

function fit(m) {
  m.auto = true;
  m.hint = null; // pack the crews afresh for this window
  m.fitted = "";
  saveMap(m);
}

function zoomBy(m, factor, at = null) {
  const box = canvasSize(m, Boolean(props()?.overlay));
  m.at = zoomAbout(m.at, at?.x ?? box.w / 2, at?.y ?? box.h / 2, factor);
  m.auto = false;
}

function turn(m) {
  m.vertical = !m.vertical;
  fit(m);
}

function copy(m, cx) {
  const picture = m.picture;
  if (!picture?.cards.length) return;
  try {
    cx.write_to_clipboard(mermaid(picture));
    m.note = { text: `Copied ${picture.cards.length} as Mermaid. Paste it into a document or a pull request.` };
  } catch (error) {
    m.note = { text: `Copy failed: ${bounded(error?.message ?? error, 80)}. Try again with the window focused.`, bad: true };
  }
  cx.notify();
}

/** The next card that needs the person, after the selected one. */
function nextBlocked(m) {
  const waiting = (m.picture?.cards ?? []).filter((c) => stateOf(c.node) === "blocked");
  if (!waiting.length) return;
  const at = waiting.findIndex((c) => c.id === m.selected);
  select(m, waiting[(at + 1) % waiting.length].id);
}

function handleKey(m, event, cx) {
  const done = () => { cx.stop_propagation(); cx.notify(); };
  // Anything but the map itself holding the keyboard is the search field: its letters are words
  // being typed, not shortcuts.
  if (!m.focus.is_focused()) {
    if (event.key === "escape") {
      m.search.blur();
      m.focus.focus();
      done();
    } else if (event.key === "enter") {
      const hit = m.picture?.cards.find((c) => passes(c, filtersOf(m)));
      m.search.blur();
      m.focus.focus();
      if (hit) select(m, hit.id);
      done();
    }
    return;
  }
  const key = event.key;
  const char = event.key_char ?? key;
  if (key === "escape") {
    if (m.selected) m.selected = null;
    else if (filtering(m)) clearFilters(m);
    else if (props()?.overlay) closeOverlay(props().overlay);
    else return;
    done();
  } else if (char === "/" || key === "/") {
    m.search.focus();
    done();
  } else if (["left", "right", "up", "down"].includes(key)) {
    const id = m.picture ? neighbour(m.picture, m.selected, key) : null;
    if (id) select(m, id);
    done();
  } else if (key === "enter") {
    const card = m.picture?.cards.find((c) => c.id === m.selected);
    if (card) goTo(card.node, { keepOpen: m.keepOpen });
    done();
  } else if (key === "f") {
    fit(m);
    done();
  } else if (key === "n") {
    nextBlocked(m);
    done();
  } else if (key === "t") {
    turn(m);
    done();
  } else if (key === "c" && !event.modifiers?.control) {
    copy(m, cx);
    done();
  } else if (char === "+" || key === "=" || key === "+") {
    zoomBy(m, 1.2);
    saveMap(m);
    done();
  } else if (key === "-") {
    zoomBy(m, 1 / 1.2);
    saveMap(m);
    done();
  } else if (key === "0") {
    zoomBy(m, 1 / m.at.zoom);
    saveMap(m);
    done();
  }
}

function clearFilters(m) {
  m.state = null;
  m.machine = undefined;
  m.group = null;
  m.search.set_value("");
}

function programIcon(node, size, t) {
  if (node.kind === "crew") return svg(icon("crew")).size(size).flex_none().text_color(t.muted);
  const p = node.program;
  if (!p?.icon) return svg(chrome("terminal")).size(size).flex_none().text_color(t.muted);
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(t.foreground) : image(p.icon).size(size).flex_none();
}

function isLead(card) {
  return card.node.role === "lead" || (card.depth === 0 && card.kids.length > 0 && card.node.kind !== "crew");
}

function cardElement(m, t, card, ctx) {
  const { zoom } = m.at;
  const node = card.node;
  const state = stateOf(node);
  const lead = isLead(card);
  const blocked = state === "blocked";
  const selected = m.selected === card.id;
  const full = zoom >= ZOOM.full;
  const mini = zoom < ZOOM.compact;
  const px = (v) => v * zoom;
  const font = (v) => Math.max(10, v * zoom);
  const base = t.background;
  const fill = blocked ? mix(base, t.blocked, 0.17) : lead ? mix(base, t.accent, 0.08) : card.solo || state === "idle" ? mix(base, t.popover, 0.5) : mix(base, t.foreground, 0.025);
  const edge = selected ? t.accent : blocked ? t.blocked : lead ? mix(t.background, t.accent, 0.55) : mix(t.background, t.foreground, 0.13);
  const faded = !passes(card, ctx.filters) ? 0.16 : state === "idle" && !blocked && !selected && !lead ? 0.66 : 1;
  const name = displayNameOf(node);
  const doing = doingOf(node);
  const since = sinceText(node, ctx.now);
  const extra = [ctx.shared.has(name) ? node.id : null, node.machine !== card.machine ? node.machine ?? "this computer" : null].filter(Boolean);
  const meta = [since, ...extra].filter(Boolean).join(" \u00b7 ");
  const tag = lead ? "lead" : node.role && !redundantRole(name, node.role) ? bounded(node.role, 18) : node.edge === "orphan" ? "parent ended" : null;

  const title = h_flex().w_full().min_w(0).gap(px(6)).items_center()
    .when(!mini, (el) => el.child(programIcon(node, Math.max(11, px(15)), t)))
    .child(div().flex_1().min_w(0).truncate().text_size(mini ? 10 : font(12.5)).font_medium()
      .when(lead || blocked, (d) => d.font_semibold())
      .text_color(state === "done" || state === "idle" ? t.muted : t.foreground).child(bounded(name, 48)))
    .when(full && blocked, (el) => el.child(
      div().h(px(17)).px(px(6)).flex().flex_none().items_center().rounded(px(5)).bg(t.blocked)
        .text_color(t.background).text_size(font(10.5)).font_semibold().child("Needs you")))
    .when(!mini && !(full && blocked), (el) => el.child(statusDot(t, state)));

  const body = v_flex().size_full().min_w(0).justify_center().gap(px(2)).pl(px(lead ? 12 : 10)).pr(px(8)).child(title);
  if (!mini && !card.solo && full) {
    body.child(div().w_full().truncate().text_size(font(11)).text_color(blocked ? t.foreground : t.muted).child(doing || STATE_WORDS[state]));
    body.child(h_flex().w_full().min_w(0).gap(px(6)).items_center().text_size(font(10.5)).text_color(t.dim)
      .when(Boolean(tag), (el) => el.child(div().flex_none().px(px(5)).rounded(px(4))
        .bg(alpha(lead ? t.accent : t.foreground, lead ? 0.18 : 0.08)).text_color(lead ? t.accent : t.muted).child(tag)))
      .child(div().flex_1().min_w(0).truncate().child(meta)));
  } else if (!mini && card.h * zoom >= 38) {
    const line = card.solo && full ? [doing, ...extra, since].filter(Boolean).join(" \u00b7 ")
      : blocked ? ["Needs you", ...extra].join(" \u00b7 ") : [doing || since || STATE_WORDS[state], ...extra].filter(Boolean).join(" \u00b7 ");
    body.child(div().w_full().truncate().text_size(font(10.5)).text_color(blocked ? t.foreground : t.dim).child(line));
  }

  return div().id(`map-card-${card.id}`).absolute().left(card.x * zoom + m.at.x).top(card.y * zoom + m.at.y)
    .w(card.w * zoom).h(card.h * zoom).overflow_hidden().rounded(Math.max(4, px(10))).bg(mini && state === "working" ? mix(base, t.working, 0.18) : fill)
    .border(selected || blocked ? 2 : 1).border_color(edge).opacity(faded).cursor_pointer()
    .hover((s) => s.border_color(selected || blocked ? edge : t.accent))
    .tooltip(bounded([name, node.id, node.role, STATE_WORDS[state], doing].filter(Boolean).join(" \u00b7 "), 200))
    .accessibility_label(bounded(`${name}, ${STATE_WORDS[state]}`, 80))
    .on_click((event, cx) => {
      cx.stop_propagation();
      if (m.dragged) return;
      select(m, card.id);
      m.focus.focus();
      if (event.click_count >= 2) goTo(node, { keepOpen: m.keepOpen });
      cx.notify();
    })
    .when(lead, (el) => el.child(div().absolute().left(0).top(0).h_full().w(Math.max(2, px(3.5))).bg(t.accent)))
    .child(body);
}

/** The curves, one painted path for each colour, so sixty edges cost the same few elements. */
function edgeElements(m, t, picture, box, filters) {
  const byId = new Map(picture.cards.map((c) => [c.id, c]));
  const { zoom, x, y } = m.at;
  const kinds = {
    parent: { colour: mix(t.background, t.foreground, 0.26), width: 1.5 },
    crew: { colour: mix(t.background, t.foreground, 0.26), width: 1.5, dash: [5, 4] },
    faint: { colour: mix(t.background, t.foreground, 0.08), width: 1.5 },
    working: { colour: t.working, width: 2, pulse: true },
    blocked: { colour: t.blocked, width: 2 },
  };
  const paths = new Map();
  for (const edge of picture.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;
    const c = curve(from, to, picture.vertical).map((v, i) => v * zoom + (i % 2 ? y : x));
    if (Math.max(c[0], c[6]) < 0 || Math.min(c[0], c[6]) > box.w || Math.max(c[1], c[7]) < 0 || Math.min(c[1], c[7]) > box.h) continue;
    const dim = !passes(to, filters);
    const state = stateOf(to.node);
    const kind = dim ? "faint" : state === "blocked" ? "blocked" : edge.crew ? "crew" : "parent";
    const add = (key) => {
      let path = paths.get(key);
      if (!path) {
        path = PathBuilder.stroke(kinds[key].width);
        if (kinds[key].dash) path.dash_array(kinds[key].dash);
        paths.set(key, path);
      }
      path.move_to(c[0], c[1]).cubic_bezier_to(c[6], c[7], c[2], c[3], c[4], c[5]);
    };
    add(kind);
    // A breathing overlay on the line to an agent at work. It is left off when zoomed far out.
    if (!dim && state === "working" && zoom >= ZOOM.compact) add("working");
  }
  return Object.keys(kinds).filter((key) => paths.has(key)).map((key) => {
    const layer = div().id(`map-edges-${key}`).absolute().left(0).top(0).size_full()
      .child(globalThis.window.paint_path(paths.get(key).build(), kinds[key].colour).absolute().left(0).top(0).size_full());
    return kinds[key].pulse ? layer.loop("opacity", { from: 0.15, to: 0.9, period: 2000 }) : layer;
  });
}

function frameElements(m, t, picture, box) {
  const { zoom, x, y } = m.at;
  const out = [];
  for (const band of picture.bands) {
    const down = band.state === "unavailable";
    // Text has a least size, so far out a heading is taller than its place. It grows upwards, into
    // the space above, and never down over the frames.
    const tall = Math.max(16, SIZE.machine * zoom - 8);
    const top = (band.y + SIZE.machine - 8) * zoom + y - tall;
    const left = band.x * zoom + x;
    out.push(h_flex().id(`map-band-${band.machine ?? ""}`).absolute().left(left).top(top).w(Math.max(band.w * zoom, 260)).h(tall)
      .gap(7).items_center().text_size(Math.max(11, 13 * zoom))
      .child(svg(chrome(band.machine === null ? "monitor" : "server")).size(Math.max(11, 14 * zoom)).flex_none().text_color(down ? t.working : t.muted))
      .child(div().flex_none().font_semibold().child(bounded(band.machine ?? "this computer", 40)))
      .when(down, (el) => el.child(badge(t, "not answering", t.working)))
      .child(div().flex_1().h(1).bg(t.border)));
    if (band.empty) {
      out.push(div().id(`map-band-empty-${band.machine ?? ""}`).absolute().left(left).top(top + tall + 6).text_size(11).text_color(t.dim)
        .child("Its agents cannot be listed until it answers again."));
    }
  }
  for (const group of picture.groups) {
    if (!onView(group, m.at, box.w, box.h)) continue;
    const left = group.x * zoom + x;
    const top = group.y * zoom + y;
    const on = m.group === group.key;
    const heading = h_flex().id(`map-title-${group.key}`).h(Math.max(14, SIZE.title * zoom)).gap(6).items_center().flex_none()
      .px(group.solo ? 0 : Math.max(6, SIZE.pad * zoom)).text_size(Math.max(10, 12 * zoom)).cursor_pointer()
      .tooltip(on ? "Show every crew again" : `Show only ${group.title}`)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); m.group = on ? null : group.key; cx.notify(); })
      .child(div().min_w(0).truncate().font_semibold().text_color(on ? t.accent : t.foreground).child(group.title))
      .when(Boolean(group.sub), (el) => el.child(div().min_w(0).truncate().text_color(t.dim).child(group.sub)))
      .child(div().flex_none().text_color(t.dim).child(`${group.count}`))
      .when(group.blocked > 0, (el) => el.child(div().flex_none().text_color(t.blocked).font_semibold().child(`${group.blocked} waiting`)));
    out.push(group.solo
      ? div().id(`map-group-${group.key}`).absolute().left(left).top((group.y + group.h) * zoom + y - Math.max(14, SIZE.title * zoom)).child(heading)
      : v_flex().id(`map-group-${group.key}`).absolute().left(left).top(top).w(group.w * zoom).h(group.h * zoom).overflow_hidden()
        .rounded(Math.max(6, 14 * zoom)).bg(mix(t.popover, t.foreground, 0.018))
        .border(1).border_color(group.blocked > 0 ? mix(t.popover, t.blocked, 0.45) : on ? t.accent : t.border)
        .child(heading));
  }
  return out;
}

function field(t, label, value, mono = false) {
  if (!value) return null;
  return h_flex().flex_none().gap(8).items_start().text_size(11.5)
    .child(div().w(74).flex_none().text_color(t.dim).child(label))
    .child(div().flex_1().min_w(0).text_color(t.foreground).when(mono, (el) => el.text_size(11)).child(value));
}

function link(m, t, id, card) {
  return h_flex().id(id).flex_none().h(22).px(6).gap(6).items_center().rounded(5).cursor_pointer().text_size(11.5)
    .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); select(m, card.id); cx.notify(); })
    .child(statusDot(t, stateOf(card.node), 6))
    .child(div().flex_1().min_w(0).truncate().child(bounded(displayNameOf(card.node), 40)));
}

function detail(m, t, card, ctx) {
  const node = card.node;
  const byId = new Map(ctx.picture.cards.map((c) => [c.id, c]));
  const state = stateOf(node);
  const colour = { blocked: t.blocked, working: t.working, done: t.done }[state] ?? t.muted;
  const lead = leadOf(node, ctx.forest.byId);
  const parent = card.parent ? byId.get(card.parent) : null;
  const kids = card.kids.map((id) => byId.get(id)).filter(Boolean);
  // Herdr's and the core's own bookkeeping labels say nothing a person set.
  const labels = Object.entries(node.labels ?? {}).filter(([key]) => !["crew.role", "crew.run", "crew.lead", "where"].includes(key) && !key.startsWith("herdr."));
  const where = [node.spaceName, node.tabName].filter(Boolean).join(" / ");
  const started = typeof node.created === "number" ? `${fmtAge(node.created, ctx.now)} ago` : "";

  return v_flex().id("map-detail").absolute().right(0).top(0).h_full().w(DETAIL_W).bg(t.popover).border_l(1).border_color(t.border)
    .on_mouse_down("left", stop)
    .on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .child(h_flex().flex_none().pl(14).pr(8).pt(10).gap(8).items_center()
      .child(programIcon(node, 18, t))
      .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(bounded(displayNameOf(node), 48)))
      .child(iconButton(t, "map-detail-close", "x", "Close the detail", (cx) => { m.selected = null; cx.notify(); })))
    .child(h_flex().flex_none().px(14).pt(4).pb(8).gap(6).items_center()
      .child(badge(t, STATE_WORDS[state], colour))
      .child(div().text_size(11).text_color(t.dim).child(sinceText(node, ctx.now))))
    .child(v_flex().id("map-detail-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).pb(8).gap(5)
      .when(Boolean(doingOf(node)), (el) => el.child(div().flex_none().pb(6).text_size(12).child(doingOf(node))))
      .children([
        field(t, "Role", node.role ? bounded(node.role, 40) : ""),
        field(t, "Crew", node.run ? bounded(node.run, 40) : ""),
        field(t, "Machine", bounded(node.machine ?? "this computer", 40)),
        field(t, "Space / tab", bounded(where, 60)),
        field(t, "Folder", bounded(node.cwd, 160), true),
        field(t, "Program", bounded(node.program?.name, 40)),
        field(t, "Started", started),
        field(t, "Address", bounded(node.kind === "crew" ? "" : node.id, 40), true),
        field(t, "Note", node.edge === "orphan" ? "Its parent has ended" : node.edge === "crew" ? "Placed by its crew labels" : ""),
      ].filter(Boolean))
      .when(Boolean(parent), (el) => el.child(div().flex_none().pt(8).text_size(11).text_color(t.dim).child("Started by"))
        .child(link(m, t, "map-parent", parent)))
      .when(kids.length > 0, (el) => el.child(div().flex_none().pt(8).text_size(11).text_color(t.dim).child(`Under it (${kids.length})`))
        .children(kids.slice(0, KIDS_SHOWN).map((kid) => link(m, t, `map-kid-${kid.id}`, kid)))
        .when(kids.length > KIDS_SHOWN, (e) => e.child(div().flex_none().px(6).text_size(11).text_color(t.dim).child(`and ${kids.length - KIDS_SHOWN} more`))))
      .when(labels.length > 0, (el) => el.child(div().flex_none().pt(8).text_size(11).text_color(t.dim).child("Labels"))
        .children(labels.slice(0, LABELS_SHOWN).map(([key, value]) => div().flex_none().truncate().text_size(11).text_color(t.muted)
          .child(bounded(`${key}=${value}`, 60))))))
    .child(h_flex().flex_none().px(12).py(10).gap(6).flex_wrap().border_t(1).border_color(t.border)
      .when(node.kind !== "crew", (el) => el.child(button(t, "map-go", "Go to terminal", () => goTo(node, { keepOpen: m.keepOpen }), { strong: true, tip: "Enter, or double-click the card" })))
      .when(Boolean(lead) && lead.kind !== "crew", (el) => el.child(button(t, "map-go-lead", "Go to lead", () => goTo(lead, { keepOpen: m.keepOpen }),
        { tip: bounded(`Go to ${displayNameOf(lead)}`, 60) })))
      .when(node.kind !== "crew", (el) => el.child(button(t, "map-address", "Copy address", (cx) => {
        cx.write_to_clipboard(node.id);
        m.note = { text: `Copied ${bounded(node.id, 40)}` };
        cx.notify();
      }))));
}

function stateChips(m, t, picture) {
  const colours = { blocked: t.blocked, working: t.working, done: t.done, idle: t.idle ?? t.dim };
  return SIGNAL_STATES.map((state) => {
    const count = picture.cards.filter((c) => stateOf(c.node) === state).length;
    if (!count && m.state !== state) return null;
    const on = m.state === state;
    const urgent = state === "blocked";
    return h_flex().id(`map-state-${state}`).h(22).px(8).gap(6).flex_none().items_center().rounded(11).text_size(11).cursor_pointer()
      .bg(on ? t.selected : urgent ? alpha(t.blocked, 0.16) : alpha(t.selected, 0)).text_color(urgent ? t.blocked : on ? t.foreground : t.muted)
      .when(urgent, (el) => el.font_semibold())
      .hover((s) => s.bg(t.hover)).tooltip(on ? "Show every state again" : `Show only ${STATE_WORDS[state].toLowerCase()}`)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        m.state = on ? null : state;
        if (!on && urgent) nextBlocked(m);
        cx.notify();
      })
      .child(div().size(7).rounded_full().bg(colours[state]))
      .child(`${STATE_WORDS[state]} ${count}`);
  }).filter(Boolean);
}

function header(m, t, picture, data, inWindow, windowWidth) {
  const agents = picture.cards.filter((c) => c.node.kind !== "crew").length;
  const crews = picture.groups.filter((g) => !g.solo).length;
  const places = picture.bands.length;
  const summary = [`${agents} agent${agents === 1 ? "" : "s"}`, crews ? `${crews} crew${crews === 1 ? "" : "s"}` : null,
    places > 1 ? `${places} machines` : null].filter(Boolean).join(" \u00b7 ");
  const query = m.search.value();
  const matching = filtering(m) ? picture.cards.filter((c) => passes(c, filtersOf(m))).length : null;
  const group = picture.groups.find((g) => g.key === m.group);
  if (m.group && !group) m.group = null;
  const machines = picture.bands.map((b) => b.machine);

  return v_flex().flex_none().h(HEADER_H).border_b(1).border_color(t.border)
    .child(h_flex().flex_none().h(44).pl(14).pr(8).gap(4).items_center()
      .child(svg(icon("map")).size(15).flex_none().mr(4).text_color(t.accent))
      .child(div().flex_none().text_size(13.5).font_semibold().child("Agent map"))
      .child(div().flex_1().min_w(0).truncate().px(8).text_size(11.5).text_color(t.dim).child(windowWidth >= 820 || !inWindow ? summary : ""))
      .child(div().id("map-search").w(210).flex_shrink(1).min_w(90).h(26).px(8).mr(6).flex().items_center().gap(6).rounded(7).border_1()
        .border_color(query ? t.accent : t.border).bg(t.raised).cursor_text()
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); m.search.focus(); })
        .child(svg(chrome("search")).size(12).flex_none().text_color(t.dim))
        .child(Input.new(m.search).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(iconButton(t, "map-out", "minus", "Zoom out (- or Ctrl+scroll)", (cx) => { zoomBy(m, 1 / 1.2); saveMap(m); cx.notify(); }))
      .child(div().id("map-zoom").w(40).h(24).flex().flex_none().items_center().justify_center().rounded(6).text_size(11).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip("Back to 100% (0)").on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); zoomBy(m, 1 / m.at.zoom); saveMap(m); cx.notify(); })
        .child(`${Math.round(m.at.zoom * 100)}%`))
      .child(iconButton(t, "map-in", "plus", "Zoom in (+ or Ctrl+scroll)", (cx) => { zoomBy(m, 1.2); saveMap(m); cx.notify(); }))
      .child(iconButton(t, "map-fit", icon("fit"), "Fit and tidy (F)", (cx) => { fit(m); cx.notify(); }, { on: m.auto }))
      .child(iconButton(t, "map-turn", icon("turn"), m.vertical ? "Draw left to right (T)" : "Draw top down (T)", (cx) => { turn(m); cx.notify(); }))
      .child(iconButton(t, "map-copy", icon("copy"), "Copy as Mermaid (C)", (cx) => copy(m, cx)))
      .when(inWindow, (el) => el
        .child(iconButton(t, "map-pin", "pin", m.keepOpen ? "Stays open after going to a terminal" : "Keep the map open after going to a terminal",
          (cx) => { m.keepOpen = !m.keepOpen; saveMap(m); cx.notify(); }, { on: m.keepOpen }))
        .child(iconButton(t, "map-close", "x", "Close (Esc)", () => closeOverlay(props().overlay)))))
    .child(h_flex().flex_none().h(31).px(10).gap(4).items_center().overflow_hidden()
      .children(stateChips(m, t, picture))
      .when(machines.length > 1, (el) => el
        .child(div().w(1).h(14).mx(4).flex_none().bg(t.border))
        .children(machines.map((name) => chip(t, `map-machine-${name ?? ""}`, bounded(name ?? "this computer", 24), m.machine === name, (cx) => {
          m.machine = m.machine === name ? undefined : name;
          const band = picture.bands.find((b) => b.machine === name);
          if (m.machine !== undefined && band) {
            m.at = reveal(m.at, { x: band.x, y: band.y, w: 1, h: band.h }, canvasSize(m, inWindow).w, canvasSize(m, inWindow).h);
            m.auto = false;
          }
          cx.notify();
        }, { tip: "Show only this machine" }))))
      .when(Boolean(group), (el) => el.child(chip(t, "map-group-on", bounded(`crew: ${group.title}`, 32), true, (cx) => { m.group = null; cx.notify(); }, { tip: "Show every crew again" })))
      .when(matching !== null, (el) => el
        .child(div().flex_none().pl(6).text_size(11).text_color(t.dim).child(`${matching} of ${picture.cards.length}`))
        .child(chip(t, "map-clear", "Clear", false, (cx) => { clearFilters(m); cx.notify(); }, { tip: "Clear the filters (Esc)" })))
      .child(div().flex_1().min_w(0).truncate().pl(8).text_right().text_size(11)
        .text_color(m.note?.bad ? t.blocked : data.down.length ? t.working : t.dim)
        .child(m.note?.text ?? (data.down.length ? bounded(`Not answering: ${data.down.join(", ")}`, 60) : ""))));
}

export function renderMap(m, cx) {
  const t = theme();
  const inWindow = Boolean(props()?.overlay);
  const now = Date.now();
  const data = collect();
  const size = windowSize(m);
  const box = canvasSize(m, inWindow);
  const picture = layoutMap(data.forest, { vertical: m.vertical, machines: data.states, view: box, hint: m.hint });
  m.hint = picture.hint;
  m.picture = picture;

  // Until the person moves the view it stays fitted: to the window, and to what is in it.
  const shape = `${Math.round(box.w)}x${Math.round(box.h)}:${picture.w}x${picture.h}`;
  if (m.auto && picture.cards.length && m.fitted !== shape) {
    m.at = fitView(picture, box.w, box.h);
    m.fitted = shape;
  } else if (!m.auto && picture.cards.length) {
    m.at = keepNear(m.at, picture, box.w, box.h);
  }
  const chosen = picture.cards.find((c) => c.id === m.selected) ?? null;
  if (!chosen) m.selected = null;
  // Read once a draw: the search text is a call into Herdr, and every card and curve asks.
  const ctx = { now, picture, forest: data.forest, shared: sharedNames(picture.cards), filters: filtersOf(m) };
  const end = (cx) => {
    if (m.drag || m.resize) saveMap(m);
    m.drag = null;
    m.resize = null;
    cx.notify();
  };
  const here = focused()?.terminal ?? null;

  const canvas = div().id("map-canvas").relative().flex_1().min_h(0).w_full().overflow_hidden().bg(t.popover)
    .on_mouse_down("left", (event, cx) => {
      cx.stop_propagation();
      m.note = null;
      m.focus.focus();
      m.dragged = false;
      m.drag = { x: event.position.x, y: event.position.y, from: m.at };
    })
    .on_scroll_wheel((event, cx) => {
      cx.stop_propagation();
      const scale = appZoom();
      if (event.modifiers?.control || event.modifiers?.platform) {
        const at = event.local_position ? { x: event.local_position.x / scale, y: event.local_position.y / scale } : null;
        zoomBy(m, Math.exp(Math.max(-120, Math.min(120, event.delta.y)) / 400), at);
      } else {
        const sideways = event.modifiers?.shift && !event.delta.x;
        m.at = { zoom: m.at.zoom, x: m.at.x + (sideways ? event.delta.y : event.delta.x) / scale, y: m.at.y + (sideways ? 0 : event.delta.y) / scale };
        m.auto = false;
      }
      saveSoon(m, cx);
      cx.notify();
    })
    .on_pinch((event, cx) => {
      cx.stop_propagation();
      const scale = appZoom();
      zoomBy(m, 1 + event.delta, event.local_position ? { x: event.local_position.x / scale, y: event.local_position.y / scale } : null);
      saveSoon(m, cx);
      cx.notify();
    })
    .on_size_change((next, cx) => {
      if (!m.canvas || Math.abs(next.width - m.canvas.w) >= 1 || Math.abs(next.height - m.canvas.h) >= 1) {
        m.canvas = { w: next.width, h: next.height };
        // The map opens ready for the arrow keys. The first layout is the first chance: focus
        // cannot move while the view is being described.
        if (!m.taken) {
          m.taken = true;
          m.focus.focus();
        }
        cx.notify();
      }
    });

  if (!picture.cards.length && !picture.bands.length) {
    canvas.child(v_flex().size_full().child(empty(t, { icon: icon("map"), title: "No agents running", hint: "Start an agent in any space and it appears here." })));
  } else {
    canvas
      .children(frameElements(m, t, picture, box))
      .children(edgeElements(m, t, picture, box, ctx.filters))
      // Only what is on screen is described, so a large estate zoomed in stays quick.
      .children(picture.cards.filter((card) => onView(card, m.at, box.w, box.h)).map((card) => {
        const element = cardElement(m, t, card, ctx);
        // The terminal Herdr has focused, so the person can find where they are.
        return card.id === here ? element.child(div().absolute().right(3).bottom(3).size(5).rounded_full().bg(t.accent)) : element;
      }));
  }
  // Panned or zoomed away from everything: say so, and give the way back.
  if (picture.cards.length && !picture.cards.some((card) => onView(card, m.at, box.w, box.h))) {
    canvas.child(div().absolute().top(12).left(0).w_full().flex().justify_center()
      .child(button(t, "map-lost", "Nothing in view: fit the map", (cx) => { fit(m); cx.notify(); }, { icon: icon("fit") })));
  }
  if (chosen) canvas.child(detail(m, t, chosen, ctx));

  return v_flex().id("agent-map").relative().overflow_hidden().bg(t.popover).text_color(t.foreground).text_size(12)
    .when(inWindow, (el) => el.w(size.w).h(size.h))
    .when(!inWindow, (el) => el.size_full().min_h(0))
    .track_focus(m.focus)
    .on_key_down((event, cx) => handleKey(m, event, cx))
    .on_window_mouse_move((event, cx) => {
      const held = m.drag ?? m.resize;
      if (!held) return;
      // Released outside the window: no release event came, so the drag ends here.
      if (event.pressed_button !== "left") return end(cx);
      const scale = appZoom();
      const dx = (event.position.x - held.x) / scale;
      const dy = (event.position.y - held.y) / scale;
      if (m.resize) {
        m.w = Math.max(WINDOW.minW, m.resize.w + dx * m.resize.by);
        m.h = Math.max(WINDOW.minH, m.resize.h + dy * m.resize.by);
        m.canvas = null;
      } else if (m.dragged || Math.abs(dx) + Math.abs(dy) > 4) {
        m.dragged = true;
        m.auto = false;
        m.at = { zoom: held.from.zoom, x: held.from.x + dx, y: held.from.y + dy };
      }
      cx.notify();
    })
    .on_window_mouse_up("left", (_e, cx) => end(cx))
    .child(header(m, t, picture, data, inWindow, size.w))
    .child(canvas)
    .when(inWindow, (el) => el.child(div().id("map-grip").absolute().right(0).bottom(0).size(18).flex().items_center().justify_center()
      .cursor_nwse_resize().tooltip("Drag to resize")
      .on_mouse_down("left", (event, cx) => {
        cx.stop_propagation();
        // A window nobody has moved is centred and grows both ways, so its corner follows the
        // pointer only at twice the distance. One that was dragged keeps its top left corner.
        const app = globalThis.window?.viewport_size?.();
        const centred = app?.width > 0 && Math.abs(event.position.x - (app.width + size.w * appZoom()) / 2) < 24;
        m.resize = { x: event.position.x, y: event.position.y, w: size.w, h: size.h, by: centred ? 2 : 1 };
      })
      .child(svg(icon("grip")).size(12).text_color(t.dim))));
}

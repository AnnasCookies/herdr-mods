// The look every personal panel shares: one header, one button, one chip, one meter, one empty state.
//
// A Herdr mod can only import from its own folder, so each mod that uses this carries a copy as
// `mods/<name>/kit.js`. This file is the original: change it here, then run
// `bun scripts/herdr-app-kit.ts --apply`. A test fails when a copy differs.
//
// The measurements are Herdr's own. Its Files and Changes panels, docked, sit straight on the sheet
// with a 32px header, 12.5px medium text and no line beneath, so a panel that follows this file
// looks like one of them rather than like a box inside the window.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, layout, openOverlay, panes, focused, props, window } from "herdr";

/** Text sizes, px. Nothing in a panel is smaller than `micro`. */
export const TEXT = { title: 12.5, body: 12, small: 11, micro: 10.5 };
/** Side padding of a panel's rows and header, px. */
export const PAD = 14;
export const HEADER_H = 32;

const ICON = "mods/workspace-chrome";
export const stop = (_event, cx) => cx.stop_propagation();

/** `#rrggbb` (or `#rrggbbaa`) at an opacity from 0 to 1. */
export function alpha(colour, opacity) {
  const hex = String(colour ?? "#000000").slice(0, 7);
  return hex + Math.round(Math.min(1, Math.max(0, opacity)) * 255).toString(16).padStart(2, "0");
}

/** The colour a percentage is drawn in: calm until 70, then `working`, then `blocked` from 90. */
export function levelColour(t, pct) {
  return pct >= 90 ? t.blocked : pct >= 70 ? t.working : t.accent;
}

function holds(node, name) {
  if (node?.type === "block" && node.content?.mod === name) return true;
  return (node?.children ?? []).some((child) => holds(child, name));
}

function drawn(node, name, path = []) {
  if (!node) return false;
  const here = [...path, node];
  if (node.type === "block" && node.content?.mod === name) {
    return here.every((n, i) => !n.hidden && (n.type !== "stack" || !here[i + 1] || n.active === here[i + 1].id));
  }
  return (node.children ?? []).some((child) => drawn(child, name, here));
}

/**
 * Whether this copy of the mod called `name` is on screen: as a window, a pane of the shown tab, or
 * a layout block that is not hidden. Herdr keeps a hidden copy's timers running, so a mod that
 * polls asks this first.
 */
export function onScreen(name) {
  if (window()?.visible === false) return false;
  const p = props();
  if (p?.overlay) return true;
  const own = p?.pane ? panes().find((pane) => pane.pane === p.pane) : null;
  if (own) return own.tab === focused()?.tab;
  const root = layout();
  return holds(root, name) ? drawn(root, name) : true;
}

/** The panel itself. In a window it takes the popover colour, docked it lets the sheet show. */
export function panel(t, id) {
  return v_flex().id(id).size_full().min_h(0).overflow_hidden()
    .bg(props()?.overlay ? t.popover : t.background).text_color(t.foreground).text_size(TEXT.body);
}

/** A square icon button. `on` marks a switch that is on. */
export function iconButton(t, id, icon, label, action, { on = false, disabled = false, size = 24 } = {}) {
  return div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(6)
    .text_color(disabled ? alpha(t.dim, 0.5) : on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected))
    .accessibility_label(label).tooltip(label).on_mouse_down("left", stop)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((event, cx) => { cx.stop_propagation(); action(cx, event); }))
    .child(svg(icon.includes("/") ? icon : `${ICON}/${icon}.svg`).size(14));
}

/** A text button. `strong` is for the one main action of a view. */
export function button(t, id, label, action, { strong = false, disabled = false, icon = null, tip = null } = {}) {
  return h_flex().id(id).h(24).px(9).gap(5).flex_none().items_center().rounded(6).text_size(TEXT.small)
    .bg(disabled ? t.raised : strong ? t.accent : t.raised)
    .text_color(disabled ? t.dim : strong ? t.accent_foreground : t.foreground)
    .accessibility_label(label).when(Boolean(tip), (el) => el.tooltip(tip)).on_mouse_down("left", stop)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => (strong ? s.opacity(0.88) : s.bg(t.hover)))
      .on_click((event, cx) => { cx.stop_propagation(); action(cx, event); }))
    .when(Boolean(icon), (el) => el.child(svg(icon.includes("/") ? icon : `${ICON}/${icon}.svg`).size(12)))
    .child(label);
}

/** One of a row of choices; the chosen one is filled. Use `segments` when exactly one is on. */
export function chip(t, id, label, on, action, { tip = null } = {}) {
  return div().id(id).h(22).px(9).flex().items_center().flex_none().rounded(11).text_size(TEXT.small).cursor_pointer()
    .bg(on ? t.selected : alpha(t.selected, 0)).text_color(on ? t.foreground : t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).when(Boolean(tip), (el) => el.tooltip(tip))
    .on_mouse_down("left", stop).on_click((event, cx) => { cx.stop_propagation(); action(cx, event); }).child(label);
}

/** A choice between views: `items` is `[[id, label], …]` and exactly one is on. */
export function segments(t, id, items, current, pick) {
  return h_flex().id(id).h(26).p(2).gap(2).flex_none().items_center().rounded(8).bg(t.raised)
    .children(items.map(([key, label]) => div().id(`${id}-${key}`).h(22).px(9).flex().items_center().flex_none().rounded(6)
      .text_size(TEXT.small).cursor_pointer()
      .when(key === current, (el) => el.bg(t.background).text_color(t.foreground).font_medium().shadow_xs())
      .when(key !== current, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
      .on_mouse_down("left", stop).on_click((_event, cx) => { cx.stop_propagation(); pick(key, cx); }).child(label)));
}

/**
 * The 32px header. `note` is quiet text at the right, `actions` are iconButtons. The pop-out or
 * close button is always last and always the same, so it is where the hand expects it.
 */
export function header(t, { name, title, note = null, actions = [], popOut = { width: 720, height: 640 } }) {
  const overlay = props()?.overlay;
  return h_flex().flex_none().h(HEADER_H).pl(PAD).pr(8).gap(4).items_center().text_size(TEXT.title)
    .child(div().flex_none().font_medium().child(title))
    .child(div().flex_1().min_w(0).truncate().px(6).text_right().text_size(TEXT.small).text_color(t.dim).child(note ?? ""))
    .children(actions)
    .when(!overlay && Boolean(popOut), (el) => el.child(iconButton(t, `${name}-pop`, `mods/${name}/pop-out.svg`, `Open ${title} in a window`,
      () => openOverlay({ mod: name, kind: "window", key: name, ...popOut }))))
    .when(Boolean(overlay), (el) => el.child(iconButton(t, `${name}-close`, "x", "Close", () => closeOverlay(overlay))));
}

/** A quiet heading over a group of rows, with an optional count or total at the right. */
export function section(t, id, label, right = null) {
  return h_flex().id(id).flex_none().h(24).px(PAD).gap(6).items_center().text_size(TEXT.small).text_color(t.dim)
    .child(div().flex_1().min_w(0).truncate().font_medium().child(label))
    .when(right !== null, (el) => el.child(div().flex_none().child(right)));
}

/** A thin bar from 0 to 100. `tick` marks a second value on the same scale, such as the time gone. */
export function meter(t, pct, colour, { height = 5, tick = null } = {}) {
  const wide = Math.min(100, Math.max(0, Number(pct) || 0));
  return div().relative().flex_1().min_w(0).h(height + 4)
    .child(div().absolute().top(2).left(0).w("100%").h(height).rounded(height / 2).bg(t.raised))
    .when(wide > 0, (el) => el.child(div().absolute().top(2).left(0).h(height).min_w(height).rounded(height / 2).bg(colour).w(`${wide}%`).transition("width", 300)))
    .when(tick !== null, (el) => el.child(div().absolute().top(0).left(`${Math.min(99, Math.max(0, tick))}%`).w(2).h(height + 4).rounded(1).bg(alpha(t.foreground, 0.55))));
}

/** The status mark Herdr's agents list uses: a turning ring, a filled dot, a hollow one. */
export function statusDot(t, status, size = 7) {
  const slot = div().size(14).flex_none().flex().items_center().justify_center();
  if (status === "working") return slot.child(svg(`${ICON}/spinner.svg`).size(12).text_color(t.working).spin(900));
  if (status === "blocked" || status === "error") return slot.child(div().size(size).rounded_full().bg(t.blocked));
  if (status === "done") return slot.child(div().size(size).rounded_full().bg(t.done));
  return slot.child(div().size(size).rounded_full().border(1.5).border_color(t.idle ?? t.dim));
}

/** A small label on a tint of its own colour: "Needs you", "lead", "2 behind". */
export function badge(t, label, colour = t.muted) {
  return div().h(17).px(6).flex().items_center().flex_none().rounded(5).bg(alpha(colour, 0.15)).text_size(TEXT.micro).font_medium().text_color(colour).child(label);
}

/** What a view says when it has nothing to show: what is empty, and what would fill it. */
export function empty(t, { icon = null, title, hint = null, action = null }) {
  return v_flex().flex_1().min_h(0).p(24).gap(6).items_center().justify_center()
    .when(Boolean(icon), (el) => el.child(svg(icon.includes("/") ? icon : `${ICON}/${icon}.svg`).size(22).mb(4).text_color(alpha(t.dim, 0.7))))
    .child(div().text_size(TEXT.body).text_color(t.muted).text_center().child(title))
    .when(Boolean(hint), (el) => el.child(div().max_w(280).text_size(TEXT.small).text_color(t.dim).text_center().child(hint)))
    .when(Boolean(action), (el) => el.child(div().mt(6).child(action)));
}

/** A line that needs reading: something failed, or a choice is waiting. */
export function notice(t, id, text, colour = t.working, action = null) {
  return h_flex().id(id).flex_none().mx(PAD - 6).my(4).px(8).py(6).gap(8).items_center().rounded(7).bg(alpha(colour, 0.1)).text_size(TEXT.small)
    .child(div().w(3).h(14).flex_none().rounded(2).bg(colour))
    .child(div().flex_1().min_w(0).text_color(t.foreground).child(text))
    .when(Boolean(action), (el) => el.child(action));
}

/** The style of a clickable row. Rows are inset 6px, so their hover fill has round ends inside the panel. */
export function row(t, id, { selected = false, height = 28 } = {}) {
  return h_flex().id(id).flex_none().h(height).mx(6).px(PAD - 6).gap(7).items_center().rounded(6).cursor_pointer()
    .when(selected, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).on_mouse_down("left", stop);
}

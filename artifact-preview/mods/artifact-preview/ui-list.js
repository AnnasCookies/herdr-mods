// The list side of Preview: one row shape for linked files, recent files and board pages, and the
// three views that use it. Decisions live in links.js and board.js.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { ago, fmtSize, kindOf } from "./artifacts.js";
import { badge, chip, iconButton, notice, row, section, PAD, TEXT } from "./kit.js";
import { btn } from "./ui-queue.js";
import { clean, nameOf, shortPath } from "./links.js";
import { boardTitle, REFUSED } from "./board.js";

export const ICON = "mods/artifact-preview";
const ROW_H = 40;

export function kindIcon(target) {
  const kind = kindOf(nameOf(target));
  const name = kind === "image" || kind === "svg" ? "image" : kind === "pdf" ? "pdf" : kind === "html" ? "html" : kind === "text" ? "code" : "doc";
  return `${ICON}/i-${name}.svg`;
}

/** Two lines: what it is, then where it is. Badges and age sit at the right. */
export function fileRow(t, id, { icon, title, sub, right = null, tags = [], tip, on = false, cursor = false, dim = false, onClick }) {
  return row(t, id, { selected: on || cursor, height: ROW_H })
    .tooltip(tip).accessibility_label(title)
    .on_click((_e, cx) => onClick(cx))
    .child(svg(icon).size(14).flex_none().text_color(dim ? t.dim : on ? t.foreground : t.muted))
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().text_size(TEXT.body).text_color(dim ? t.dim : t.foreground).child(title))
      .child(div().truncate().text_size(TEXT.micro).text_color(t.dim).child(sub)))
    .children(tags.map(([label, colour]) => badge(t, label, colour)))
    .when(Boolean(right), (el) => el.child(div().flex_none().text_size(TEXT.micro).text_color(t.dim).child(right)));
}

const list = (id, scroll) => v_flex().id(id).flex_1().min_h(0).py(2).gap(1).overflow_y_scrollbar().when(Boolean(scroll), (el) => el.track_scroll(scroll));
const quiet = (t, text) => div().px(PAD).py(8).text_size(TEXT.small).text_color(t.dim).child(text);

/** What the heading over the links says, so a list that isn't this terminal's never looks as if it is. */
export function scopeHeading(scope, machine, shared = false) {
  const where = machine ?? "this computer";
  if (scope === "terminal") return "Linked by this terminal";
  if (scope === "folder") return shared ? "Matched by folder: another agent like this one is here" : "Matched by folder";
  if (scope === "space") return "Nothing from this terminal. Latest in this space";
  return `Nothing from this terminal or space. Latest on ${where}`;
}

/**
 * The Links view. `rows` are `{ link, gone, fresh, onBoard, on }`. With nothing recorded anywhere
 * on the machine it says how links get here, and shows the recent files under it instead.
 */
export function renderLinks(t, {
  rows, scope, shared, machine, home, error, reading, windows, now, cursor, scroll, auto, recent, onOpen, onAuto, onRetry,
}) {
  const body = list("pv-links", scroll);
  if (windows && !machine) return body.child(quiet(t, "Links can't be read on Windows yet. Recent and Browse work for other machines."));
  const problem = error ? notice(t, "pv-links-error", error, t.blocked, iconButton(t, "pv-links-retry", `${ICON}/i-refresh.svg`, "Try again", onRetry)) : null;
  if (!rows.length) {
    if (reading) return body.child(quiet(t, "Reading links…"));
    return body
      .when(Boolean(problem), (el) => el.child(problem))
      .child(div().px(PAD).py(8).flex_none().text_size(TEXT.small).text_color(t.dim)
        .child("No links recorded yet. This list needs an agent hook that records linked files."))
      .child(section(t, "pv-links-recent", "Recent files instead"))
      .children(recent);
  }
  return v_flex().flex_1().min_h(0)
    .when(Boolean(problem), (el) => el.child(problem))
    .child(section(t, "pv-links-scope", scopeHeading(scope, machine, shared)))
    .child(body.children(rows.map((r, i) => {
      const tags = [];
      if (r.gone) tags.push(["Gone", t.blocked]);
      else if (r.fresh) tags.push(["New", t.accent]);
      if (r.onBoard === "same") tags.push(["On board", t.muted]);
      const where = shortPath(r.link.url ?? r.link.path, home, 56);
      const agent = scope === "space" || scope === "machine" ? `${r.link.harness} · ` : "";
      return fileRow(t, `pv-link-${i}`, {
        icon: kindIcon(r.link.target),
        title: r.link.label,
        sub: r.gone ? `${agent}No longer there · ${where}` : `${agent}${where}`,
        right: r.link.at ? ago(r.link.at / 1000, now) : null,
        tags,
        tip: r.link.target,
        on: r.on,
        cursor: i === cursor,
        dim: r.gone,
        onClick: (cx) => onOpen(r, cx),
      });
    })))
    .when(Boolean(auto), (el) => el.child(renderAuto(t, auto, onAuto)));
}

/** The per-space switch for pushing new links by itself. */
export function renderAuto(t, auto, onAuto) {
  return h_flex().flex_none().h(34).px(PAD).gap(8).items_center().border_t(1).border_color(t.border)
    .child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).text_color(t.muted).child("Auto-push links to board"))
    .child(chip(t, "pv-auto", auto.on ? "On" : "Off", auto.on, onAuto, {
      tip: "Pictures, PDF, Markdown and HTML up to 10 MB, while Preview is open. Anyone who can reach the board can read them.",
    }));
}

export function recentRows(t, files, { current, cursor, home, now, onOpen }) {
  return files.map((f, i) => fileRow(t, `pv-recent-${i}`, {
    icon: kindIcon(f.path),
    title: clean(f.name),
    sub: f.dir ? `${clean(f.dir, 80)} · ${fmtSize(f.size)}` : fmtSize(f.size),
    right: ago(f.mtime, now),
    tip: f.path,
    on: current?.path === f.path && (current?.machine ?? null) === (f.machine ?? null),
    cursor: i === cursor,
    onClick: (cx) => onOpen(f, cx),
  }));
}

export function renderRecent(t, { rows, folder, error, reading, scroll }) {
  const body = list("pv-recent", scroll);
  return v_flex().flex_1().min_h(0)
    .child(section(t, "pv-recent-folder", folder ?? "No folder"))
    .child(body
      .when(Boolean(error), (el) => el.child(notice(t, "pv-recent-error", error, t.blocked)))
      .when(!rows.length && !error, (el) => el.child(quiet(t, reading ? "Reading…" : "No pictures, Markdown, HTML or PDF changed here in the last 7 days.")))
      .children(rows));
}

export function renderBoard(t, {
  rows, more, error, reading, search, host, cursor, scroll, now, current, auto, skipped = [], onOpen, onAuto, onRefresh, onPushSkipped, onDismissSkipped,
}) {
  const body = list("pv-board", scroll);
  return v_flex().flex_1().min_h(0)
    .child(h_flex().flex_none().px(PAD - 6).py(4).gap(6).items_center()
      .child(div().flex_1().min_w(0).h(26).rounded(7).bg(t.raised).px(8)
        .child(Input.new(search).w_full().h_full().text_size(TEXT.body)))
      .child(iconButton(t, "pv-board-refresh", `${ICON}/i-refresh.svg`, "Read the board again", onRefresh)))
    .when(skipped.length > 0, (el) => el.child(v_flex().id("pv-skipped").flex_none().h(Math.min(150, 32 + skipped.length * 40)).overflow_y_scrollbar()
      .child(quiet(t, "Not pushed automatically"))
      .children(skipped.map((entry, i) => h_flex().flex_none().px(PAD).py(2).gap(6).items_center()
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(TEXT.small).text_color(t.muted).child(clean(nameOf(entry.path), 120)))
          .child(div().truncate().text_size(TEXT.micro).text_color(t.dim).child(REFUSED[entry.reason] ?? "it couldn't be checked")))
        .child(btn(t, `pv-skip-push-${i}`, "Push", (cx) => onPushSkipped(entry, cx)))
        .child(iconButton(t, `pv-skip-hide-${i}`, "x", "Dismiss", (cx) => onDismissSkipped(entry, cx), { size: 22 }))))))
    .child(body
      .when(Boolean(error), (el) => el.child(notice(t, "pv-board-error", error, t.blocked)))
      .when(!rows.length && !error, (el) => el.child(quiet(t, reading ? "Reading the board…" : search.value() ? "Nothing on the board matches." : "Nothing on the board yet.")))
      .children(rows.map((item, i) => fileRow(t, `pv-board-${i}`, {
        icon: kindIcon(item.name),
        title: boardTitle(item.name),
        sub: `${item.project ?? "drops"} · ${fmtSize(item.size)}`,
        right: ago(item.at / 1000, now),
        tip: item.url,
        on: current?.url === item.url,
        cursor: i === cursor,
        onClick: (cx) => onOpen(item, cx),
      })))
      .when(more > 0, (el) => el.child(quiet(t, `${more} more. Search to narrow.`))))
    .child(div().flex_none().px(PAD).py(3).truncate().text_size(TEXT.micro).text_color(t.dim).child(`${host} · anyone who can reach it can read it`))
    .when(Boolean(auto), (el) => el.child(renderAuto(t, auto, onAuto)));
}

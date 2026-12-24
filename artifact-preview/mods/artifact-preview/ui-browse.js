// Browse tab: machine strip, path bar and one folder of rows. Decisions live in browse.js.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { ago, fmtSize, kindOf } from "./artifacts.js";
import { breadcrumbs, isActionableFile, moreLabel } from "./browse.js";
import { btn } from "./ui-queue.js";

const stop = (_e, cx) => cx.stop_propagation();

function rowKind(entry) {
  if (entry.broken) return "broken link";
  if (entry.dir) return "folder";
  return kindOf(entry.name) ?? "file";
}

function canOpen(entry) {
  if (entry.broken) return false;
  if (entry.dir) return true;
  return isActionableFile(entry);
}

/**
 * The Browse tab. The parent gives it the body's space when no file is open.
 * Windows has no `sh` on this computer, so the tab says so instead of listing.
 */
export function renderBrowse(t, {
  machines,
  machine,
  path,
  home,
  rows,
  more,
  error,
  filter,
  dots,
  pending,
  windows,
  onMachine,
  onCrumb,
  onHome,
  onUp,
  onSpace,
  onToggleDots,
  onRefresh,
  onOpen,
}) {
  const crumbs = breadcrumbs(path || "/", home);
  const extra = moreLabel(more);
  const crumbBits = [];
  crumbs.forEach((crumb, i) => {
    crumbBits.push(btn(t, `pv-crumb-${i}`, crumb.label, (cx) => onCrumb(crumb.path, cx), {
      px: 4,
      active: crumb.path === (path || "/"),
    }));
    if (i < crumbs.length - 1) crumbBits.push(div().text_size(11).text_color(t.dim).child("/"));
  });

  const pathBar = v_flex().flex_none().gap(4).px(8).py(6).border_b(1).border_color(t.border)
    .child(h_flex().gap(4).items_center().overflow_x_scrollbar()
      .children((machines ?? []).map((m) => {
        const on = (m.name ?? null) === (machine ?? null);
        const unreachable = m.layout === "unavailable";
        return btn(t, `pv-machine-${m.name ?? "local"}`, unreachable ? `Can't reach ${m.label}` : m.label, (cx) => onMachine(m.name, cx), {
          active: on,
          px: 6,
          tooltip: unreachable ? "Click to try again" : m.label,
        });
      })))
    .child(h_flex().gap(4).items_center()
      .child(btn(t, "pv-browse-home", "Home", onHome, { px: 6 }))
      .child(btn(t, "pv-browse-up", "Up", onUp, { px: 6 }))
      .child(btn(t, "pv-browse-space", "Space folder", onSpace, { px: 6, tooltip: "The focused space's folder" }))
      .child(btn(t, "pv-browse-dots", dots ? "Dotfiles on" : "Dotfiles", onToggleDots, { active: dots, px: 6 }))
      .child(div().flex_1().min_w(0).h(22).rounded(6).border_1().border_color(t.border).bg(t.input ?? t.surface).px(6)
        .child(Input.new(filter).w_full().h_full().text_size(12)))
      .child(btn(t, "pv-browse-refresh", "Refresh", onRefresh, { px: 6 })))
    .child(h_flex().gap(2).items_center().overflow_x_scrollbar().children(crumbBits));

  const list = v_flex().flex_1().min_h(0).overflow_y_scrollbar().p(4).gap(1)
    .when(Boolean(windows), (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("Not available on Windows yet")))
    .when(!windows && Boolean(pending), (el) => el.child(div().p(8).text_size(11.5).text_color(t.dim).child("Reading…")))
    .when(!windows && !pending && Boolean(error), (el) => el.child(div().p(8).text_size(11.5).text_color(t.blocked).child(error)))
    .when(!windows && !pending && !error && (rows ?? []).length === 0, (el) => el.child(
      div().p(8).text_size(11.5).text_color(t.dim).child(path ? "This folder is empty." : "Reading…")
    ))
    .when(!windows && !pending, (el) => el.children((rows ?? []).map((entry, index) => {
      const open = canOpen(entry);
      const icon = entry.dir ? "mods/files/folder.svg" : "mods/files/file.svg";
      const tip = open ? entry.name : entry.broken ? "Broken link" : "No preview for this kind of file";
      return h_flex().id(`br-${index}`).flex_none().h(30).px(8).gap(6).items_center().rounded(5)
        .bg(t.surface)
        .when(open, (row) => row.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onOpen(entry, cx)))
        .when(!open, (row) => row.cursor_default().opacity(0.55))
        .tooltip(tip)
        .on_mouse_down("left", stop)
        .child(svg(icon).size(13).flex_none().text_color(entry.broken ? t.dim : t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(open ? t.foreground : t.dim).child(entry.name))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(fmtSize(entry.size)))
        .child(div().w(64).flex_none().truncate().text_size(10.5).text_color(t.dim).child(rowKind(entry)))
        .child(div().w(28).flex_none().text_size(10.5).text_color(t.dim).child(ago(entry.mtime)));
    })))
    .when(!windows && Boolean(extra), (el) => el.child(div().px(8).py(4).text_size(11).text_color(t.dim).child(extra)));

  return v_flex().id("pv-browse").flex_1().min_h(0)
    .child(pathBar)
    .child(list);
}

// The side panel on screen: the tab bar's view buttons, the list they collapse into, and the strip
// that Terminals and Herdr 98 draw above their panel. The rules are in panel.js.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, layout, layoutOptions, nextCommand, openOverlay, props, run, settings, shared } from "herdr";
import { ESTATE_BUTTON_WIDTH, estateButtonMeta, estatePopupHeight } from "./estate.js";
import { VIEWS, attentionMarks, availableViews, parsePanels, sideMode, stepView, syncStep, worstMark } from "./panel.js";
import { findNode } from "./sidebar.js";

const stop = (_e, cx) => cx.stop_propagation();

/** What the panel is showing and which views this layout offers. */
export function panelNow() {
  const root = layout(), panel = findNode(root, "panel"), body = findNode(root, "panel-body");
  const views = availableViews(body, findNode, shared("workspace.panels") ?? undefined);
  return { panel, views, shown: panel && !panel.hidden ? body?.active ?? null : null };
}

export function showPanel(value) {
  if (value) {
    run("layout.select", { stack: "panel-body", child: value });
    run("layout.show", { id: "panel" });
  } else {
    run("layout.hide", { id: "panel" });
  }
}

/** Moves and remembers the panel for the one long-lived copy that draws its buttons. */
export class SidePanel {
  constructor() {
    this.memory = {};
  }

  // The commands and a reset can both land before the next paint, so a move that never
  // arrives stops being waited for.
  expect(cx) {
    const pending = this.memory.pending;
    if (!pending) return;
    cx.timer.after(1000, cx => {
      if (this.memory.pending !== pending) return;
      this.memory = { ...this.memory, pending: null };
      cx.notify();
    });
  }

  choose(value, cx) {
    if (this.memory.space !== undefined) {
      this.memory = { ...this.memory, pending: { want: value } };
      this.expect(cx);
    }
    showPanel(value);
  }

  // The first space follows the saved layout clicks. Only a space switch, and only with the layout
  // option "Per space", restores a panel from this store.
  sync(space, { panel, views, shown }, cx) {
    if (!panel) return;
    const panels = parsePanels(localStorage.getItem("panels"));
    const step = syncStep(this.memory, {
      mode: sideMode(layoutOptions()), space: space?.id ?? null, shown, stored: panels[space?.id], enabled: views.map(view => view.id),
    });
    this.memory = step.memory;
    if ("save" in step && !checking()) localStorage.setItem("panels", JSON.stringify({ ...panels, [space.id]: step.save }));
    if ("show" in step) {
      this.expect(cx);
      showPanel(step.show);
    }
  }

  /** The palette's and keys.json's `sheet-tabs-resources.panel-…` commands. */
  listen(cx) {
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const name = String(await nextCommand());
        if (!name.startsWith("panel-")) continue;
        const { views, shown } = panelNow();
        const ids = views.map(view => view.id), want = name.slice("panel-".length);
        const next = want === "next" || want === "prev" ? stepView(ids, shown, want === "next" ? 1 : -1)
          : ids.includes(want) ? want : null;
        if (next) this.choose(next, cx);
        cx.notify();
      }
    });
  }
}

// The mark sits on the icon's corner, so it stays beside what it marks and moves nothing.
const marked = (t, icon, mark, on) => div().relative().flex_none()
  .child(svg(icon).size(14).when(on, el => el.text_color(t.accent)))
  .when(Boolean(mark), el => el.child(div().absolute().top(-3).right(-4).size(6).rounded(3).bg(t[mark])));

const markWords = { blocked: " (needs you)", working: " (working)" };

function viewButton(t, view, { on, label, mark, action }) {
  const tip = `${on ? "Hide" : "Show"} ${view.label}${mark ? markWords[mark] : ""}`;
  return h_flex().id(`panel-${view.id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
    .accessibility_label(tip).tooltip(tip)
    .text_size(12.5).when(on, el => el.bg(t.selected).font_medium()).text_color(on ? t.foreground : t.muted)
    .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
    // The view in front needs no mark.
    .child(marked(t, view.icon, on ? null : mark, on))
    .when(label, el => el.child(view.label));
}

function openViews(views) {
  const { shown } = panelNow();
  openOverlay({
    mod: "sheet-tabs-resources", kind: "popup", width: 264,
    // The list scrolls if a short window can't hold it.
    height: Math.min(440, estatePopupHeight(views.length, Boolean(shown))),
    props: { views: views.map(view => view.id) },
  });
}

// A button that stands for several views: the Estate group, or everything when the bar is narrow.
function groupButton(t, id, views, shown, marks, { icon, label, width, tip }) {
  const on = views.some(view => view.id === shown);
  const mark = worstMark(marks, views.map(view => view.id).filter(view => view !== shown));
  const words = `${tip}${mark ? markWords[mark] : ""}`;
  return h_flex().id(id).h(28).px(9).gap(5).flex_none().items_center().rounded(7)
    // A fixed width: the name follows the view, and the buttons beside it must not move.
    .when(Boolean(label), el => el.w(width).justify_center())
    .accessibility_label(words).tooltip(words)
    .text_size(12.5).when(on, el => el.bg(t.selected).font_medium()).text_color(on ? t.foreground : t.muted)
    .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); openViews(views); })
    .child(marked(t, icon, mark, on))
    .when(Boolean(label), el => el.child(div().min_w(0).truncate().child(label)))
    .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).flex_none().text_color(on ? t.foreground : t.dim));
}

/** The tab bar's buttons, in the tier panel.js's `fitViews` picked. */
export function panelButtons(t, side, { views, shown }, tier) {
  const marks = attentionMarks(shared);
  if (tier === "menu") {
    const current = views.find(view => view.id === shown);
    return [groupButton(t, "panel-views", views, shown, marks, {
      icon: current?.icon ?? "mods/workspace-chrome/panel-right.svg",
      tip: current ? `Side panel: ${current.label}` : "Side panel",
    })];
  }
  const labels = tier === "labels";
  const buttons = views.filter(view => !view.estate).map(view => viewButton(t, view, {
    on: shown === view.id, label: labels, mark: marks[view.id],
    action: cx => side.choose(shown === view.id ? null : view.id, cx),
  }));
  const estate = views.filter(view => view.estate);
  if (estate.length) {
    const meta = estateButtonMeta(estate, shown);
    buttons.push(groupButton(t, "panel-estate", estate, shown, marks, {
      icon: meta.icon, label: labels ? meta.label : null, width: ESTATE_BUTTON_WIDTH, tip: meta.tooltip,
    }));
  }
  return buttons;
}

/** The popup listing views: state for one opening. */
export function viewsMenu(ids, cx) {
  const items = VIEWS.filter(view => ids.includes(view.id));
  const { shown } = panelNow();
  const menu = { items, at: Math.max(0, items.findIndex(view => view.id === shown)), focus: cx.focus_handle(), scroll: ScrollHandle.new() };
  menu.focus.focus();
  return menu;
}

export function renderViewsMenu(t, menu) {
  const close = () => closeOverlay(props().overlay);
  const { items } = menu;
  const { shown } = panelNow();
  const marks = attentionMarks(shared);
  const pick = view => {
    close();
    showPanel(shown === view.id ? null : view.id);
  };
  return v_flex().id("views-menu").track_focus(menu.focus).size_full().min_h(0).overflow_y_scroll().track_scroll(menu.scroll).p(6).gap(2).bg(t.popover).text_size(12.5)
    .on_key_down((e, cx) => {
      if (e.key === "escape") close();
      else if ((e.key === "up" || e.key === "down") && items.length) {
        menu.at = (menu.at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
        menu.scroll.scroll_to_item(menu.at);
      }
      else if (e.key === "enter") { if (items[menu.at]) pick(items[menu.at]); }
      else return;
      cx.stop_propagation();
      cx.notify();
    })
    .children(items.map((view, i) => {
      const on = shown === view.id;
      return h_flex().id(`view-item-${view.id}`).h(42).px(8).gap(9).rounded(7).items_center().flex_none()
        .text_color(t.foreground).when(i === menu.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
        .accessibility_label(`${on ? "Hide" : "Show"} ${view.label}`)
        .on_click(() => pick(view))
        .child(svg(view.icon).size(15).flex_none().text_color(on ? t.accent : t.muted))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(h_flex().gap(6).items_center()
            .child(div().font_medium().truncate().child(view.label))
            .when(on, el => el.child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.accent)))
            .when(Boolean(marks[view.id]), el => el.child(div().size(6).rounded(3).flex_none().bg(t[marks[view.id]]))))
          .child(div().text_size(11).text_color(t.dim).truncate().child(view.desc)))
        .when(Boolean(view.mod), el => el.child(div().id(`view-popout-${view.id}`).size(24).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.foreground))
          .accessibility_label(`Open ${view.label} in a window`).tooltip(`Open ${view.label} in a window`)
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); close(); run("mod.open", { name: view.mod }); })
          .child(svg("mods/sheet-tabs-resources/pop-out.svg").size(13))));
    }))
    .when(Boolean(shown), el => el
      .child(div().h(1).my(3).flex_none().bg(t.border))
      .child(h_flex().id("views-close-panel").h(30).px(8).gap(8).rounded(7).items_center().flex_none()
        .text_size(12).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .accessibility_label("Close side panel")
        .on_click(() => { close(); showPanel(null); })
        .child(svg("mods/workspace-chrome/x.svg").size(12).flex_none())
        .child("Close side panel")));
}

/** Terminals and Herdr 98: the strip above their panel. The view in front also says its name. */
export function renderStrip(t, view, cx) {
  const { views, shown } = panelNow();
  const marks = attentionMarks(shared);
  const named = view.width === undefined || view.width / settings().zoom >= views.length * 32 + 90;
  // Filled like a panel: with no fill it shows the desk behind, which is teal on Herdr 98.
  return h_flex().id("panel-strip").size_full().min_w(0).px(4).gap(2).items_center().bg(t.surface)
    .on_size_change(({ width }, cx) => {
      if (width === view.width) return;
      view.width = width;
      cx.notify();
    })
    .children(views.map(item => viewButton(t, item, {
      on: shown === item.id, label: named && shown === item.id, mark: marks[item.id],
      action: cx => { if (shown !== item.id) view.side.choose(item.id, cx); },
    })));
}

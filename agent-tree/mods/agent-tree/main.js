// SPDX-License-Identifier: MIT AND Apache-2.0
// Agent tree, from github.com/AnnasCookies/herdr-mods, under the MIT licence. The piece marked
// in tree.js as Herdr's is under the Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0
//
// Agent tree: every agent and crew across all connected machines, by who started whom. Docked it
// is a compact tree; in a window it is the agent map (mapview.js). Zero `hc` subprocess calls:
// all data comes from live `herdr` snapshots (`terminals()`, `agents()`, `spaces()`,
// `machines()`).
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { checking, focused, openOverlay, props, theme } from "herdr";
import {
  LOCAL_MACHINE, allIds, buildForest, cleanTitle, cursorIndex, displayNameOf, filterForest, fmtAge, leadOf,
  keepSelection, redundantRole, rollup, stepSelection, visibleRows,
} from "./tree.js";
import { alpha, badge, button, chip, empty, header, iconButton, notice, onScreen, panel, section, segments, statusDot, stop, PAD, TEXT } from "./kit.js";
import { bounded, doingOf, stateOf } from "./map.js";
import { collect, goTo } from "./data.js";
import { initMap, renderMap, saveMap } from "./mapview.js";

const NAME = "agent-tree";
const ASSETS = `mods/${NAME}`;
const MAX_ROWS = 500;
const NEEDS_SHOWN = 5;
const WIDE_PX = 340;
const ROW_PX = 28;
const ROW_TWO_LINE_PX = 40;
const INDENT = 16;
const AGE_TICK_MS = 30000;
const PRUNE_MS = 30 * 86400000;
const MODES = [
  ["all", "All"],
  ["active", "Active"],
  ["crews", "Crews"],
];

const KEY_COLLAPSED = "agentTree.collapsed";
const KEY_MODE = "agentTree.mode";
const KEY_MACHINE = "agentTree.machine";

/** Reads `agentTree.collapsed` fresh from localStorage as `{ [id]: lastSeenMs }`. */
function readCollapsedStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY_COLLAPSED) ?? "{}");
    if (Array.isArray(raw)) {
      const now = Date.now();
      return Object.fromEntries(raw.filter((id) => typeof id === "string").map((id) => [id, now]));
    }
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeCollapsedStore(map) {
  if (checking()) return;
  try {
    localStorage.setItem(KEY_COLLAPSED, JSON.stringify(map));
  } catch {}
}

function readMode() {
  try {
    const v = localStorage.getItem(KEY_MODE);
    return v === "active" || v === "crews" ? v : "all";
  } catch {
    return "all";
  }
}

function readMachine() {
  try {
    const v = localStorage.getItem(KEY_MACHINE);
    if (!v) return null;
    if (v === "local:") return LOCAL_MACHINE;
    if (v.startsWith("remote:")) return v.slice("remote:".length) || null;
    return v;
  } catch {
    return null;
  }
}

function encodeMachine(machine) {
  if (!machine) return null;
  if (machine === LOCAL_MACHINE) return "local:";
  return `remote:${machine}`;
}

function appIcon(node, size, t) {
  if (node.kind === "crew") {
    return svg(`${ASSETS}/crew.svg`).size(size).flex_none().text_color(t.muted);
  }
  const p = node.program;
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(t.foreground)
    : image(p.icon).size(size).flex_none();
}

function mark(t, status) {
  if (status === "blocked") {
    return div().h(17).px(6).flex().flex_none().items_center().rounded(5).bg(alpha(t.blocked, 0.16))
      .text_color(t.blocked).text_size(TEXT.micro).font_semibold().child("Needs you");
  }
  return status ? statusDot(t, status) : div().size(14).flex_none();
}

/**
 * One indent-guide cell: a solid line for a recorded parent, dots for a link worked out from
 * labels. It has the row's own height, given in px, so a guide joins the rows above and below it
 * whether the row has one line or two; rows touch, so there is no gap to bridge. The line sits
 * under the parent's chevron, and a branch with no chevron after it reaches on to the icon.
 */
function guideCell(glyph, isCrew, rowH, reach, t) {
  const slot = div().w(INDENT).h(rowH).flex_none().relative();
  if (!glyph) return slot;
  const x = 6;
  const mid = Math.round(rowH / 2);
  const end = INDENT + reach;
  const through = glyph === "\u2502" || glyph === "\u251c"; // the guide carries on to the next row
  const branch = glyph === "\u2514" || glyph === "\u251c"; // this row hangs off the guide
  if (!isCrew) {
    // No two pieces overlap: the theme's line colour can be translucent, and a doubled stretch
    // would show. So a row that the guide passes draws its branch square and carries on below
    // it, and only the last row of a run turns the corner.
    const bar = (top, height) => div().absolute().left(x).top(top).w(1.5).h(height).bg(t.input);
    const elbow = div().absolute().left(x).top(0).w(end - x).h(mid + 1).border_l(1.5).border_b(1.5).border_color(t.input);
    if (glyph === "\u2502") return slot.child(bar(0, rowH));
    if (glyph === "\u251c") return slot.child(elbow).child(bar(mid + 1, rowH - mid - 1));
    return slot.child(elbow.rounded_bl(5));
  }
  // Dots every 5px, placed so that one sits on the row's middle, where the branch leaves.
  const dot = (left, top) => div().absolute().left(left).top(top).size(2).rounded_full().bg(t.dim);
  const dots = [];
  for (let y = (mid - 1) % 5; y < (through ? rowH : mid); y += 5) dots.push(dot(x, y));
  if (branch) for (let left = x + 5; left < end; left += 5) dots.push(dot(left, mid - 1));
  return slot.children(dots);
}

/** Whether this copy draws the map: a window, or a pane or block that asks for it. */
function asMap(p) {
  return p?.view === "map" || (Boolean(p?.overlay) && p?.view !== "tree");
}

/** Opens the map in its own window. It sizes itself, so it can be dragged larger or smaller. */
function openMap() {
  openOverlay({ mod: NAME, kind: "window", key: "agent-map", props: { view: "map" } });
}

export default class AgentTree extends View {
  init(_props, cx) {
    this.width = 420;
    this.hovered = null;
    this.selectedId = null;
    this.lastFocus = null;
    this.lastPrunedAt = 0;
    this.mode = readMode();
    this.machine = readMachine();
    this.focus = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search  ( / )" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.map = asMap(props()) ? initMap(cx) : null;

    if (checking()) return;
    // Update relative ages every 30 s only while this window and view are visible.
    cx.timer.every(AGE_TICK_MS, (cx) => {
      if (onScreen(NAME)) cx.notify();
    });
  }

  close() {
    if (this.map && !checking()) saveMap(this.map);
  }

  /** Merges a single node's collapsed toggle with the freshest localStorage copy. */
  toggleCollapsed(id, cx) {
    const store = readCollapsedStore();
    if (Object.prototype.hasOwnProperty.call(store, id)) delete store[id];
    else store[id] = Date.now();
    writeCollapsedStore(store);
    cx.notify();
  }

  setCollapsedBulk(ids, collapse, cx) {
    const store = readCollapsedStore();
    const now = Date.now();
    for (const id of ids) {
      if (collapse) store[id] = now;
      else delete store[id];
    }
    writeCollapsedStore(store);
    cx.notify();
  }

  setMode(mode, cx) {
    this.mode = mode;
    if (!checking()) {
      try { localStorage.setItem(KEY_MODE, mode); } catch {}
    }
    cx.notify();
  }

  setMachine(machine, cx) {
    this.machine = machine;
    if (!checking()) {
      try {
        const encoded = encodeMachine(machine);
        if (encoded) localStorage.setItem(KEY_MACHINE, encoded);
        else localStorage.removeItem(KEY_MACHINE);
      } catch {}
    }
    cx.notify();
  }

  /** Refreshes last-seen timestamps and prunes collapsed ids unseen for 30 days. */
  pruneCollapsed(liveIds, now) {
    if (checking() || now - this.lastPrunedAt < 60000) return;
    this.lastPrunedAt = now;
    const store = readCollapsedStore();
    let dirty = false;
    for (const [id, at] of Object.entries(store)) {
      if (liveIds.has(id)) {
        if (typeof at !== "number" || now - at > 3600000) {
          store[id] = now;
          dirty = true;
        }
      } else if (typeof at !== "number" || now - at > PRUNE_MS) {
        delete store[id];
        dirty = true;
      }
    }
    if (dirty) writeCollapsedStore(store);
  }

  runJump(node, cx, searching = false) {
    if (!goTo(node) && !searching && node?.children?.length > 0) this.toggleCollapsed(node.id, cx);
  }

  renderRow(entry, t, byId, collapsed, now, wide, litId, searching, rootMachine) {
    const { node, guides, kinds } = entry;
    const isFolded = collapsed.has(node.id);
    const hasKids = node.children.length > 0;
    const lead = leadOf(node, byId);
    const isRootLead = lead === null && node.kind !== "crew" && hasKids;
    // One row is lit, and it is the row the keys act on.
    const isSelected = node.id === litId;
    const isHovered = this.hovered === node.id;
    const displayName = bounded(displayNameOf(node), 60);
    const doing = node.kind === "crew" ? "" : doingOf(node);
    const place = bounded([node.spaceName, node.tabName].filter(Boolean).join(" / "), 60);
    // A helper with no pane has no place; a root says where it is, the rows under it need not.
    const secondary = [doing || null, entry.depth === 0 ? place || null : null].filter(Boolean).join(" \u00b7 ");
    const twoLine = wide && Boolean(secondary);
    const rowH = twoLine ? ROW_TWO_LINE_PX : ROW_PX;
    const showLeadBtn = Boolean(lead) && lead.kind !== "crew" && (isHovered || node.status === "blocked");
    const rolledStatus = isFolded && hasKids ? rollup(node) : node.status;
    const pic = appIcon(node, 14, t);
    const ageText = fmtAge(node.since, now);
    const isLead = isRootLead || node.role === "lead";
    const tag = isLead ? "lead" : node.role && !redundantRole(displayName, node.role) ? bounded(node.role, 20) : null;
    const quiet = node.status === "idle" && !isSelected && !isLead;

    return h_flex().id(`at-row-${node.id}`).flex_none().h(rowH).px(6).items_center().rounded(6)
      .cursor_pointer()
      .when(isSelected, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .tooltip(bounded([node.id, node.role, node.run ? `run: ${node.run}` : null, place || null, doing || null].filter(Boolean).join(" \u00b7 "), 200))
      .on_hover((over, cx) => {
        if (over) this.hovered = node.id;
        else if (this.hovered === node.id) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        this.selectedId = node.id;
        this.focus.focus();
        this.runJump(node, cx, searching);
        cx.notify();
      })
      .children(guides.map((g, idx) => guideCell(g, kinds[idx] === "crew", rowH, hasKids || idx < guides.length - 1 ? 0 : 12, t)))
      .child(
        div().id(`at-chev-${node.id}`).w(14).h(20).flex().items_center().justify_center().flex_none()
          .when(hasKids && !searching, (el) => el.rounded(4).hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => { cx.stop_propagation(); this.toggleCollapsed(node.id, cx); })
            .child(svg(`mods/workspace-chrome/chevron-${isFolded ? "right" : "down"}.svg`).size(11).text_color(t.dim)))
          .when(hasKids && searching, (el) => el.tooltip("Expanded while searching")
            .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).text_color(t.dim))),
      )
      .when(Boolean(pic), (el) => el.child(div().flex_none().ml(4).child(pic)))
      .child(
        v_flex().flex_1().min_w(0).ml(7).justify_center()
          .child(
            h_flex().gap(6).items_center().min_w(0)
              .child(
                div().min_w(0).truncate().text_size(TEXT.body)
                  .text_color(quiet ? t.muted : t.foreground)
                  .when(node.kind === "crew" || isLead, (el) => el.font_semibold())
                  .child(displayName),
              )
              .when(Boolean(tag), (el) => el.child(badge(t, tag, isLead ? t.accent : t.muted)))
              .when(node.kind === "crew", (el) => el.child(
                div().flex_none().text_size(TEXT.micro).text_color(t.dim).child("lead ended"),
              ))
              .when(node.edge === "orphan", (el) => el.child(
                div().flex_none().text_size(TEXT.micro).text_color(t.dim).child("parent ended"),
              ))
              .when((node.machine ?? null) !== rootMachine, (el) => el.child(
                div().flex_none().text_size(TEXT.micro).text_color(t.dim).child(bounded(node.machine ?? "this computer", 24)),
              )),
          )
          .when(twoLine, (el) => el.child(
            div().min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim).child(secondary),
          )),
      )
      .when(showLeadBtn, (el) => el.child(
        h_flex().id(`at-lead-${node.id}`).h(20).px(5).mr(4).gap(3).flex_none().items_center().rounded(5)
          .bg(t.raised).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.selected).text_color(t.foreground))
          .tooltip(bounded(`Jump to lead (${displayNameOf(lead)})`, 80))
          .accessibility_label("Jump to lead")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); this.runJump(lead, cx); })
          .child(svg(`${ASSETS}/lead.svg`).size(11)),
      ))
      .when(isFolded && hasKids, (el) => el.child(
        div().flex_none().px(4).text_size(TEXT.micro).text_color(t.dim).child(`+${node.children.length}`),
      ))
      .when(Boolean(ageText) && !showLeadBtn, (el) => el.child(
        div().flex_none().pl(4).pr(6).text_size(TEXT.micro).text_color(t.dim).child(ageText),
      ))
      .child(mark(t, rolledStatus));
  }

  handleKey(event, rows, byId, collapsed, searching, focusedTerm, cx) {
    // Anything but the panel itself holding the keyboard is the search field.
    if (!this.focus.is_focused()) {
      if (event.key === "escape") {
        this.search.blur();
        this.focus.focus();
        cx.stop_propagation();
        cx.notify();
      }
      return;
    }
    if (event.key === "/" || event.key_char === "/") {
      this.search.focus();
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (event.key === "m") {
      openMap();
      cx.stop_propagation();
      return;
    }
    if (!rows.length) return;

    if (event.key === "down" || event.key === "j") {
      this.selectedId = stepSelection(rows, this.selectedId, 1, focusedTerm);
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (event.key === "up" || event.key === "k") {
      this.selectedId = stepSelection(rows, this.selectedId, -1, focusedTerm);
      cx.stop_propagation();
      cx.notify();
      return;
    }

    // The other keys act on the lit row. With none lit there is nothing for them to act on.
    const at = cursorIndex(rows, this.selectedId, focusedTerm);
    if (at < 0) return;
    const current = rows[at].node;
    if (event.key === "enter") {
      this.selectedId = current.id;
      this.runJump(current, cx, searching);
      cx.stop_propagation();
      cx.notify();
    } else if (event.key === "l") {
      const lead = leadOf(current, byId);
      if (lead) { this.runJump(lead, cx, searching); cx.stop_propagation(); }
    } else if (!searching && event.key === "left") {
      if (current.children.length > 0 && !collapsed.has(current.id)) {
        this.toggleCollapsed(current.id, cx);
        cx.stop_propagation();
      }
    } else if (!searching && event.key === "right") {
      if (current.children.length > 0 && collapsed.has(current.id)) {
        this.toggleCollapsed(current.id, cx);
        cx.stop_propagation();
      }
    }
  }

  /** What is waiting on the person, ahead of everything else. */
  renderNeeds(t, waiting, now) {
    return v_flex().id("at-needs").flex_none().mx(8).mt(4).mb(2).py(4).rounded(8).bg(alpha(t.blocked, 0.09))
      .child(h_flex().flex_none().h(20).px(8).gap(6).items_center().text_size(TEXT.small).font_semibold().text_color(t.blocked)
        .child(`Needs you ${waiting.length}`))
      .children(waiting.slice(0, NEEDS_SHOWN).map((node) => {
        const about = doingOf(node) || [node.spaceName, node.tabName].filter(Boolean).join(" / ");
        return h_flex().id(`at-need-${node.id}`).flex_none().h(26).mx(2).px(6).gap(7).items_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(alpha(t.blocked, 0.14)))
          .tooltip(bounded(`Go to ${displayNameOf(node)} \u00b7 ${node.id}`, 100))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); this.runJump(node, cx); })
          .children([appIcon(node, 13, t)].filter(Boolean))
          .child(div().flex_none().max_w(150).truncate().text_size(TEXT.body).font_medium().child(bounded(displayNameOf(node), 40)))
          .child(div().flex_1().min_w(0).truncate().text_size(TEXT.micro).text_color(t.muted).child(bounded([node.machine, about].filter(Boolean).join(" \u00b7 "), 80)))
          .child(div().flex_none().text_size(TEXT.micro).text_color(t.dim).child(fmtAge(node.statusSince ?? node.since, now)));
      }))
      .when(waiting.length > NEEDS_SHOWN, (el) => el.child(div().flex_none().px(8).pt(2).text_size(TEXT.micro).text_color(t.muted)
        .child(`and ${waiting.length - NEEDS_SHOWN} more in the tree below`)));
  }

  render(cx) {
    if (this.map) return renderMap(this.map, cx);
    const t = theme();
    const now = Date.now();
    const data = collect();
    const machineList = data.names;
    const rawForest = data.forest;
    this.pruneCollapsed(new Set(rawForest.byId.keys()), now);

    const query = this.search.value().trim();
    const searching = Boolean(query);
    const filtered = filterForest(rawForest, { mode: this.mode, machine: this.machine, query });
    const collapsedStore = readCollapsedStore();
    // While searching, show all matching paths expanded; clearing search restores saved collapses.
    const collapsed = searching ? new Set() : new Set(Object.keys(collapsedStore));
    const allRows = visibleRows(filtered, collapsed);
    const overflow = Math.max(0, allRows.length - MAX_ROWS);
    const rows = overflow > 0 ? allRows.slice(0, MAX_ROWS) : allRows;

    const wide = this.width >= WIDE_PX;
    // When this panel itself holds Herdr's focus, as a copy docked in a pane does, Herdr names
    // no terminal. That is not a move to another terminal: the last one named still counts.
    const focusedTerm = focused()?.terminal ?? this.lastFocus;
    // A selection lasts until Herdr's focus moves to another terminal or its row is no longer
    // shown; then the lit row follows the focused terminal again.
    this.selectedId = keepSelection(rows, this.selectedId, this.lastFocus, focusedTerm);
    this.lastFocus = focusedTerm;
    const lit = cursorIndex(rows, this.selectedId, focusedTerm);
    const litId = lit >= 0 ? rows[lit].node.id : null;
    const expandableIds = allIds(filtered);
    const allFolded = expandableIds.size > 0 && [...expandableIds].every((id) => collapsed.has(id));

    const everyone = [...rawForest.byId.values()].filter((node) => node.kind === "agent");
    const waiting = everyone.filter((node) => stateOf(node) === "blocked")
      .sort((a, b) => (a.statusSince ?? a.since ?? 0) - (b.statusSince ?? b.since ?? 0));

    // Group rows by root machine heading (this computer first, then machines() order as built).
    const renderedItems = [];
    let lastMachine = Symbol("init");
    let rootMachine = null;
    const showMachineHeaders = machineList.length > 0 || rows.some((r) => r.node.machine !== null);
    let headerIdx = 0;
    for (const entry of rows) {
      const m = entry.node.machine ?? null;
      if (entry.depth === 0) rootMachine = m;
      if (showMachineHeaders && entry.depth === 0 && m !== lastMachine) {
        lastMachine = m;
        const headerKey = m === null ? "local" : `remote-${m}`;
        renderedItems.push(section(t, `at-m-${headerKey}-${headerIdx++}`, bounded(m ?? "this computer", 40),
          data.down.includes(m) ? "not answering" : null).mx(-6));
      }
      renderedItems.push(this.renderRow(entry, t, filtered.byId, collapsed, now, wide, litId, searching, rootMachine));
    }

    const nothing = rawForest.roots.length === 0;
    const root = panel(t, "agent-tree")
      .track_focus(this.focus)
      .on_key_down((event, cx) => this.handleKey(event, rows, filtered.byId, collapsed, searching, focusedTerm, cx))
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) >= 1) { this.width = size.width; cx.notify(); }
      })
      .child(header(t, {
        name: NAME,
        title: "Agent tree",
        note: everyone.length ? `${everyone.length} agent${everyone.length === 1 ? "" : "s"}` : null,
        popOut: null,
        actions: [button(t, "at-map", "Open map", () => openMap(), { strong: true, icon: `${ASSETS}/map.svg`, tip: "Draw every agent as a chart in its own window (M)" })],
      }))
      .children(data.down.map((name) => notice(t, `at-down-${name}`,
        bounded(`${name} is not answering. Its agents may be missing or out of date.`, 120))))
      .when(waiting.length > 0, (el) => el.child(this.renderNeeds(t, waiting, now)));

    if (nothing) {
      return root.child(empty(t, { icon: `${ASSETS}/panel.svg`, title: "No agents running", hint: "Start an agent in any space and it appears here." }));
    }

    return root
      .child(
        v_flex().flex_none().px(PAD - 6).py(6).gap(6)
          .child(
            h_flex().gap(6).items_center()
              .child(
                div().id("at-search").flex_1().min_w(0).h(26).px(8).flex().items_center().gap(6).rounded(7).border_1()
                  .border_color(query ? t.accent : t.border).bg(t.raised).cursor_text()
                  .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.search.focus(); })
                  .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none().text_color(t.dim))
                  .child(Input.new(this.search).flex_1().h_full().text_size(TEXT.body).text_color(t.foreground)),
              )
              .when(Boolean(query), (el) => el.child(
                iconButton(t, "at-clear", "x", "Clear the search", (cx) => { this.search.set_value(""); cx.notify(); }),
              )),
          )
          .child(
            h_flex().gap(4).items_center().flex_wrap()
              .child(segments(t, "at-mode", MODES, this.mode, (id, cx) => this.setMode(id, cx)))
              .child(div().flex_1())
              .child(iconButton(t, "at-fold", `${ASSETS}/${allFolded ? "unfold" : "fold"}.svg`,
                searching ? "Folding paused while searching" : allFolded ? "Unfold all" : "Fold all",
                (cx) => this.setCollapsedBulk(expandableIds, !allFolded, cx), { disabled: searching })),
          )
          // One machine needs no filter; a remembered one that is gone must still be clearable.
          .when(machineList.length > 0 || this.machine !== null, (el) => el.child(
            h_flex().gap(2).items_center().flex_wrap()
              .child(chip(t, "at-m-pick-all", "All machines", this.machine === null, (cx) => this.setMachine(null, cx)))
              .child(chip(t, "at-m-pick-local", "This computer", this.machine === LOCAL_MACHINE, (cx) => this.setMachine(LOCAL_MACHINE, cx)))
              .children(machineList.map((m) => chip(t, `at-m-pick-remote-${m}`, bounded(m, 24), this.machine === m, (cx) => this.setMachine(m, cx)))),
          )),
      )
      .child(
        v_flex().id("at-rows").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(6)
          .when(rows.length === 0, (el) => el.child(
            div().p(10).text_size(TEXT.body).text_color(t.dim).child("Nothing matches. Clear the search or choose All."),
          ))
          .children(renderedItems)
          .when(overflow > 0, (el) => el.child(
            div().flex_none().px(8).py(6).text_size(TEXT.small).text_color(t.dim).child(`${overflow} more: narrow the filter`),
          )),
      );
  }
}

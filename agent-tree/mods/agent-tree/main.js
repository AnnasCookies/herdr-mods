// SPDX-License-Identifier: MIT AND Apache-2.0
// Agent tree, from github.com/AnnasCookies/herdr-mods, under the MIT licence. The piece marked
// below as Herdr's is under the Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0
//
// Agent tree: live hierarchy of every agent and crew across all connected machines, showing
// recorded parentage, crew fallbacks (when a lead ended or a session was relabelled), and
// one-click focus or jump-to-lead. Zero `hc` subprocess calls: all data comes from live `herdr`
// snapshots (`terminals()`, `agents()`, `spaces()`, `machines()`).
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  agents, checking, closeOverlay, focused, layout, machines, openOverlay, panes, props, run, spaces, terminals, theme, window,
} from "herdr";
import {
  LOCAL_MACHINE, allIds, blockShown, buildForest, cleanTitle, cursorIndex, displayNameOf, filterForest, fmtAge, hasBlock, jumpOf, leadOf,
  keepSelection, rollup, stepSelection, visibleRows,
} from "./tree.js";

const NAME = "agent-tree";
const ASSETS = `mods/${NAME}`;
const MAX_ROWS = 500;
const WIDE_PX = 380;
const ROW_PX = 28;
const ROW_TWO_LINE_PX = 38;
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

/** Whether this copy is visible on screen (overlay window, focused pane tab, or shown layout block). */
function shown() {
  const p = props();
  if (p?.overlay) return true;
  const me = p?.pane ? panes().find((x) => x.pane === p.pane) : null;
  if (me) return me.tab === focused()?.tab;
  const root = layout();
  if (hasBlock(root, NAME)) return blockShown(root, NAME);
  const mine = panes().filter((x) => x.mod === NAME);
  return mine.length ? mine.some((x) => x.tab === focused()?.tab) : true;
}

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

// The status mark is Herdr's own, from its shipped agents list (herdrdev/herdr-app,
// mods/sheet-side/agents.js, `mark`), under the Apache License 2.0. Changed here: layout only.
function mark(t, status, compact = false) {
  if (status === "blocked") {
    return h_flex().h(18).px(compact ? 4 : 6).flex_none().items_center().justify_center().rounded(5)
      .bg(`${t.blocked}26`).text_color(t.blocked).text_size(10.5).font_semibold()
      .child(compact ? "!" : "Needs you");
  }
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") {
    return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  }
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

/**
 * One indent-guide cell: a solid line for a recorded parent, dots for a link worked out from
 * labels. It is drawn to the row's own height, so a guide joins the rows above and below it
 * whether the row has one line or two.
 */
function guideCell(glyph, isCrew, rowH, t) {
  const slot = div().w(12).h_full().flex_none().relative();
  if (!glyph) return slot;
  const mid = rowH / 2;
  const through = glyph === "│" || glyph === "├"; // the guide carries on to the next row
  const branch = glyph === "└" || glyph === "├"; // this row hangs off the guide
  if (!isCrew) {
    // No two pieces overlap: the theme's line colour can be translucent, and a doubled stretch
    // would show. So a row that the guide passes draws its branch square and carries on below
    // it, and only the last row of a run turns the corner.
    const bar = (top, height) => div().absolute().left(3).top(top).w(1.5).h(height).bg(t.input);
    const elbow = div().absolute().left(3).top(0).w(9).h(mid + 1).border_l(1.5).border_b(1.5).border_color(t.input);
    // One pixel past the row, across the gap the list leaves between rows.
    if (glyph === "│") return slot.child(bar(0, rowH + 1));
    if (glyph === "├") return slot.child(elbow).child(bar(mid + 1, rowH - mid));
    return slot.child(elbow.rounded_bl(5));
  }
  // Dots every 5px, placed so that one sits on the row's middle, where the branch leaves.
  const dot = (x, y) => div().absolute().left(x).top(y).size(2).rounded_full().bg(t.dim);
  const dots = [];
  for (let y = (mid - 1) % 5; y < (through ? rowH + 1 : mid); y += 5) dots.push(dot(3, y));
  if (branch) dots.push(dot(8, mid - 1), dot(13, mid - 1));
  return slot.children(dots);
}

/** Copies only plain fields from live Herdr snapshots so `tree.js` stays pure. */
function snapshotTerminals() {
  return terminals().map((term) => ({
    address: term.address,
    name: term.name ?? null,
    parent: term.parent ?? null,
    labels: term.labels ? { ...term.labels } : {},
    state: term.state,
    status: term.status ?? null,
    report: term.report ?? null,
    program: term.program ? { ...term.program } : null,
    title: term.title ?? "",
    template: term.template ?? null,
    created_ms: term.created_ms ?? null,
  }));
}

function snapshotAgents() {
  return agents().map((a) => ({
    address: a.address,
    pane: a.pane ?? null,
    space: a.space ?? null,
    space_name: a.space_name ?? null,
    tab: a.tab ?? null,
    tab_name: a.tab_name ?? null,
    status: a.status ?? null,
    since: a.since ?? null,
    program: a.program ? { ...a.program } : null,
    title: a.title ?? "",
    pane_name: a.pane_name ?? null,
    pinned: Boolean(a.pinned),
    focused: Boolean(a.focused),
  }));
}

export default class AgentTree extends View {
  init(_props, cx) {
    this.width = 420;
    this.hovered = null;
    this.selectedId = null;
    this.lastFocus = null;
    this.machineMenuOpen = false;
    this.searchFocused = false;
    this.lastPrunedAt = 0;
    this.mode = readMode();
    this.machine = readMachine();
    this.focus = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search agents, crews, roles, tabs…" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.search.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });

    if (checking()) return;
    // Update relative ages every 30 s only while this window and view are visible.
    cx.timer.every(AGE_TICK_MS, (cx) => {
      if (window()?.visible && shown()) cx.notify();
    });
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
    this.machineMenuOpen = false;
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
    const j = jumpOf(node);
    if (!j) {
      if (!searching && node?.children?.length > 0) this.toggleCollapsed(node.id, cx);
      return;
    }
    run(j.command, j.args);
  }

  machineNames() {
    const names = [];
    for (const m of machines()) if (m?.name && !names.includes(m.name)) names.push(m.name);
    for (const s of spaces()) if (s?.machine && !names.includes(s.machine)) names.push(s.machine);
    return names;
  }

  button(t, id, label, action, tip = null, disabled = false) {
    return div().id(id).px(7).h(22).flex().items_center().flex_none().rounded(6).text_size(11.5)
      .text_color(disabled ? t.dim : t.muted).bg(t.chrome)
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => action(cx)))
      .child(label);
  }

  chip(t, id, label, active, action) {
    return div().id(id).px(7).h(20).flex().items_center().flex_none().rounded(10).text_size(11).cursor_pointer()
      .border_1().border_color(active ? t.accent : t.border).bg(active ? t.selected : t.surface)
      .text_color(active ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => action(cx))
      .child(label);
  }

  renderRow(entry, t, byId, collapsed, now, wide, litId, searching) {
    const { node, guides, kinds } = entry;
    const isFolded = collapsed.has(node.id);
    const hasKids = node.children.length > 0;
    const lead = leadOf(node, byId);
    const isRootLead = lead === null && node.kind !== "crew" && hasKids;
    // One row is lit, and it is the row the keys act on.
    const isSelected = node.id === litId;
    const isHovered = this.hovered === node.id;
    const displayName = displayNameOf(node);
    const cleaned = cleanTitle(node.title);
    const showTitle = Boolean(cleaned) && cleaned !== displayName && cleaned !== node.id;
    const place = [node.spaceName, node.tabName].filter(Boolean).join("/");
    const secondary = [showTitle ? cleaned : null, place || null].filter(Boolean).join(" · ");
    const twoLine = wide && Boolean(secondary);
    const rowH = twoLine ? ROW_TWO_LINE_PX : ROW_PX;
    const showLeadBtn = Boolean(lead) && (isHovered || node.status === "blocked");
    const rolledStatus = isFolded && hasKids ? rollup(node) : node.status;
    const pic = appIcon(node, 14, t);
    const ageText = fmtAge(node.since, now);

    return h_flex().id(`at-row-${node.id}`).flex_none().h(rowH).px(6).gap(4).items_center().rounded(6)
      .cursor_pointer()
      .when(isSelected, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .tooltip([node.id, node.role, node.run ? `run: ${node.run}` : null, place || null, showTitle ? cleaned : null].filter(Boolean).join(" · "))
      .on_hover((over, cx) => {
        if (over) this.hovered = node.id;
        else if (this.hovered === node.id) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        this.selectedId = node.id;
        this.focus.focus();
        this.runJump(node, cx, searching);
        cx.notify();
      })
      .children(guides.map((g, idx) => guideCell(g, kinds[idx] === "crew", rowH, t)))
      .child(
        div().id(`at-chev-${node.id}`).w(14).h(20).flex().items_center().justify_center().flex_none()
          .when(hasKids && !searching, (el) => el.rounded(4).hover((s) => s.bg(t.hover))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.toggleCollapsed(node.id, cx); })
            .child(svg(`mods/workspace-chrome/chevron-${isFolded ? "right" : "down"}.svg`).size(11).text_color(t.dim)))
          .when(hasKids && searching, (el) => el.tooltip("Expanded while searching")
            .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).text_color(t.dim))),
      )
      .when(Boolean(pic), (el) => el.child(div().flex_none().mr(2).child(pic)))
      .child(
        v_flex().flex_1().min_w(0).justify_center()
          .child(
            h_flex().gap(5).items_center().min_w(0)
              .child(
                div().min_w(0).truncate().text_size(12)
                  .text_color(node.status === "idle" && !isSelected ? t.muted : t.foreground)
                  .when(node.kind === "crew" || isRootLead || node.role === "lead", (el) => el.font_semibold())
                  .child(displayName),
              )
              .when(Boolean(node.role), (el) => el.child(
                div().px(5).h(15).flex().items_center().flex_none().rounded(4)
                  .bg(t.raised).text_size(10).text_color(t.muted).child(node.role),
              ))
              .when(isRootLead && node.role !== "lead", (el) => el.child(
                div().px(5).h(15).flex().items_center().flex_none().rounded(4)
                  .bg(t.raised).text_size(10).text_color(t.accent).child("lead"),
              ))
              .when(node.kind === "crew", (el) => el.child(
                div().flex_none().text_size(10.5).text_color(t.dim).child("(lead gone)"),
              ))
              .when(node.edge === "orphan", (el) => el.child(
                div().px(5).h(15).flex().items_center().flex_none().rounded(4)
                  .bg(t.raised).text_size(10).text_color(t.dim).child("parent ended"),
              ))
              .when(Boolean(node.machine), (el) => el.child(
                div().flex_none().text_size(10).text_color(t.dim).child(node.machine),
              ))
              .when(!twoLine && Boolean(place), (el) => el.child(
                div().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(place),
              )),
          )
          .when(twoLine, (el) => el.child(
            div().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(secondary),
          )),
      )
      .when(showLeadBtn, (el) => el.child(
        h_flex().id(`at-lead-${node.id}`).h(20).px(5).gap(3).flex_none().items_center().rounded(5)
          .bg(t.chrome).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.selected).text_color(t.foreground))
          .tooltip(`Jump to lead (${displayNameOf(lead)})`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.runJump(lead, cx); })
          .child(svg(`${ASSETS}/lead.svg`).size(11))
          .when(wide, (btn) => btn.child(div().text_size(10.5).child("lead"))),
      ))
      .when(isFolded && hasKids, (el) => el.child(
        div().flex_none().px(4).text_size(10.5).text_color(t.dim).child(String(node.children.length)),
      ))
      .when(Boolean(ageText) && !showLeadBtn, (el) => el.child(
        div().flex_none().text_size(10.5).text_color(t.dim).child(ageText),
      ))
      .child(mark(t, rolledStatus, !wide));
  }

  handleKey(event, rows, byId, collapsed, searching, focusedTerm, cx) {
    if (this.searchFocused) {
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

  render(cx) {
    const t = theme();
    const now = Date.now();
    const machineList = this.machineNames();
    const rawForest = buildForest(snapshotTerminals(), snapshotAgents(), { machines: machineList });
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
    const isOverlay = Boolean(props()?.overlay);
    const expandableIds = allIds(filtered);

    // Group rows by root machine heading (this computer first, then machines() order as built).
    const renderedItems = [];
    let lastMachine = Symbol("init");
    const showMachineHeaders = machineList.length > 0 || rows.some((r) => r.node.machine !== null);
    let headerIdx = 0;
    for (const entry of rows) {
      const m = entry.node.machine ?? null;
      if (showMachineHeaders && entry.depth === 0 && m !== lastMachine) {
        lastMachine = m;
        const headerKey = m === null ? "local" : `remote-${m}`;
        renderedItems.push(
          div().id(`at-m-${headerKey}-${headerIdx++}`).flex_none().px(8).pt(renderedItems.length ? 8 : 2).pb(2)
            .text_size(10.5).font_semibold().text_color(t.dim)
            .child(m ?? "this computer"),
        );
      }
      renderedItems.push(this.renderRow(entry, t, filtered.byId, collapsed, now, wide, litId, searching));
    }

    const machineLabel =
      this.machine === null ? "All machines" : this.machine === LOCAL_MACHINE ? "This computer" : this.machine;
    const emptyText =
      rawForest.roots.length === 0
        ? "No live agents."
        : "Nothing matches the current filter.";

    return v_flex().id("agent-tree").size_full().min_h(0).overflow_hidden().bg(t.surface).text_color(t.foreground)
      .track_focus(this.focus)
      .on_key_down((event, cx) => this.handleKey(event, rows, filtered.byId, collapsed, searching, focusedTerm, cx))
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) >= 1) { this.width = size.width; cx.notify(); }
      })
      .child(
        h_flex().flex_none().h(34).px(10).gap(6).items_center().border_b(1).border_color(t.border)
          .child(svg(`${ASSETS}/panel.svg`).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().text_size(13).font_semibold().child("Agent tree"))
          .when(!isOverlay, (el) => el.child(
            this.button(
              t,
              "at-popout",
              "⤢",
              () => openOverlay({ mod: NAME, kind: "window", key: NAME, width: 460, height: 680 }),
              "Pop out window",
            ),
          ))
          .when(isOverlay, (el) => el.child(
            this.button(t, "at-close", "×", () => closeOverlay(props().overlay), "Close"),
          )),
      )
      .child(
        v_flex().flex_none().px(10).py(6).gap(6).border_b(1).border_color(t.border)
          .child(
            h_flex().gap(6).items_center()
              .child(
                div().id("at-search").flex_1().min_w(0).h(26).px(8).flex().items_center().rounded(6).border_1()
                  .border_color(query ? t.accent : t.border).bg(t.raised).cursor_text()
                  .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.search.focus(); })
                  .child(Input.new(this.search).flex_1().h_full().text_size(12).text_color(t.foreground)),
              )
              .when(Boolean(query), (el) => el.child(
                this.button(t, "at-clear", "Clear", (cx) => { this.search.set_value(""); cx.notify(); }),
              )),
          )
          .child(
            h_flex().gap(4).items_center().flex_wrap()
              .children(MODES.map(([id, label]) => this.chip(t, `at-mode-${id}`, label, this.mode === id, (cx) => this.setMode(id, cx))))
              .child(div().flex_1())
              .child(
                this.button(t, "at-machine-btn", `${machineLabel} ▾`, (cx) => {
                  this.machineMenuOpen = !this.machineMenuOpen;
                  cx.notify();
                }, "Filter by machine"),
              )
              .child(this.button(t, "at-expand", "⊞", (cx) => this.setCollapsedBulk(expandableIds, false, cx), searching ? "Expanded while searching" : "Expand all", searching))
              .child(this.button(t, "at-collapse", "⊟", (cx) => this.setCollapsedBulk(expandableIds, true, cx), searching ? "Folding paused while searching" : "Collapse all", searching)),
          )
          .when(this.machineMenuOpen, (el) => el.child(
            h_flex().gap(4).items_center().flex_wrap()
              .child(this.chip(t, "at-m-pick-all", "All", this.machine === null, (cx) => this.setMachine(null, cx)))
              .child(this.chip(t, "at-m-pick-local", "This computer", this.machine === LOCAL_MACHINE, (cx) => this.setMachine(LOCAL_MACHINE, cx)))
              .children(machineList.map((m) => this.chip(t, `at-m-pick-remote-${m}`, m, this.machine === m, (cx) => this.setMachine(m, cx)))),
          )),
      )
      .child(
        v_flex().id("at-rows").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(1)
          .when(rows.length === 0, (el) => el.child(
            div().p(10).text_size(12).text_color(t.dim).child(emptyText),
          ))
          .children(renderedItems)
          .when(overflow > 0, (el) => el.child(
            div().px(8).py(6).text_size(11).text_color(t.dim).child(`${overflow} more — narrow the filter`),
          )),
      )
      .child(
        div().flex_none().px(10).py(5).border_t(1).border_color(t.border).text_size(10).text_color(t.dim)
          .child("Enter focus · l jump to lead · ←/→ fold · / search · solid = parent, dotted = crew"),
      );
  }
}

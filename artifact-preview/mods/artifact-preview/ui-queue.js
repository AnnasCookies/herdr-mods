// UI helpers for artifact-preview's inline composer, feedback queue, target pill and agent picker.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Textarea, Popover } from "gpui-base";
import { anchorLabel } from "./review.js";
import { pickList, machineMismatch } from "./route.js";

const stop = (_e, cx) => cx.stop_propagation();

/** Applies alpha (0..1) to a `#rgb` / `#rrggbb[aa]` colour token for GPUI `Color`. */
export function withAlpha(hex, alpha) {
  if (typeof hex !== "string" || !hex.startsWith("#")) return "#e5c07b59";
  const raw = hex.slice(1);
  let rgb;
  if (raw.length === 3) rgb = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
  else if (raw.length >= 6) rgb = raw.slice(0, 6);
  else return "#e5c07b59";
  const a = Math.max(0, Math.min(255, Math.round(alpha * 255))).toString(16).padStart(2, "0");
  return `#${rgb}${a}`;
}

/** Compact button that stops mouse-down propagation so clicking controls never drags a window. */
export function btn(t, id, label, action, opts = {}) {
  const { primary = false, active = false, danger = false, disabled = false, tooltip = null, px = 7 } = opts;
  const bg = disabled ? t.chrome : primary ? t.solid : active ? t.selected : t.chrome;
  const fg = disabled ? t.dim : primary ? t.solid_foreground : danger ? t.blocked : active ? t.foreground : t.muted;
  let el = div().id(id).px(px).h(22).flex().items_center().flex_none().rounded(6).text_size(11)
    .text_color(fg).bg(bg)
    .on_mouse_down("left", stop);
  if (tooltip) el = el.tooltip(tooltip);
  if (disabled) {
    el = el.cursor_default();
  } else {
    el = el.cursor_pointer()
      .hover((s) => s.bg(primary ? t.accent : t.hover).text_color(primary ? t.accent_foreground : danger ? t.blocked : t.foreground))
      .on_click((_e, cx) => action(cx));
  }
  return el.child(label);
}

export function statusColor(t, status) {
  if (status === "working") return t.working ?? t.accent;
  if (status === "blocked") return t.blocked ?? t.ansi1;
  if (status === "done") return t.done ?? t.ansi2;
  return t.idle ?? t.dim;
}

export function programIcon(t, program, size = 12) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.muted)
    : image(program.icon).size(size).flex_none();
}

function fmtClock(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function firstLine(text, maxLen = 72) {
  const line = String(text ?? "").split(/\r?\n/)[0].trim();
  return line.length > maxLen ? `${line.slice(0, maxLen - 1)}…` : line;
}

/** Action bar shown under the body when a file is open and the inline composer is closed. */
export function renderActionBar(t, { kind, htmlMode = null, canPin = true, hasSelection, canEditorSelect, onCommentSelection, onNoteFile }) {
  const showSelBtn = hasSelection || canEditorSelect;
  let hint = "Add a note on this file";
  if (kind === "image" || kind === "svg") {
    hint = canPin ? "Click image to drop a pin" : "Image dimensions unknown; use Note on file";
  } else if (kind === "pdf") {
    hint = canPin ? "Click the page to drop a pin" : "Page not ready; use Note on file";
  } else if (kind === "html" && htmlMode === "visual") {
    hint = canPin ? "Click the page to drop a pin" : "Page not ready; use Note on file";
  } else if (kind === "markdown" || kind === "html") {
    hint = "Select text to comment";
  } else if (kind === "text") {
    hint = "Select lines to comment";
  }
  return h_flex().flex_none().h(30).px(10).gap(6).items_center().border_t(1).border_color(t.border).bg(t.chrome)
    .when(showSelBtn, (el) => el.child(btn(t, "pv-comment-sel", "Comment", onCommentSelection, { primary: hasSelection })))
    .child(btn(t, "pv-note-file", "Note on file", onNoteFile))
    .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(hint));
}

/** Inline composer bar below the body. Ctrl/Cmd-Enter submits; Esc cancels. */
export function renderComposer(t, { composer, textarea, onSave, onCancel }) {
  const heading = composer.editId ? `Edit · ${anchorLabel(composer.anchor)}` : anchorLabel(composer.anchor);
  return v_flex().id("pv-composer").flex_none().p(8).gap(6).border_t(1).border_color(t.border).bg(t.chrome)
    .on_mouse_down("left", stop)
    .on_key_down((e, cx) => {
      if (e.key === "escape") {
        cx.stop_propagation();
        onCancel(cx);
      } else if ((e.modifiers.control || e.modifiers.platform) && e.key === "enter") {
        cx.stop_propagation();
        onSave(cx);
      }
    })
    .child(h_flex().items_center().gap(6)
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(heading))
      .child(btn(t, "pv-comp-cancel", "Cancel", onCancel))
      .child(btn(t, "pv-comp-save", composer.editId ? "Save" : "Add", onSave, { primary: true })))
    .when(Boolean(textarea), (el) => el.child(
      div().w_full().rounded(6).border_1().border_color(t.border).bg(t.input ?? t.surface)
        .child(Textarea.new(textarea).w_full().text_size(12))
    ))
    .child(div().text_size(10).text_color(t.dim).child("Ctrl/Cmd+Enter to save · Esc to cancel"));
}

function renderPickerContent(t, { liveAgents, currentSpace, selectedAddress, onSelect }) {
  const groups = pickList(liveAgents, currentSpace);
  if (groups.length === 0) {
    return v_flex().w(260).p(10).rounded(8).border_1().border_color(t.border).bg(t.popover ?? t.surface).shadow_md()
      .on_mouse_down("left", stop)
      .child(div().text_size(11.5).text_color(t.dim).child("No running agents available."));
  }
  const rows = [];
  for (const group of groups) {
    rows.push(
      div().px(8).py(3).text_size(10).font_semibold().text_color(t.dim).child(group.label)
    );
    for (const a of group.agents) {
      const chosen = a.address === selectedAddress;
      const icon = programIcon(t, a.program, 12);
      const label = a.app ?? a.program?.name ?? "agent";
      rows.push(
        h_flex().id(`pv-pick-${a.address}`).px(8).py(5).gap(6).items_center().rounded(5).cursor_pointer()
          .bg(chosen ? t.selected : t.popover ?? t.surface)
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => onSelect(a.address, cx))
          .child(div().size(7).rounded(4).flex_none().bg(statusColor(t, a.status)))
          .when(Boolean(icon), (el) => el.child(icon))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().text_size(11.5).text_color(t.foreground).child(`${label} · ${a.address}`))
            .when(Boolean(a.space_name || a.title), (el) => el.child(
              div().truncate().text_size(10).text_color(t.dim).child(`${a.space_name ?? ""}${a.status === "blocked" ? " · blocked" : ""}`)
            )))
      );
    }
  }
  return v_flex().w(280).max_h(260).overflow_y_scrollbar().p(4).gap(1)
    .rounded(8).border_1().border_color(t.border).bg(t.popover ?? t.surface).shadow_md()
    .on_mouse_down("left", stop)
    .children(rows);
}

/** Feedback queue list, collapsed sent history, target pill + picker popover, Send and Clear buttons. */
export function renderFeedbackTab(t, {
  current,
  session,
  staleIds,
  focusedItemId,
  resolved,
  liveAgents,
  currentSpace,
  pickerOpen,
  sending,
  clearConfirming,
  onTogglePicker,
  onPickAgent,
  onSelectItem,
  onEditItem,
  onDeleteItem,
  onSend,
  onClear,
}) {
  const items = session?.items ?? [];
  const sent = session?.sent ?? [];
  const mismatch = current ? machineMismatch(current.machine, resolved.address) : null;
  const agent = resolved.agent;
  const pillIcon = agent ? programIcon(t, agent.program, 11) : null;
  const pillText = agent
    ? `→ ${agent.app ?? agent.program?.name ?? "agent"} · ${agent.address} · ${resolved.reason}`
    : "→ Pick agent…";

  const trigger = h_flex().id("pv-target-pill").px(7).h(22).gap(5).items_center().rounded(6)
    .bg(t.chrome).border_1().border_color(t.border).cursor_pointer().min_w(0)
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stop)
    .when(Boolean(agent), (el) => el.child(div().size(6).rounded(3).flex_none().bg(statusColor(t, agent.status))))
    .when(Boolean(pillIcon), (el) => el.child(pillIcon))
    .child(div().truncate().text_size(11).text_color(agent ? t.foreground : t.dim).child(pillText));

  const picker = Popover.new("pv-agent-picker")
    .open(pickerOpen)
    .on_open_change((open, cx) => onTogglePicker(open, cx))
    .anchor("top_left")
    .overlay_closable(true)
    .trigger(trigger)
    .content(renderPickerContent(t, {
      liveAgents,
      currentSpace,
      selectedAddress: resolved.address,
      onSelect: onPickAgent,
    }));

  const rows = items.map((item, idx) => {
    const isStale = staleIds.has(item.id);
    const isFocused = item.id === focusedItemId;
    const isAmbiguous = Boolean(item.anchor?.ambiguous);
    const summary = item.type === "edit"
      ? `${firstLine(item.before || "(insert)", 28)} → ${firstLine(item.after || "(delete)", 28)}`
      : firstLine(item.text || "(empty)", 72);
    return h_flex().id(`fb-${item.id}`).flex_none().px(8).py(5).gap(6).items_center().rounded(5).cursor_pointer()
      .bg(isFocused ? t.selected : t.surface).hover((s) => s.bg(t.hover))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => onSelectItem(item, cx))
      .child(div().w(18).flex_none().text_size(10.5).font_semibold().text_color(t.dim).child(`${idx + 1}.`))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(5).items_center()
          .child(div().truncate().text_size(11).font_medium().text_color(t.foreground).child(anchorLabel(item.anchor)))
          .when(isAmbiguous, (el) => el.child(div().px(4).rounded(4).text_size(9.5).bg(t.chrome).text_color(t.blocked).child("ambiguous")))
          .when(isStale, (el) => el.child(div().px(4).rounded(4).text_size(9.5).bg(t.chrome).text_color(t.blocked).child("stale"))))
        .child(div().truncate().text_size(11).text_color(t.muted).child(summary)))
      .when(item.type === "comment", (el) => el.child(btn(t, `fb-ed-${item.id}`, "Edit", (cx) => onEditItem(item, cx), { px: 6 })))
      .child(btn(t, `fb-del-${item.id}`, "Del", (cx) => onDeleteItem(item.id, cx), { danger: true, px: 6 }));
  });

  const sentRows = [...sent].reverse().map((s, idx) =>
    h_flex().id(`sent-${s.batch}-${idx}`).flex_none().px(8).py(3).gap(6).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim)
        .child(`Sent #${s.batch} to ${s.to} · ${fmtClock(s.at)} · ${s.count} ${s.count === 1 ? "item" : "items"}`))
  );

  const sendDisabled = sending || items.length === 0 || !resolved.address;
  const sendLabel = sending ? "Sending…" : `Send (${items.length})`;

  return v_flex().flex_1().min_h(0)
    .child(v_flex().id("pv-feedback-list").flex_1().min_h(0).overflow_y_scrollbar().p(4).gap(2)
      .when(items.length === 0 && sent.length === 0, (el) => el.child(
        div().p(8).text_size(11.5).text_color(t.dim).child(
          current ? "No feedback queued for this file yet." : "Open a file to add comments or edits."
        )
      ))
      .children(rows)
      .children(sentRows))
    .when(Boolean(mismatch), (el) => el.child(
      div().flex_none().px(10).py(2).border_t(1).border_color(t.border).text_size(10).text_color(t.blocked).child(mismatch)
    ))
    .child(h_flex().flex_none().h(32).px(8).gap(6).items_center().border_t(1).border_color(t.border).bg(t.surface)
      .child(div().flex_1().min_w(0).child(picker))
      .when(items.length > 0, (el) => el.child(
        btn(t, "pv-clear", clearConfirming ? "Confirm clear?" : "Clear", onClear, { danger: clearConfirming, px: 6 })
      ))
      .child(btn(t, "pv-send", sendLabel, onSend, { primary: !sendDisabled, disabled: sendDisabled })));
}

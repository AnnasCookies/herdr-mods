// SPDX-License-Identifier: MIT
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, machines, panes, props, run, setShared, shared, terminals, theme } from "herdr";
import { badge, button, header, notice, PAD, panel, section, statusDot, TEXT } from "./kit.js";
import { compare, LIMIT, readSnapshot, SNAPSHOT, snapshot } from "./recovery.js";

const NAME = "session-recovery";
const TITLES = { changed: "Check manually", uncertain: "Unconfirmed", same: "Same terminal", fresh: "New since snapshot" };

function read() {
  const raw = shared(SNAPSHOT);
  const result = { saved: null, broken: false, raw };
  try {
    result.saved = readSnapshot(raw);
  } catch {
    result.broken = true;
  }
  return { ...result, ...compare(terminals(), machines(), result.saved) };
}

export default class SessionRecovery extends View {
  init() {
    this.confirm = null;
    this.message = null;
  }

  ask(action, view, cx) {
    const proposed = action === "save" ? snapshot(view.live, Date.now()) : null;
    this.confirm = { action, before: JSON.stringify(view.raw), proposed };
    this.message = null;
    cx.notify();
  }

  commit(cx) {
    const card = this.confirm;
    this.confirm = null;
    try {
      const view = read();
      if (JSON.stringify(view.raw) !== card.before) {
        this.message = "Another window changed the snapshot. Check the new list first.";
      } else if (card.action === "clear") {
        setShared(SNAPSHOT, null);
      } else if (!view.live.length || view.live.length > LIMIT ||
          JSON.stringify(snapshot(view.live, card.proposed.at)) !== JSON.stringify(card.proposed)) {
        this.message = "The list has changed. Check the live agents before saving.";
      } else {
        setShared(SNAPSHOT, snapshot(view.live, Date.now()));
      }
    } catch {
      this.message = "Could not update the snapshot. Check Herdr's shared storage.";
    }
    cx.notify();
  }

  copy(item, cx) {
    try {
      cx.write_to_clipboard(item.command);
      this.message = `Copied ${item.command}. Run it in the original project to find a session.`;
    } catch {
      this.message = `Could not copy. The command is ${item.command}.`;
    }
    cx.notify();
  }

  show(term, cx) {
    try {
      const live = read().live.find((row) => row.address === term.address);
      if (!live || live.kind !== term.kind || live.born !== term.born) {
        this.message = "The agent has changed. Choose its current row.";
        cx.notify();
        return;
      }
      const pane = panes().find((p) => p.terminal === term.address);
      const overlay = props()?.overlay;
      if (overlay) closeOverlay(overlay);
      if (pane) run("pane.focus", { pane: pane.pane });
      else run("terminal.peek", { terminal: term.address });
    } catch {
      this.message = "Could not show this terminal. Check its connection.";
      cx.notify();
    }
  }

  render() {
    const t = theme();
    const view = read();
    const { saved, live } = view;
    const count = live.length;
    const date = saved && new Date(saved.at).toISOString().slice(0, 16).replace("T", " ");
    const disabled = view.broken || !count || count > LIMIT;
    const summary = saved ? `Saved ${date} UTC · ${saved.rows.length} ${saved.rows.length === 1 ? "agent" : "agents"}`
      : "Save a list before a restart to see which agents are still at their terminals.";
    const list = v_flex().id("recovery-list").flex_1().min_h(0).overflow_y_scrollbar().pb(8);
    for (const [group, items] of Object.entries(view.groups)) {
      if (!items.length) continue;
      const title = saved ? TITLES[group] : "Live agents";
      list.child(section(t, `heading-${group}`, title, String(items.length)));
      list.children(items.slice(0, LIMIT).map((item, i) => this.row(t, item, group, i)));
    }
    if (!saved && !count) {
      list.child(notice(t, "none", "No live agents on ready machines. Start an agent in Herdr to see it here.", t.dim));
    }
    const clearing = this.confirm?.action === "clear";
    const confirmText = clearing ? "Forget the saved list? Running agents stay open."
      : saved ? "Replace the list with live agents on ready machines? This drops any offline entries."
        : "Save this list locally? It includes agents on ready machines only.";
    return panel(t, NAME)
      .child(header(t, { name: NAME, title: "Session recovery", note: `${count} live`, popOut: { width: 620, height: 660 } }))
      .child(v_flex().flex_none().px(PAD).py(8).gap(6)
        .child(div().font_medium().child(view.broken ? "Unreadable snapshot. Clear it to start again." : summary))
        .child(div().text_color(t.muted).text_size(TEXT.small).child("A terminal match cannot confirm the same conversation. Keep applies to the terminal."))
        .when(!this.confirm, (el) => el.child(h_flex().gap(6).flex_wrap()
          .child(button(t, "save", saved ? "Replace snapshot…" : "Save snapshot…", (cx) => this.ask("save", view, cx), { strong: !saved, disabled }))
          .when(Boolean(saved || view.broken), (line) => line.child(button(t, "clear", "Clear…", (cx) => this.ask("clear", view, cx))))))
        .when(Boolean(this.confirm), (el) => el
          .child(div().text_size(TEXT.small).child(confirmText))
          .when(!clearing, (box) => box.child(div().text_size(TEXT.small).text_color(t.muted)
            .child("Other local mods can see terminal addresses, agent types, creation times and save time.")))
          .child(h_flex().gap(6).flex_wrap()
            .child(button(t, "confirm", clearing ? "Clear list" : "Save list", (cx) => this.commit(cx), { strong: true, disabled: !clearing && disabled }))
            .child(button(t, "cancel", "Cancel", (cx) => { this.confirm = null; cx.notify(); })))))
      .when(Boolean(this.message), (el) => el.child(notice(t, "message", this.message, t.accent)))
      .when(count > LIMIT, (el) => el.child(notice(t, "limit", `Over ${LIMIT} agents. Saving is disabled and each group shows at most ${LIMIT} rows.`)))
      .child(list);
  }

  row(t, item, group, index) {
    const id = `${group}-${index}`;
    const live = item.live;
    const label = live?.keep === true ? "Kept" : live?.keep === false ? "Keep off" : "Keep unknown";
    const colour = group === "changed" ? t.blocked : group === "uncertain" || live?.keep === false ? t.working : t.muted;
    return h_flex().id(id).flex_none().min_h(44).px(PAD).py(4).gap(7).items_center()
      .child(live?.status ? statusDot(t, live.status) : div().size(14).flex_none())
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_medium().truncate().child(item.label))
        .child(div().truncate().text_size(TEXT.small).text_color(t.muted).child(item.address)))
      .child(badge(t, item.note ?? label, colour))
      .when(Boolean(live), (el) => el.child(button(t, `show-${id}`, "Show", (cx) => this.show(live, cx), { tip: `Show ${item.address}` })))
      .when(Boolean(item.command), (el) => el.child(button(t, `copy-${id}`, "Copy command", (cx) => this.copy(item, cx), { tip: item.command })));
  }
}

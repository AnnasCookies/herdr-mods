// The two faces of Preview, the list and the open file, and the keys that move between them.
// Methods of the Preview view, mixed in by main.js.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  agents, checking, closeOverlay, focused, machines, notify, props, setShared, settings, shared, spaces, theme, window,
} from "herdr";
import { fmtSize } from "./artifacts.js";
import { fileKey, removeItem, clearItems, staleEditIds } from "./review.js";
import { resolveTarget } from "./route.js";
import { annotatable, choices } from "./annotation-launch.js";
import { annotate } from "./annotation-native.js";
import { annotationView } from "./annotation-ui.js";
import { clampPage, htmlPinSelection } from "./render.js";
import { prepareListing, parentPath, homeTarget, machineList } from "./browse.js";
import { btn, renderActionBar, renderComposer, renderFeedbackTab } from "./ui-queue.js";
import { renderBrowse } from "./ui-browse.js";
import { ICON, renderLinks, recentRows, renderRecent, renderBoard } from "./ui-list.js";
import { renderBody, limitButton, limitPanel } from "./ui-view.js";
import { TEXT, PAD, HEADER_H, panel, iconButton, segments, header, notice } from "./kit.js";
import { clean, nameOf, shortPath } from "./links.js";
import { searchBoard, boardState } from "./board.js";
import { NAME, boardHost, boardCachePath, focusedFrom, readSharedCurrent } from "./host.js";

const CLEAR_CONFIRM_MS = 3000;

export const frame = {
  /** The rows of the list in front, as the keyboard and Previous and Next see them. */
  rows() {
    if (this.tab === "recent" || (this.tab === "links" && !this.matched.links.length)) {
      const from = focusedFrom();
      const targets = this.list.map((f) => ({ path: f.path, machine: f.machine, from, known: f }));
      return targets.map((target, i) => (cx) => this.openFrom(targets, i, cx));
    }
    if (this.tab === "links") return this.matched.links.map((link) => (cx) => this.openLink(link, cx));
    if (this.tab === "board") {
      const targets = this.boardTargets(searchBoard(this.boardItems, this.boardSearch.value()).rows);
      return targets.map((_target, i) => (cx) => this.openFrom(targets, i, cx));
    }
    return [];
  },

  keyDown(e, cx) {
    if (this.annotations) return this.annotations.key(e,cx);
    if (this.limitOpen) {
      if (e.key === "escape") { this.limitOpen = false; cx.notify(); cx.stop_propagation(); }
      return;
    }
    if (this.composer || this.editing || e.modifiers?.control || e.modifiers?.platform || e.modifiers?.alt) return;
    if (this.view === "file") {
      const pdf = this.shown?.kind === "pdf";
      if (e.key === "escape") this.showList(cx);
      else if (e.key === "[" || (!pdf && e.key === "left")) this.step(-1, cx);
      else if (e.key === "]" || (!pdf && e.key === "right")) this.step(1, cx);
      else if (pdf && e.key === "left") this.stepPage(-1, cx);
      else if (pdf && e.key === "right") this.stepPage(1, cx);
      else return;
    } else {
      const rows = this.rows();
      if (e.key === "down" || e.key === "up") {
        if (!rows.length) return;
        this.cursor = Math.max(0, Math.min(rows.length - 1, this.cursor + (e.key === "down" ? 1 : -1)));
        this.scroll?.scroll_to_item(this.cursor);
        cx.notify();
      } else if (e.key === "enter" && rows[this.cursor]) rows[this.cursor](cx);
      else if (e.key === "escape" && this.current) { this.view = "file"; cx.notify(); }
      else return;
    }
    cx.stop_propagation();
  },

  /** A link that came in while something else was in front: said once, with one click to see it. */
  renderFresh(t) {
    const fresh = this.fresh;
    if (!fresh) return null;
    return notice(t, "pv-fresh", `New link: ${fresh.link.label}`, t.accent, h_flex().gap(4).flex_none()
      .child(btn(t, "pv-fresh-open", "Open", (cx) => { this.fresh = null; this.keys?.focus(); this.openLink(fresh.link, cx); }, { primary: true }))
      .child(iconButton(t, "pv-fresh-hide", "x", "Dismiss", (cx) => { this.fresh = null; cx.notify(); }, { size: 22 })));
  },

  renderAsk(t) {
    const ask = this.pushAsk;
    if (!ask || (ask.key !== "auto" && ask.key !== "hand" && ask.key !== this.currentKey())) return null;
    const to = ask.auto ? "" : ask.project ? ` Project: ${ask.project}.` : "";
    return v_flex().id("pv-ask").flex_none().mx(PAD - 6).my(4).p(8).gap(6).rounded(7).bg(t.raised)
      .child(div().text_size(TEXT.small).text_color(t.foreground).child(`${ask.warnings.join(" ")}${to} Board: ${ask.origin}`))
      .child(h_flex().gap(6).justify_end()
        .child(btn(t, "pv-ask-no", "Cancel", (cx) => { this.pushAsk = null; cx.notify(); }))
        .child(btn(t, "pv-ask-yes", ask.auto ? "Turn on" : "Push", (cx) => this.confirmPush(cx, ask), { primary: true })));
  },

  followButton(t) {
    const on = shared(`${NAME}.follow`) === true;
    return iconButton(t, "pv-follow", `${ICON}/i-follow.svg`, on ? "Following new links: on" : "Follow: open new links as they arrive", (cx) => {
      setShared(`${NAME}.follow`, !on);
      cx.notify();
    }, { on });
  },

  autoRow() {
    if (!boardHost()) return null;
    const space = spaces().find((s) => s.id === this.front?.space);
    return space ? { space: space.name, on: Boolean(this.autoSpaces()[this.autoKey(space)]) } : null;
  },

  renderList(t) {
    const front = this.front ?? { machine: null };
    const feed = this.feed(front.machine);
    const now = Date.now();
    const c = this.current;
    const from = focusedFrom();
    const recentTargets = this.list.map((f) => ({ path: f.path, machine: f.machine, from, known: f }));
    const recent = () => recentRows(t, this.list, {
      current: c, cursor: this.cursor, now,
      onOpen: (f, cx) => { this.keys?.focus(); this.openFrom(recentTargets, this.list.indexOf(f), cx); },
    });
    let body;
    if (this.tab === "links") {
      const ledger = this.ledger();
      const host = boardHost();
      body = renderLinks(t, {
        rows: this.matched.links.map((link) => {
          const info = link.path ? this.fileInfo(front.machine, link.path) : undefined;
          return {
            link,
            gone: info === null,
            fresh: this.newTargets.has(link.target),
            onBoard: link.url ? "same" : info ? boardState(ledger, host, { machine: front.machine, path: link.path, ...info })?.state : null,
            on: Boolean(c && (link.url ? c.url === link.url : c.path === link.path && (c.machine ?? null) === front.machine)),
          };
        }),
        scope: this.matched.scope,
        shared: this.matched.shared,
        machine: front.machine,
        home: feed.home,
        error: feed.error,
        reading: !feed.read,
        now,
        cursor: this.cursor,
        scroll: this.scroll,
        auto: this.autoRow(),
        recent: recent(),
        onOpen: (r, cx) => { this.keys?.focus(); this.openLink(r.link, cx); },
        onAuto: (cx) => this.toggleAuto(cx),
        onRetry: (cx) => this.readLinks(cx, front.machine, true),
      });
    } else if (this.tab === "recent") {
      const at = this.recentAt();
      body = renderRecent(t, {
        rows: recent(),
        folder: at ? `${at.machine ? `${at.machine}: ` : ""}${shortPath(at.cwd, feed.home)}` : null,
        error: this.listError,
        reading: this.listFor === null,
        scroll: this.scroll,
      });
    } else if (this.tab === "board") {
      const found = searchBoard(this.boardItems, this.boardSearch.value());
      const targets = this.boardTargets(found.rows);
      body = renderBoard(t, {
        rows: found.rows,
        more: found.more,
        error: this.boardError,
        reading: this.boardAt === 0,
        search: this.boardSearch,
        host: boardHost(),
        cursor: this.cursor,
        scroll: this.scroll,
        now,
        current: c,
        auto: this.autoRow(),
        skipped: this.skipped().filter((e) => !e.dismissed),
        onPushSkipped: (entry, cx) => this.pushSkipped(cx, entry),
        onDismissSkipped: (entry, cx) => this.dismissSkipped(cx, entry),
        onOpen: (item, cx) => { this.keys?.focus(); this.openFrom(targets, found.rows.indexOf(item), cx); },
        onAuto: (cx) => this.toggleAuto(cx),
        onRefresh: (cx) => this.refreshBoard(cx, true),
      });
    } else {
      const listing = prepareListing(
        { path: this.browsePath, home: this.browseHome, entries: this.browseRaw },
        { query: this.browseFilter.value(), dots: this.browseDots },
      );
      body = v_flex().flex_1().min_h(0).child(renderBrowse(t, {
        machines: machineList(machines()),
        machine: this.browseMachine,
        path: listing.path || this.browsePath,
        home: listing.home || this.browseHome,
        rows: listing.rows,
        more: listing.more,
        error: this.browseError,
        filter: this.browseFilter,
        dots: this.browseDots,
        pending: Boolean(this.browseListing),
        onMachine: (name, machineCx) => {
          this.browseMachine = name ?? null;
          const remembered = this.browseRemember.get(this.browseMachine ?? "");
          this.browsePath = remembered || "~";
          this.refreshBrowse(machineCx, this.browsePath);
        },
        onCrumb: (crumbPath, crumbCx) => {
          this.browsePath = crumbPath;
          this.refreshBrowse(crumbCx, crumbPath);
        },
        onHome: (homeCx) => {
          const home = homeTarget();
          this.browsePath = home;
          this.refreshBrowse(homeCx, home);
        },
        onUp: (upCx) => {
          const next = parentPath(this.browsePath || "/");
          this.browsePath = next;
          this.refreshBrowse(upCx, next);
        },
        onSpace: (spaceCx) => {
          const here = this.recentAt();
          if (!here) return;
          this.browseMachine = here.machine ?? null;
          this.browsePath = here.cwd;
          this.refreshBrowse(spaceCx, here.cwd);
        },
        onToggleDots: (dotCx) => { this.browseDots = !this.browseDots; dotCx.notify(); },
        onRefresh: (refreshCx) => this.refreshBrowse(refreshCx, this.browsePath || "~"),
        onOpen: (entry, openCx) => { if (!entry.dir) this.keys?.focus(); this.openBrowsed(entry, openCx); },
      }));
    }
    const actions = [limitButton(this, t)];
    if (c) actions.push(iconButton(t, "pv-resume", `${ICON}/i-next.svg`, "Back to the open file", (cx) => { this.view = "file"; cx.notify(); }));
    actions.push(this.followButton(t));
    actions.push(iconButton(t, "pv-refresh", `${ICON}/i-refresh.svg`, "Read again", (cx) => {
      this.refreshList(cx, true);
      this.refreshLinks(cx, true);
      this.checkLinks(cx, front.machine, true);
      if (this.tab === "board") this.refreshBoard(cx, true);
      if (this.tab === "browse") this.refreshBrowse(cx, this.browsePath || "~");
    }));
    if (!props()?.overlay) actions.push(iconButton(t, "pv-popout", `${ICON}/pop-out.svg`, "Open Preview in a window", () => this.popOut()));
    const agent = front.address ? agents().find((a) => a.address === front.address) : null;
    const who = [agent?.program?.name, front.spaceName].filter(Boolean).join(" · ");
    const tabs = [["links", "Links"], ["recent", "Recent"], ["browse", "Browse"]];
    if (boardHost()) tabs.push(["board", "Board"]);
    return [
      header(t, { name: NAME, title: "Preview", note: who, actions, popOut: null }),
      limitPanel(this, t),
      h_flex().flex_none().px(PAD - 6).pb(4).overflow_hidden()
        .child(segments(t, "pv-tabs", tabs, this.tab, (id, cx) => this.showTab(id, cx))),
      this.tab === "links" ? null : this.renderFresh(t),
      this.renderAsk(t),
      body,
    ].filter(Boolean);
  },

  renderFile(t, session) {
    const c = this.current;
    const s = this.shown;
    const itemCount = session?.items?.length ?? 0;
    const hasDraft = Boolean(session?.draft && typeof s?.text === "string" && session.draft !== s.text);
    const canEdit = Boolean(c && !c.url && s && typeof s.text === "string" && !s.visualOnly && (s.kind === "markdown" || s.kind === "html" || s.kind === "text"));
    const modes = s?.kind === "html" && typeof s?.text === "string" && !this.editing && !s?.visualOnly;
    const state = this.openState();
    const feed = this.feed(c.machine);
    const path = c.url ?? c.path;
    const where = `${c.machine ? `${c.machine}: ` : ""}${shortPath(path, feed.home ?? this.feed(this.front?.machine).home, Math.max(16, Math.floor((this.width - 200) / 6.2)))}`;
    const canAnnotate = !this.editing && !this.composer && annotatable(s);
    const canStep = this.trail.length > 1 && this.trailAt >= 0;

    const top = h_flex().flex_none().h(HEADER_H).px(8).gap(4).items_center()
      .child(iconButton(t, "pv-back", `${ICON}/i-back.svg`, "Back to the list (Esc)", (cx) => this.showList(cx)))
      .child(div().id("pv-title").flex_1().min_w(0).truncate().px(2).text_size(TEXT.title).font_medium().tooltip(path)
        .child(c.title || clean(nameOf(path))))
      .when(canAnnotate, (el) => el.child(btn(t, "pv-annotate",
        "Annotate", (cx) => annotate(this, cx),
        { primary: true, tooltip: "Draw and comment here in Herdr" })))
      .when(canStep, (el) => el
        .child(iconButton(t, "pv-prev", `${ICON}/i-prev.svg`, "Previous ([)", (cx) => this.step(-1, cx), { disabled: this.trailAt <= 0 }))
        .child(iconButton(t, "pv-next", `${ICON}/i-next.svg`, "Next (])", (cx) => this.step(1, cx), { disabled: this.trailAt >= this.trail.length - 1 })))
      .when(!c.url && this.canPush(), (el) => el.child(iconButton(t, "pv-push",
        `${ICON}/${state?.state === "same" ? "i-onboard" : "i-push"}.svg`,
        this.pushing ? "Pushing…" : state?.state === "same" ? "On the board" : state ? "Changed since it was pushed: push again" : "Push to board",
        (cx) => this.push(cx), { disabled: this.pushing || state?.state === "same", on: state?.state === "same" })))
      // Holds the push button's place, so Previous and Next don't move under the pointer while stepping.
      .when(canStep && (Boolean(c.url) || !this.canPush()), (el) => el.child(div().flex_none().w(26)))
      .when(!props()?.overlay, (el) => el.child(iconButton(t, "pv-popout", `${ICON}/pop-out.svg`, "Open Preview in a window", () => this.popOut())))
      .when(Boolean(props()?.overlay), (el) => el.child(iconButton(t, "pv-close", "x", "Close", () => closeOverlay(props().overlay))));

    const sub = h_flex().flex_none().min_h(26).pl(PAD).pr(8).pb(2).gap(4).items_center()
      .child(div().id("pv-where").flex_1().min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim).tooltip(path)
        .child(s?.size ? `${where} · ${fmtSize(s.size)}` : where))
      .when(s?.kind === "html" && !this.editing && !this.composer && !this.transfer, (el) => el.child(limitButton(this, t)))
      .when(canEdit, (el) => el.child(btn(t, "pv-edit", this.editing ? "Done" : hasDraft ? "Edit*" : "Edit", (cx) => {
        if (this.editing) this.exitEditMode(cx);
        else this.enterEditMode(cx);
      }, { active: this.editing || hasDraft })))
      .child(iconButton(t, "pv-copy", `${ICON}/i-copy.svg`, c.url ? "Copy link" : "Copy path", (cx) => {
        cx.write_to_clipboard(path);
        notify({ title: c.url ? "Copied link" : "Copied path", level: "info", timeout: 1500 });
      }))
      .when(this.canOpenOutside(), (el) => el.child(iconButton(t, "pv-open", `${ICON}/i-external.svg`,
        c.url || s?.kind === "html" ? "Open in browser" : "Open in its usual app", () => this.openOutside())))
      .child(iconButton(t, "pv-reload", `${ICON}/i-refresh.svg`, "Reload", (cx) => this.open(c, cx, null, false, false)))
      .child(this.followButton(t));

    const liveAgents = agents();
    const f = focused();
    const resolved = resolveTarget(session, liveAgents, f);
    const staleIds = typeof s?.text === "string" && itemCount > 0 ? staleEditIds(session.items, s.text) : new Set();
    const canComment = Boolean(c && s && !s.loading && !s.error && !this.editing);
    const boardLink = state?.url && !c.url
      ? h_flex().flex_none().pl(PAD).pr(8).pb(2).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(TEXT.micro).text_color(t.muted)
          .child(state.state === "same" ? "On the board" : "An earlier version is on the board"))
        .child(btn(t, "pv-board-copy", "Copy link", (cx) => {
          cx.write_to_clipboard(state.url);
          notify({ title: "Copied link", body: state.url, level: "info", timeout: 2000 });
        }))
      : null;

    return [
      top,
      sub,
      limitPanel(this, t),
      modes ? h_flex().flex_none().px(PAD - 6).pb(4).child(segments(t, "pv-mode", [["visual", "Visual"], ["text", "Text"], ["source", "Source"]], this.htmlMode, (id, cx) => this.setHtmlMode(id, cx))) : null,
      boardLink,
      this.renderFresh(t),
      this.renderAsk(t),
      div().id("pv-body").flex_1().min_h(100).overflow_hidden().border_t(1).border_color(t.border)
        .on_size_change((size, cx) => {
          const zoom = Number(settings()?.zoom) || 1;
          const w = size.width / zoom;
          const h = size.height / zoom;
          if (Math.abs(w - this.bodyWidth) >= 1 || Math.abs(h - this.bodyHeight) >= 1) {
            this.bodyWidth = w;
            this.bodyHeight = h;
            cx.notify();
          }
        })
        .child(renderBody(this, t, session)),
      this.composer ? renderComposer(t, {
        composer: this.composer,
        textarea: this.textarea,
        onSave: (cx) => this.saveComposer(cx),
        onCancel: (cx) => this.closeComposer(cx),
      }) : null,
      canComment && !this.composer ? h_flex().flex_none().items_center().border_t(1).border_color(t.border).bg(t.chrome)
        .child(div().flex_1().min_w(0).child(renderActionBar(t, {
          kind: s?.kind,
          htmlMode: this.htmlMode,
          canPin: Boolean(s?.natural),
          hasSelection: Boolean(this.selection?.text),
          canEditorSelect: Boolean(this.editor && (s?.kind === "text" || (s?.kind === "html" && this.htmlMode === "source"))),
          onCommentSelection: (cx) => this.commentOnSelection(cx),
          onNoteFile: (cx) => this.openComposer({ kind: "file" }, cx),
        })))
        .when(itemCount > 0 || (session?.sent?.length ?? 0) > 0 || this.feedbackOpen, (el) => el.child(div().flex_none().pr(8).child(
          btn(t, "pv-feedback", `Feedback (${itemCount})`, (cx) => { this.feedbackOpen = !this.feedbackOpen; cx.notify(); }, { active: this.feedbackOpen })))) : null,
      this.feedbackOpen && !this.composer ? v_flex().flex_none().h(Math.min(260, Math.max(130, Math.round(this.height * 0.3)))).min_h(0)
        .border_t(1).border_color(t.border)
        .child(renderFeedbackTab(t, this.feedbackProps(session, staleIds, resolved, liveAgents, f))) : null,
    ].filter(Boolean);
  },

  feedbackProps(session, staleIds, resolved, liveAgents, f) {
    const displayedKey = this.currentKey();
    const recipient = choices().find((a) => a.address === resolved.address);
    const s = this.shown;
    return {
      current: this.current,
      session,
      staleIds,
      focusedItemId: this.focusedItemId,
      resolved,
      liveAgents,
      currentSpace: f?.space ?? null,
      pickerOpen: this.pickerOpen,
      sending: this.sending,
      clearConfirming: this.clearConfirmUntil > Date.now(),
      onTogglePicker: (open, cx) => { this.pickerOpen = open; cx.notify(); },
      onPickAgent: (addr, cx) => this.pickAgent(addr, cx),
      onSelectItem: (item, cx) => {
        this.focusedItemId = item.id;
        if (item.anchor?.kind === "pdf_pin" && s?.kind === "pdf") {
          this.pdfPage = clampPage(item.anchor.page, s.pages ?? item.anchor.page);
          this.shown = { ...s, image: undefined, loadingPage: true, error: undefined };
          this.queuePdf(cx);
        }
        const htmlPin = htmlPinSelection(
          { kind: s?.kind, width: this.htmlWidth, image: s?.image, htmlError: s?.htmlError },
          item.anchor,
        );
        if (htmlPin) {
          if (htmlPin.clearImage) {
            this.htmlWidth = htmlPin.width;
            this.shown = { ...this.shown, image: undefined, htmlError: undefined, loadingPage: true };
          }
          this.setHtmlMode(htmlPin.mode, cx);
        }
        if (item.anchor?.kind === "range" && this.editor && (s?.kind === "text" || (s?.kind === "html" && this.htmlMode === "source"))) {
          this.editor.set_selected_range({ start: item.anchor.start, end: item.anchor.end });
        }
        cx.notify();
      },
      onEditItem: (item, cx) => this.openComposer(item.anchor, cx, item.id, item.text ?? ""),
      onDeleteItem: (id, cx) => {
        const key = this.currentKey();
        if (!key) return;
        this.saveReviewStore(removeItem(this.reviewStore(), key, id));
        if (this.focusedItemId === id) this.focusedItemId = null;
        cx.notify();
      },
      onSend: (cx) => this.sendFeedback(cx, displayedKey, resolved.address, session?.items, recipient),
      onClear: (cx) => {
        const now = Date.now();
        if (this.clearConfirmUntil > now) {
          const key = this.currentKey();
          if (key) this.saveReviewStore(clearItems(this.reviewStore(), key));
          this.clearConfirmUntil = 0;
          this.focusedItemId = null;
        } else {
          this.clearConfirmUntil = now + CLEAR_CONFIRM_MS;
        }
        cx.notify();
      },
    };
  },

  render(cx) {
    const t = theme();
    // Follow `artifact-preview.current` (or legacy `.open`) whenever any copy or link.js updates it.
    // A link in another copy must not replace a review that is being edited.
    const asked = this.annotations ? null : readSharedCurrent();
    if (asked) {
      const askedKey = fileKey(asked.machine ?? null, asked.path ?? boardCachePath(asked.url));
      const askedAt = asked.at ?? 0;
      if ((askedAt && askedAt !== this.seenAt) || (!this.current && askedKey !== this.seenKey)) {
        this.seenAt = askedAt;
        this.seenKey = askedKey;
        this.trail = [];
        this.trailAt = -1;
        this.open(asked, cx, null, true, false);
      }
    }
    // A switch of terminal redraws, and is acted on here rather than at the next tick.
    if (!this.annotations && !checking() && this.followFront(cx)) {
      this.refreshList(cx, false);
      this.refreshLinks(cx, false);
    }

    const session = this.current && !this.annotations ? this.effectiveSession(this.reviewStore()) : null;
    return panel(t, "artifact-preview")
      .when(Boolean(this.keys), (el) => el.track_focus(this.keys).on_key_down((e, cx) => this.keyDown(e, cx)))
      .on_size_change((size, cx) => {
        const zoom = Number(settings()?.zoom) || 1;
        const w = size.width / zoom;
        const h = size.height / zoom;
        if (Math.abs(w - this.width) >= 1 || Math.abs(h - this.height) >= 1) {
          this.width = w;
          this.height = h;
          cx.notify();
        }
      })
      .on_drop((e, cx) => {
        const p = e.paths?.[0];
        if (!p) return;
        if (this.annotations) { this.annotations.attachment(cx, "attach", p); return; }
        this.trail = [];
        this.trailAt = -1;
        this.open({ path: p, machine: null, from: focusedFrom() }, cx);
      })
      .children(this.annotations ? annotationView(this,t,this.annotations,cx) : this.view === "file" && this.current ? this.renderFile(t, session) : this.renderList(t));
  },
};

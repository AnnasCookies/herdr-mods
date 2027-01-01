// What the viewer draws for the open file: picture, PDF page, HTML shot, text, and the editor. The
// state and every action live on the view (main.js), passed in as `v`.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, Input } from "gpui-base";
import { notify } from "herdr";
import { fmtSize, htmlLimit, DEFAULT_HTML_MIB, MAX_HTML_MIB } from "./artifacts.js";
import { containRect, fromPct, toPct } from "./geometry.js";
import { anchorLabel } from "./review.js";
import { webAssetNote, htmlBesideNote, zoomFit, HTML_WIDTHS } from "./render.js";
import { btn, withAlpha } from "./ui-queue.js";
import { chip, meter, notice, segments, statusDot, stop, PAD, TEXT } from "./kit.js";

/**
 * Picture, PDF page or HTML shot. `fit` is `contain` (letterbox), `width` (panel width, scroll down)
 * or `both` (natural size, scroll either way). Click maths uses the event's own bounds.
 */
export function imageStage(v, t, src, natural, pins, fit, surface, onPin) {
  const boxW = Math.max(80, v.bodyWidth - 16);
  const boxH = Math.max(80, v.bodyHeight - 16);
  const canPin = Boolean(natural && natural.width > 0 && natural.height > 0);
  let stageW = boxW;
  let stageH = boxH;
  let rect = null;
  if (canPin && fit === "contain") {
    rect = containRect({ width: boxW, height: boxH }, natural);
  } else if (canPin && fit === "width") {
    stageW = boxW;
    stageH = Math.max(1, Math.round(natural.height * (boxW / natural.width)));
    rect = { x: 0, y: 0, width: stageW, height: stageH };
  } else if (canPin && fit === "both") {
    stageW = Math.max(1, Math.round(natural.width));
    stageH = Math.max(1, Math.round(natural.height));
    rect = { x: 0, y: 0, width: stageW, height: stageH };
  }
  const draft = v.composer?.anchor;
  const draftHere = draft && !v.composer.editId && (
    (surface === "image" && draft.kind === "pin" && draft.surface !== "html")
    || (surface === "pdf" && draft.kind === "pdf_pin" && draft.page === v.pdfPage)
    || (surface === "html" && draft.kind === "pin" && draft.surface === "html" && draft.width === v.htmlWidth)
  );
  const stage = div().id("pv-img-stage").relative().w(stageW).h(stageH).bg(t.canvas).rounded(6)
    .when(canPin, (el) => el.cursor_crosshair())
    .when(!canPin, (el) => el.cursor_default())
    .on_mouse_down("left", (e, cx) => {
      cx.stop_propagation();
      v.keys?.focus();
      if (!canPin) {
        notify({ title: "Image dimensions unknown", body: "Use Note on file for this image format.", level: "info", timeout: 2500 });
        return;
      }
      if (!e.local_position || !e.bounds) return;
      const liveRect = fit === "contain"
        ? containRect({ width: e.bounds.width, height: e.bounds.height }, natural)
        : { x: 0, y: 0, width: e.bounds.width, height: e.bounds.height };
      const pt = toPct(e.local_position, liveRect, natural);
      if (!pt) return;
      onPin(pt, cx);
    })
    .child(image(src).w(stageW).h(stageH))
    .children(pins.map(({ item, idx }) => {
      const pos = fromPct(item.anchor, rect);
      if (!pos) return div();
      const active = item.id === v.focusedItemId;
      return div().id(`pin-${item.id}`).absolute()
        .left(Math.round(pos.x - 9)).top(Math.round(pos.y - 9)).w(18).h(18).rounded(9)
        .flex().items_center().justify_center().text_size(10).font_semibold()
        .bg(active ? t.solid : t.accent).text_color(active ? t.solid_foreground : t.accent_foreground)
        .border_1().border_color(t.surface).cursor_pointer().tooltip(item.text || anchorLabel(item.anchor))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          v.focusedItemId = item.id;
          v.feedbackOpen = true;
          cx.notify();
        })
        .child(String(idx + 1));
    }))
    .when(Boolean(draftHere), (el) => {
      const pos = fromPct(draft, rect);
      return pos
        ? el.child(div().id("pin-draft").absolute()
            .left(Math.round(pos.x - 7)).top(Math.round(pos.y - 7)).w(14).h(14).rounded(7)
            .bg(t.blocked).border_1().border_color(t.surface))
        : el;
    });
  if (fit === "contain") {
    return div().flex().items_center().justify_center().p(8).size_full().child(stage);
  }
  const scroller = div().id("pv-img-scroll").size_full().p(8);
  return (fit === "both" ? scroller.overflow_scrollbar() : scroller.overflow_y_scrollbar()).child(stage);
}

const toolRow = (t) => h_flex().flex_none().min_h(32).px(PAD - 6).py(3).gap(6).items_center().flex_wrap();

function picture(v, t, session) {
  const s = v.shown;
  const actual = v.imageZoom === "actual";
  return v_flex().size_full().min_h(0)
    .when(Boolean(s.natural), (el) => el.child(toolRow(t)
      .child(segments(t, "pv-zoom", [["fit", "Fit"], ["actual", "100%"]], v.imageZoom, (id, cx) => { v.imageZoom = id; cx.notify(); }))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim)
        .child(`${s.natural.width} × ${s.natural.height}${actual ? " · scroll to move" : ""}`))))
    .child(div().flex_1().min_h(0).overflow_hidden().child(
      imageStage(v, t, s.image, s.natural, v.pinsFor(session, "image"), actual ? "both" : "contain", "image", (pt, cx) => {
        v.openComposer({ kind: "pin", ...pt }, cx);
      })));
}

function pdf(v, t, session) {
  const s = v.shown;
  const pages = s.pages ?? 1;
  const bar = toolRow(t)
    .child(btn(t, "pv-pdf-prev", "Prev", (cx) => v.stepPage(-1, cx), { disabled: v.pdfPage <= 1, px: 6, tooltip: "Previous page (left arrow)" }))
    .child(div().text_size(TEXT.small).text_color(t.foreground).child(`Page ${v.pdfPage} of ${pages}`))
    .child(btn(t, "pv-pdf-next", "Next", (cx) => v.stepPage(1, cx), { disabled: v.pdfPage >= pages, px: 6, tooltip: "Next page (right arrow)" }))
    .child(div().flex_1())
    .child(segments(t, "pv-pdf-zoom", [["fit", "Fit"], ["large", "Large"], ["max", "Max"]], v.pdfZoom, (id, cx) => v.setZoom(id, cx)));
  let page;
  if (s.error) page = div().p(12).child(notice(t, "pv-pdf-error", s.error, t.blocked));
  else if (!s.image) page = div().p(PAD).text_size(TEXT.body).text_color(t.dim).child("Drawing page…");
  else page = imageStage(v, t, s.image, s.natural, v.pinsFor(session, "pdf"), zoomFit(v.pdfZoom), "pdf", (pt, cx) => {
    v.openComposer({ kind: "pdf_pin", page: v.pdfPage, ...pt }, cx);
  });
  return v_flex().size_full().min_h(0).child(bar).child(div().flex_1().min_h(0).overflow_hidden().child(page));
}

export function limitButton(v, t) {
  return btn(t, "pv-limit", `HTML · ${v.htmlLimitMiB()} MiB`, (cx) => {
    v.limitOpen = !v.limitOpen;
    if (v.limitOpen) v.limitField.set_value(String(v.htmlLimitMiB()));
    cx.notify();
  }, { active: v.limitOpen, tooltip: "Choose the largest HTML report to preview on this computer", px: 6 });
}

export function limitPanel(v, t) {
  if (!v.limitOpen) return null;
  const value = htmlLimit(v.limitField.value());
  return v_flex().flex_none().mx(8).mb(6).p(10).gap(7).rounded(8).bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().gap(6).items_center()
      .child(div().flex_1().font_medium().child("Maximum HTML size"))
      .child(btn(t, "pv-limit-close", "Close", (cx) => { v.limitOpen = false; cx.notify(); })))
    .child(h_flex().flex_wrap().items_center().gap(5)
      .children([8, 32, 64, DEFAULT_HTML_MIB, 256, MAX_HTML_MIB].map((n) =>
        btn(t, "pv-limit-" + n, String(n), (cx) => v.chooseLimit(n, cx), { px: 8, active: v.htmlLimitMiB() === n }))))
    .child(h_flex().items_center().gap(7)
      .child(div().text_size(TEXT.small).text_color(t.muted).child("Custom"))
      .child(div().w(68).h(26).px(5).rounded(5).border(1).border_color(t.border).bg(t.input)
        .child(Input.new(v.limitField).w_full().h_full().text_size(12)))
      .child(div().text_size(TEXT.small).child("MiB"))
      .child(btn(t, "pv-limit-apply", "Apply", (cx) => v.chooseLimit(v.limitField.value(), cx), { primary: true, disabled: !value })))
    .child(div().text_size(TEXT.small).text_color(value ? t.muted : t.working).child(value
      ? "Above 8 MiB, Preview draws a snapshot. Source editing stays limited to 1 MiB. Automatic sharing limits stay unchanged."
      : `Enter a whole number from 1 to ${MAX_HTML_MIB}.`));
}

function reportControls(v, t) {
  const { transfer, reportConfirm, reportError } = v;
  if (transfer) {
    const pct = 100 * transfer.done / transfer.total;
    return h_flex().px(PAD).py(6).gap(8).items_center().flex_none()
      .child(div().text_size(TEXT.small).child(`Copying · ${Math.floor(pct)}%`))
      .child(meter(t, pct, t.accent, { height: 6 }))
      .child(btn(t, "pv-cancel-copy", "Cancel", (cx) => { v.transfer = null; cx.notify(); }));
  }
  if (reportConfirm) {
    return v_flex().mx(PAD).mb(6).p(9).gap(6).rounded(8).flex_none().bg(t.surface)
      .child(div().font_medium().child(`Copy ${fmtSize(v.shown.size)} and open in browser?`))
      .child(div().text_size(TEXT.small).text_color(t.muted).child("Only open trusted reports. The page can run scripts and contact websites. A private copy stays in Preview’s cache."))
      .child(h_flex().gap(7)
        .child(btn(t, "pv-copy-open", "Copy & open", (cx) => v.copyReport(cx, "open"), { primary: true }))
        .child(btn(t, "pv-copy-dismiss", "Cancel", (cx) => { v.reportConfirm = false; cx.notify(); })));
  }
  return reportError ? notice(t, "pv-copy-error", reportError, t.blocked) : null;
}

function htmlVisual(v, t, session) {
  const s = v.shown;
  const web = webAssetNote(s.refs);
  const onBoard = v.current?.url && s.refs?.relative;
  const beside = onBoard ? `${s.refs.relative} beside this page on the board: load web assets to see them.` : htmlBesideNote(s.beside, v.current?.machine);
  const bar = toolRow(t)
    .child(segments(t, "pv-width", HTML_WIDTHS.map((w) => [String(w), String(w)]), String(v.htmlWidth), (id, cx) => v.setHtmlWidth(Number(id), cx)))
    .child(btn(t, "pv-rerender", "Re-render", (cx) => {
      v.shown = { ...v.shown, image: undefined, htmlError: undefined };
      v.queueHtml(cx, true);
      cx.notify();
    }, { px: 6 }))
    .when(Boolean(s.large && !v.current?.machine && v.canOpenOutside()), (el) => el
      .child(btn(t, "pv-full-local", "Open full report", () => v.openOutside(), { px: 7, tooltip: "Use the full page in your browser" })))
    .when(Boolean(v.current?.machine && !v.transfer), (el) => el
      .child(btn(t, "pv-full-report", "Open full report", (cx) => {
        v.reportConfirm = !v.reportConfirm;
        cx.notify();
      }, { px: 7, tooltip: "Copy this report to your computer and open it in your browser" })))
    .when(Boolean(s.large || s.refs?.count || onBoard), (el) => el.child(chip(t, "pv-web", v.allowNet ? "Web assets on" : "Load web assets", v.allowNet, (cx) => {
      v.allowNet = !v.allowNet;
      v.shown = { ...v.shown, image: undefined, htmlError: undefined };
      v.queueHtml(cx, true);
      cx.notify();
    }, { tip: s.large && v.current?.machine && !s.localReport ? "Allow web requests from " + v.current.machine : "Lets this page use your network" })));
  const notes = [beside, v.allowNet ? null : web, s.clip, s.visualOnly && !s.large ? "Too big to edit here" : null].filter(Boolean);
  const transfer = reportControls(v, t);
  let page;
  if (s.htmlError) {
    page = v_flex().p(12).gap(8)
      .child(notice(t, "pv-html-error", s.htmlError, t.blocked))
      .when(Boolean(s.large && v.current.machine && !s.localReport && !v.transfer), (el) => el.child(h_flex()
        .child(btn(t, "pv-render-here", "Render here", (cx) => v.copyReport(cx, "render"), { tooltip: "Copy the report and draw it locally" }))))
      .when(!s.visualOnly, (el) => el.child(h_flex().child(btn(t, "pv-show-text", "Show text", (cx) => v.setHtmlMode("text", cx)))));
  } else if (!s.image) {
    page = h_flex().p(PAD).gap(8).items_center().text_size(TEXT.body).text_color(t.muted)
      .child(statusDot(t, "working"))
      .child(`${s.phase || "Drawing page"}…`);
  } else {
    page = imageStage(v, t, s.image, s.natural, v.pinsFor(session, "html"), "width", "html", (pt, cx) => {
      v.openComposer({ kind: "pin", surface: "html", ...pt, width: v.htmlWidth }, cx);
    });
  }
  return v_flex().size_full().min_h(0)
    .child(bar)
    .when(Boolean(transfer), (el) => el.child(transfer))
    .when(notes.length > 0, (el) => el.child(div().flex_none().px(PAD).pb(4).text_size(TEXT.micro).text_color(t.dim).child(notes.join(" "))))
    .child(div().flex_1().min_h(0).overflow_hidden().child(page));
}

export function renderBody(v, t, session) {
  const s = v.shown;
  const note = (text) => div().p(PAD).text_size(TEXT.body).text_color(t.dim).child(text);
  if (!s) return note("Nothing open.");
  if (s.loading) return note(v.current?.url ? "Fetching from the board…" : "Loading…");
  if (s.error && s.kind !== "pdf") return div().p(8).child(notice(t, "pv-error", s.error, t.blocked));
  if (s.overLimit) {
    const fit = Math.ceil(s.size / 1024 ** 2);
    return v_flex().p(PAD).gap(10)
      .child(div().font_semibold().child("Report exceeds your limit"))
      .child(div().text_size(TEXT.body).text_color(t.muted).child(s.note))
      .child(h_flex().gap(6).flex_wrap()
        .when(fit <= MAX_HTML_MIB, (row) => row.child(btn(t, "pv-limit-fit", `Raise to ${fit} MiB`, (cx) => v.chooseLimit(fit, cx), { primary: true })))
        .child(btn(t, "pv-change-limit", "Change limit", (cx) => {
          v.limitOpen = true;
          v.limitField.set_value(String(v.htmlLimitMiB()));
          cx.notify();
        })));
  }
  if (s.note) return note(s.note);

  if (v.editing && v.editEditor) {
    const split = s.kind === "markdown" || s.kind === "html";
    const preview = s.kind === "markdown"
      ? TextView.markdown(`md-live-${v.seq}`, v.editPreviewText).scrollable(true).p(10).size_full()
      : s.kind === "html"
        ? TextView.html(`html-live-${v.seq}`, v.editPreviewText).scrollable(true).p(10).size_full()
        : null;
    const editHint = v.draftStale
      ? "File changed — queueing would overwrite newer changes"
      : v.draftOverwriteAccepted
        ? "Warning: queueing will overwrite newer changes in the file"
        : "Editing source (file on disk is unchanged)";
    return v_flex().size_full().min_h(0)
      .child(toolRow(t).bg(t.chrome)
        .child(div().flex_1().min_w(80).truncate().text_size(TEXT.micro)
          .text_color(v.draftStale || v.draftOverwriteAccepted ? t.blocked : t.dim)
          .child(editHint))
        .when(v.draftStale, (el) => el.child(btn(t, "pv-edit-keep", "Keep my version", (cx) => v.keepMyDraftVersion(cx), { danger: true })))
        .child(btn(t, "pv-edit-discard", "Discard", (cx) => v.discardDraft(cx)))
        .child(btn(t, "pv-edit-queue", "Queue edits", (cx) => v.queueEdits(cx), { primary: !v.draftStale, disabled: v.draftStale })))
      .child(div().flex_1().min_h(0).child(Editor.new(v.editEditor).size_full().text_size(12)))
      .when(split && Boolean(preview), (el) => el.child(
        div().flex_1().min_h(0).border_t(1).border_color(t.border).overflow_hidden().child(preview)
      ));
  }

  if (s.kind === "pdf") return pdf(v, t, session);
  if (s.kind === "html" && v.htmlMode === "visual") return htmlVisual(v, t, session);
  if ((s.kind === "image" || s.kind === "svg") && s.image) return picture(v, t, session);

  if (s.kind === "markdown") {
    let tv = TextView.markdown(`md-${v.seq}`, s.text).selectable(true).scrollable(true).p(PAD).size_full()
      .on_selection_change((sel, cx) => { v.selection = sel; cx.notify(); });
    const baseHighlight = t.selection || t.ansi3;
    for (const item of session?.items ?? []) {
      const a = item.anchor;
      if (a?.kind === "range" && a.start >= 0 && a.end > a.start && a.end <= s.text.length) {
        const colour = withAlpha(baseHighlight, item.id === v.focusedItemId ? 0.6 : 0.35);
        tv = tv.highlight_range(a.start, a.end, colour);
      }
    }
    return tv;
  }

  if (s.kind === "html" && v.htmlMode === "text" && typeof s.text === "string") {
    return TextView.html(`html-${v.seq}`, s.text).selectable(true).scrollable(true).p(PAD).size_full()
      .on_selection_change((sel, cx) => { v.selection = sel; cx.notify(); });
  }

  if (v.editor) return Editor.new(v.editor).size_full().text_size(12);
  return note("Nothing to show.");
}

// What the viewer draws for the open file: picture, PDF page, HTML shot, text, and the editor. The
// state and every action live on the view (main.js), passed in as `v`.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, Input } from "gpui-base";
import { notify, settings } from "herdr";
import { fmtSize, htmlLimit, DEFAULT_HTML_MIB, MAX_HTML_MIB } from "./artifacts.js";
import { fromPct, toPct } from "./geometry.js";
import { pageBox, pagePan, pagePoint, panTo, wheelZoom, zoomPage } from "./annotation-geometry.js";
import { anchorLabel } from "./review.js";
import { webAssetNote, htmlBesideNote, HTML_WIDTHS } from "./render.js";
import { btn, withAlpha } from "./ui-queue.js";
import { chip, iconButton, meter, notice, segments, statusDot, stop, PAD, TEXT } from "./kit.js";

// ScrollHandle can reveal a child but cannot set a pixel offset. Keep a
// single measured viewport for the bitmap, pins and draggable scroll thumbs.
function scrollThumb(vp, t, horizontal, pan) {
  const { box } = vp.pan;
  const key = horizontal ? "x" : "y";
  const max = horizontal ? box.maxX : box.maxY;
  const track = (horizontal ? vp.width : vp.height) - 16;
  if (max <= 0 || track < 25) return null;
  const length = Math.max(24, track * track / (track + max));
  const travel = track - length;
  const offset = 8 + travel * vp.pan[key] / max;
  return div().id("pv-thumb-" + key).absolute().rounded(5).bg(withAlpha(t.muted, 0.55))
    .when(horizontal, (el) => el.left(offset).bottom(1).w(length).h(7))
    .when(!horizontal, (el) => el.top(offset).right(1).h(length).w(7))
    .cursor_grab().hover((el) => el.bg(t.accent))
    .on_mouse_down("left", (e, cx) => {
      cx.stop_propagation();
      vp.drag = { key, start: e.position[key], offset: vp.pan[key] };
    })
    .on_window_mouse_move((e, cx) => {
      const d = vp.drag;
      if (d?.key !== key) return;
      if (e.pressed_button !== "left") { vp.drag = null; return; }
      const move = (e.position[key] - d.start) / (settings()?.zoom || 1);
      const value = d.offset + move * max / travel;
      pan(horizontal ? value : vp.pan.x, horizontal ? vp.pan.y : value, cx);
    })
    .on_window_mouse_up("left", () => { vp.drag = null; });
}

function changeZoom(v, factor, cx, at = null) {
  const vp = v.viewport;
  if (!vp.drag && zoomPage(vp, v.shown.natural, factor, at)) cx.notify();
}

function zoomBar(v, t, pdf = false) {
  const vp = v.viewport;
  const natural = v.shown.natural;
  const box = pageBox(natural, vp.width, vp.height, vp.zoom);
  if (!box) return div();
  const scale = box.w / natural.width;
  const preset = (mode, cx) => {
    vp.drag = null;
    vp.zoom = mode;
    cx.notify();
  };
  return zoomButtons(t, scale, (factor, cx) => changeZoom(v, factor, cx), (cx) => preset("actual", cx))
    .when(!pdf, (row) => row.child(segments(t, "pv-zoom", [["fit", "Fit"], ["width", "Width"]], vp.zoom, preset)));
}

function zoomButtons(t, scale, change, reset, min = 0.025, max = 6) {
  return h_flex().flex_none().items_center().gap(3)
    .child(iconButton(t, "pv-minus", "minus", "Zoom out (Ctrl + wheel down)", (cx) => change(0.8, cx), { disabled: scale <= min }))
    .child(btn(t, "pv-actual", Math.max(1, Math.round(100 * scale)) + "%", reset,
      { tooltip: "Return to 100% · Ctrl or ⌘ + wheel to zoom", px: 4 }).w(44).justify_center())
    .child(iconButton(t, "pv-plus", "plus", "Zoom in (Ctrl + wheel up)", (cx) => change(1.25, cx), { disabled: scale >= max }));
}

function textPreview(v, t, element) {
  const scale = v.viewport.textScale ?? 1;
  const change = (factor, cx) => {
    if (!Number.isFinite(factor) || factor <= 0) return;
    v.viewport.textScale = Math.min(3, Math.max(0.75, factor * (v.viewport.textScale ?? 1)));
    cx.notify();
  };
  const reset = (cx) => { v.viewport.textScale = 1; cx.notify(); };
  return v_flex().size_full().min_h(0)
    .child(toolRow(t).child(zoomButtons(t, scale, change, reset, 0.75, 3)))
    .child(div().id("pv-text-scroll").flex_1().min_h(0).overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        const factor = wheelZoom(e);
        if (factor === null) return;
        cx.stop_propagation();
        change(factor, cx);
      })
      .on_pinch((e, cx) => { cx.stop_propagation(); change(1 + e.delta, cx); })
      .child(element.text_size(12 * scale)));
}

export function imageStage(v, t, src, natural, pins, surface, onPin) {
  const vp = v.viewport;
  const box = pageBox(natural, vp.width, vp.height, vp.zoom);
  if (!box) return div().id("pv-unknown-size").size_full().p(8).child(image(src).size_full())
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
      notify({ title: "Image dimensions unknown", body: "Use Note on file for this image format.", level: "info", timeout: 2500 });
    });
  const previous = vp.pan?.src === src ? vp.pan : null;
  if (!previous) vp.drag = null;
  vp.pan = { ...pagePan(box, previous), box, src };
  const pan = (x, y, cx) => {
    const pos = panTo(box, x, y);
    if (pos.x === vp.pan.x && pos.y === vp.pan.y) return;
    Object.assign(vp.pan, pos);
    cx.notify();
  };
  const rect = { x: 0, y: 0, width: box.w, height: box.h };
  const draft = v.composer?.anchor;
  const draftHere = draft && !v.composer.editId && (
    (surface === "image" && draft.kind === "pin" && draft.surface !== "html")
    || (surface === "pdf" && draft.kind === "pdf_pin" && draft.page === v.pdfPage)
    || (surface === "html" && draft.kind === "pin" && draft.surface === "html" && draft.width === v.htmlWidth)
  );
  const stage = div().id("pv-img-stage").absolute().left(box.left - vp.pan.x).top(box.top - vp.pan.y)
    .w(box.w).h(box.h).bg(t.canvas).rounded(6).cursor_crosshair()
    .on_mouse_down("left", (e, cx) => {
      cx.stop_propagation();
      v.keys?.focus();
      if (!e.local_position || !e.bounds) return;
      const liveRect = { x: 0, y: 0, width: e.bounds.width, height: e.bounds.height };
      const pt = toPct(e.local_position, liveRect, natural);
      if (!pt) return;
      onPin(pt, cx);
    })
    .child(image(src).w(box.w).h(box.h))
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
  return div().id("pv-img-scroll").relative().size_full().overflow_hidden()
    .on_size_change((size, cx) => {
      const z = settings()?.zoom || 1;
      const w = size.width / z, h = size.height / z;
      if (w > 16 && h > 16 && (Math.abs(vp.width - w) >= 1 || Math.abs(vp.height - h) >= 1)) {
        vp.width = w;
        vp.height = h;
        vp.drag = null;
        cx.notify();
      }
    })
    .on_scroll_wheel((e, cx) => {
      cx.stop_propagation();
      if (vp.drag) return;
      const factor = wheelZoom(e);
      if (factor !== null) return changeZoom(v, factor, cx, pagePoint(e, true));
      const z = settings()?.zoom || 1;
      const sideways = e.modifiers?.shift && !e.delta.x;
      pan(vp.pan.x - (sideways ? e.delta.y : e.delta.x) / z, vp.pan.y - (sideways ? 0 : e.delta.y) / z, cx);
    })
    .on_pinch((e, cx) => {
      cx.stop_propagation();
      changeZoom(v, 1 + e.delta, cx, pagePoint(e, true));
    })
    .child(stage)
    .children([scrollThumb(vp, t, false, pan), scrollThumb(vp, t, true, pan)].filter(Boolean));
}

const toolRow = (t) => h_flex().flex_none().min_h(32).px(PAD - 6).py(3).gap(6).items_center().flex_wrap();

function picture(v, t, session) {
  const s = v.shown;
  return v_flex().size_full().min_h(0)
    .when(Boolean(s.natural), (el) => el.child(toolRow(t)
      .child(zoomBar(v, t))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.micro).text_color(t.dim)
        .child(`${s.natural.width} × ${s.natural.height}`))))
    .child(div().flex_1().min_h(0).overflow_hidden().child(
      imageStage(v, t, s.image, s.natural, v.pinsFor(session, "image"), "image", (pt, cx) => {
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
    .when(Boolean(s.image && s.natural), (row) => row.child(zoomBar(v, t, true)))
    .child(segments(t, "pv-pdf-zoom", [["page", "Fit"], ["fit", "Width"], ["large", "Large"], ["max", "Max"]],
      v.viewport.zoom === "fit" ? "page" : v.viewport.zoom === (v.pdfZoom === "fit" ? "width" : "actual") ? v.pdfZoom : null,
      (id, cx) => v.setZoom(id, cx)));
  let page;
  if (s.error) page = div().p(12).child(notice(t, "pv-pdf-error", s.error, t.blocked));
  else if (!s.image) page = div().p(PAD).text_size(TEXT.body).text_color(t.dim).child("Drawing page…");
  else page = imageStage(v, t, s.image, s.natural, v.pinsFor(session, "pdf"), "pdf", (pt, cx) => {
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
    .when(Boolean(s.image && s.natural), (row) => row.child(zoomBar(v, t)))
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
    page = imageStage(v, t, s.image, s.natural, v.pinsFor(session, "html"), "html", (pt, cx) => {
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
    return textPreview(v, t, tv);
  }

  if (s.kind === "html" && v.htmlMode === "text" && typeof s.text === "string") {
    return textPreview(v, t, TextView.html(`html-${v.seq}`, s.text).selectable(true).scrollable(true).p(PAD).size_full()
      .on_selection_change((sel, cx) => { v.selection = sel; cx.notify(); }));
  }

  if (v.editor) return textPreview(v, t, Editor.new(v.editor).size_full());
  return note("Nothing to show.");
}

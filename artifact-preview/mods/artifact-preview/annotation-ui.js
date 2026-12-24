// An annotation session replaces just the file view. Narrow side panels switch
// between the page and the notes instead of squeezing the page to a sliver.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Textarea } from "gpui-base";
import { settings } from "herdr";
import { iconButton, button, badge, notice, empty, alpha, stop } from "./kit.js";
import { btn } from "./ui-queue.js";
import { CACHE, NAME } from "./host.js";
import { nameOf, clean } from "./links.js";
import { palette, fonts, clamp } from "./annotation-model.js";
import { choices } from "./annotation-launch.js";
import { nativeSurface } from "./annotation-surface.js";
import { pageBox } from "./annotation-geometry.js";

const icon = (key) => `mods/${NAME}/an-${key}.svg`;
const TOOLS = [
  ["select", "Select", "V", "Drag to move · Resize from the corner"],
  ["hand", "Pan", "H", "Drag to pan · Scroll to move"],
  ["pin", "Pin", "P", "Click to pin · Drag to highlight"],
  ["box", "Area", "R", "Drag a rectangle · Shift for a square"],
  ["arrow", "Arrow", "A", "Drag towards the point of interest"],
  ["pen", "Pen", "D", "Draw freehand on the page"],
  ["text", "Text", "T", "Click or drag to place text"],
];
const COLOURS = ["Violet", "Red", "Orange", "Yellow", "Green", "Blue", "Ink"];
const NAMES = { pin: "Pin", box: "Area", arrow: "Arrow", pen: "Sketch", text: "Text", note: "Note" };
const clip = (s = "", max = 90) => String(s).replace(/\s+/g, " ").slice(0, max);
const border = (t) => h_flex().flex_none().px(9).py(5).gap(5).items_center().border_b(1).border_color(t.border);
const divider = (t) => div().w(1).h(16).mx(3).flex_none().bg(t.border);
const fill = () => div().flex_1().min_w(0);
const single = (s, size = 11) => div().min_w(0).truncate().text_size(size).child(s);

function command(
  t,
  id,
  label,
  invoke,
  { symbol, primary = false, disabled = false, tip = null, on = false, tight = false } = {},
) {
  const ink = disabled ? t.dim : primary ? t.accent_foreground : on ? t.foreground : t.muted;
  return h_flex()
    .id("an-" + id)
    .flex_none()
    .h(26)
    .px(tight ? 5 : 8)
    .gap(5)
    .rounded(6)
    .items_center()
    .justify_center()
    .on_mouse_down("left", stop)
    .accessibility_label(label)
    .tooltip(tip || label)
    .bg(disabled ? t.raised : primary ? t.accent : on ? t.selected : alpha(t.raised, 0))
    .text_color(ink)
    .text_size(11.5)
    .font_medium()
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => (primary ? s.opacity(0.85) : s.bg(t.hover).text_color(t.foreground)))
        .on_click((e, cx) => {
          cx.stop_propagation();
          invoke(cx);
        }),
    )
    .when(Boolean(symbol), (el) => el.child(svg(symbol).size(14)))
    .when(!tight || !symbol, (el) => el.child(label));
}

function title(t, v, n) {
  const compact = v.width < 720;
  const label = clean(v.current.title || nameOf(v.current.url || v.current.path));
  const disabled = Boolean(n.busy) || !n.state || Boolean(n.ask);
  const browser = command(t, "browser", "Browser editor", (cx) => n.request("browser", cx), {
    symbol: `mods/${NAME}/i-external.svg`,
    tight: v.width < 370,
    disabled: Boolean(n.busy || n.ask),
    tip: "Open the optional browser editor for direct HTML text and font changes",
  });
  const count = n.state ? n.state.marks.length + n.state.edits.length : 0;
  const actions = () => [
    command(t, "save", "Save", (cx) => n.save(cx), {
      symbol: icon("save"),
      disabled,
      tip: "Save the editable review locally (Ctrl+S)",
    }),
    command(t, "export", "Save a copy", (cx) => n.request("copy", cx), {
      symbol: v.width >= 395 ? icon("copy") : null,
      disabled,
      tip: "Choose a folder for a separate annotated HTML file",
    }),
    command(t, "send", "Send to agent", (cx) => n.request("send", cx), {
      symbol: v.width >= 405 ? icon("send") : null,
      primary: true,
      disabled: disabled || (!n.state?.marks.some((m) => !m.resolved) && !n.state?.edits.length),
      tip: "Review the contents and choose an agent",
    }),
  ];
  const head = border(t)
    .gap(3)
    .child(
      iconButton(
        t,
        "an-close",
        "chevron-left",
        n.ask ? "Cancel" : "Back to Preview",
        (cx) => {
          if (n.ask) {
            n.ask = null;
            cx.notify();
          } else n.request("exit", cx);
        },
        { disabled: Boolean(n.busy) },
      ),
    )
    .child(fill().child(single(label, 12.5).font_medium().tooltip(label)))
    .when(Boolean(n.dirty), (el) => el.child(div().size(6).rounded_full().bg(t.working).tooltip("Unsaved changes")))
    .child(browser)
    .when(!compact, (el) => el.child(divider(t)).children(actions()))
    .child(
      command(
        t,
        "rail",
        "Notes " + count,
        (cx) => {
          if (n.rail) {
            n.field.blur();
            v.keys?.focus();
          }
          n.rail = !n.rail;
          cx.notify();
        },
        {
          symbol: "mods/workspace-chrome/panel-right.svg",
          disabled,
          on: n.rail,
          tight: v.width < 330,
          tip: n.rail ? "Hide annotations" : "Show annotations",
        },
      ),
    );
  return compact && !n.ask ? [head, border(t).gap(3).flex_wrap().children(actions())] : [head];
}

function toolbar(t, v, n) {
  const locked = Boolean(n.busy);
  const wide = v.width >= 970;
  const bar = border(t).flex_wrap().gap(4).bg(t.chrome);
  bar.child(
    h_flex()
      .items_center()
      .flex_none()
      .gap(1)
      .child(
        iconButton(t, "an-undo", icon("undo"), "Undo (Ctrl+Z)", (cx) => n.undo(cx), {
          disabled: locked || !n.back.length,
        }),
      )
      .child(
        iconButton(t, "an-redo", icon("redo"), "Redo (Ctrl+Y)", (cx) => n.undo(cx, true), {
          disabled: locked || !n.forward.length,
        }),
      )
      .child(divider(t)),
  );
  bar.child(
    h_flex()
      .items_center()
      .flex_none()
      .gap(2)
      .children(
        TOOLS.map(([id, label, key, tip]) =>
          command(t, "tool-" + id, label, (cx) => n.choose(id, cx), {
            symbol: icon(id),
            on: id === n.tool,
            disabled: locked,
            tip: label + " (" + key + ") · " + tip,
            tight: !wide,
          }),
        ),
      ),
  );
  bar.child(
    h_flex()
      .items_center()
      .gap(3)
      .flex_none()
      .children(
        palette.map((colour, i) =>
          div()
            .id("an-colour-" + i)
            .flex_none()
            .size(21)
            .rounded_full()
            .flex()
            .items_center()
            .justify_center()
            .border(1.5)
            .border_color(n.colour === colour ? t.foreground : alpha(t.raised, 0))
            .accessibility_label(COLOURS[i])
            .tooltip(COLOURS[i])
            .on_mouse_down("left", stop)
            .when(!locked, (el) =>
              el.cursor_pointer().on_click((e, cx) => {
                cx.stop_propagation();
                n.setColour(colour, cx);
              }),
            )
            .child(div().size(15).rounded_full().bg(colour).border_1().border_color(alpha(t.foreground, 0.18))),
        ),
      ),
  );
  bar.child(
    h_flex()
      .items_center()
      .gap(1)
      .flex_none()
      .children(
        [2, 4, 7].map((px) =>
          div()
            .id("an-weight-" + px)
            .size(23)
            .rounded(5)
            .flex()
            .items_center()
            .justify_center()
            .bg(n.size === px ? t.selected : alpha(t.raised, 0))
            .tooltip("Stroke " + px + " px")
            .on_mouse_down("left", stop)
            .when(!locked, (el) =>
              el
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((e, cx) => {
                  cx.stop_propagation();
                  n.setSize(px, cx);
                }),
            )
            .child(div().w(14).h(px).rounded(4).bg(t.muted)),
        ),
      ),
  );
  if (n.tool === "text" || n.mark?.type === "text") {
    const s = n.style;
    const size = parseInt(s.fontSize) || 22;
    const style = (key, val) => (cx) => n.format(key, val, cx);
    bar.child(
      h_flex()
        .flex_wrap()
        .items_center()
        .gap(2)
        .child(
          btn(
            t,
            "an-font",
            s.fontFamily === "system-ui" ? "System" : s.fontFamily,
            style("fontFamily", fonts[(fonts.indexOf(s.fontFamily) + 1) % fonts.length]),
            { disabled: locked, tooltip: "Cycle typeface" },
          ),
        )
        .child(
          iconButton(t, "an-size-down", "minus", "Smaller text", style("fontSize", Math.max(size - 2, 8) + "px"), {
            disabled: locked,
          }),
        )
        .child(single(String(size)))
        .child(
          iconButton(t, "an-size-up", "plus", "Larger text", style("fontSize", Math.min(size + 2, 144) + "px"), {
            disabled: locked,
          }),
        )
        .child(
          btn(t, "an-bold", "B", style("fontWeight", s.fontWeight === "700" ? "400" : "700"), {
            active: s.fontWeight === "700",
            disabled: locked,
            tooltip: "Bold",
          }),
        )
        .child(
          btn(t, "an-italic", "I", style("fontStyle", s.fontStyle === "italic" ? "normal" : "italic"), {
            active: s.fontStyle === "italic",
            disabled: locked,
            tooltip: "Italic",
          }),
        )
        .child(
          btn(
            t,
            "an-underline",
            "U",
            style("textDecoration", s.textDecoration === "underline" ? "none" : "underline"),
            { active: s.textDecoration === "underline", disabled: locked, tooltip: "Underline" },
          ),
        )
        .child(
          btn(
            t,
            "an-align",
            s.textAlign === "center" ? "Centre" : s.textAlign === "right" ? "Right" : "Left",
            style("textAlign", s.textAlign === "left" ? "center" : s.textAlign === "center" ? "right" : "left"),
            { disabled: locked, tooltip: "Cycle text alignment" },
          ),
        )
        .child(
          btn(t, "an-ink", "Ink", style("color", s.color === n.colour ? "#202435" : n.colour), {
            active: s.color === n.colour,
            disabled: locked,
            tooltip: "Use the chosen colour for text",
          }),
        ),
    );
  }
  return bar;
}

function footer(t, v, n) {
  const pic = n.picture ?? v.shown;
  const box = pageBox(pic.natural, n.width, n.height, n.zoom);
  const hint = TOOLS.find((tool) => tool[0] === n.tool)?.[3] || "";
  const disabled = Boolean(n.busy);
  const pdf = v.shown.kind === "pdf";
  const step = (delta) => (cx) => {
    n.done(cx);
    v.stepPage(delta, cx);
  };
  return h_flex()
    .flex_none()
    .px(7)
    .gap(4)
    .h(32)
    .items_center()
    .border_t(1)
    .border_color(t.border)
    .text_color(t.dim)
    .when(pdf, (el) =>
      el
        .child(
          iconButton(t, "an-prev", "chevron-left", "Previous page", step(-1), { disabled: disabled || n.page <= 1 }),
        )
        .child(single(n.page + " / " + v.shown.pages))
        .child(
          iconButton(t, "an-next", "chevron-right", "Next page", step(1), {
            disabled: disabled || n.page >= v.shown.pages,
          }),
        ),
    )
    .child(fill().child(single(n.busy || (n.dirty ? "Unsaved · " : n.status + " · ") + (v.shown.clip || hint), 10.5)))
    .child(iconButton(t, "an-minus", "minus", "Zoom out", (cx) => n.scale(0.8, cx), { disabled }))
    .child(
      btn(
        t,
        "an-actual",
        box ? Math.round((box.w / pic.natural.width) * 100) + "%" : "100%",
        (cx) => {
          n.zoom = "actual";
          cx.notify();
        },
        { disabled, tooltip: "Actual size" },
      ),
    )
    .child(iconButton(t, "an-plus", "plus", "Zoom in", (cx) => n.scale(1.25, cx), { disabled }))
    .child(
      command(
        t,
        "fit",
        "Fit",
        (cx) => {
          n.zoom = "fit";
          cx.notify();
        },
        { on: n.zoom === "fit", disabled, symbol: icon("fit"), tight: v.width < 390, tip: "Fit page (F)" },
      ),
    )
    .child(
      command(
        t,
        "width",
        "Width",
        (cx) => {
          n.zoom = "width";
          cx.notify();
        },
        { on: n.zoom === "width", disabled, tip: "Fit to width" },
      ),
    );
}

function detail(t, v, n, m) {
  const disabled = Boolean(n.busy);
  const edit = (id, label, iconName, fn, extra = {}) =>
    iconButton(t, "an-" + id, iconName, label, fn, { disabled, ...extra });
  const count = m.images.length;
  const row = h_flex()
    .flex_none()
    .gap(5)
    .items_center()
    .child(fill().child(single(NAMES[m.type] + " " + (n.state.marks.indexOf(m) + 1), 12).font_medium()))
    .child(
      edit(
        "resolve",
        m.resolved ? "Reopen" : "Resolve",
        "circle-check",
        (cx) => {
          n.patch({ resolved: !m.resolved }, cx);
          n.done(cx);
        },
        { on: m.resolved },
      ),
    )
    .child(edit("duplicate", "Duplicate", `mods/${NAME}/i-copy.svg`, (cx) => n.duplicate(cx)))
    .child(edit("remove", "Delete", icon("delete"), (cx) => n.remove(cx)));
  return v_flex()
    .flex_none()
    .p(10)
    .gap(7)
    .border_t(1)
    .border_color(t.border)
    .bg(t.chrome)
    .child(row)
    .child(
      div()
        .id("an-editor")
        .rounded(6)
        .p(6)
        .border_1()
        .border_color(t.border)
        .bg(t.surface)
        .child(n.busy ? single(clip(m.text), 12) : Textarea.new(n.field).w_full().text_size(12)),
    )
    .when(count > 0, (el) =>
      el.child(
        h_flex()
          .flex_none()
          .gap(5)
          .flex_wrap()
          .children(
            m.images.map((name, index) =>
              div()
                .id("an-shot-" + index)
                .relative()
                .w(44)
                .h(40)
                .rounded(4)
                .bg(t.raised)
                .cursor_pointer()
                .tooltip("View screenshot")
                .on_mouse_down("left", stop)
                .on_click((e, cx) => {
                  cx.stop_propagation();
                  n.ask = "picture";
                  n.largeImage = name;
                  cx.notify();
                })
                .child(image(`${CACHE}/annotations/attachments/${name}`).w(44).h(40))
                .child(
                  div()
                    .absolute()
                    .right(0)
                    .top(0)
                    .bg(t.chrome)
                    .rounded(5)
                    .child(
                      edit(
                        "forget-" + index,
                        "Remove screenshot",
                        "x",
                        (cx) => n.patch({ images: m.images.filter((_, i) => i !== index) }, cx),
                        { size: 16 },
                      ),
                    ),
                ),
            ),
          ),
      ),
    )
    .child(
      h_flex()
        .items_center()
        .gap(4)
        .flex_wrap()
        .child(
          btn(t, "an-paste", "Paste screenshot", (cx) => n.attachment(cx, "paste"), {
            disabled: disabled || count >= 5,
            tooltip: "Paste an image from the clipboard",
          }),
        )
        .child(
          edit("attach", "Attach a picture", icon("attach"), (cx) => n.attachment(cx, "attach"), {
            disabled: disabled || count >= 5,
          }),
        )
        .child(fill())
        .child(
          btn(t, "an-done", "Done", (cx) => n.done(cx), {
            primary: true,
            disabled,
            tooltip: "Finish this note (Ctrl+Enter)",
          }),
        ),
    );
}

function listPanel(t, v, n, width) {
  const disabled = Boolean(n.busy);
  const marks = n.visible;
  const list = div().id("an-note-list").flex_1().min_h(0).p(7).overflow_y_scrollbar().track_scroll(n.listScroll);
  for (const m of marks) {
    const index = n.state.marks.indexOf(m);
    const foreign = m.surface !== n.surface && m.type !== "note";
    const page = v.shown.kind === "pdf" ? " · p. " + m.page : foreign ? " · HTML view" : "";
    list.child(
      h_flex()
        .id("an-row-" + m.id)
        .min_h(51)
        .p(7)
        .mb(3)
        .gap(8)
        .rounded(7)
        .border_1()
        .border_color(n.selected === m.id ? t.accent : alpha(t.border, 0))
        .bg(n.selected === m.id ? alpha(t.accent, 0.1) : alpha(t.raised, 0))
        .on_mouse_down("left", stop)
        .when(!disabled, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((event, cx) => {
              cx.stop_propagation();
              n.select(m.id, cx, true);
            }),
        )
        .child(
          div()
            .flex_none()
            .size(21)
            .rounded_full()
            .bg(m.colour)
            .flex()
            .items_center()
            .justify_center()
            .text_size(10.5)
            .font_semibold()
            .text_color("#ffffff")
            .child(String(index + 1)),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(3)
            .child(
              single(
                NAMES[m.type] +
                  page +
                  (m.images.length ? " · " + m.images.length + " attached" : "") +
                  (m.resolved ? " · Resolved" : ""),
                10.5,
              ).text_color(t.dim),
            )
            .child(
              single(clip(m.text) || "Add a comment…", 11.5)
                .text_color(m.resolved ? t.dim : t.foreground)
                .tooltip(clip(m.text, 420)),
            ),
        ),
    );
  }
  const edits = n.filter === "resolved" ? [] : n.state.edits;
  if (!marks.length && !edits.length)
    list.child(
      v_flex()
        .items_center()
        .p(16)
        .mt(15)
        .gap(8)
        .child(svg(icon("note")).size(24).text_color(t.dim))
        .child(
          div()
            .font_medium()
            .child(n.state.marks.length ? "No matching notes" : "No annotations yet"),
        )
        .child(
          div()
            .text_size(11)
            .text_center()
            .text_color(t.muted)
            .child("Click to pin a comment, drag to highlight or add a note on the whole file."),
        ),
    );
  for (const edit of edits)
    list.child(
      v_flex()
        .p(8)
        .gap(3)
        .child(single("HTML change · Browser editor", 10.5).text_color(t.dim))
        .child(
          single(clip(edit.after) || "Text removed").tooltip(clip(edit.before, 220) + " → " + clip(edit.after, 220)),
        ),
    );
  const rail = v_flex()
    .w(width)
    .when(width === "100%", (el) => el.flex_1())
    .when(width !== "100%", (el) => el.h_full().flex_none())
    .min_h(0)
    .border_l(1)
    .border_color(t.border)
    .bg(t.surface)
    .child(
      border(t)
        .child(fill().child(single("Annotations", 12.5).font_semibold()))
        .child(iconButton(t, "an-new-note", icon("note"), "New file note", (cx) => n.note(cx), { disabled }))
        .child(
          iconButton(t, "an-hide", "x", "Hide annotations", (cx) => {
            n.field.blur();
            n.rail = false;
            cx.notify();
          }),
        ),
    )
    .child(
      h_flex()
        .items_center()
        .flex_none()
        .px(8)
        .pt(6)
        .gap(2)
        .children(
          [
            ["all", "All"],
            ["open", "Open"],
            ["resolved", "Resolved"],
          ].map(([key, label]) =>
            command(
              t,
              "filter-" + key,
              label,
              (cx) => {
                n.filter = key;
                n.select(null, cx);
              },
              { on: n.filter === key, disabled },
            ),
          ),
        ),
    )
    .child(list);
  if (n.mark) rail.child(detail(t, v, n, n.mark));
  return rail;
}

function question(t, v, n) {
  const cancel = (cx) => {
    n.ask = null;
    cx.notify();
  };
  const body = v_flex().flex_1().min_h(0).p(16).gap(12).id("an-confirmation").overflow_y_scrollbar();
  if (n.ask === "picture") {
    return body
      .child(
        h_flex()
          .flex_none()
          .items_center()
          .gap(8)
          .child(fill().child(single("Attached screenshot", 13).font_medium()))
          .child(button(t, "an-return", "Back to notes", cancel)),
      )
      .child(
        image(`${CACHE}/annotations/attachments/${n.largeImage}`)
          .w(Math.max(60, v.width - 40))
          .h(Math.max(60, v.height - 125)),
      );
  }
  if (n.ask === "copy") {
    return body
      .child(div().text_size(15).font_semibold().child("Save an annotated copy"))
      .child(
        div()
          .text_color(t.muted)
          .child(
            "Choose a local folder for an offline HTML file. It includes the pages, all notes, pasted images and text changes, including resolved feedback. Highlights do not hide the original content.",
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .flex_wrap()
          .gap(8)
          .child(
            button(t, "an-download", "Save to Downloads", (cx) => n.exportCopy(cx, true), {
              strong: true,
              icon: icon("copy"),
            }),
          )
          .child(button(t, "an-folder", "Choose folder…", (cx) => n.exportCopy(cx), { icon: "folder" }))
          .child(button(t, "an-cancel", "Cancel", cancel)),
      );
  }
  if (n.ask !== "send") {
    const browser = n.ask === "browser";
    const reload = n.ask === "reload";
    return body
      .child(
        div()
          .text_size(15)
          .font_semibold()
          .child(
            browser
              ? "Save before opening the browser editor?"
              : reload
                ? "Reload the saved review?"
                : "Save your changes?",
          ),
      )
      .child(
        div()
          .text_color(t.muted)
          .child(
            browser
              ? "The browser editor will open this review with your changes."
              : reload
                ? "Reloading replaces unsaved annotations with the last saved review."
                : "Your original stays unchanged. Unsaved annotations will be lost if you discard them.",
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .items_center()
          .flex_wrap()
          .gap(6)
          .child(button(t, "an-cancel", "Cancel", cancel))
          .when(!browser, (el) =>
            el.child(
              btn(
                t,
                "an-discard",
                reload ? "Discard and reload" : "Discard changes",
                (cx) => {
                  if (reload) n.load(cx);
                  else {
                    n.dispose();
                    cx.notify();
                  }
                },
                { danger: true },
              ),
            ),
          )
          .when(!reload, (el) =>
            el.child(
              button(t, "an-save-close", browser ? "Save and open" : "Save and close", (cx) => n.save(cx, n.ask), {
                strong: true,
              }),
            ),
          ),
      );
  }
  const list = choices();
  const available = (a) =>
    Number.isSafeInteger(a.createdMs) && a.createdMs > 0 && ["idle", "working", "done"].includes(a.status);
  const same = (a) =>
    n.recipient?.address === a.address && n.recipient.createdMs === a.createdMs && n.recipient.app === a.app;
  const valid = list.some((a) => same(a) && available(a));
  const open = n.state.marks.filter((m) => !m.resolved);
  const shots = open.reduce((total, m) => total + m.images.length, 0);
  body
    .child(div().text_size(15).font_semibold().child("Send to agent"))
    .child(div().child(`${open.length} open annotations · ${shots} screenshots · ${n.state.edits.length} HTML changes`))
    .child(
      div()
        .bg(t.raised)
        .p(9)
        .rounded(6)
        .text_size(11)
        .child(`${v.current.machine || "This computer"} · ${n.reference}`),
    )
    .child(
      div()
        .text_color(t.muted)
        .text_size(11.5)
        .child(
          "Sends this file reference, open notes with their screenshots and both versions of each edited text block. The original file and resolved annotations stay here.",
        ),
    )
    .child(
      div()
        .font_medium()
        .child(
          list.length ? "Choose a recipient" : "No agents running. Return to your review and start an agent in Herdr.",
        ),
    );
  for (const agent of list) {
    const enabled = available(agent);
    body.child(
      h_flex()
        .id("an-agent-" + agent.address)
        .flex_none()
        .h(38)
        .px(9)
        .gap(8)
        .rounded(7)
        .items_center()
        .bg(same(agent) ? t.selected : t.raised)
        .text_color(enabled ? t.foreground : t.dim)
        .on_mouse_down("left", stop)
        .when(enabled, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((e, cx) => {
              cx.stop_propagation();
              n.recipient = agent;
              cx.notify();
            }),
        )
        .child(fill().child(single(agent.label + " · " + agent.address, 12)))
        .child(badge(t, enabled ? agent.status : "Unavailable"))
        .when(same(agent), (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).text_color(t.accent))),
    );
  }
  return body.child(
    h_flex()
      .flex_none()
      .gap(8)
      .flex_wrap()
      .child(button(t, "an-cancel", "Cancel", cancel))
      .child(
        button(t, "an-confirm", "Confirm send", (cx) => n.send(cx), {
          strong: true,
          disabled: !valid,
          icon: icon("send"),
        }),
      ),
  );
}

export function annotationView(v, t, n, cx) {
  const result = title(t, v, n);
  if (n.ask) return [...result, question(t, v, n)];
  if (n.error)
    result.push(
      notice(
        t,
        "an-warning",
        n.error,
        t.blocked,
        btn(t, "an-retry", "Reload", (next) => n.request("reload", next), { disabled: Boolean(n.busy) }),
      ),
    );
  if (!n.state)
    return [
      ...result,
      empty(t, {
        title: n.busy || "Could not open annotations",
        hint: n.busy ? null : "Check that Bun is installed on this computer.",
      }),
    ];
  if (n.browserOpen && !n.error)
    result.push(
      notice(
        t,
        "an-reload-note",
        "Saved in the browser? Reload to see those changes.",
        t.accent,
        btn(t, "an-reload", "Reload", (next) => n.request("reload", next)),
      ),
    );
  if (n.rail && n.compact) {
    return [...result, listPanel(t, v, n, "100%")];
  }
  const canvas = div()
    .id("an-viewport")
    .relative()
    .h_full()
    .flex_1()
    .min_w(0)
    .min_h(0)
    .overflow_hidden()
    .bg(t.canvas)
    .on_size_change((size, next) => {
      const z = Number(settings()?.zoom) || 1;
      const width = size.width / z,
        height = size.height / z;
      if (width > 0 && height > 0 && (Math.abs(n.width - width) >= 1 || Math.abs(n.height - height) >= 1)) {
        n.width = width;
        n.height = height;
        next.notify();
      }
    });
  const fallback = n.surface === "document" && !n.picture;
  if (fallback)
    canvas.child(
      empty(t, {
        title: n.busy || "File notes are available",
        hint: n.busy ? null : "Use the browser editor for this document.",
      }),
    );
  else canvas.child(nativeSurface(v, t, n, cx));
  result.push(
    toolbar(t, v, n),
    h_flex()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .overflow_hidden()
      .child(canvas)
      .when(n.rail, (el) => el.child(listPanel(t, v, n, clamp(Math.round(v.width * 0.3), 274, 325)))),
    footer(t, v, n),
  );
  return result;
}

// Native image, PDF and snapshot canvas. Keep pointer capture on the image-sized element
// so its event coordinates already account for scrolling, letterboxing and app zoom.
import { div, image, PathBuilder } from "gpui-kit";
import { settings } from "herdr";
import {
  advanceGesture,
  badgePosition,
  beginGesture,
  finishGesture,
  pageBox,
  pagePan,
  pagePoint,
  panTo,
  visibleMark,
  wheelZoom,
} from "./annotation-geometry.js";

function stroke(mark, box, weight) {
  if (mark.points.length < 2) return null;
  const path = PathBuilder.stroke(weight);
  const points = mark.points.map((p) => [p.x * box.w, p.y * box.h]);
  path.add_polygon(points, false);
  if (mark.type === "arrow") {
    const [[x1, y1], [x2, y2]] = points;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const length = Math.min(Math.hypot(x2 - x1, y2 - y1), Math.max(8, (12 + mark.size * 1.2) * box.unit));
    for (const delta of [-0.52, 0.52]) {
      path.move_to(x2, y2).line_to(x2 - length * Math.cos(angle + delta), y2 - length * Math.sin(angle + delta));
    }
  }
  return globalThis.window.paint_path(path.build(), mark.colour).absolute().left(0).top(0).size_full();
}

function label(el, mark, unit) {
  const font = mark.style ?? {};
  const size = parseInt(font.fontSize || "22", 10) * unit;
  const family = font.fontFamily === "monospace" ? settings().font_family : font.fontFamily;
  return el
    .bg("#ffffffef")
    .overflow_hidden()
    .p(8 * unit)
    .text_size(Math.max(1, size))
    .line_height(1.25)
    .text_color(mark.text ? font.color || "#202435" : "#697080")
    .when(Boolean(family) && family !== "system-ui", (d) => d.font_family(family))
    .when(font.fontWeight === "700", (d) => d.font_bold())
    .when(font.fontStyle === "italic", (d) => d.italic())
    .when(font.textDecoration === "underline", (d) => d.underline())
    .when(font.textAlign === "center", (d) => d.text_center())
    .when(font.textAlign === "right", (d) => d.text_right())
    .child(mark.text || "Text");
}

function overlays(n, page, surface, box, t) {
  const preview = n.drag?.preview;
  const active = preview?.id ?? n.selected;
  const marks = n.drag?.action === "create" ? [...n.state.marks, preview] : n.state.marks;
  const shapes = [],
    badges = [];
  marks.forEach((saved, i) => {
    const m = saved.id === preview?.id ? preview : saved;
    if (!visibleMark(m, page, surface)) return;
    const x = m.x * box.w,
      y = m.y * box.h,
      w = m.w * box.w,
      h = m.h * box.h;
    const weight = Math.max(1, m.size * box.unit);
    const opacity = m.resolved ? 0.48 : 1;
    const selected = active === m.id;
    if (m.type === "box" || m.type === "text") {
      const el = div().absolute().left(x).top(y).w(w).h(h).opacity(opacity).border(weight).border_color(m.colour);
      shapes.push(m.type === "text" ? label(el, m, box.unit) : el.bg(m.colour + "24"));
      if (selected) {
        shapes.push(
          div()
            .absolute()
            .left(x + w - 5)
            .top(y + h - 5)
            .size(10)
            .rounded(2)
            .bg("#ffffff")
            .border(2)
            .border_color(m.colour)
            .cursor_nwse_resize(),
        );
      }
    } else if (m.points) {
      const line = stroke(m, box, weight);
      if (line) shapes.push(div().absolute().left(0).top(0).size_full().opacity(opacity).child(line));
    }
    const centre = badgePosition(m, box);
    const colour = parseInt(m.colour.slice(1), 16);
    const light = (colour >> 16) * 0.299 + ((colour >> 8) & 255) * 0.587 + (colour & 255) * 0.114 > 150;
    badges.push(
      div()
        .id(`note-${m.id}`)
        .absolute()
        .left(centre.x - 12)
        .top(centre.y - 12)
        .size(24)
        .rounded(12)
        .flex()
        .items_center()
        .justify_center()
        .opacity(opacity)
        .bg(m.colour)
        .text_color(light ? "#18181b" : "#ffffff")
        .text_size(i < 99 ? 11 : 9)
        .font_semibold()
        .border(selected ? 3 : 1)
        .border_color("#ffffff")
        .cursor_move()
        .when(selected, (el) =>
          el.child(div().absolute().left(-6).top(-6).size(30).rounded(15).border(2).border_color(t.accent)),
        )
        .child(String(i + 1)),
    );
  });
  return [...shapes, ...badges];
}

export function nativeSurface(view, t, n) {
  const picture = n.picture ?? view.shown;
  const page = n.page ?? view.pdfPage ?? 1;
  const surface = n.surface ?? "picture";
  const box = pageBox(picture?.natural, n.width, n.height, n.zoom);
  const src = picture?.image;
  if (!box || !src) {
    n.drag = null;
    return div()
      .p(14)
      .text_size(12)
      .text_color(t.dim)
      .child(picture?.error || picture?.htmlError || (src ? "Image dimensions unavailable." : "Drawing page…"));
  }
  const current = () => {
    const d = n.drag;
    return (
      d &&
      !n.busy &&
      d.src === src &&
      d.page === page &&
      d.surface === surface &&
      d.tool === n.tool &&
      d.box.w === box.w &&
      d.box.h === box.h
    );
  };
  if (!current()) n.drag = null;
  // A ScrollHandle can only reveal direct children. Track one offset for the picture and
  // its overlays so we can reveal a point deep inside a long page from the annotations list.
  const previous = n.pan?.src === src && n.pan.page === page && n.pan.surface === surface ? n.pan : null;
  const reveal = n.revealId && n.state.marks.find((m) => m.id === n.revealId && visibleMark(m, page, surface));
  n.pan = { ...pagePan(box, previous, reveal), box, src, page, surface };
  n.revealId = null;
  const pan = (x, y, next) => {
    const pos = panTo(box, x, y);
    if (n.pan.x === pos.x && n.pan.y === pos.y) return;
    Object.assign(n.pan, pos);
    next.notify();
  };
  const hand = n.tool === "hand";
  const stage = div()
    .id("annotation-stage")
    .absolute()
    .left(box.left - n.pan.x)
    .top(box.top - n.pan.y)
    .w(box.w)
    .h(box.h)
    .overflow_hidden()
    .bg(t.canvas)
    .when(n.tool === "select", (el) => el.cursor_default())
    .when(hand, (el) => (n.drag ? el.cursor_grabbing() : el.cursor_grab()))
    .when(!hand && n.tool !== "select", (el) => el.cursor_crosshair())
    .on_mouse_down("left", (event, next) => {
      const p = pagePoint(event);
      if (n.busy || !p) return;
      next.stop_propagation();
      view.keys?.focus();
      if (hand) {
        n.drag = {
          action: "pan",
          start: event.position,
          x: n.pan.x,
          y: n.pan.y,
          box,
          src,
          page,
          surface,
          tool: n.tool,
        };
        next.notify();
        return;
      }
      const drag = beginGesture(n, page, surface, box, p);
      if (!drag) {
        n.select(null, next);
        return;
      }
      n.drag = { ...drag, src };
      next.notify();
    })
    .on_window_mouse_move((event, next) => {
      if (!n.drag) return;
      // A release outside the app sends no mouse-up. Cancel, never commit a stray stroke.
      if (!current() || event.pressed_button !== "left") {
        n.drag = null;
        next.notify();
        return;
      }
      if (hand) {
        const { x, y, start } = n.drag;
        const scale = settings().zoom || 1;
        pan(x + (start.x - event.position.x) / scale, y + (start.y - event.position.y) / scale, next);
        return;
      }
      const p = pagePoint(event, true);
      if (p && advanceGesture(n.drag, p, event.modifiers?.shift)) next.notify();
    })
    .on_window_mouse_up("left", (event, next) => {
      if (!n.drag) return;
      const p = pagePoint(event, true);
      const drag = n.drag;
      const valid = current() && p;
      n.drag = null;
      if (!valid || hand) {
        next.notify();
        return;
      }
      advanceGesture(drag, p, event.modifiers?.shift);
      const mark = finishGesture(drag);
      if (drag.original && !mark) n.select(drag.original.id, next);
      else if (drag.original) n.replace(mark, next);
      else if (mark) n.add(mark, next);
      else next.notify();
    })
    .child(image(src).w(box.w).h(box.h))
    .children(overlays(n, page, surface, box, t));

  return div()
    .id("annotation-scroll")
    .size_full()
    .relative()
    .overflow_hidden()
    .on_scroll_wheel((event, next) => {
      if (n.drag || n.busy) return;
      next.stop_propagation();
      const factor = wheelZoom(event);
      if (factor !== null) return n.scale(factor, next, pagePoint(event, true));
      const scale = settings().zoom || 1;
      const sideways = event.modifiers?.shift && !event.delta.x;
      pan(
        n.pan.x - (sideways ? event.delta.y : event.delta.x) / scale,
        n.pan.y - (sideways ? 0 : event.delta.y / scale),
        next,
      );
    })
    .on_pinch((event, next) => {
      if (n.drag || n.busy) return;
      next.stop_propagation();
      n.scale(1 + event.delta, next, pagePoint(event, true));
    })
    .child(stage);
}

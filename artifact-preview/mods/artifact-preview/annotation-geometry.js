// Gestures use normalised page coordinates shared with the browser editor. Herdr scales
// local_position and bounds together, so their ratio also works after app zoom or a scroll.
import { bounds, clamp, moveMark } from "./annotation-model.js";
import { containRect } from "./geometry.js";

export function pageBox(natural, width, height, zoom) {
  if (![natural?.width, natural?.height, width, height].every((v) => Number.isFinite(v) && v > 0)) return null;
  const room = { width: Math.max(1, width - 16), height: Math.max(1, height - 16) };
  const fit = containRect(room, natural);
  const scale =
    zoom === "width"
      ? room.width / natural.width
      : zoom === "actual"
        ? 1
        : Number.isFinite(zoom) && zoom > 0
          ? zoom
          : fit.scale;
  const w = natural.width * scale,
    h = natural.height * scale;
  if (![w, h].every((v) => Number.isFinite(v) && v >= 1)) return null;
  return {
    left: Math.max(8, (width - w) / 2),
    top: Math.max(8, (height - h) / 2),
    w,
    h,
    maxX: Math.max(0, w - room.width),
    maxY: Math.max(0, h - room.height),
    // Match annotation-export.js at every zoom. Line weight and text scale with the page.
    unit: clamp(natural.width / 1000, 0.45, 8) * scale,
  };
}

export function panTo(box, x = 0, y = 0) {
  return { x: clamp(x, 0, box.maxX), y: clamp(y, 0, box.maxY) };
}

// Keep the same part of the picture centred when the panel changes width or the person
// zooms in. A chosen mark takes precedence, including one on a newly loaded PDF page.
export function pagePan(box, previous, mark) {
  if (mark) {
    const at = badgePosition(mark, box);
    return panTo(box, at.x - (box.w - box.maxX) / 2, at.y - (box.h - box.maxY) / 2);
  }
  if (!previous) return panTo(box);
  const { box: old, x, y } = previous;
  return panTo(
    box,
    ((x - old.maxX / 2) * box.w) / old.w + box.maxX / 2,
    // Initial measurement and toolbar wrapping must not hide the top of a long report.
    y === 0 ? 0 : ((y - old.maxY / 2) * box.h) / old.h + box.maxY / 2,
  );
}

// One wheel notch is a small, reversible step. Trackpads report fractional
// movements in pixels. Bound a large burst so the page stays controllable.
export function wheelZoom(event) {
  if (!event.modifiers?.control && !event.modifiers?.platform) return null;
  const lines = event.delta_lines?.y;
  const steps = lines ? clamp(lines, -1, 1) : (event.delta?.y || 0) / 60;
  return Number.isFinite(steps) ? Math.pow(1.15, clamp(steps, -2, 2)) : 1;
}

// Scale the existing bitmap without re-reading the file. The anchor is a
// fraction of the viewport, independent of Herdr's own window zoom. Buttons
// use the centre. Centred margins and scroll offsets both change with scale.
export function zoomPage(view, natural, factor, anchor = null) {
  if (!(factor > 0) || !Number.isFinite(factor) || factor === 1) return false;
  const { width, height, pan } = view;
  const old = pageBox(natural, width, height, view.zoom);
  if (!old) return false;
  const scale = old.w / natural.width;
  const zoom = clamp(scale * factor, Math.min(0.025, scale), Math.max(6, scale));
  if (zoom === scale) return false;
  const box = pageBox(natural, width, height, zoom);
  if (!box) return false;
  const at = pagePan(old, pan);
  const x = (anchor?.x ?? 0.5) * width;
  const y = (anchor?.y ?? 0.5) * height;
  const next = panTo(box,
    box.left + (x - old.left + at.x) * box.w / old.w - x,
    box.top + (y - old.top + at.y) * box.h / old.h - y,
  );
  view.zoom = zoom;
  view.pan = { ...pan, ...next, box };
  return true;
}

export function pagePoint(event, held = false) {
  const { x, y } = event.local_position ?? {};
  const { width, height } = event.bounds ?? {};
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  if (!held && (x < 0 || y < 0 || x > width || y > height)) return null;
  return { x: clamp(x / width), y: clamp(y / height) };
}

const distance = (a, b, box) => Math.hypot((a.x - b.x) * box.w, (a.y - b.y) * box.h);
const resizable = (m) => m.type === "box" || m.type === "text";

export function badgePosition(mark, box) {
  const point = mark.points?.[0] ?? mark;
  const x = box.w * point.x,
    y = box.h * point.y;
  // The number is also a pointer target. Keep it visible even at the corners.
  return {
    x: box.w <= 26 ? box.w / 2 : clamp(x, 13, box.w - 13),
    y: box.h <= 26 ? box.h / 2 : clamp(y, 13, box.h - 13),
  };
}

function hitsBody(m, p, box) {
  if (m.type === "pin") return false;
  const pad = Math.max(6, (m.size * box.unit) / 2);
  if (
    p.x < m.x - pad / box.w ||
    p.x > m.x + m.w + pad / box.w ||
    p.y < m.y - pad / box.h ||
    p.y > m.y + m.h + pad / box.h
  )
    return false;
  if (!m.points) return true;
  // A diagonal arrow's bounding rectangle can cover most of the image. Prefer the
  // line itself so a box or stroke underneath is still selectable.
  for (let i = 1; i < m.points.length; i++) {
    const a = m.points[i - 1],
      b = m.points[i];
    const dx = (b.x - a.x) * box.w,
      dy = (b.y - a.y) * box.h;
    const x = (p.x - a.x) * box.w,
      y = (p.y - a.y) * box.h;
    const t = clamp((x * dx + y * dy) / (dx * dx + dy * dy || 1));
    if (Math.hypot(x - dx * t, y - dy * t) <= pad) return true;
  }
  return false;
}

export function visibleMark(m, page, surface) {
  return m.page === page && m.surface === surface && m.type !== "note";
}

/** A press changes neither saved marks nor undo history. The preview lives only in the drag. */
export function beginGesture(n, page, surface, box, p) {
  const visible = n.state.marks.filter((m) => visibleMark(m, page, surface)).reverse();
  const active = visible.find((m) => m.id === n.selected);
  const drag = { start: p, box, page, surface, moved: false, tool: n.tool };
  if (active && resizable(active) && distance(p, { x: active.x + active.w, y: active.y + active.h }, box) <= 11)
    return { ...drag, action: "resize", original: active };

  const badge = visible.find((mark) => {
    const at = badgePosition(mark, box);
    return Math.hypot(at.x - p.x * box.w, at.y - p.y * box.h) <= 13;
  });
  const hit = badge ?? (n.tool === "select" && visible.find((m) => hitsBody(m, p, box)));
  if (hit) return { ...drag, action: "move", original: hit };
  if (!["pin", "box", "text", "arrow", "pen"].includes(n.tool)) return null;

  const preview = {
    id: "mark-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2),
    type: n.tool,
    colour: n.colour,
    size: n.size,
    page,
    surface,
    ...p,
    w: 0,
    h: 0,
    text: "",
    images: [],
    resolved: false,
  };
  if (n.tool === "text") preview.style = { ...n.style };
  if (n.tool === "pen" || n.tool === "arrow") preview.points = [p];
  return { ...drag, action: "create", preview };
}

/** Return true only when a redraw is needed. */
export function advanceGesture(drag, point, square = false) {
  const { start, box, original, action } = drag;
  if (!drag.moved && distance(start, point, box) < 4) return false;
  if (drag.last?.x === point.x && drag.last?.y === point.y && drag.square === square) return false;
  drag.last = point;
  drag.square = square;
  drag.moved = true;
  if (action === "move") {
    drag.preview = moveMark(original, point.x - start.x, point.y - start.y);
  } else if (action === "resize") {
    drag.preview = {
      ...original,
      w: clamp(point.x - original.x, Math.min(16 / box.w, 1 - original.x), 1 - original.x),
      h: clamp(point.y - original.y, Math.min(16 / box.h, 1 - original.y), 1 - original.y),
    };
  } else {
    const m = drag.preview;
    if (m.type === "pin") m.type = "box";
    if (m.type === "pen") {
      if (m.points.length >= 1500 || distance(m.points.at(-1), point, box) < 1) return false;
      m.points.push(point);
      const farX = Math.max(m.x + m.w, point.x),
        farY = Math.max(m.y + m.h, point.y);
      m.x = Math.min(m.x, point.x);
      m.y = Math.min(m.y, point.y);
      m.w = farX - m.x;
      m.h = farY - m.y;
    } else {
      if (m.type === "arrow") m.points = [start, point];
      if (square && m.type === "box") {
        const dx = point.x - start.x,
          dy = point.y - start.y;
        const side = Math.min(Math.abs(dx * box.w), Math.abs(dy * box.h));
        point = {
          x: clamp(start.x + (Math.sign(dx) * side) / box.w),
          y: clamp(start.y + (Math.sign(dy) * side) / box.h),
        };
      }
      Object.assign(m, bounds(start, point));
    }
  }
  return true;
}

/** A tap with the pin or box tool creates a pin. A tap with a drawing tool leaves no stroke. */
export function finishGesture(drag) {
  const { original, preview: m, moved, box } = drag;
  if (original) return moved ? m : null;
  if ((m.type === "pen" || m.type === "arrow") && (!moved || m.points.length < 2)) return null;
  if (m.type === "box" && (!moved || m.w * box.w < 2 || m.h * box.h < 2)) {
    return { ...m, ...drag.start, type: "pin", w: 0, h: 0 };
  }
  if (m.type === "text") {
    const font = Number.parseInt(m.style.fontSize || "22", 10);
    m.w = clamp(Math.max(m.w, ((moved ? 80 : 260) * box.unit) / box.w));
    m.h = clamp(Math.max(m.h, ((font * 1.5 + 20) * box.unit) / box.h));
    m.x = Math.min(m.x, 1 - m.w);
    m.y = Math.min(m.y, 1 - m.h);
  }
  return m;
}

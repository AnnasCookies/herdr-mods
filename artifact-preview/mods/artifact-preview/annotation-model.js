// Portable, strictly bounded annotation data. The UI and local service share this validator.
export const palette = ["#6954dc", "#e14a59", "#e97818", "#d3a000", "#10936d", "#167bd5", "#233040"];
export const fonts = ["system-ui", "Arial", "Georgia", "Verdana", "monospace"];
export const types = ["pin", "box", "text", "arrow", "pen", "note"];
export const clamp = (v, low = 0, high = 1) => Math.max(low, Math.min(high, v));
export const bounds = (a, b) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});

function check(valid) {
  if (!valid) throw new Error("Invalid or oversized annotation data");
}
const within = (n) => Number.isFinite(n) && n >= 0 && n <= 1;
const text = (v, max) => typeof v === "string" && v.length <= max;
const hex = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
const object = (v) => v && typeof v === "object" && !Array.isArray(v);
const known = (v, fields) => object(v) && Object.keys(v).every((k) => fields.includes(k));
export function validateStyle(style) {
  const allowed = {
    fontFamily: fonts,
    fontWeight: ["400", "700"],
    fontStyle: ["normal", "italic"],
    textDecoration: ["none", "underline"],
    textAlign: ["left", "center", "right"],
  };
  check(object(style));
  for (const [key, v] of Object.entries(style)) {
    check(typeof v === "string");
    if (key === "color") check(hex(v));
    else if (key === "fontSize") check(/^\d{1,3}px$/.test(v) && parseInt(v) >= 8 && parseInt(v) <= 144);
    else check(Object.hasOwn(allowed, key) && allowed[key].includes(v));
  }
}

export function validateState(state, pages = 1) {
  check(known(state, ["version", "marks", "edits", "view", "imported"]) && state.version === 1);
  check(["document", "picture"].includes(state.view));
  check(
    Array.isArray(state.marks) && state.marks.length <= 200 && Array.isArray(state.edits) && state.edits.length <= 200,
  );
  if (state.imported !== undefined) {
    check(Array.isArray(state.imported) && state.imported.length <= 200);
    for (const id of state.imported) check(typeof id === "string" && /^native-[0-9a-f]{24}$/.test(id));
  }
  const ids = new Set();
  let bytes = 0;
  for (const m of state.marks) {
    check(
      known(m, [
        "id",
        "type",
        "page",
        "x",
        "y",
        "w",
        "h",
        "colour",
        "size",
        "text",
        "images",
        "resolved",
        "style",
        "points",
        "surface",
      ]),
    );
    check(text(m.id, 80) && /^[a-z0-9_-]+$/i.test(m.id) && !ids.has(m.id));
    ids.add(m.id);
    check(types.includes(m.type) && ["document", "picture"].includes(m.surface));
    check(Number.isSafeInteger(m.page) && m.page > 0 && m.page <= pages && [m.x, m.y, m.w, m.h].every(within));
    check(m.x + m.w <= 1.00001 && m.y + m.h <= 1.00001);
    check(hex(m.colour) && Number.isFinite(m.size) && m.size >= 1 && m.size <= 12);
    check(typeof m.resolved === "boolean" && text(m.text, 4000));
    if (m.style !== undefined) validateStyle(m.style);
    if (m.type === "pen" || m.type === "arrow") {
      check(Array.isArray(m.points) && m.points.length >= 2 && m.points.length <= (m.type === "arrow" ? 2 : 1500));
      for (const pt of m.points) check(known(pt, ["x", "y"]) && within(pt.x) && within(pt.y));
    } else check(m.points === undefined);
    check(Array.isArray(m.images) && m.images.length <= 5);
    for (const img of m.images) {
      check(typeof img === "string" && (bytes += img.length) <= 24 * 1024 * 1024);
      check(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(img) && !/[\r\n]/.test(img));
    }
  }
  const edits = new Set();
  for (const edit of state.edits) {
    check(known(edit, ["id", "before", "after", "style"]) && text(edit.id, 80) && /^text-\d+$/.test(edit.id));
    check(!edits.has(edit.id) && text(edit.before, 16384) && text(edit.after, 16384));
    validateStyle(edit.style);
    edits.add(edit.id);
  }
  return state;
}

// Existing Preview comments are copied, never removed from the original queue.
// Remember imported IDs so a mark deleted in the editor does not reappear at each launch.
export function importNotes(state, source) {
  const incoming = source.marks.filter((m) => m.id.startsWith("native-"));
  if (!incoming.length) return state;
  const known = new Set([...(state.imported || []), ...state.marks.map((m) => m.id)]);
  const added = incoming.filter((m) => !known.has(m.id)).slice(0, 200 - state.marks.length);
  const marks = [...state.marks, ...added];
  return { ...state, marks, imported: incoming.filter((m) => known.has(m.id) || added.includes(m)).map((m) => m.id) };
}

export function moveMark(m, dx, dy) {
  const x = clamp(m.x + dx, 0, 1 - m.w),
    y = clamp(m.y + dy, 0, 1 - m.h);
  const moved = { ...m, x, y };
  if (m.points) moved.points = m.points.map((p) => ({ x: clamp(p.x + x - m.x), y: clamp(p.y + y - m.y) }));
  return moved;
}

// Saved and exported work includes completed items. Only open feedback goes to the selected agent.
export function outgoing(state) {
  return {
    version: state.version,
    view: state.view,
    edits: state.edits,
    marks: state.marks.filter((m) => !m.resolved),
  };
}

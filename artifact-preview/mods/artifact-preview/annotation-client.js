import { bounds, clamp, fonts, moveMark, outgoing, palette, validateState } from "./annotation-model.js";
import { mountDocument } from "./annotation-document.js";
import { annotatedCopy, bitmap, download, drawMarks, flatten } from "./annotation-export.js";

const $ = (id) => document.getElementById(id);
const all = (selector) => Array.from(document.querySelectorAll(selector));
const small = matchMedia("(max-width:840px)");
const viewport = $("viewport"),
  overlay = $("overlay"),
  frame = $("html");
const titleOf = { note: "File note", pin: "Pin", box: "Highlight", text: "Text box", arrow: "Arrow", pen: "Sketch" };
const historyBack = [],
  historyForward = [];
const token = location.hash.slice(1);
history.replaceState(null, "", "/");
let doc, state, saved, editor, htmlSelection, selected, drag, editingGroup, timeout;
let mode = "pin",
  filter = "all",
  colour = palette[0],
  size = 3,
  page = 1;
let w = 1,
  h = 1,
  docSize = { w: 1, h: 1 },
  zoom = 1,
  autoFit = true,
  request = 0,
  working = false,
  ready = false;
let currentImage,
  activity = Date.now(),
  savedAt = "",
  sendingState;
const sourceURL = new Set();

function say(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(timeout);
  timeout = setTimeout(() => ($("toast").hidden = true), 4500);
}
function issue(error) {
  const message =
    error instanceof TypeError
      ? "Cannot reach the local editor. Reopen it from Preview."
      : error.message || "That action failed.";
  const dialog = document.querySelector("dialog[open]");
  if (dialog) {
    let p = dialog.querySelector(".error");
    if (!p) {
      p = document.createElement("p");
      p.className = "error";
      p.setAttribute("role", "alert");
      dialog.append(p);
    }
    p.textContent = message;
  } else say(message);
}
function listen(id, fn) {
  $(id).addEventListener("click", async (e) => {
    try {
      await fn(e);
    } catch (err) {
      issue(err);
    }
  });
}
function modal(id) {
  $(id).querySelector(".error")?.remove();
  $(id).showModal();
}
async function api(path, body) {
  const headers = { Authorization: "Bearer " + token };
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch("/api/" + path, {
    headers,
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || "Request failed");
  }
  return path.startsWith("page/") ? response.blob() : response.json();
}
function mark() {
  return state?.marks.find((m) => m.id === selected);
}
function dirty() {
  return state && state !== saved;
}
function status() {
  if (!doc) return;
  $("status").textContent = doc.kind.toUpperCase() + "  ·  " + (dirty() ? "Unsaved changes" : savedAt || "Local only");
  $("undo").disabled = !historyBack.length;
  $("redo").disabled = !historyForward.length;
  for (const id of ["save", "send", "copy"]) $(id).disabled = working || !ready;
}
function change(patch, group) {
  // A gesture or a typing run is one undo entry. Unchanged screenshot strings stay shared.
  if (!group || group !== editingGroup) {
    historyBack.push(state);
    if (historyBack.length > 60) historyBack.shift();
  }
  editingGroup = group;
  historyForward.length = 0;
  state = { ...state, ...patch };
  status();
}
function updateMark(patch, group, refresh = false) {
  if (!mark()) return;
  change({ marks: state.marks.map((m) => (m.id === selected ? { ...m, ...patch } : m)) }, group);
  paint();
  renderList();
  if (refresh) compose();
}
async function restore(undo) {
  editor?.finish();
  const from = undo ? historyBack : historyForward;
  if (!from.length) return;
  (undo ? historyForward : historyBack).push(state);
  const prev = state;
  state = from.pop();
  editingGroup = null;
  selected = null;
  drag = null;
  if (doc.kind === "html" && prev.edits !== state.edits) await loadHTML();
  if (state.view !== prev.view) await showPage(page, state.view);
  render();
}
function paint(replacement) {
  if (!ready) return;
  let marks = state.marks;
  if (replacement) {
    marks = marks.some((m) => m.id === replacement.id)
      ? marks.map((m) => (m.id === replacement.id ? replacement : m))
      : [...marks, replacement];
  }
  drawMarks(overlay, marks, page, state.view, w, h, selected, zoom);
}
function resize() {
  if (autoFit) zoom = clamp((viewport.clientWidth - (window.innerWidth <= 680 ? 30 : 68)) / w, 0.03, 1.4);
  $("paper").style.width = w * zoom + "px";
  $("paper").style.height = h * zoom + "px";
  $("stage").style.cssText = "width:" + w + "px;height:" + h + "px;transform:scale(" + zoom + ")";
  $("zoom").textContent = Math.round(zoom * 100) + "%";
  $("fit").setAttribute("aria-pressed", String(autoFit));
  paint();
}
function dimensions(width, height) {
  w = Math.max(1, Math.round(width));
  h = Math.max(1, Math.round(height));
  const temp = bitmap(w, h);
  if (overlay.width !== temp.width) overlay.width = temp.width;
  if (overlay.height !== temp.height) overlay.height = temp.height;
  resize();
}
function setZoom(factor) {
  const prev = zoom;
  autoFit = factor === null;
  if (!autoFit) zoom = clamp(factor, 0.03, 6);
  const left = viewport.scrollLeft + viewport.clientWidth / 2,
    top = viewport.scrollTop + viewport.clientHeight / 2;
  resize();
  viewport.scrollLeft = (left * zoom) / prev - viewport.clientWidth / 2;
  viewport.scrollTop = (top * zoom) / prev - viewport.clientHeight / 2;
}
async function loadHTML() {
  editor?.destroy();
  frame.hidden = false;
  editor = await mountDocument(frame, doc.text, {
    width: doc.width || 1280,
    edits: state.edits,
    onError: say,
    onSelect(run) {
      htmlSelection = run;
      formatting();
    },
    onChange(edits) {
      if (JSON.stringify(edits) !== JSON.stringify(state.edits)) {
        change({ edits });
        renderList();
      }
    },
    onSize({ width, height }) {
      docSize = { w: width, h: height };
      if (state.view === "document") dimensions(width, height);
    },
  });
  editor.setEditing(mode === "edit");
}
async function getPicture(index) {
  const url = URL.createObjectURL(await api("page/" + index));
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error("Cannot decode this picture. Try a PNG or JPEG copy.");
  }
  sourceURL.add(url);
  return img;
}
function releaseImage(img) {
  if (img && sourceURL.delete(img.src)) URL.revokeObjectURL(img.src);
}
async function showPage(number, surface = state.view) {
  const serial = ++request;
  ready = false;
  drag = null;
  status();
  $("loading").hidden = false;
  $("loading").textContent = "Opening page…";
  $("paper").hidden = true;
  try {
    if (surface === "picture") {
      const img = await getPicture(number);
      if (serial !== request) {
        releaseImage(img);
        return;
      }
      releaseImage(currentImage);
      currentImage = img;
      $("source").src = img.src;
    }
    if (serial !== request) return;
    selected = null;
    page = number;
    if (surface !== state.view) {
      if (state === saved) {
        state = { ...state, view: surface };
        saved = state;
      } else state = { ...state, view: surface };
    }
    $("source").hidden = surface !== "picture";
    frame.hidden = surface !== "document" || doc.kind !== "html";
    $("raw").hidden = surface !== "document" || doc.kind === "html";
    $("paper").hidden = false;
    if (surface === "picture") dimensions(currentImage.naturalWidth, currentImage.naturalHeight);
    else if (doc.kind === "html") {
      if (!editor) await loadHTML();
      dimensions(docSize.w, docSize.h);
    } else {
      $("stage").style.width = "900px";
      $("raw").textContent = doc.text;
      docSize = { w: 900, h: Math.max(600, $("raw").scrollHeight) };
      dimensions(docSize.w, docSize.h);
    }
    $("page").value = page;
    $("prev").disabled = page === 1;
    $("next").disabled = page === doc.pages;
    for (const id of ["document", "picture"]) $(id).setAttribute("aria-pressed", String(id === surface));
    $("loading").hidden = true;
    viewport.scrollTo(0, 0);
    ready = true;
    setTool(mode === "edit" && surface !== "document" ? "pin" : mode);
    render();
  } catch (e) {
    if (serial !== request) return;
    $("loading").textContent = e.message || "Page unavailable.";
    $("page").value = page;
    issue(e);
  }
}
function rail(open) {
  $("rail").hidden = !open;
  $("toggle-list").setAttribute("aria-expanded", String(open));
}
function reveal(m) {
  if (!m || m.type === "note") return;
  const box = overlay.getBoundingClientRect(),
    parent = viewport.getBoundingClientRect();
  viewport.scrollBy({
    top: box.top - parent.top + m.y * box.height - parent.height * 0.32,
    left: box.left - parent.left + m.x * box.width - parent.width * 0.45,
    behavior: "smooth",
  });
}
function select(id, focus = false) {
  selected = id;
  editingGroup = null;
  const current = mark();
  if (current) {
    rail(true);
    colour = current.colour;
    size = current.size;
    if ((filter === "resolved" && !current.resolved) || (filter === "open" && current.resolved)) filter = "all";
  }
  render();
  if (current) {
    $("list").querySelector(".active")?.scrollIntoView({ block: "nearest" });
    if (focus) $("comment").focus({ preventScroll: true });
  }
}
function node(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function renderList() {
  const list = $("list");
  const scroll = list.scrollTop;
  list.replaceChildren();
  const total = state.marks.length + state.edits.length;
  $("count").textContent = total;
  $("toggle-list").title = "Annotations (" + total + ")";
  all("[data-filter]").forEach((b) => b.setAttribute("aria-pressed", String(filter === b.dataset.filter)));
  state.marks.forEach((m, i) => {
    if ((filter === "resolved" && !m.resolved) || (filter === "open" && m.resolved)) return;
    const button = node("button", "card" + (m.id === selected ? " active" : "") + (m.resolved ? " resolved" : ""));
    const number = node("span", "num", String(i + 1));
    number.style.setProperty("--c", m.colour);
    const body = node("span", "card-content");
    let detail = titleOf[m.type];
    if (doc.pages > 1) detail += " · Page " + m.page;
    if (doc.kind === "html") detail += m.surface === "document" ? " · HTML" : " · Snapshot";
    if (m.resolved) detail += " · Resolved";
    body.append(node("span", "meta", detail), node("span", "body", m.text || "Add a comment…"));
    for (const data of m.images) {
      const img = node("img");
      img.alt = "Attached screenshot";
      img.src = data;
      body.append(img);
    }
    button.append(number, body);
    button.onclick = async () => {
      setTool("select");
      if (m.page !== page || m.surface !== state.view) await showPage(m.page, m.surface);
      if (!ready) return;
      select(m.id);
      reveal(m);
    };
    list.append(button);
  });
  if (filter !== "resolved")
    state.edits.forEach((edit) => {
      const button = node("button", "card");
      const body = node("span", "card-content");
      body.append(
        node("span", "meta", edit.before === edit.after ? "Font change" : "Text change"),
        node("span", "body", edit.after || "Text removed"),
      );
      button.append(node("span", "num", "T"), body);
      button.style.setProperty("--c", "#40506e");
      button.onclick = async () => {
        if (state.view !== "document") await showPage(1, "document");
        setTool("edit");
        const el = frame.contentDocument?.querySelector('[data-run="' + edit.id + '"]');
        if (el) {
          el.scrollIntoView({ block: "center" });
          el.focus({ preventScroll: true });
        }
        if (small.matches) rail(false);
      };
      list.append(button);
    });
  if (!list.childElementCount) {
    const empty = node("div", "empty");
    empty.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-message-square"></use></svg>';
    empty.append(
      node("strong", "", total ? "No matches" : "Start a conversation"),
      node(
        "div",
        "",
        total
          ? "Try another filter."
          : "Click anywhere to pin a comment, or drag to highlight an area. Paste a screenshot into a note.",
      ),
    );
    list.append(empty);
  }
  list.scrollTop = scroll;
}
function compose() {
  const m = mark();
  $("composer").hidden = !m;
  if (!m) return;
  $("editing").textContent = titleOf[m.type] + " " + (state.marks.indexOf(m) + 1);
  $("comment").placeholder =
    m.type === "text" ? "Type the text to place here…" : "Add a comment or paste a screenshot…";
  if ($("comment").value !== m.text) $("comment").value = m.text;
  $("resolve").setAttribute("aria-pressed", String(m.resolved));
  $("resolve").title = m.resolved ? "Reopen annotation" : "Resolve annotation";
  $("attach").disabled = m.images.length >= 5;
  $("attachments").replaceChildren();
  m.images.forEach((src, i) => {
    const thumb = node("div", "thumb"),
      view = node("button"),
      img = node("img");
    img.src = src;
    img.alt = "View screenshot " + (i + 1);
    view.append(img);
    view.onclick = () => {
      $("lightbox").querySelector("img").src = src;
      modal("lightbox");
    };
    const remove = node("button", "remove", "×");
    remove.title = "Remove screenshot " + (i + 1);
    remove.setAttribute("aria-label", remove.title);
    remove.onclick = () => updateMark({ images: m.images.filter((_, n) => n !== i) }, null, true);
    thumb.append(view, remove);
    $("attachments").append(thumb);
  });
}
function render() {
  status();
  paint();
  renderList();
  compose();
  formatting();
  swatches();
}

const defaultStyle = {
  fontFamily: "system-ui",
  fontSize: "22px",
  fontWeight: "400",
  fontStyle: "normal",
  textAlign: "left",
  textDecoration: "none",
  color: "#202435",
};
let textStyle = { ...defaultStyle };
function formatting() {
  const m = mark();
  const visible = mode === "edit" || mode === "text" || m?.type === "text";
  $("format").hidden = !visible;
  if (!visible) return;
  const style = { ...defaultStyle, ...(mode === "edit" ? htmlSelection?.style : m?.style || textStyle) };
  $("font").value = style.fontFamily;
  $("fontSize").value = parseInt(style.fontSize);
  $("ink").value = style.color;
  const active = {
    bold: style.fontWeight === "700",
    italic: style.fontStyle === "italic",
    underline: style.textDecoration === "underline",
  };
  for (const id of ["left", "center", "right"]) active[id] = style.textAlign === id;
  for (const [id, on] of Object.entries(active)) $(id).setAttribute("aria-pressed", String(on));
  for (const control of $("format").querySelectorAll("input,button,select"))
    control.disabled = mode === "edit" && !htmlSelection && control.id !== "finish";
}
function format(key, value) {
  if (mode === "edit") {
    if (!editor?.format(key, value)) say("Select some text on the page first.");
  } else {
    textStyle = { ...textStyle, [key]: value };
    if (mark()?.type === "text") updateMark({ style: { ...mark().style, [key]: value } });
  }
  formatting();
}
function swatches() {
  for (const b of all(".swatch")) b.setAttribute("aria-pressed", String(b.dataset.colour === colour));
  $("colour").value = colour;
  $("colour").parentElement.classList.toggle("active", !palette.includes(colour));
  $("size").value = String(size);
}
function newColour(value) {
  colour = value;
  if (mark()) updateMark({ colour });
  swatches();
}
function setTool(next) {
  if (next === "edit" && doc?.kind !== "html") return;
  if (next === "edit" && state.view !== "document") {
    showPage(1, "document")
      .then(() => {
        if (ready) setTool("edit");
      })
      .catch(issue);
    return;
  }
  mode = next;
  drag = null;
  editor?.setEditing(mode === "edit");
  if (!["select", "hand"].includes(mode)) selected = null;
  for (const b of all("[data-tool]")) b.setAttribute("aria-pressed", String(b.dataset.tool === mode));
  overlay.style.cursor = { hand: "grab", select: "default", text: "text" }[mode] || "crosshair";
  overlay.style.pointerEvents = mode === "edit" ? "none" : "auto";
  $("hint").textContent = {
    select: "Drag to move · Corner to resize · Delete to remove",
    hand: "Drag to pan · Ctrl + scroll to zoom",
    pin: "Click to annotate · Drag to highlight · Paste a screenshot",
    box: "Drag to highlight · Shift for a square",
    arrow: "Drag from the tail to the tip",
    pen: "Draw on the page · Undo to remove a stroke",
    text: "Click or drag to add a text box",
    edit: "Click text to edit · Enter to apply · Esc to cancel",
  }[mode];
  render();
}
function xy(e) {
  const b = overlay.getBoundingClientRect();
  return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) };
}
const distance = (a, b) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h) * zoom;
function at(p) {
  // Prefer the pin if two shapes overlap. Drawing over an existing box is possible
  // with a drawing tool. Select also lets the person drag from anywhere inside it.
  const visible = state.marks.filter((m) => m.type !== "note" && m.page === page && m.surface === state.view).reverse();
  const radius = Math.max(15, 15 * clamp(w / 1000, 0.45, 8) * zoom);
  const label = visible.find((m) => distance(m.points?.[0] || m, p) < radius);
  if (label) return label;
  if (mode !== "select") return null;
  return visible.find(
    (m) =>
      m.type !== "pin" &&
      p.x >= m.x - 6 / (w * zoom) &&
      p.x <= m.x + m.w + 6 / (w * zoom) &&
      p.y >= m.y - 6 / (h * zoom) &&
      p.y <= m.y + m.h + 6 / (h * zoom),
  );
}
function newMark(type, start) {
  const m = {
    id: crypto.randomUUID(),
    type,
    colour,
    size,
    text: "",
    images: [],
    resolved: false,
    page,
    surface: state.view,
    ...start,
    w: 0,
    h: 0,
  };
  if (type === "text") m.style = { ...textStyle };
  if (type === "pen" || type === "arrow") m.points = [start, start];
  return m;
}
function addMark(m) {
  if (state.marks.length >= 200) {
    paint();
    say("A review can have up to 200 annotations.");
    return;
  }
  change({ marks: [...state.marks, m] });
  select(m.id, !small.matches && m.type !== "pen");
}
function removeSelected() {
  if (!mark()) return;
  change({ marks: state.marks.filter((m) => m.id !== selected) });
  select(null);
}
function down(e) {
  if (!ready || drag || e.button !== 0 || !e.isPrimary) return;
  e.preventDefault();
  const p = xy(e);
  overlay.setPointerCapture(e.pointerId);
  const handle = mark();
  const resize =
    handle &&
    ["box", "text"].includes(handle.type) &&
    distance({ x: handle.x + handle.w, y: handle.y + handle.h }, p) < 14;
  const found = resize ? handle : at(p);
  drag = {
    id: e.pointerId,
    start: p,
    screen: [e.clientX, e.clientY],
    scroll: [viewport.scrollLeft, viewport.scrollTop],
  };
  if (mode === "hand") {
    drag.action = "pan";
    overlay.style.cursor = "grabbing";
    return;
  }
  if (found) {
    drag.action = resize ? "resize" : "move";
    drag.original = found;
    drag.m = found;
    selected = found.id;
    paint();
    return;
  }
  if (mode === "select") {
    drag = null;
    select(null);
    return;
  }
  selected = null;
  drag.m = newMark(mode, p);
  drag.action = "create";
  paint(drag.m);
}
function move(e) {
  if (!drag || e.pointerId !== drag.id) return;
  if (drag.action === "pan") {
    viewport.scrollLeft = drag.scroll[0] + drag.screen[0] - e.clientX;
    viewport.scrollTop = drag.scroll[1] + drag.screen[1] - e.clientY;
    return;
  }
  const q = xy(e),
    p = drag.start;
  const m = drag.m;
  if (!drag.moved && distance(p, q) < 4) return;
  drag.moved = true;
  if (drag.action === "move") drag.m = moveMark(drag.original, q.x - p.x, q.y - p.y);
  else if (drag.action === "resize") {
    drag.m = {
      ...m,
      w: clamp(q.x - m.x, Math.min(16 / w, 1 - m.x), 1 - m.x),
      h: clamp(q.y - m.y, Math.min(16 / h, 1 - m.y), 1 - m.y),
    };
  } else {
    if (m.type === "pin") m.type = "box";
    if (m.type === "pen") {
      if (m.points.length < 1500 && distance(m.points.at(-1), q) > 1) m.points.push(q);
      Object.assign(m, {
        x: Math.min(m.x, q.x),
        y: Math.min(m.y, q.y),
        w: Math.max(m.x + m.w, q.x) - Math.min(m.x, q.x),
        h: Math.max(m.y + m.h, q.y) - Math.min(m.y, q.y),
      });
    } else {
      if (m.type === "arrow") m.points = [p, q];
      if (e.shiftKey && m.type === "box") {
        const dx = q.x - p.x,
          dy = q.y - p.y,
          side = Math.min(Math.abs(dx * w), Math.abs(dy * h));
        q.x = p.x + (Math.sign(dx) * side) / w;
        q.y = p.y + (Math.sign(dy) * side) / h;
      }
      Object.assign(m, bounds(p, q));
    }
  }
  paint(drag.m);
}
function up(e) {
  if (!drag || drag.id !== e.pointerId) return;
  move(e);
  const { m, action, moved } = drag;
  drag = null;
  if (action === "pan") {
    overlay.style.cursor = "grab";
    return;
  }
  if (action !== "create") {
    if (moved) updateMark(m);
    select(m.id);
    return;
  }
  if (m.type === "box" && (!moved || m.w * w < 2 || m.h * h < 2)) {
    m.type = "pin";
    m.w = 0;
    m.h = 0;
  }
  if (["arrow", "pen"].includes(m.type) && !moved) {
    paint();
    return;
  }
  if (m.type === "text") {
    const scale = clamp(w / 1000, 0.45, 8);
    m.w = clamp(Math.max(m.w, ((moved ? 80 : 260) * scale) / w), 0, 1);
    m.h = clamp(Math.max(m.h, ((parseInt(m.style.fontSize) * 1.5 + 20) * scale) / h), 0, 1);
    m.x = Math.min(m.x, 1 - m.w);
    m.y = Math.min(m.y, 1 - m.h);
  }
  addMark(m);
}
function cancelGesture() {
  drag = null;
  paint();
}
overlay.addEventListener("pointerdown", down);
overlay.addEventListener("pointermove", move);
overlay.addEventListener("pointerup", up);
overlay.addEventListener("pointercancel", cancelGesture);
overlay.addEventListener("lostpointercapture", () => {
  if (drag) cancelGesture();
});

async function attach(files) {
  if (!ready || !files.length) return;
  if (!mark()) {
    if (mode === "edit") setTool("pin");
    const box = overlay.getBoundingClientRect(),
      vp = viewport.getBoundingClientRect();
    addMark(newMark("pin", { x: 0.5, y: clamp((vp.top + vp.height / 2 - box.top) / box.height) }));
  }
  const id = selected;
  if (!id) return;
  for (const file of files) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 16 * 1024 * 1024)
      throw new Error("Use a PNG, JPEG or WebP up to 16 MB.");
    let img;
    try {
      img = await createImageBitmap(file);
    } catch {
      throw new Error("This image could not be read. Try a PNG screenshot.");
    }
    const ratio = Math.min(1, 2400 / Math.max(img.width, img.height));
    const c = bitmap(img.width * ratio, img.height * ratio);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    img.close();
    const original = state.marks.find((m) => m.id === id);
    if (!original) return;
    if (original.images.length >= 5) throw new Error("Five screenshots fit in each note.");
    // Strip EXIF, file paths and other metadata. Only decoded pixels are saved.
    const images = [...original.images, c.toDataURL("image/png")];
    const marks = state.marks.map((m) => (m.id === id ? { ...m, images } : m));
    try {
      validateState({ ...state, marks }, doc.pages);
    } catch {
      throw new Error("Screenshots must fit within 24 MiB after conversion. Try a smaller crop.");
    }
    change({ marks });
    render();
  }
  say("Screenshot attached");
}
document.addEventListener("paste", (e) => {
  if (!ready || document.querySelector("dialog[open]")) return;
  const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  e.preventDefault();
  attach(files).catch(issue);
});
$("file").onchange = () => {
  const files = Array.from($("file").files);
  $("file").value = "";
  attach(files).catch(issue);
};
$("comment").addEventListener("input", (e) => updateMark({ text: e.target.value }, "text:" + selected));
$("comment").addEventListener("blur", () => (editingGroup = null));
listen("attach", () => $("file").click());
listen("resolve", () => {
  updateMark({ resolved: !mark().resolved });
  select(null);
});
listen("delete", removeSelected);
listen("duplicate", () => addMark({ ...moveMark(mark(), 0.02, 0.02), id: crypto.randomUUID() }));
listen("done", () => {
  select(null);
  if (small.matches) rail(false);
});
listen("dismiss", () => $("lightbox").close());
listen("close-list", () => rail(false));
listen("toggle-list", () => rail($("rail").hidden));
listen("undo", () => restore(true));
listen("redo", () => restore(false));
listen("prev", () => showPage(page - 1));
listen("next", () => showPage(page + 1));
$("page").onchange = (e) => showPage(clamp(Math.round(Number(e.target.value) || 1), 1, doc.pages));
listen("picture", () => {
  setTool("pin");
  return showPage(1, "picture");
});
listen("document", () => showPage(1, "document"));
listen("minus", () => setZoom(zoom / 1.2));
listen("plus", () => setZoom(zoom * 1.2));
listen("zoom", () => setZoom(1));
listen("fit", () => setZoom(null));
viewport.addEventListener(
  "wheel",
  (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    }
  },
  { passive: false },
);
new ResizeObserver(() => {
  if (ready) resize();
}).observe(viewport);
for (const button of all("[data-tool]"))
  button.onclick = () => {
    if (ready) setTool(button.dataset.tool);
  };
for (const button of all("[data-filter]"))
  button.onclick = () => {
    filter = button.dataset.filter;
    renderList();
  };
palette.forEach((value, i) => {
  const b = node("button", "swatch");
  b.dataset.colour = value;
  b.title = ["Violet", "Red", "Orange", "Yellow", "Green", "Blue", "Ink"][i];
  b.setAttribute("aria-label", b.title);
  b.style.setProperty("--c", value);
  b.onclick = () => newColour(value);
  $("colours").append(b);
});
$("colour").onchange = (e) => newColour(e.target.value);
$("size").onchange = (e) => {
  size = Number(e.target.value);
  updateMark({ size });
};
for (const family of fonts) $("font").add(new Option(family, family));
$("font").onchange = (e) => format("fontFamily", e.target.value);
$("ink").onchange = (e) => format("color", e.target.value);
$("fontSize").onchange = (e) => format("fontSize", clamp(Math.round(Number(e.target.value) || 22), 8, 144) + "px");
for (const [id, key, on, off] of [
  ["bold", "fontWeight", "700", "400"],
  ["italic", "fontStyle", "italic", "normal"],
  ["underline", "textDecoration", "underline", "none"],
])
  listen(id, () => format(key, $(id).getAttribute("aria-pressed") === "true" ? off : on));
for (const id of ["left", "center", "right"]) listen(id, () => format("textAlign", id));
listen("finish", () => {
  editor?.finish();
  select(null);
  setTool("select");
});

function action(fn) {
  return async (...args) => {
    if (!ready || working) return;
    editor?.finish();
    working = true;
    status();
    try {
      await fn(...args);
    } finally {
      working = false;
      status();
    }
  };
}
const save = action(async () => {
  const submitted = validateState(state, doc.pages);
  await api("save", { state: submitted });
  saved = submitted;
  savedAt = "Saved locally";
  say("Review saved locally. Reopen this file in Preview to continue.");
});
listen("save", save);
listen("copy", () => {
  editor?.finish();
  document.querySelector('[data-export="png"]').hidden = state.view !== "picture";
  document.querySelector('[data-export="clean"]').hidden = !editor;
  modal("copies");
});
listen("end-session", async () => {
  editor?.finish();
  if (working || !doc) return;
  if (dirty() && !window.confirm("Close without saving your latest changes?")) return;
  await api("close", {});
  ready = false;
  doc = null;
  state = null;
  saved = null;
  htmlSelection = null;
  sendingState = null;
  historyBack.length = historyForward.length = 0;
  editor?.destroy();
  editor = null;
  for (const url of sourceURL) URL.revokeObjectURL(url);
  document.body.replaceChildren(
    node("div", "empty", "Local editor closed. You can close this tab or return to Preview."),
  );
});
listen("cancel-copy", () => $("copies").close());
function rawHTML() {
  const pre = document.createElement("pre");
  pre.style.cssText = "font:16px/1.6 monospace;white-space:pre-wrap;overflow-wrap:anywhere;padding:42px;margin:0";
  pre.textContent = doc.text;
  return '<!doctype html><meta charset="utf-8"><body style="margin:0">' + pre.outerHTML + "</body>";
}
async function printCopy(blob) {
  const frame = document.createElement("iframe");
  frame.title = "Print review";
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.style.cssText = "position:fixed;left:-2000px;top:0;width:1280px;height:900px;border:0";
  const loaded = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Print view did not load. Download an annotated copy instead.")),
      20000,
    );
    frame.onload = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  frame.srcdoc = await blob.text();
  document.body.append(frame);
  try {
    await loaded;
    frame.contentWindow.print();
  } finally {
    setTimeout(() => frame.remove(), 60000);
  }
}
for (const button of all("[data-export]"))
  button.onclick = () =>
    action(async () => {
      const type = button.dataset.export;
      $("copies").close();
      const base = doc.name.replace(/\.[a-z0-9]+$/i, "") || "Review";
      const input = validateState(state, doc.pages);
      if (type === "clean") {
        download(new Blob([editor.exportHTML()], { type: "text/html;charset=utf-8" }), base + "-edited.html");
        return;
      }
      if (type === "png") {
        const c = flatten(currentImage, input.marks, page);
        const pic = await new Promise((resolve) => c.toBlob(resolve, "image/png"));
        if (!pic) throw new Error("Could not prepare this PNG.");
        download(pic, base + (doc.pages > 1 ? "-page-" + page : "") + "-annotated.png");
        return;
      }
      const html =
        doc.kind === "html"
          ? input.view === "document" || input.edits.length || input.marks.some((m) => m.surface === "document")
            ? editor?.exportHTML()
            : null
          : doc.kind === "text" || doc.kind === "markdown"
            ? rawHTML()
            : null;
      if (!html && input.marks.some((m) => m.surface === "document"))
        throw new Error("Open the HTML view before saving this copy.");
      const copy = await annotatedCopy(
        doc,
        input,
        async (index) => {
          const img = await getPicture(index);
          releaseImage(img);
          return img;
        },
        html,
        docSize,
        (index) => say("Preparing page " + index + " of " + doc.pages + "…"),
      );
      if (type === "print") await printCopy(copy);
      else download(copy, base + "-annotated.html");
      say("Copy prepared");
    })().catch(issue);

listen(
  "send",
  action(async () => {
    const review = outgoing(validateState(state, doc.pages));
    if (!review.marks.length && !review.edits.length) {
      say("Add an open annotation or edit some text first.");
      return;
    }
    const destination = await api("destination");
    sendingState = review;
    $("reference").textContent = (destination.machine || "This computer") + " · " + destination.path;
    const images = review.marks.reduce((sum, m) => sum + m.images.length, 0);
    $("summary").textContent =
      review.marks.length + " open annotations · " + images + " screenshots · " + review.edits.length + " text edits";
    $("recipient").replaceChildren(new Option("Choose an agent…", ""));
    let available = 0;
    for (const agent of doc.agents) {
      const option = new Option(agent.label + " · " + agent.address + " (" + agent.status + ")", agent.address);
      option.disabled = !["working", "idle", "done"].includes(agent.status) || agent.available === false;
      if (!option.disabled) available++;
      $("recipient").add(option);
    }
    $("delivery-note").textContent = available
      ? "Sends the reference above, open notes with their screenshots, and both versions of each edited text block. Resolved notes and the original file stay here."
      : "No available agents. Open an agent in Herdr and reopen this editor after saving the review.";
    $("confirm").disabled = true;
    modal("delivery");
  }),
);
$("recipient").onchange = () => {
  $("confirm").disabled = !$("recipient").value;
};
for (const id of ["cancel-send", "back"]) listen(id, () => $("delivery").close());
$("delivery").addEventListener("cancel", (e) => {
  if (working) e.preventDefault();
});
listen(
  "confirm",
  action(async () => {
    const address = $("recipient").value;
    if (!address || !sendingState) return;
    for (const id of ["recipient", "confirm", "back", "cancel-send"]) $(id).disabled = true;
    try {
      await api("send", { address, state: sendingState });
      $("delivery").close();
      say("Review sent to " + address);
      sendingState = null;
    } finally {
      for (const id of ["recipient", "confirm", "back", "cancel-send"]) $(id).disabled = false;
    }
  }),
);
document.addEventListener("keydown", (e) => {
  if (!ready || document.querySelector("dialog[open]")) return;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && key === "s") {
    e.preventDefault();
    save().catch(issue);
    return;
  }
  if (e.target.matches("textarea,input,select,[contenteditable]")) {
    if (key === "escape") e.target.blur();
    if ((e.ctrlKey || e.metaKey) && key === "enter" && e.target === $("comment")) $("done").click();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && ["z", "y"].includes(key)) {
    e.preventDefault();
    restore(key === "z" && !e.shiftKey).catch(issue);
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const mapped = { v: "select", h: "hand", p: "pin", r: "box", a: "arrow", d: "pen", t: "text", e: "edit" }[key];
  if (mapped) setTool(mapped);
  else if (key === "escape") {
    cancelGesture();
    select(null);
    setTool("select");
    if (small.matches) rail(false);
  } else if (key === "f") setZoom(null);
  else if (key === "+" || key === "=") setZoom(zoom * 1.2);
  else if (key === "-") setZoom(zoom / 1.2);
  else if (["delete", "backspace"].includes(key) && mark()) {
    e.preventDefault();
    removeSelected();
  } else if (key.startsWith("arrow") && mark()) {
    e.preventDefault();
    const n = e.shiftKey ? 10 : 1;
    updateMark(
      moveMark(
        mark(),
        (((key === "arrowright") - (key === "arrowleft")) * n) / w,
        (((key === "arrowdown") - (key === "arrowup")) * n) / h,
      ),
      "nudge:" + selected,
    );
  }
});
window.addEventListener("beforeunload", (e) => {
  if (dirty() || working || htmlSelection) {
    e.preventDefault();
    e.returnValue = "";
  }
});
for (const event of ["pointerdown", "keydown", "wheel"])
  document.addEventListener(
    event,
    () => {
      activity = Date.now();
    },
    { passive: true },
  );
setInterval(() => {
  if (Date.now() - activity < 100000 && doc)
    api("ping").catch(() => say("Editor disconnected. Save a copy before reopening."));
}, 90000);

async function start() {
  for (const id of ["undo", "redo", "save", "copy", "send"]) $(id).disabled = true;
  rail(!small.matches);
  doc = await api("document");
  state = validateState(doc.state, doc.pages);
  saved = state;
  if (doc.saved) savedAt = "Saved locally";
  $("title").textContent = doc.title || doc.name;
  $("title").title = doc.name;
  document.querySelector('[data-tool="edit"]').hidden = doc.kind !== "html";
  $("modes").hidden = doc.kind !== "html" || !doc.hasPicture;
  $("pages").hidden = doc.pages === 1;
  $("of").textContent = "of " + doc.pages;
  $("page").max = doc.pages;
  if (doc.kind === "html" && !doc.hasPicture) state.view = "document";
  if (["markdown", "text"].includes(doc.kind)) state.view = "document";
  if (
    doc.kind === "html" &&
    state.view === "picture" &&
    (state.edits.length || state.marks.some((m) => m.surface === "document"))
  )
    await loadHTML();
  await showPage(doc.page);
}
start().catch((e) => {
  $("paper").hidden = true;
  $("loading").textContent = "Could not open this review. Reopen it from Preview.";
  $("status").textContent = "Unavailable";
  issue(e);
});

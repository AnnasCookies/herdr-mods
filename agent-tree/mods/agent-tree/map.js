// The model behind the agent map: where every card, curve and frame goes, how the view fits,
// zooms and moves, and the Mermaid copy. No imports from "herdr" or "gpui-*", so Bun tests it.
import { cleanTitle, displayNameOf, fmtAge, normStatus } from "./tree.js";

/** Card and spacing sizes at zoom 1, px. */
export const SIZE = {
  card: { w: 224, h: 72 },
  solo: { w: 212, h: 50 },
  deeper: 48, // between a parent and its children
  beside: 10, // between siblings
  pad: 14, // inside a crew's frame
  title: 28, // a frame's heading
  gap: 22, // between frames
  machine: 34, // a machine's heading
  between: 28, // between machines
};
export const ZOOM = { min: 0.3, max: 1.6, fitMin: 0.5, fitMax: 1.1, full: 0.72, compact: 0.5 };
const MAX_COLUMNS = 6;
const LABEL_MAX = 60;

const text = (value, max = LABEL_MAX) => {
  const clean = String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}\u2026` : clean;
};

/** An untrusted word (a title, a label, a folder) on one line and no longer than `max`. */
export const bounded = text;

/** `colour` laid over `base` at `part` (0 to 1), as an opaque `#rrggbb`. */
export function mix(base, colour, part) {
  const rgb = (c) => [1, 3, 5].map((i) => parseInt(String(c ?? "").slice(i, i + 2), 16) || 0);
  const a = rgb(base);
  const b = rgb(colour);
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, part))).toString(16).padStart(2, "0")).join("")}`;
}

/** "blocked", "working", "done", "idle", or "none" for a terminal that reports nothing. */
export function stateOf(node) {
  return normStatus(node?.status) ?? "none";
}

export const STATE_WORDS = { blocked: "Needs you", working: "Working", done: "Done", idle: "Idle", none: "No status" };

/** What it is doing, in its own words: the title when that says more than the name does. */
export function doingOf(node) {
  if (!node) return "";
  if (node.kind === "crew") return "Its lead has ended";
  const title = text(cleanTitle(node.title), 120);
  const same = [displayNameOf(node), node.id, node.program?.name, node.program?.key].map((v) => String(v ?? "").toLowerCase());
  if (title && !same.includes(title.toLowerCase())) return title;
  const folder = folderName(node.cwd);
  return folder ? `in ${folder}` : "";
}

export function folderName(cwd) {
  return text(String(cwd ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "", 40);
}

/** "working 5m", "waiting 2m": how long it has been so, when Herdr says when it began. */
export function sinceText(node, now) {
  const state = stateOf(node);
  const word = { blocked: "waiting", working: "working", done: "done", idle: "idle" }[state];
  if (word && typeof node.statusSince === "number") return `${word} ${fmtAge(node.statusSince, now)}`;
  return typeof node?.created === "number" ? `started ${fmtAge(node.created, now)} ago` : "";
}

/**
 * Order that does not move when a state or a time changes: by when each was started, then by
 * address read as numbers, so a new agent joins at the end and nothing else changes place.
 */
export function stableCompare(a, b) {
  const born = (n) => n.created ?? Math.min(Infinity, ...(n.children ?? []).map((c) => c.created ?? Infinity));
  const x = born(a);
  const y = born(b);
  if (x !== y) return x < y ? -1 : 1;
  return String(a.id).localeCompare(String(b.id), "en", { numeric: true });
}

/** One tree laid out from (0, 0): children in a row beside or beneath, the parent centred on them. */
function tidy(root, vertical) {
  const { w, h } = SIZE.card;
  const along = vertical ? w : h; // the direction siblings spread in
  const across = (vertical ? h : w) + SIZE.deeper;
  const cards = [];
  const edges = [];
  const seen = new Set();
  let next = 0;
  let deepest = 0;
  const place = (node, depth) => {
    seen.add(node.id);
    deepest = Math.max(deepest, depth);
    const kids = [...(node.children ?? [])].filter((child) => !seen.has(child.id)).sort(stableCompare);
    const at = [];
    for (const child of kids) at.push(place(child, depth + 1));
    let pos;
    if (at.length) pos = (at[0].pos + at[at.length - 1].pos) / 2;
    else {
      pos = next;
      next += along + SIZE.beside;
    }
    const card = vertical ? { x: pos, y: depth * across } : { x: depth * across, y: pos };
    cards.push({ id: node.id, node, w, h, depth, ...card, parent: null, kids: kids.map((c) => c.id) });
    for (const child of at) {
      child.card.parent = node.id;
      edges.push({ from: node.id, to: child.card.id, crew: child.card.node.edge === "crew" });
    }
    return { pos, card: cards[cards.length - 1] };
  };
  place(root, 0);
  const breadth = next - SIZE.beside;
  const length = deepest * across + (vertical ? h : w);
  return { cards, edges, w: vertical ? breadth : length, h: vertical ? length : breadth };
}

/** What a crew's frame is called: its run, else the space its lead sits in, else the lead. */
function titleOf(root) {
  const queue = [root];
  let run = null;
  for (let i = 0; i < queue.length && !run; i += 1) {
    run = queue[i].run;
    queue.push(...(queue[i].children ?? []));
  }
  const space = root.spaceName ?? null;
  return { title: text(run ?? space ?? displayNameOf(root), 40), sub: run && space ? text(space, 40) : "" };
}

/** Where each column's boxes go, given which column each box is in. */
function columnsOf(boxes, col, k) {
  const widths = Array(k).fill(0);
  const heights = Array(k).fill(0);
  const places = new Map();
  for (const box of boxes) {
    const c = col[box.key];
    places.set(box.key, { c, y: heights[c] });
    heights[c] += box.h + SIZE.gap;
    widths[c] = Math.max(widths[c], box.w);
  }
  const lefts = [];
  let x = 0;
  for (let c = 0; c < k; c += 1) {
    lefts.push(x);
    if (widths[c] > 0) x += widths[c] + SIZE.gap;
  }
  return { places, lefts, w: Math.max(0, x - SIZE.gap), h: Math.max(0, Math.max(...heights) - SIZE.gap) };
}

/** Each box not yet placed goes to the shortest column; one that was placed stays in it. */
function assign(boxes, k, kept = {}) {
  const col = {};
  const heights = Array(k).fill(0);
  for (const box of boxes) {
    const before = kept[box.key];
    const c = Number.isInteger(before) && before < k ? before : heights.indexOf(Math.min(...heights));
    col[box.key] = c;
    heights[c] += box.h + SIZE.gap;
  }
  return col;
}

/**
 * The whole picture. Machines are bands, this computer first; in a band each crew (a root with
 * anyone under it) has a frame, and lone sessions sit beneath them in a compact grid.
 *
 * `hint` is what the last call returned: it keeps every frame in its column, so that an agent
 * appearing or changing moves no other crew sideways. Leave it out to pack afresh.
 */
export function layoutMap(forest, { vertical = false, machines = [], view = { w: 1100, h: 640 }, hint = null } = {}) {
  const roots = forest?.roots ?? [];
  const order = [null];
  const states = new Map();
  for (const m of machines) {
    const name = typeof m === "string" ? m : m?.name ?? null;
    if (typeof m === "object" && m) states.set(name, m.layout ?? null);
    if (name !== null && !order.includes(name)) order.push(name);
  }
  for (const root of roots) if (!order.includes(root.machine ?? null)) order.push(root.machine);

  const out = { cards: [], edges: [], groups: [], bands: [], w: 0, h: 0, vertical, hint: {} };
  const shown = order.filter((m) => roots.some((r) => (r.machine ?? null) === m) || (m !== null && states.get(m) === "unavailable"));
  let top = 0;
  for (const machine of shown) {
    const mine = roots.filter((r) => (r.machine ?? null) === machine).sort(stableCompare);
    const key = machine === null ? "" : machine;
    const kept = hint?.[key] ?? null;
    const boxes = mine.filter((r) => r.children?.length > 0 || r.kind === "crew").map((root) => {
      const tree = tidy(root, vertical);
      return { key: root.id, root, tree, w: tree.w + SIZE.pad * 2, h: tree.h + SIZE.pad * 2 + SIZE.title, ...titleOf(root) };
    });
    const lone = mine.filter((r) => !(r.children?.length > 0 || r.kind === "crew"));

    // As many columns as make the band largest on screen; once chosen, it stays.
    let k = kept?.k ?? 0;
    if (!k || (kept.boxes < boxes.length && k < Math.min(MAX_COLUMNS, boxes.length) && kept.boxes < 2)) {
      let best = 0;
      for (let n = 1; n <= Math.max(1, Math.min(MAX_COLUMNS, boxes.length)); n += 1) {
        const c = columnsOf(boxes, assign(boxes, n), n);
        const loneRows = Math.ceil(lone.length / Math.max(1, Math.floor((Math.max(c.w, view.w) + 12) / (SIZE.solo.w + 12))));
        const scale = Math.min(view.w / Math.max(1, c.w), (view.h / shown.length) / Math.max(1, c.h + loneRows * (SIZE.solo.h + 10)));
        if (scale > best + 0.001) {
          best = scale;
          k = n;
        }
      }
      k = k || 1;
    }
    const col = assign(boxes, k, kept?.col);
    const columns = columnsOf(boxes, col, k);
    const soloCols = kept?.soloCols ?? Math.max(1, Math.min(lone.length || 1, boxes.length
      ? Math.floor((Math.max(columns.w, Math.min(view.w - 40, 940)) + 12) / (SIZE.solo.w + 12))
      : Math.min(Math.floor((view.w - 40 + 12) / (SIZE.solo.w + 12)) || 1, Math.ceil(Math.sqrt(lone.length * 1.5)))));
    out.hint[key] = { k, col, boxes: boxes.length, soloCols: lone.length > 1 ? soloCols : undefined };

    const bandTop = top;
    let y = top + SIZE.machine;
    for (const box of boxes) {
      const at = columns.places.get(box.key);
      const gx = columns.lefts[at.c];
      const gy = y + at.y;
      out.groups.push({ key: box.key, machine, title: box.title, sub: box.sub, x: gx, y: gy, w: box.w, h: box.h,
        ids: box.tree.cards.map((c) => c.id), blocked: box.tree.cards.filter((c) => stateOf(c.node) === "blocked").length,
        count: box.tree.cards.filter((c) => c.node.kind !== "crew").length });
      for (const card of box.tree.cards) out.cards.push({ ...card, x: gx + SIZE.pad + card.x, y: gy + SIZE.title + SIZE.pad + card.y, group: box.key, machine });
      for (const edge of box.tree.edges) out.edges.push(edge);
    }
    y += boxes.length ? columns.h + SIZE.gap : 0;

    let loneWidth = 0;
    let loneHeight = 0;
    if (lone.length) {
      const head = boxes.length ? SIZE.title : 0;
      if (head) out.groups.push({ key: `solo:${key}`, machine, title: "On their own", sub: "", solo: true, x: 0, y, w: 0, h: head,
        ids: lone.map((n) => n.id), blocked: lone.filter((n) => stateOf(n) === "blocked").length, count: lone.length });
      lone.forEach((node, i) => {
        const x = (i % soloCols) * (SIZE.solo.w + 12);
        const cy = y + head + Math.floor(i / soloCols) * (SIZE.solo.h + 10);
        out.cards.push({ id: node.id, node, x, y: cy, w: SIZE.solo.w, h: SIZE.solo.h, depth: 0, parent: null, kids: [], group: `solo:${key}`, machine, solo: true });
        loneWidth = Math.max(loneWidth, x + SIZE.solo.w);
        loneHeight = cy + SIZE.solo.h - y;
      });
      y += loneHeight + SIZE.gap;
    }
    if (!mine.length) y += SIZE.title;
    const height = y - SIZE.gap - bandTop;
    const width = Math.max(columns.w, loneWidth, 260);
    out.bands.push({ machine, x: 0, y: bandTop, w: width, h: height, state: states.get(machine) ?? null, empty: !mine.length, count: mine.length });
    out.w = Math.max(out.w, width);
    top = bandTop + height + SIZE.between;
  }
  for (const band of out.bands) band.w = out.w;
  for (const group of out.groups) if (group.solo) group.w = out.w;
  out.h = Math.max(0, top - SIZE.between);
  return out;
}

/** The two ends and two control points of an edge's curve, in the layout's own px. */
export function curve(from, to, vertical) {
  if (vertical) {
    const x1 = from.x + from.w / 2;
    const y1 = from.y + from.h;
    const x2 = to.x + to.w / 2;
    const mid = (y1 + to.y) / 2;
    return [x1, y1, x1, mid, x2, mid, x2, to.y];
  }
  const x1 = from.x + from.w;
  const y1 = from.y + from.h / 2;
  const y2 = to.y + to.h / 2;
  const mid = (x1 + to.x) / 2;
  return [x1, y1, mid, y1, mid, y2, to.x, y2];
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const MARGIN = 20;

/** Along one axis: centred when it fits, else from the start. */
const lead = (size, space, zoom) => (size * zoom + MARGIN * 2 <= space ? (space - size * zoom) / 2 : MARGIN);

/** The view that shows the whole picture, never so small that the names go. */
export function fitView(map, width, height) {
  const zoom = clamp(Math.min((width - MARGIN * 2) / Math.max(1, map.w), (height - MARGIN * 2) / Math.max(1, map.h)), ZOOM.fitMin, ZOOM.fitMax);
  return { zoom, x: lead(map.w, width, zoom), y: lead(map.h, height, zoom) };
}

/** Zooms by `factor`, keeping what is under (px, py) where it is. */
export function zoomAbout(view, px, py, factor) {
  const zoom = clamp(view.zoom * factor, ZOOM.min, ZOOM.max);
  const k = zoom / view.zoom;
  return { zoom, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
}

/** The view that has `rect` wholly on screen, moved only as far as needed. */
export function reveal(view, rect, width, height) {
  const nudge = (at, size, space) => (at < MARGIN ? MARGIN - at : at + size > space - MARGIN ? Math.max(MARGIN - at, space - MARGIN - at - size) : 0);
  return {
    zoom: view.zoom,
    x: view.x + nudge(rect.x * view.zoom + view.x, rect.w * view.zoom, width),
    y: view.y + nudge(rect.y * view.zoom + view.y, rect.h * view.zoom, height),
  };
}

/** A view that has not lost the picture altogether: some of it stays on screen. */
export function keepNear(view, map, width, height) {
  const edge = 80;
  return {
    zoom: view.zoom,
    x: clamp(view.x, edge - map.w * view.zoom, Math.max(edge - map.w * view.zoom, width - edge)),
    y: clamp(view.y, edge - map.h * view.zoom, Math.max(edge - map.h * view.zoom, height - edge)),
  };
}

export function onView(rect, view, width, height) {
  const x = rect.x * view.zoom + view.x;
  const y = rect.y * view.zoom + view.y;
  return x < width && y < height && x + rect.w * view.zoom > 0 && y + rect.h * view.zoom > 0;
}

/**
 * The card an arrow key goes to: along the tree first (to the parent or the first child), else
 * the nearest card that way. Null when there is none; with no card chosen, the first one.
 */
export function neighbour(map, id, key) {
  const at = map.cards.find((c) => c.id === id);
  if (!at) return [...map.cards].sort((a, b) => a.y - b.y || a.x - b.x)[0]?.id ?? null;
  const toParent = map.vertical ? "up" : "left";
  const toChild = map.vertical ? "down" : "right";
  if (key === toParent && at.parent) return at.parent;
  if (key === toChild && at.kids.length) return at.kids[Math.floor((at.kids.length - 1) / 2)];
  const [dx, dy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[key] ?? [0, 0];
  let best = null;
  let score = Infinity;
  for (const card of map.cards) {
    const vx = card.x + card.w / 2 - (at.x + at.w / 2);
    const vy = card.y + card.h / 2 - (at.y + at.h / 2);
    const along = vx * dx + vy * dy;
    if (card.id === id || along <= 4) continue;
    const value = along + Math.abs(vx * dy + vy * dx) * 3;
    if (value < score) {
      score = value;
      best = card.id;
    }
  }
  return best;
}

/** Whether a card passes the map's filters. What does not is dimmed, never moved. */
export function passes(card, { state = null, machine = undefined, group = null, query = "" } = {}) {
  const node = card.node;
  if (state && stateOf(node) !== state) return false;
  if (machine !== undefined && (node.machine ?? null) !== machine) return false;
  if (group && card.group !== group) return false;
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return true;
  return [displayNameOf(node), node.name, node.role, node.run, cleanTitle(node.title), node.id, node.spaceName, node.tabName, node.program?.name, folderName(node.cwd)]
    .some((value) => typeof value === "string" && value.toLowerCase().includes(q));
}

/** Names two or more agents share; their cards add the address so they can be told apart. */
export function sharedNames(cards) {
  const count = new Map();
  for (const c of cards) count.set(displayNameOf(c.node), (count.get(displayNameOf(c.node)) ?? 0) + 1);
  return new Set([...count].filter(([, n]) => n > 1).map(([name]) => name));
}

// Inside a quoted Mermaid label these would end it, start markup or open a Markdown string, and
// three backticks would end the fence the diagram is pasted in.
const escaped = (value) => text(value).replace(/[#&"<>`\\|{}]/g, (c) => `#${c.charCodeAt(0)};`);
// An empty label is a syntax error, and one would lose the whole diagram.
const labelled = (value) => (escaped(value).trim() ? escaped(value) : "unnamed");

/** The picture as a fenced Mermaid flowchart, ready to paste into a document or a pull request. */
export function mermaid(map) {
  const ids = new Map(map.cards.map((c, i) => [c.id, `a${i}`]));
  const lines = ["```mermaid", `flowchart ${map.vertical ? "TB" : "LR"}`];
  const node = (card, indent) => {
    const n = card.node;
    const name = labelled(displayNameOf(n));
    const about = [n.role, STATE_WORDS[stateOf(n)] === "No status" ? null : STATE_WORDS[stateOf(n)]].filter(Boolean).map(escaped).join(" \u00b7 ");
    lines.push(`${indent}${ids.get(card.id)}["${name}${about ? `<br/>${about}` : ""}"]${stateOf(n) === "blocked" ? ":::blocked" : ""}`);
  };
  const named = map.bands.length > 1 || map.bands.some((b) => b.machine !== null);
  let box = 0;
  map.bands.forEach((band, i) => {
    if (named) lines.push(`  subgraph m${i}["${labelled(band.machine ?? "this computer")}"]`);
    const indent = named ? "    " : "  ";
    for (const group of map.groups.filter((g) => g.machine === band.machine && !g.solo)) {
      lines.push(`${indent}subgraph g${box++}["${labelled(group.sub ? `${group.title} (${group.sub})` : group.title)}"]`);
      for (const card of map.cards.filter((c) => c.group === group.key)) node(card, `${indent}  `);
      lines.push(`${indent}end`);
    }
    for (const card of map.cards.filter((c) => c.machine === band.machine && c.solo)) node(card, indent);
    if (named) lines.push("  end");
  });
  for (const edge of map.edges) lines.push(`  ${ids.get(edge.from)} ${edge.crew ? "-.->" : "-->"} ${ids.get(edge.to)}`);
  lines.push("  classDef blocked stroke:#d9534f,stroke-width:3px", "```");
  return `${lines.join("\n")}\n`;
}

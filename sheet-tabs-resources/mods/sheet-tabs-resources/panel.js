// The side panel's rules: which views there are, how they fit the tab bar, and what a space switch
// does. No `herdr` or `gpui-kit` imports, so `bun test` covers them without a window.
import { ESTATE_BUTTON_WIDTH, ESTATE_PANELS } from "./estate.js";

/** Every view the panel can show, in the order they are offered. `width` is its labelled button, px. */
export const VIEWS = [
  { id: "files", label: "Files", icon: "mods/files/file.svg", width: 64, desc: "This space's folder" },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg", width: 86, desc: "What git sees as changed" },
  { id: "resources", mod: "resource-tree", label: "Resources", icon: "mods/resource-tree/panel.svg", width: 100, desc: "Processes, memory and CPU" },
  { id: "preview", mod: "artifact-preview", label: "Preview", icon: "mods/artifact-preview/panel.svg", width: 88, desc: "Files your agents made" },
  ...ESTATE_PANELS.map((entry) => ({ ...entry, estate: true })),
];

const ICON_BUTTON = 32;
// Room kept for the active tab before any of it goes to the panel buttons.
const TAB_FLOOR = 110;

/** "space" is the old behaviour; anything else, a layout with no such option too, keeps one panel. */
export const sideMode = (options) => (options?.side_panel === "space" ? "space" : "window");

/**
 * The views this layout offers. Files and Changes are also the person's choice in Herdr's welcome
 * and settings (`shipped`), which know nothing about the others.
 */
export function availableViews(panelBody, findNode, shipped = ["files", "changes"]) {
  if (!panelBody) return [];
  return VIEWS.filter((view) => Boolean(findNode(panelBody, view.id))
    && ((view.id !== "files" && view.id !== "changes") || shipped.includes(view.id)));
}

/**
 * How the views fit in `room` px: every label, icons only, or one button that lists them. Something
 * is always offered, so a narrow window never leaves a view unreachable.
 */
export function fitViews(room, views) {
  if (!views.length) return { tier: "none", width: 0 };
  const main = views.filter((view) => !view.estate);
  const grouped = main.length < views.length ? 1 : 0;
  const labels = main.reduce((sum, view) => sum + view.width, grouped * ESTATE_BUTTON_WIDTH);
  if (room >= TAB_FLOOR + labels) return { tier: "labels", width: labels };
  const icons = (main.length + grouped) * ICON_BUTTON;
  if (room >= TAB_FLOOR + icons) return { tier: "icons", width: icons };
  return { tier: "menu", width: ICON_BUTTON + 12 };
}

/** The view one step along from `current`; from a closed panel, the first or the last. */
export function stepView(ids, current, step) {
  if (!ids.length) return null;
  const at = ids.indexOf(current);
  if (at < 0) return ids[step > 0 ? 0 : ids.length - 1];
  return ids[(at + step + ids.length) % ids.length];
}

const MARKS = ["blocked", "working"];

/**
 * The marks other mods publish, `{ <view id>: "blocked" | "working" }`. Each view has a key of its
 * own in shared state, `panel.attention.<view id>`, so two mods never write over each other. `read`
 * gets one key. Any mod may write there, so a value that isn't a mark is ignored.
 */
export function attentionMarks(read) {
  return Object.fromEntries(VIEWS.map((view) => [view.id, read(`panel.attention.${view.id}`)]).filter(([, mark]) => MARKS.includes(mark)));
}

/** The one mark for a button that stands for several views: blocked outranks working. */
export function worstMark(marks, ids) {
  return MARKS.find((mark) => ids.some((id) => marks[id] === mark)) ?? null;
}

/** The per-space memory, `{ <space id>: <view id> | null }`. Unreadable text is an empty memory. */
export function parsePanels(text) {
  try {
    const panels = JSON.parse(text ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch (error) {
    console.log(`side panel: the saved per-space choices are unreadable, starting afresh (${error.message})`);
  }
  return {};
}

/**
 * One look at the panel per redraw. `memory` is what the last look returned, `shown` the view on
 * screen (null: closed) and `stored` this space's saved choice. Returns the next memory, plus `show`
 * to move the panel or `save` to record a choice. With one panel for the window there is nothing to
 * do: the layout itself keeps the view, the width and open or closed, across restarts too.
 */
export function syncStep(memory, { mode, space, shown, stored, enabled }) {
  // Forgetting the space means that turning the option on keeps what is in front.
  if (mode !== "space") return { memory: {} };
  if (!space) return { memory };
  let pending = memory.pending ?? null;
  if (space !== memory.space) {
    const switching = memory.space !== undefined;
    pending = null;
    const want = enabled.includes(stored) ? stored : null;
    if (switching && want !== shown) return { memory: { space, pending: { want } }, show: want };
  }
  // Until the restore lands, the old state isn't a choice.
  if (pending && pending.want !== shown) return { memory: { space, pending } };
  const next = { space, pending: null };
  // Keep choices for panels available in a different composition.
  const keep = shown === null && typeof stored === "string" && !enabled.includes(stored);
  return keep || stored === shown ? { memory: next } : { memory: next, save: shown };
}

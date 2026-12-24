// Estate dropdown panels grouped behind one tab-bar button so the right-hand strip stays compact.
// Pure helpers with no `herdr` or `gpui-kit` imports so `bun test` can cover them without a window.

export const ESTATE_BUTTON_WIDTH = 112;
export const ESTATE_ICON = "mods/workspace-chrome/layers.svg";

/** @type {readonly { id: string, mod: string, label: string, shortLabel: string, icon: string, desc: string }[]} */
export const ESTATE_PANELS = [
  {
    id: "agents-tree",
    mod: "agent-tree",
    label: "Agent tree",
    shortLabel: "Agents",
    icon: "mods/agent-tree/panel.svg",
    desc: "Live hierarchy & jump to lead",
  },
  {
    id: "usage",
    mod: "usage-view",
    label: "Usage",
    shortLabel: "Usage",
    icon: "mods/usage-view/panel.svg",
    desc: "Quota, pace & use next",
  },
  {
    id: "recovery",
    mod: "session-recovery",
    label: "Session recovery",
    shortLabel: "Recovery",
    icon: "mods/session-recovery/panel.svg",
    desc: "Compare a saved agent list",
  },
];

/**
 * Returns the subset of ESTATE_PANELS present in the layout's `panel-body` stack.
 * @param {unknown} panelBody
 * @param {(node: unknown, id: string) => unknown} findNode
 */
export function availableEstatePanels(panelBody, findNode) {
  if (!panelBody || typeof findNode !== "function") return [];
  return ESTATE_PANELS.filter((entry) => Boolean(findNode(panelBody, entry.id)));
}

/**
 * Resolves the Estate dropdown trigger button's active state, label, and icon.
 * @param {readonly typeof ESTATE_PANELS[number][]} available
 * @param {string | null | undefined} shownPanelId
 */
export function estateButtonMeta(available, shownPanelId) {
  const active = available.find((entry) => entry.id === shownPanelId) ?? null;
  return {
    active,
    on: active !== null,
    label: active ? active.shortLabel : "Tools",
    icon: active ? active.icon : ESTATE_ICON,
    tooltip: active ? `Tools: ${active.label}` : `Tools (${available.map((entry) => entry.shortLabel).join(", ")})`,
  };
}

/**
 * Filters ESTATE_PANELS to the ids passed into the popup overlay props, preserving canonical order.
 * @param {readonly string[] | null | undefined} ids
 */
export function resolveEstateMenuItems(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const allow = new Set(ids);
  return ESTATE_PANELS.filter((entry) => allow.has(entry.id));
}

/**
 * Computes popup height (logical px) for the Estate dropdown overlay.
 * @param {number} itemCount
 * @param {boolean} hasActive
 */
export function estatePopupHeight(itemCount, hasActive) {
  const rows = Math.max(0, itemCount) * 44;
  const footer = hasActive ? 38 : 0;
  return rows + footer + 14;
}

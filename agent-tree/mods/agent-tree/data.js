// What both views read from Herdr: a plain copy of its live lists, built into one forest.
import { agents, closeOverlay, machines, run, spaces, terminals, props } from "herdr";
import { buildForest, jumpOf } from "./tree.js";

/** Copies only plain fields from live Herdr snapshots so `tree.js` stays pure. */
function snapshotTerminals() {
  return terminals().map((term) => ({
    address: term.address,
    name: term.name ?? null,
    parent: term.parent ?? null,
    labels: term.labels ? { ...term.labels } : {},
    state: term.state,
    status: term.status ?? null,
    program: term.program ? { ...term.program } : null,
    title: term.title ?? "",
    created_ms: term.created_ms ?? null,
    status_ms: term.status_ms ?? null,
    cwd: term.cwd ?? null,
    foreground: term.foreground ? { cwd: term.foreground.cwd ?? null } : null,
  }));
}

function snapshotAgents() {
  return agents().map((a) => ({
    address: a.address,
    pane: a.pane ?? null,
    space: a.space ?? null,
    space_name: a.space_name ?? null,
    tab: a.tab ?? null,
    tab_name: a.tab_name ?? null,
    status: a.status ?? null,
    since: a.since ?? null,
    program: a.program ? { ...a.program } : null,
    title: a.title ?? "",
    pane_name: a.pane_name ?? null,
    pinned: Boolean(a.pinned),
    focused: Boolean(a.focused),
  }));
}

/**
 * The forest, the other machines' names in Herdr's order, and each machine's state. A machine
 * whose layout is "unavailable" is one Herdr cannot reach just now.
 */
export function collect() {
  const names = [];
  const states = [];
  for (const m of machines()) {
    if (m?.name) {
      if (!names.includes(m.name)) names.push(m.name);
      states.push({ name: m.name, layout: m.layout });
    }
  }
  for (const s of spaces()) if (s?.machine && !names.includes(s.machine)) names.push(s.machine);
  const forest = buildForest(snapshotTerminals(), snapshotAgents(), { machines: names });
  const down = states.filter((m) => m.layout === "unavailable").map((m) => m.name);
  return { forest, names, states, down };
}

/**
 * Goes to an agent's terminal, and returns false for a row that has none (a crew whose lead has
 * ended). A window closes first: it would cover the terminal and take the keyboard back.
 */
export function goTo(node, { keepOpen = false } = {}) {
  const jump = jumpOf(node);
  if (!jump) return false;
  const overlay = props()?.overlay;
  if (overlay && !keepOpen) closeOverlay(overlay);
  run(jump.command, jump.args);
  return true;
}

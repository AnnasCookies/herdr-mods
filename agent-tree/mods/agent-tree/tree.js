// SPDX-License-Identifier: MIT AND Apache-2.0
// Agent tree, from github.com/AnnasCookies/herdr-mods, under the MIT licence. The pieces marked
// below as Herdr's are under the Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0
//
// Pure hierarchy logic for the agent-tree Herdr mod. No imports from "herdr" or "gpui-*",
// so Bun can test every edge case directly without a running desktop window.

export const STATUS_RANK = { blocked: 4, done: 3, working: 2, idle: 1 };

/** Sentinel machine filter value for this computer; cannot collide with any remote machine name. */
export const LOCAL_MACHINE = "\u0000local";

/** Normalises raw core/agent status words ("error" maps to "blocked", unknown to null). */
export function normStatus(s) {
  if (s === "error") return "blocked";
  return typeof s === "string" && Object.prototype.hasOwnProperty.call(STATUS_RANK, s) ? s : null;
}

/** Machine prefix of a core address ("dev/t23" -> "dev"; "t8" -> null). */
export function machineOf(address) {
  if (typeof address !== "string") return null;
  const slash = address.indexOf("/");
  return slash > 0 ? address.slice(0, slash) : null;
}

/** Qualifies a bare terminal reference ("t23") with the machine of `address` ("dev/t25" -> "dev/t23"). */
export function qualify(ref, address) {
  if (!ref || typeof ref !== "string") return null;
  if (ref.includes("/")) return ref;
  const machine = machineOf(address);
  return machine ? `${machine}/${ref}` : ref;
}

// The expression is Herdr's own, from its shipped agents list (herdrdev/herdr-app,
// mods/sheet-side/agents.js, `clean`), under the Apache License 2.0. Changed here: it has a name,
// and `cleanTitle` below is exported, so that a title reads the same in both lists.
const CLEAN_TITLE_RE =
  /^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u;

/** Strips status prefixes and leading decorative glyphs from a terminal title. */
export function cleanTitle(s) {
  return (s ?? "").replace(CLEAN_TITLE_RE, "").trim();
}

function rawStatusOf(term, agent) {
  if (agent?.status != null) return agent.status;
  if (typeof term?.status === "string") return term.status;
  if (term?.status && typeof term.status === "object" && typeof term.status.state === "string") return term.status.state;
  return null;
}

function labelsOf(term) {
  return term?.labels && typeof term.labels === "object" ? term.labels : {};
}

function machineOrderMap(machines) {
  const order = new Map([[null, 0]]);
  if (!Array.isArray(machines)) return order;
  let rank = 1;
  for (const item of machines) {
    const name = typeof item === "string" ? item : item && typeof item === "object" ? item.name ?? null : null;
    if (name && !order.has(name)) {
      order.set(name, rank);
      rank += 1;
    }
  }
  return order;
}

/** Most urgent status in the subtree rooted at `node`, or null. */
export function rollup(node, seen = new Set()) {
  if (!node || seen.has(node.id)) return null;
  seen.add(node.id);
  let best = normStatus(node.status);
  let bestRank = best ? STATUS_RANK[best] : 0;
  for (const child of node.children ?? []) {
    const candidate = rollup(child, seen);
    const rank = candidate ? STATUS_RANK[candidate] : 0;
    if (rank > bestRank) {
      best = candidate;
      bestRank = rank;
    }
  }
  return best;
}

function maxSince(node, seen = new Set()) {
  if (!node || seen.has(node.id)) return null;
  seen.add(node.id);
  let best = typeof node.since === "number" ? node.since : null;
  for (const child of node.children ?? []) {
    const candidate = maxSince(child, seen);
    if (candidate !== null && (best === null || candidate > best)) best = candidate;
  }
  return best;
}

/**
 * Builds the live agent hierarchy forest from `terminals()` and `agents()`.
 * Uses recorded `parent` as the primary edge, falls back to `crew.lead` / live `crew.role=lead` /
 * synthetic `crew:<machine>/<run>` groups, preserves live non-agent parent terminals,
 * marks broken non-crew parent links as `orphan`, and guards against cycles.
 * Never invents edges from tab co-location.
 */
export function buildForest(terms = [], agents = [], opts = {}) {
  const showWatchers = Boolean(opts?.showWatchers);
  const agentByAddr = new Map();
  for (const a of agents ?? []) {
    if (a && typeof a.address === "string") agentByAddr.set(a.address, a);
  }

  const allByAddr = new Map();
  const liveByAddr = new Map();
  for (const t of terms ?? []) {
    if (!t || typeof t.address !== "string") continue;
    allByAddr.set(t.address, t);
    if (t.state === "live") liveByAddr.set(t.address, t);
  }
  // If a caller provides an agent record with no matching terminal row at all, treat it as live.
  for (const [addr, a] of agentByAddr) {
    if (!allByAddr.has(addr)) {
      liveByAddr.set(addr, { address: addr, state: "live", labels: {}, status: a.status, program: a.program, title: a.title });
    }
  }

  const isHiddenWatcher = (term) => !showWatchers && labelsOf(term)["crew.role"] === "watcher";

  // Pick live agents (and watchers when opted in), then pull in live non-agent ancestors.
  const includedKind = new Map();
  for (const [addr, term] of liveByAddr) {
    if (isHiddenWatcher(term)) continue;
    const ag = agentByAddr.get(addr);
    const status = normStatus(rawStatusOf(term, ag));
    const isAgent = Boolean(ag || term.program?.agent || status !== null);
    const isWatcher = labelsOf(term)["crew.role"] === "watcher";
    if (isAgent) includedKind.set(addr, "agent");
    else if (showWatchers && isWatcher) includedKind.set(addr, "terminal");
  }

  // Pull in live non-agent terminals that anchor an included node via `parent`, `crew.lead`,
  // or same-machine `(crew.run, crew.role=lead)`.
  let changed = true;
  while (changed) {
    changed = false;
    const neededRuns = new Set();
    for (const addr of [...includedKind.keys()]) {
      const term = liveByAddr.get(addr);
      if (!term) continue;
      const labels = labelsOf(term);
      if (labels["crew.run"]) neededRuns.add(`${machineOf(addr) ?? ""}\0${labels["crew.run"]}`);
      for (const ref of [term.parent, labels["crew.lead"]]) {
        const target = qualify(ref, addr);
        if (!target || includedKind.has(target)) continue;
        const candidate = liveByAddr.get(target);
        if (candidate && !isHiddenWatcher(candidate)) {
          includedKind.set(target, "terminal");
          changed = true;
        }
      }
    }
    if (neededRuns.size > 0) {
      for (const [addr, term] of liveByAddr) {
        if (includedKind.has(addr) || isHiddenWatcher(term)) continue;
        const labels = labelsOf(term);
        if (labels["crew.role"] === "lead" && labels["crew.run"] && neededRuns.has(`${machineOf(addr) ?? ""}\0${labels["crew.run"]}`)) {
          includedKind.set(addr, "terminal");
          changed = true;
        }
      }
    }
  }

  // Construct node objects.
  const byId = new Map();
  const leadRefById = new Map();
  for (const [addr, kind] of includedKind) {
    const term = liveByAddr.get(addr);
    const ag = agentByAddr.get(addr);
    const labels = labelsOf(term);
    const machine = machineOf(addr);
    const status = normStatus(rawStatusOf(term, ag));
    const parentRecorded = qualify(term.parent, addr);
    const leadRecorded = qualify(labels["crew.lead"], addr);
    if (leadRecorded) leadRefById.set(addr, leadRecorded);

    byId.set(addr, {
      id: addr,
      kind,
      edge: null,
      name: term.name ?? ag?.pane_name ?? null,
      role: labels["crew.role"] ?? null,
      run: labels["crew.run"] ?? null,
      machine,
      program: ag?.program ?? term.program ?? null,
      status,
      title: ag?.title ?? term.title ?? "",
      pane: ag?.pane ?? null,
      space: ag?.space ?? qualify(labels["herdr.space"], addr),
      spaceName: ag?.space_name ?? null,
      tab: ag?.tab ?? qualify(labels["herdr.tab"], addr),
      tabName: ag?.tab_name ?? null,
      pinned: Boolean(ag?.pinned || labels["herdr.pinned"]),
      focused: Boolean(ag?.focused),
      since: ag?.since ?? term.since ?? term.created_ms ?? null,
      // `since` falls back to the start; these two keep "started" and "in this state" apart.
      created: typeof term.created_ms === "number" ? term.created_ms : null,
      statusSince: typeof ag?.since === "number" ? ag.since : typeof term.status_ms === "number" ? term.status_ms : null,
      cwd: term.foreground?.cwd ?? term.cwd ?? null,
      labels: { ...labels },
      parentRecorded,
      parentId: null,
      children: [],
    });
  }

  // Index live leads per (machine, crew.run) for the same-run lead fallback.
  const liveLeadByCrew = new Map();
  for (const node of byId.values()) {
    if (node.run && node.role === "lead") {
      const key = `${node.machine ?? ""}\0${node.run}`;
      if (!liveLeadByCrew.has(key)) liveLeadByCrew.set(key, node);
    }
  }

  // Cycle guard helper.
  const parentOf = new Map();
  const createsCycle = (childId, target) => {
    let cursor = target;
    const seen = new Set([childId]);
    while (cursor) {
      if (seen.has(cursor.id)) return true;
      seen.add(cursor.id);
      cursor = parentOf.get(cursor.id) ?? null;
    }
    return false;
  };

  /** Links `child` under `target` and says whether it did: a link that would close a loop is refused. */
  const attach = (child, target, edge) => {
    if (createsCycle(child.id, target)) {
      if (edge === "parent" || child.parentRecorded) child.edge = "orphan";
      return false;
    }
    target.children.push(child);
    child.edge = edge;
    child.parentId = target.id;
    parentOf.set(child.id, target);
    return true;
  };

  const syntheticCrews = new Map();
  const ensureCrewNode = (machine, run) => {
    // Empty machine segment for local (`crew:/<run>`) never collides with any remote name (`crew:<machine>/<run>`).
    const id = machine === null ? `crew:/${run}` : `crew:${machine}/${run}`;
    let group = syntheticCrews.get(id);
    if (!group) {
      group = {
        id,
        kind: "crew",
        edge: null,
        name: run,
        role: null,
        run,
        machine,
        program: null,
        status: null,
        title: "",
        pane: null,
        space: null,
        spaceName: null,
        tab: null,
        tabName: null,
        pinned: false,
        focused: false,
        since: null,
        created: null,
        statusSince: null,
        cwd: null,
        labels: {},
        parentRecorded: null,
        parentId: null,
        children: [],
      };
      syntheticCrews.set(id, group);
      byId.set(id, group);
    }
    return group;
  };

  // Two-pass edge attachment so input order can never let a weaker crew hint displace a recorded parent.
  const nodes = [...byId.values()].filter((node) => node.kind !== "crew");
  const resolvedParent = new Set();

  // Pass 1: attach every live recorded `parent` edge (with parent-cycle guard).
  for (const node of nodes) {
    if (node.parentRecorded && byId.has(node.parentRecorded)) {
      attach(node, byId.get(node.parentRecorded), "parent");
      resolvedParent.add(node.id);
    }
  }

  // Pass 2: for remaining nodes without a live recorded parent, apply crew fallbacks then orphan.
  for (const node of nodes) {
    if (resolvedParent.has(node.id)) continue;

    // A `crew.lead` label links on its own. Without this a terminal labelled only with its lead
    // stayed a root, beside the lead it had pulled into the tree.
    // A label that would close a loop is refused, and the node then falls through to its run.
    const leadAddr = leadRefById.get(node.id);
    if (leadAddr && leadAddr !== node.id && byId.has(leadAddr) && attach(node, byId.get(leadAddr), "crew")) continue;

    if (node.run) {
      if (node.role !== "lead") {
        const liveLead = liveLeadByCrew.get(`${node.machine ?? ""}\0${node.run}`);
        if (liveLead && liveLead.id !== node.id) {
          // Refused when it would close a loop. The node then stays a root: its lead is live,
          // so a "(lead gone)" group would say the wrong thing.
          attach(node, liveLead, "crew");
        } else {
          attach(node, ensureCrewNode(node.machine, node.run), "crew");
        }
      }
      continue;
    }

    if (node.parentRecorded) {
      node.edge = "orphan";
    }
  }

  for (const group of syntheticCrews.values()) {
    group.status = rollup(group);
    group.since = maxSince(group);
  }

  // Order roots by machine, then urgency desc, since desc, address asc.
  const mOrder = machineOrderMap(opts?.machines);
  const rankOfMachine = (m) => (mOrder.has(m) ? mOrder.get(m) : Number.MAX_SAFE_INTEGER);
  const compareSiblings = (a, b) => {
    const urgDiff = (STATUS_RANK[rollup(b)] ?? 0) - (STATUS_RANK[rollup(a)] ?? 0);
    if (urgDiff !== 0) return urgDiff;
    const sinceDiff = (b.since ?? -1) - (a.since ?? -1);
    if (sinceDiff !== 0) return sinceDiff;
    return a.id.localeCompare(b.id);
  };
  const compareRoots = (a, b) => {
    const ra = rankOfMachine(a.machine);
    const rb = rankOfMachine(b.machine);
    if (ra !== rb) return ra - rb;
    if (a.machine !== b.machine) return String(a.machine ?? "").localeCompare(String(b.machine ?? ""));
    return compareSiblings(a, b);
  };

  const sortTree = (list, cmp) => {
    list.sort(cmp);
    for (const node of list) {
      if (node.children.length > 0) sortTree(node.children, compareSiblings);
    }
  };

  const roots = [...byId.values()].filter((node) => !parentOf.has(node.id));
  sortTree(roots, compareRoots);
  return { roots, byId };
}

function findParentInById(targetId, byId) {
  if (!byId) return null;
  for (const candidate of byId.values()) {
    if (candidate.children?.some((child) => child.id === targetId)) return candidate;
  }
  return null;
}

/**
 * Nearest ancestor with `crew.role=lead`, else the root agent (or root live terminal);
 * returns null when `node` is itself the root or has only a synthetic crew ancestor.
 */
export function leadOf(node, byId) {
  if (!node || !byId) return null;
  const ancestors = [];
  const seen = new Set([node.id]);
  let current = node;
  while (current) {
    const parent =
      current.parentId != null
        ? byId.get(current.parentId) ?? null
        : findParentInById(current.id, byId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    ancestors.push(parent);
    current = parent;
  }
  if (ancestors.length === 0) return null;

  for (const anc of ancestors) {
    if (anc.kind !== "crew" && anc.role === "lead") return anc;
  }
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    if (ancestors[i].kind === "agent") return ancestors[i];
  }
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    if (ancestors[i].kind === "terminal") return ancestors[i];
  }
  return null;
}

function treeHasCrew(node) {
  if (node.edge !== null || Boolean(node.run) || node.kind === "crew") return true;
  return (node.children ?? []).some(treeHasCrew);
}

function matchesQuery(node, q) {
  // The name a row shows comes first: an unnamed "Claude Code" row is found by that name.
  const fields = [displayNameOf(node), node.name, node.role, node.run, cleanTitle(node.title), node.id, node.tabName];
  return fields.some((value) => typeof value === "string" && value.toLowerCase().includes(q));
}

function matchesMachine(node, machine) {
  if (!machine) return true;
  if (machine === LOCAL_MACHINE) return node.machine === null;
  return node.machine === machine;
}

/**
 * Filters a forest by mode ("all" | "active" | "crews"), machine (null | LOCAL_MACHINE | machineName),
 * search query, and optional watcher visibility, preserving ancestors of every match even across
 * mixed-machine parent edges.
 */
export function filterForest(forest, { mode = "all", machine = null, query = "", showWatchers } = {}) {
  const rootsIn = Array.isArray(forest) ? forest : forest?.roots ?? [];
  const q = String(query ?? "").trim().toLowerCase();
  const activeOnly = mode === "active";
  const crewsOnly = mode === "crews";

  const byId = new Map();

  const filterNode = (node, parentId) => {
    if (showWatchers === false && node.role === "watcher") return null;

    const keptChildren = [];
    for (const child of node.children ?? []) {
      const kept = filterNode(child, node.id);
      if (kept) keptChildren.push(kept);
    }

    const selfMachineOk = matchesMachine(node, machine);
    const selfModeOk = !activeOnly || node.status === "working" || node.status === "blocked";
    const selfQueryOk = !q || matchesQuery(node, q);
    if ((selfMachineOk && selfModeOk && selfQueryOk) || keptChildren.length > 0) {
      const clone = { ...node, parentId, children: keptChildren };
      byId.set(clone.id, clone);
      return clone;
    }
    return null;
  };

  const roots = [];
  for (const root of rootsIn) {
    if (crewsOnly && !treeHasCrew(root)) continue;
    const kept = filterNode(root, null);
    if (kept) roots.push(kept);
  }
  return { roots, byId };
}

/**
 * Flattens visible tree rows with depth and box-drawing guides, respecting `collapsed`.
 * `kinds` says how each guide is drawn, "crew" (dotted) or "parent" (solid). A row's own branch
 * takes the row's link. A column that only passes a row runs on to a later sibling of one of
 * its ancestors, so it takes that sibling's link: a dotted run stays dotted past the rows
 * beneath one of its members.
 */
export function visibleRows(forest, collapsed = new Set()) {
  const roots = Array.isArray(forest) ? forest : forest?.roots ?? [];
  const rows = [];
  const kindOf = (node) => (node.edge === "crew" ? "crew" : "parent");
  const walk = (nodes, depth, prefix, kinds) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const last = i === nodes.length - 1;
      rows.push({
        node,
        depth,
        guides: depth === 0 ? [] : [...prefix, last ? "└" : "├"],
        kinds: depth === 0 ? [] : [...kinds, kindOf(node)],
      });
      if (node.children?.length > 0 && !collapsed?.has(node.id)) {
        walk(
          node.children,
          depth + 1,
          depth === 0 ? [] : [...prefix, last ? "" : "│"],
          depth === 0 ? [] : [...kinds, last ? null : kindOf(nodes[i + 1])],
        );
      }
    }
  };
  walk(roots, 0, [], []);
  return rows;
}

/**
 * Index of the one row the panel lights and the keys act on, or -1 for none: the selected row
 * while it is shown, else the row of the terminal Herdr has focused. Herdr's own word on which
 * terminal that is comes first; the flag on an agent's record is used only when Herdr names
 * none, so that a second flagged agent can never take the place of the focused one.
 */
export function cursorIndex(rows, selectedId, focusedId = null) {
  if (!Array.isArray(rows)) return -1;
  const at = (id) => (id == null ? -1 : rows.findIndex((r) => r.node.id === id));
  const selected = at(selectedId);
  if (selected >= 0) return selected;
  if (focusedId != null) return at(focusedId);
  return rows.findIndex((r) => r.node.focused);
}

/**
 * The selection to keep for this draw, or null. It is dropped once Herdr's focus has moved to
 * another terminal, so that the lit row follows the focused terminal again, and once its row
 * is no longer shown, so that it cannot come back when the row does.
 */
export function keepSelection(rows, selectedId, previousFocus, focus) {
  if (selectedId == null || previousFocus !== focus) return null;
  return Array.isArray(rows) && rows.some((r) => r.node.id === selectedId) ? selectedId : null;
}

/**
 * The row `down` (delta 1) or `up` (delta -1) moves the selection to, or null with no rows.
 * It moves from the lit row (see `cursorIndex`). With no row lit, either key starts at the top.
 */
export function stepSelection(rows, selectedId, delta, focusedId = null) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const idx = cursorIndex(rows, selectedId, focusedId);
  if (idx < 0) return rows[0].node.id;
  return rows[Math.min(rows.length - 1, Math.max(0, idx + delta))].node.id;
}

/**
 * What a row is called. A terminal with no name of its own takes its program's name before its
 * role: the role already shows as a badge beside it, and "lead" twice says nothing.
 */
export function displayNameOf(node) {
  if (!node) return "";
  if (node.kind === "crew") return `crew ${node.name}`;
  return node.name || node.program?.name || node.role || node.id;
}

/**
 * Whether a role badge would only repeat the name: "reviewer" the reviewer, "helper-docs" the
 * helper, "impl-limits" the implementer.
 */
export function redundantRole(name, role) {
  if (!name || !role) return false;
  const r = String(role).toLowerCase();
  return String(name).toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.length >= 4 && (r.startsWith(word) || word.startsWith(r)));
}

/** Every expandable (non-leaf) node id in the forest, for expand/collapse all. */
export function allIds(forest, out = new Set()) {
  const nodes = Array.isArray(forest) ? forest : forest?.roots ?? [];
  for (const node of nodes) {
    if (node.children?.length > 0) {
      out.add(node.id);
      allIds(node.children, out);
    }
  }
  return out;
}

/**
 * Command to run when activating a node, or null for synthetic crew groups (expand/collapse only).
 * A terminal with a pane is focused there. One without a pane, which is what a helper started
 * with `hc run` is, is shown in a peek: seen on Herdr 0.1.21, `agent.focus` on such a terminal
 * answers ok and changes nothing on screen.
 */
export function jumpOf(node) {
  if (!node || node.kind === "crew") return null;
  if (node.pane) return { command: "pane.focus", args: { pane: node.pane } };
  return { command: "terminal.peek", args: { terminal: node.id } };
}

/**
 * Short human-readable duration ("<1m", "5m", "2h", "3d") since an epoch timestamp.
 * The format is Herdr's own, adapted from `age` in the same shipped file (Apache License 2.0).
 * Changed here: it takes the start time and the clock, not a duration.
 */
export function fmtAge(sinceMs, nowMs = Date.now()) {
  if (typeof sinceMs !== "number" || !Number.isFinite(sinceMs)) return "";
  const minutes = Math.max(0, Math.floor((nowMs - sinceMs) / 60000));
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** Whether a layout tree contains a block for `name`. */
export function hasBlock(node, name) {
  if (!node) return false;
  if (node.type === "block" && node.content?.mod === name) return true;
  return (node.children ?? []).some((c) => hasBlock(c, name));
}

/** Whether the layout block for `name` is currently visible on screen. */
export function blockShown(node, name, path = []) {
  if (!node) return false;
  if (node.type === "block" && node.content?.mod === name) {
    return [...path, node].every((n, i, all) => !n.hidden && (n.type !== "stack" || !all[i + 1] || n.active === all[i + 1].id));
  }
  return (node.children ?? []).some((c) => blockShown(c, name, [...path, node]));
}

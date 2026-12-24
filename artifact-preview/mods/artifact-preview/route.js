// Pure target-agent routing for artifact-preview feedback delivery.
// Hard rule: only addresses present in `agents()` may receive feedback; plain shells and blocked agents are refused.

/**
 * Qualifies a terminal id with its machine name (`machine/tN`), handling both
 * bare (`"t7"`) and already-qualified (`"dev/t7"`) inputs without double-prefixing.
 */
export function qualify(terminal, machine) {
  if (!terminal) return null;
  const t = String(terminal);
  if (t.includes("/")) return t;
  return machine ? `${machine}/${t}` : t;
}

/** Extracts the machine prefix from an agent address (`"dev/t10"` -> `"dev"`, `"t10"` -> `null`). */
export function agentMachineOf(address) {
  if (!address) return null;
  const s = String(address);
  const slash = s.indexOf("/");
  return slash > 0 ? s.slice(0, slash) : null;
}

/** Sanitises an agent address into a filesystem-safe directory id matching `[A-Za-z0-9_-]`. */
export function safeId(address) {
  const cleaned = String(address ?? "")
    .replace(/\//g, "-")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .replace(/^-+/, "")
    .slice(0, 64);
  return cleaned || "agent";
}

function findAgent(address, agentsList) {
  if (!address || !Array.isArray(agentsList)) return null;
  return agentsList.find((a) => a && a.address === address) ?? null;
}

/**
 * Resolves which live agent should receive feedback for a review session.
 * Priority:
 *  1. `session.target` (explicit choice). If it left, require another choice.
 *  2. `session.from.terminal` (qualified with `from.machine`) if in `agents()` — "opened it"
 *  3. Highest-`seq` agent in `session.from.tab` — "same tab"
 *  4. `focused.agent` (or `focused.terminal` when it is itself an agent) if in `agents()` — "focused"
 *  5. Otherwise `{ address: null, agent: null, reason: "none" }`
 */
export function resolveTarget(session, agentsList, focusedInfo) {
  const live = Array.isArray(agentsList) ? agentsList : [];

  if (session?.target) {
    const sticky = findAgent(session.target, live);
    if (sticky) return { address: sticky.address, agent: sticky, reason: "selected" };
    return { address: null, agent: null, reason: "none" };
  }

  const from = session?.from ?? null;
  if (from?.terminal) {
    const openerAddr = qualify(from.terminal, from.machine);
    const opener = findAgent(openerAddr, live);
    if (opener) return { address: opener.address, agent: opener, reason: "opened it" };
  }

  if (from?.tab) {
    const qualifiedTab = qualify(from.tab, from.machine);
    const sameTab = live
      .filter((a) => a && (from.machine ? a.tab === qualifiedTab : a.tab === from.tab))
      .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
    if (sameTab.length > 0) {
      return { address: sameTab[0].address, agent: sameTab[0], reason: "same tab" };
    }
  }

  if (focusedInfo) {
    const byAgent = findAgent(focusedInfo.agent, live);
    if (byAgent) return { address: byAgent.address, agent: byAgent, reason: "focused" };
    const byTerminal = findAgent(focusedInfo.terminal, live);
    if (byTerminal) return { address: byTerminal.address, agent: byTerminal, reason: "focused" };
  }

  return { address: null, agent: null, reason: "none" };
}

/**
 * Checks whether `address` is permitted to receive a `hc send` paste right now.
 * Refuses anything not in `agents()` (plain shells, exited terminals) and any `blocked` agent.
 */
export function canSend(address, agentsList) {
  const agent = findAgent(address, agentsList);
  if (!agent) {
    return {
      ok: false,
      reason: "not-agent",
      message: address
        ? `${address} is not a running agent; pick an agent first`
        : "Pick a running agent to send feedback",
    };
  }
  if (agent.status === "blocked") {
    return {
      ok: false,
      reason: "blocked",
      message: `${agent.address} is waiting on a prompt; answer it first`,
    };
  }
  return {
    ok: true,
    agent,
    machine: agentMachineOf(agent.address),
  };
}

/**
 * Groups live agents for the target picker menu: agents in `currentSpace` first,
 * followed by all other agents grouped by machine (local machine first, then alphabetical).
 */
export function pickList(agentsList, currentSpace = null) {
  const live = Array.isArray(agentsList) ? agentsList.filter((a) => a && a.address) : [];
  const inSpace = [];
  const otherByMachine = new Map();

  for (const a of live) {
    if (currentSpace && a.space === currentSpace) {
      inSpace.push(a);
    } else {
      const m = agentMachineOf(a.address);
      const key = m ?? "";
      if (!otherByMachine.has(key)) otherByMachine.set(key, []);
      otherByMachine.get(key).push(a);
    }
  }

  const groups = [];
  if (inSpace.length > 0) {
    groups.push({
      key: "this-space",
      label: "This space",
      machine: agentMachineOf(inSpace[0].address),
      inSpace: true,
      agents: inSpace,
    });
  }

  const machineKeys = [...otherByMachine.keys()].sort((a, b) => {
    if (a === "") return -1;
    if (b === "") return 1;
    return a.localeCompare(b);
  });

  for (const key of machineKeys) {
    const machine = key || null;
    groups.push({
      key: machine ?? "local",
      label: machine ?? "This machine",
      machine,
      inSpace: false,
      agents: otherByMachine.get(key),
    });
  }

  return groups;
}

/** Returns a human-readable cross-machine note when the file and target agent live on different machines. */
export function machineMismatch(fileMachine, agentAddress) {
  if (!agentAddress) return null;
  const f = fileMachine ?? null;
  const a = agentMachineOf(agentAddress);
  if (f === a) return null;
  return `file on ${f ?? "this machine"}, agent on ${a ?? "this machine"}`;
}

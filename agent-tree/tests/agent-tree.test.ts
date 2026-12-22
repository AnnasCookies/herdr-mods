import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// tree.js ships to herdr-app as plain JavaScript with no declarations, so the test types it loosely.
// @ts-expect-error TS7016: no declaration file for a mod's own module
import * as T from "../mods/agent-tree/tree.js";

const {
  LOCAL_MACHINE,
  STATUS_RANK,
  allIds,
  buildForest,
  cleanTitle,
  cursorIndex,
  displayNameOf,
  filterForest,
  jumpOf,
  keepSelection,
  leadOf,
  machineOf,
  normStatus,
  qualify,
  rollup,
  stepSelection,
  visibleRows,
} = T as any;

const MOD_DIR = join(import.meta.dir, "..", "mods", "agent-tree");

const agentProg = { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false };
const shellProg = { key: "fish", name: "fish", icon: "icons/shell.svg", tint: true, agent: false, shell: true };

const term = (over: Record<string, unknown> = {}) => ({
  address: "t8",
  name: null,
  parent: null,
  labels: {},
  state: "live",
  status: "idle",
  report: null,
  program: agentProg,
  title: "",
  template: null,
  created_ms: 1_700_000_000_000,
  ...over,
});

const ag = (over: Record<string, unknown> = {}) => ({
  address: "t8",
  pane: "p1",
  space: "sp1",
  space_name: "workspace",
  tab: "tb1",
  tab_name: "1",
  status: "idle",
  since: 1_700_000_000_000,
  program: agentProg,
  title: "",
  pane_name: null,
  pinned: false,
  focused: false,
  ...over,
});

describe("agent-tree pure forest and helpers", () => {
  test("1. live parent link: lead t8 + five children produce one root and five parent-edge children", () => {
    const terms = [
      term({ address: "t8", name: "lead-term", labels: { "crew.run": "run-1", "crew.role": "lead" }, status: "working" }),
      ...["t10", "t11", "t12", "t13", "t14"].map((address, i) =>
        term({
          address,
          name: `member-${i + 1}`,
          parent: "t8",
          labels: { "crew.run": "run-1", "crew.role": i === 0 ? "implementer" : "advisor", "crew.lead": "t8" },
          status: "working",
          created_ms: 1_700_000_000_000 + i * 1000,
        }),
      ),
    ];
    const agents = terms.map((t, i) => ag({ address: t.address, pane: `p${i + 1}`, status: t.status, since: t.created_ms }));

    const forest = buildForest(terms, agents);
    expect(forest.roots).toHaveLength(1);
    expect(forest.roots[0].id).toBe("t8");
    expect(forest.roots[0].edge).toBeNull();
    expect(forest.roots[0].children).toHaveLength(5);
    expect(forest.roots[0].children.every((c: any) => c.edge === "parent")).toBe(true);
    expect(new Set(forest.roots[0].children.map((c: any) => c.id))).toEqual(new Set(["t10", "t11", "t12", "t13", "t14"]));
  });

  test("2. live non-agent lead terminal (status null, shell) stays as kind:terminal and anchors children", () => {
    const terms = [
      term({ address: "t8", name: "shell-lead", status: null, program: shellProg, labels: { "herdr.space": "sp1" } }),
      term({ address: "t10", name: "impl-1", parent: "t8", status: "working", labels: { "crew.run": "r1", "crew.role": "implementer" } }),
      term({ address: "t11", name: "rev-1", parent: "t8", status: "idle", labels: { "crew.run": "r1", "crew.role": "reviewer" } }),
    ];
    const agents = [ag({ address: "t10", pane: "p10", status: "working" }), ag({ address: "t11", pane: "p11", status: "idle" })];

    const forest = buildForest(terms, agents);
    expect(forest.roots).toHaveLength(1);
    expect(forest.roots[0]).toMatchObject({ id: "t8", kind: "terminal", status: null, edge: null });
    expect(forest.roots[0].children.map((c: any) => [c.id, c.edge])).toEqual([
      ["t10", "parent"],
      ["t11", "parent"],
    ]);
  });

  test("3. finished lead falls back to synthetic crew node, or to a live relabelled crew.role=lead", () => {
    const finishedLead = term({ address: "t8", state: "finished", status: null, labels: { "crew.run": "r1", "crew.role": "lead" } });
    const childA = term({ address: "t10", name: "impl-1", parent: "t8", status: "working", labels: { "crew.run": "r1", "crew.role": "implementer", "crew.lead": "t8" } });
    const childB = term({ address: "t11", name: "rev-1", parent: "t8", status: "blocked", labels: { "crew.run": "r1", "crew.role": "reviewer", "crew.lead": "t8" } });

    const synthForest = buildForest([finishedLead, childA, childB], []);
    expect(synthForest.roots).toHaveLength(1);
    expect(synthForest.roots[0]).toMatchObject({ id: "crew:/r1", kind: "crew", name: "r1", status: "blocked", edge: null });
    expect(synthForest.roots[0].children.map((c: any) => [c.id, c.edge])).toEqual([
      ["t11", "crew"],
      ["t10", "crew"],
    ]);

    const relabelledLead = term({ address: "t20", name: "new-lead", status: "idle", labels: { "crew.run": "r1", "crew.role": "lead" } });
    const relabelledForest = buildForest([finishedLead, relabelledLead, childA, childB], []);
    expect(relabelledForest.roots).toHaveLength(1);
    expect(relabelledForest.roots[0]).toMatchObject({ id: "t20", kind: "agent", role: "lead" });
    expect(relabelledForest.roots[0].children.map((c: any) => [c.id, c.edge])).toEqual([
      ["t11", "crew"],
      ["t10", "crew"],
    ]);
  });

  test("4. parentless member with crew.run only groups under crew:<machine>/<run>", () => {
    const terms = [
      term({ address: "dev/t40", name: "resumed-1", parent: null, status: "done", labels: { "crew.run": "docs-pass", "crew.role": "implementer" } }),
      term({ address: "dev/t41", name: "resumed-2", parent: null, status: "idle", labels: { "crew.run": "docs-pass", "crew.role": "reviewer" } }),
    ];

    const forest = buildForest(terms, []);
    expect(forest.roots).toHaveLength(1);
    expect(forest.roots[0]).toMatchObject({ id: "crew:dev/docs-pass", kind: "crew", name: "docs-pass", machine: "dev", status: "done" });
    expect(forest.roots[0].children.map((c: any) => [c.id, c.edge])).toEqual([
      ["dev/t40", "crew"],
      ["dev/t41", "crew"],
    ]);
  });

  test("5. parent recorded but absent with no crew label becomes an orphan root", () => {
    const terms = [term({ address: "t67", name: "solo-child", parent: "t1", status: "idle", labels: {} })];
    const forest = buildForest(terms, []);
    expect(forest.roots).toHaveLength(1);
    expect(forest.roots[0]).toMatchObject({ id: "t67", edge: "orphan", parentRecorded: "t1" });
  });

  test("6. remote unprefixed parent and crew.lead qualify against the terminal's machine", () => {
    expect(machineOf("dev/t23")).toBe("dev");
    expect(machineOf("t8")).toBeNull();
    expect(qualify("t23", "dev/t25")).toBe("dev/t23");
    expect(qualify("vps/t9", "dev/t25")).toBe("vps/t9");
    expect(qualify("t23", "t25")).toBe("t23");

    const terms = [
      term({ address: "dev/t23", name: "dev-lead", status: "idle", labels: { "crew.run": "map", "crew.role": "lead" } }),
      term({ address: "dev/t25", name: "map-impl", parent: "t23", status: "working", labels: { "crew.run": "map", "crew.role": "implementer", "crew.lead": "t23" } }),
    ];
    const forest = buildForest(terms, []);
    expect(forest.roots).toHaveLength(1);
    expect(forest.roots[0].id).toBe("dev/t23");
    expect(forest.roots[0].children[0]).toMatchObject({ id: "dev/t25", parentRecorded: "dev/t23", edge: "parent" });

    // Isolate bare remote crew.lead fallback: no parent and target carries no crew.role=lead label.
    const crewLeadTerms = [
      term({ address: "dev/t23", name: "plain-anchor", status: "idle", labels: {} }),
      term({ address: "dev/t26", name: "map-rev", parent: null, status: "working", labels: { "crew.run": "map", "crew.role": "reviewer", "crew.lead": "t23" } }),
    ];
    const crewLeadForest = buildForest(crewLeadTerms, []);
    expect(crewLeadForest.roots).toHaveLength(1);
    expect(crewLeadForest.roots[0].id).toBe("dev/t23");
    expect(crewLeadForest.roots[0].children[0]).toMatchObject({ id: "dev/t26", edge: "crew", parentRecorded: null });
  });

  test("7. same crew.run on two machines (including a remote named 'this') does not merge", () => {
    const terms = [
      term({ address: "t10", name: "local-a", status: "working", labels: { "crew.run": "shared-topic", "crew.role": "implementer" } }),
      term({ address: "dev/t10", name: "dev-a", status: "working", labels: { "crew.run": "shared-topic", "crew.role": "implementer" } }),
      term({ address: "this/t10", name: "remote-this", status: "working", labels: { "crew.run": "shared-topic", "crew.role": "implementer" } }),
    ];
    const forest = buildForest(terms, [], { machines: ["dev", "this"] });
    expect(forest.roots.map((r: any) => r.id)).toEqual(["crew:/shared-topic", "crew:dev/shared-topic", "crew:this/shared-topic"]);
    expect(forest.roots[0].children.map((c: any) => c.id)).toEqual(["t10"]);
    expect(forest.roots[1].children.map((c: any) => c.id)).toEqual(["dev/t10"]);
    expect(forest.roots[2].children.map((c: any) => c.id)).toEqual(["this/t10"]);

    // Local filter selects only local; remote named "this" selects only remote "this".
    expect(filterForest(forest, { machine: LOCAL_MACHINE }).roots.map((r: any) => r.id)).toEqual(["crew:/shared-topic"]);
    expect(filterForest(forest, { machine: "this" }).roots.map((r: any) => r.id)).toEqual(["crew:this/shared-topic"]);
  });

  test("8. cycle a->b->a terminates with orphan closing edge, and two-pass attachment never lets a crew hint displace a recorded parent", () => {
    const terms = [
      term({ address: "a", name: "node-a", parent: "b", status: "working" }),
      term({ address: "b", name: "node-b", parent: "a", status: "working" }),
    ];
    const forest = buildForest(terms, []);
    expect(forest.roots).toHaveLength(1);
    const root = forest.roots[0];
    expect(root.edge).toBe("orphan");
    expect(root.children).toHaveLength(1);
    expect(root.children[0].edge).toBe("parent");
    expect(root.children[0].children).toEqual([]);

    // Mixed-priority permutation regression: t1 records parent=t2 while t2 carries crew.lead=t1.
    // Both [t2, t1] and [t1, t2] must keep t1 nested under t2 via parent edge.
    const t1 = term({ address: "t1", name: "child-with-parent", parent: "t2", status: "working", labels: { "crew.run": "demo", "crew.role": "lead" } });
    const t2 = term({ address: "t2", name: "parent-with-hint", parent: null, status: "working", labels: { "crew.run": "demo", "crew.lead": "t1" } });
    for (const ordered of [[t2, t1], [t1, t2]]) {
      const f = buildForest(ordered, []);
      expect(f.roots.map((r: any) => r.id)).toEqual(["t2"]);
      expect(f.roots[0].children.map((c: any) => [c.id, c.edge])).toEqual([["t1", "parent"]]);
    }
  });

  test("9. watcher is hidden by default and shown when showWatchers is true", () => {
    const terms = [
      term({ address: "t8", name: "lead", status: "working", labels: { "crew.run": "r1", "crew.role": "lead" } }),
      term({ address: "t7", name: "cw-1", status: null, program: shellProg, labels: { "crew.run": "r1", "crew.role": "watcher" } }),
    ];
    const defaultForest = buildForest(terms, []);
    expect(defaultForest.byId.has("t7")).toBe(false);

    const withWatchers = buildForest(terms, [], { showWatchers: true });
    expect(withWatchers.byId.has("t7")).toBe(true);
    expect(withWatchers.byId.get("t7").role).toBe("watcher");
  });

  test("10. filterForest keeps ancestors in active mode and across mixed-machine edges", () => {
    const terms = [
      term({ address: "t8", name: "lead", status: "idle", labels: { "crew.run": "r1", "crew.role": "lead" } }),
      term({ address: "t10", name: "worker", parent: "t8", status: "working", labels: { "crew.run": "r1", "crew.role": "implementer" } }),
      term({ address: "t11", name: "idle-sib", parent: "t8", status: "idle", labels: { "crew.run": "r1", "crew.role": "reviewer" } }),
      term({ address: "t99", name: "idle-solo", status: "idle" }),
    ];
    const forest = buildForest(terms, []);
    const active = filterForest(forest, { mode: "active" });
    expect(active.roots.map((r: any) => r.id)).toEqual(["t8"]);
    expect(active.roots[0].children.map((c: any) => c.id)).toEqual(["t10"]);
    expect(active.byId.has("t11")).toBe(false);
    expect(active.byId.has("t99")).toBe(false);

    // Mixed-machine trees: local child under remote parent (dev/t1 -> t2), and remote child under another remote (vps/t3 -> dev/t4).
    const mixed = buildForest(
      [
        term({ address: "dev/t1", name: "remote-lead", status: "idle" }),
        term({ address: "t2", name: "local-kid", parent: "dev/t1", status: "working" }),
        term({ address: "vps/t3", name: "vps-lead", status: "idle" }),
        term({ address: "dev/t4", name: "dev-kid", parent: "vps/t3", status: "working" }),
      ],
      [ag({ address: "dev/t1", pane: "p-dev-1", status: "idle" }), ag({ address: "vps/t3", pane: "p-vps-3", status: "idle" })],
      { machines: ["dev", "vps"] },
    );

    const localOnly = filterForest(mixed, { machine: LOCAL_MACHINE });
    expect(localOnly.roots.map((r: any) => r.id)).toEqual(["dev/t1"]);
    expect(localOnly.byId.get("dev/t1").children.map((c: any) => c.id)).toEqual(["t2"]);
    const localKidLead = leadOf(localOnly.byId.get("t2"), localOnly.byId);
    expect(localKidLead?.id).toBe("dev/t1");
    expect(jumpOf(localKidLead)).toEqual({ command: "pane.focus", args: { pane: "p-dev-1" } });

    const devOnly = filterForest(mixed, { machine: "dev" });
    expect(devOnly.roots.map((r: any) => r.id)).toEqual(["dev/t1", "vps/t3"]);
    expect(devOnly.byId.get("dev/t1").children).toEqual([]);
    expect(devOnly.byId.get("vps/t3").children.map((c: any) => c.id)).toEqual(["dev/t4"]);
    const remoteKidLead = leadOf(devOnly.byId.get("dev/t4"), devOnly.byId);
    expect(remoteKidLead?.id).toBe("vps/t3");
    expect(jumpOf(remoteKidLead)).toEqual({ command: "pane.focus", args: { pane: "p-vps-3" } });

    // Inverse direction: remote worker under a local lead filtered to the remote machine keeps the local lead.
    const localLeadForest = {
      roots: [
        {
          id: "t3",
          kind: "agent",
          edge: null,
          name: "local-lead",
          role: "lead",
          run: "r2",
          machine: null,
          status: "idle",
          title: "",
          pane: "p-local-3",
          parentId: null,
          children: [
            {
              id: "dev/t5",
              kind: "agent",
              edge: "parent",
              name: "remote-kid",
              role: "implementer",
              run: "r2",
              machine: "dev",
              status: "working",
              title: "",
              pane: null,
              parentId: "t3",
              children: [],
            },
          ],
        },
      ],
      byId: new Map(),
    };
    const devFromLocal = filterForest(localLeadForest, { machine: "dev" });
    expect(devFromLocal.roots.map((r: any) => r.id)).toEqual(["t3"]);
    expect(devFromLocal.byId.get("t3").children.map((c: any) => c.id)).toEqual(["dev/t5"]);
    expect(jumpOf(leadOf(devFromLocal.byId.get("dev/t5"), devFromLocal.byId))).toEqual({ command: "pane.focus", args: { pane: "p-local-3" } });
  });

  test("11. visibleRows produces ├ │ └ guides for a three-level tree and respects collapsed", () => {
    const terms = [
      term({ address: "r", name: "root", status: "working", created_ms: 100 }),
      term({ address: "c1", name: "child-1", parent: "r", status: "blocked", created_ms: 200 }),
      term({ address: "g1", name: "grand-1", parent: "c1", status: "working", created_ms: 300 }),
      term({ address: "g2", name: "grand-2", parent: "c1", status: "idle", created_ms: 250 }),
      term({ address: "c2", name: "child-2", parent: "r", status: "idle", created_ms: 150 }),
      term({ address: "g3", name: "grand-3", parent: "c2", status: "idle", created_ms: 140 }),
    ];
    const forest = buildForest(terms, []);
    const open = visibleRows(forest, new Set());
    expect(open.map((r: any) => [r.node.id, r.depth, r.guides])).toEqual([
      ["r", 0, []],
      ["c1", 1, ["├"]],
      ["g1", 2, ["│", "├"]],
      ["g2", 2, ["│", "└"]],
      ["c2", 1, ["└"]],
      ["g3", 2, ["", "└"]],
    ]);

    const folded = visibleRows(forest, new Set(["c1"]));
    expect(folded.map((r: any) => r.node.id)).toEqual(["r", "c1", "c2", "g3"]);
    expect([...allIds(forest)].sort()).toEqual(["c1", "c2", "r"]);
  });

  test("12. jumpOf maps paned agent to pane.focus, unpaned agent and shell to terminal.peek, crew to null", () => {
    const terms = [
      term({ address: "t1", status: null, program: shellProg }),
      term({ address: "t2", parent: "t1", status: "working" }),
      term({ address: "t3", parent: "t1", status: "working" }),
      term({ address: "t4", status: "idle", labels: { "crew.run": "orphan-crew", "crew.role": "reviewer" } }),
    ];
    const agents = [ag({ address: "t2", pane: "pane-2", status: "working" })];
    const forest = buildForest(terms, agents);

    expect(jumpOf(forest.byId.get("t2"))).toEqual({ command: "pane.focus", args: { pane: "pane-2" } });
    // Seen on Herdr 0.1.21: `agent.focus` on a terminal with no pane changes nothing on screen.
    expect(jumpOf(forest.byId.get("t3"))).toEqual({ command: "terminal.peek", args: { terminal: "t3" } });
    expect(jumpOf(forest.byId.get("t1"))).toEqual({ command: "terminal.peek", args: { terminal: "t1" } });
    expect(jumpOf(forest.byId.get("crew:/orphan-crew"))).toBeNull();
  });

  test("13. leadOf prefers a crew.role=lead ancestor over the root and returns null for roots", () => {
    const terms = [
      term({ address: "root", name: "outer-agent", status: "idle" }),
      term({ address: "sublead", name: "crew-lead", parent: "root", status: "working", labels: { "crew.run": "r1", "crew.role": "lead" } }),
      term({ address: "worker", name: "worker", parent: "sublead", status: "blocked", labels: { "crew.run": "r1", "crew.role": "implementer" } }),
      term({ address: "plain-kid", name: "plain-kid", parent: "root", status: "idle" }),
    ];
    const forest = buildForest(terms, []);
    expect(leadOf(forest.byId.get("root"), forest.byId)).toBeNull();
    expect(leadOf(forest.byId.get("worker"), forest.byId)?.id).toBe("sublead");
    expect(leadOf(forest.byId.get("plain-kid"), forest.byId)?.id).toBe("root");
    expect(rollup(forest.byId.get("root"))).toBe("blocked");
    expect(normStatus("error")).toBe("blocked");
    expect(normStatus("unknown")).toBeNull();
    expect(STATUS_RANK.blocked).toBeGreaterThan(STATUS_RANK.working);
  });

  test("14. cleanTitle matches sheet-side status-prefix stripping on [ ! ] , ✋ and ⏳", () => {
    expect(cleanTitle("[ ! ] Approve command")).toBe("Approve command");
    expect(cleanTitle("[ . ] Running checks")).toBe("Running checks");
    expect(cleanTitle("✋ Waiting for permission")).toBe("Waiting for permission");
    expect(cleanTitle("⏳ Building workspace")).toBe("Building workspace");
    expect(cleanTitle("• Refactor tree")).toBe("Refactor tree");
    expect(cleanTitle("")).toBe("");
    expect(cleanTitle(null)).toBe("");
  });
});

describe("agent-tree label links", () => {
  test("15. a crew.lead label links on its own, with no crew.run, and leaves no stray root", () => {
    const terms = [
      term({ address: "t1", name: "anchor", status: null, program: shellProg }),
      term({ address: "t2", name: "labelled", status: "working", labels: { "crew.lead": "t1" } }),
    ];
    const forest = buildForest(terms, []);
    expect(forest.roots.map((r: any) => [r.id, r.kind])).toEqual([["t1", "terminal"]]);
    expect(forest.roots[0].children.map((c: any) => [c.id, c.edge])).toEqual([["t2", "crew"]]);
  });

  test("16. a recorded parent still wins over a crew.lead label that has no crew.run", () => {
    const terms = [
      term({ address: "t1", name: "recorded", status: "idle" }),
      term({ address: "t3", name: "hinted", status: "idle" }),
      term({ address: "t2", name: "child", parent: "t1", status: "working", labels: { "crew.lead": "t3" } }),
    ];
    const forest = buildForest(terms, []);
    expect(forest.byId.get("t2")).toMatchObject({ parentId: "t1", edge: "parent" });
  });
});

describe("agent-tree rows", () => {
  const rows = ["t1", "t2", "t3"].map((id) => ({ node: { id } }));

  test("17. with no row selected, down and up both start at the first row", () => {
    expect(stepSelection(rows, null, 1)).toBe("t1");
    expect(stepSelection(rows, null, -1)).toBe("t1");
    // A selected row that is no longer shown (its agent ended, or a filter hid it) counts as none.
    expect(stepSelection(rows, "t9", 1)).toBe("t1");
    expect(stepSelection([], "t1", 1)).toBeNull();
  });

  test("18. down and up move one row from the selected one and stop at the ends", () => {
    expect(stepSelection(rows, "t1", 1)).toBe("t2");
    expect(stepSelection(rows, "t2", -1)).toBe("t1");
    expect(stepSelection(rows, "t3", 1)).toBe("t3");
    expect(stepSelection(rows, "t1", -1)).toBe("t1");
  });

  test("19. a terminal with no name is called by its program before its role", () => {
    expect(displayNameOf({ id: "t6", name: null, role: "lead", program: agentProg })).toBe("Claude Code");
    expect(displayNameOf({ id: "t6", name: "coordinator", role: "lead", program: agentProg })).toBe("coordinator");
    expect(displayNameOf({ id: "t6", name: null, role: "lead", program: null })).toBe("lead");
    expect(displayNameOf({ id: "t6", name: null, role: null, program: null })).toBe("t6");
    expect(displayNameOf({ id: "crew:/migration", kind: "crew", name: "migration" })).toBe("crew migration");
  });
});

describe("agent-tree, what the second read found", () => {
  const rows = ["t1", "t2", "t3"].map((id) => ({ node: { id } }));

  test("20. one row is lit: the selected one while shown, else the focused terminal's, else none", () => {
    expect(cursorIndex(rows, "t3", "t2")).toBe(2);
    expect(cursorIndex(rows, null, "t2")).toBe(1);
    // A selected row that is no longer shown gives way to the focused terminal's row.
    expect(cursorIndex(rows, "t9", "t2")).toBe(1);
    expect(cursorIndex(rows, null, null)).toBe(-1);
    expect(cursorIndex(rows, null, "t9")).toBe(-1);
    expect(cursorIndex([{ node: { id: "t1" } }, { node: { id: "t2", focused: true } }], null, null)).toBe(1);
    // Herdr's own word on the focused terminal beats a flag on another agent's record.
    const flagged = [{ node: { id: "t1", focused: true } }, { node: { id: "t2" } }];
    expect(cursorIndex(flagged, null, "t2")).toBe(1);
    expect(cursorIndex(flagged, null, "t9")).toBe(-1);
  });

  test("21. down and up move from the lit row when it is the focused terminal's", () => {
    expect(stepSelection(rows, null, 1, "t2")).toBe("t3");
    expect(stepSelection(rows, null, -1, "t2")).toBe("t1");
    expect(stepSelection(rows, "t1", 1, "t3")).toBe("t2");
  });

  test("22. a selection lasts until Herdr's focus moves or its row is no longer shown", () => {
    expect(keepSelection(rows, "t3", "t1", "t1")).toBe("t3");
    expect(keepSelection(rows, "t3", "t1", "t2")).toBeNull();
    // A row that is folded away, filtered out or ended takes its selection with it for good.
    expect(keepSelection(rows, "t9", "t1", "t1")).toBeNull();
    expect(keepSelection(rows, null, "t1", "t1")).toBeNull();
  });

  test("23. a guide that passes a row is drawn in the style of the link it runs on to", () => {
    const lead = term({ address: "t1", labels: { "crew.run": "r", "crew.role": "lead" } });
    const member = term({ address: "t2", name: "a", labels: { "crew.run": "r", "crew.lead": "t1" } });
    const helper = term({ address: "t3", name: "x", parent: "t2" });
    const kindsOf = (terms: unknown[], id: string) => {
      const row = visibleRows(buildForest(terms, [])).find((r: any) => r.node.id === id);
      return { guides: row.guides, kinds: row.kinds };
    };

    // Two label-linked members: the column beside the first one's helper stays dotted.
    const second = term({ address: "t4", name: "b", labels: { "crew.run": "r", "crew.lead": "t1" } });
    expect(kindsOf([lead, member, helper, second], "t2")).toEqual({ guides: ["├"], kinds: ["crew"] });
    expect(kindsOf([lead, member, helper, second], "t3")).toEqual({ guides: ["│", "└"], kinds: ["crew", "parent"] });
    expect(kindsOf([lead, member, helper, second], "t4")).toEqual({ guides: ["└"], kinds: ["crew"] });

    // The next sibling was started by the lead: the column that runs on to it is solid.
    const started = term({ address: "t4", name: "b", parent: "t1" });
    expect(kindsOf([lead, member, helper, started], "t3")).toEqual({ guides: ["│", "└"], kinds: ["parent", "parent"] });

    // The last member's helper has no column to pass.
    expect(kindsOf([lead, member, helper], "t3")).toEqual({ guides: ["", "└"], kinds: [null, "parent"] });
  });

  test("24. search finds a row by the name it shows", () => {
    const unnamed = term({ address: "t1", name: null, program: agentProg, status: "working" });
    const forest = buildForest([unnamed], []);
    expect(filterForest(forest, { query: "claude" }).roots.map((r: any) => r.id)).toEqual(["t1"]);
    expect(filterForest(forest, { query: "codex" }).roots).toEqual([]);
  });

  test("25. a crew.lead label that would close a loop gives way to the run's lead", () => {
    const a = term({ address: "t1", name: "a", labels: { "crew.run": "r", "crew.lead": "t2" } });
    const b = term({ address: "t2", name: "b", parent: "t1" });
    const lead = term({ address: "t3", name: "c", labels: { "crew.run": "r", "crew.role": "lead" } });
    for (const ordered of [[a, b, lead], [lead, b, a]]) {
      const f = buildForest(ordered, []);
      expect(f.roots.map((r: any) => r.id)).toEqual(["t3"]);
      expect(f.byId.get("t1").parentId).toBe("t3");
      expect(f.byId.get("t1").edge).toBe("crew");
      expect(f.byId.get("t2").parentId).toBe("t1");
    }
  });
});

describe("agent-tree mod packaging contract", () => {
  test("the view imports nothing that runs a program, reaches a network or touches a file", () => {
    const mainSrc = readFileSync(join(MOD_DIR, "main.js"), "utf8");
    const fromHerdr = /import\s*\{([^}]*)\}\s*from\s*"herdr";/u.exec(mainSrc)?.[1] ?? "";
    const names = fromHerdr.split(",").map((name) => name.trim()).filter(Boolean).sort();
    expect(names).toEqual(["agents", "checking", "closeOverlay", "focused", "layout", "machines", "openOverlay", "panes", "props", "run", "spaces", "terminals", "theme", "window"]);
    const modules = [...mainSrc.matchAll(/from\s+"([^"]+)"/gu)].map((found) => found[1]).sort();
    expect(modules).toEqual(["./tree.js", "gpui-base", "gpui-kit", "herdr"]);
    for (const src of [mainSrc, readFileSync(join(MOD_DIR, "tree.js"), "utf8")]) {
      expect(src).not.toMatch(/\b(?:fetch|exec|hc|WebSocket|XMLHttpRequest|require|import)\s*\(/u);
    }
  });

  test("mod.json uses place:none, tree.js is pure, and main.js guards checking() with zero hc calls", () => {
    const mod = JSON.parse(readFileSync(join(MOD_DIR, "mod.json"), "utf8"));
    expect(mod.place).toBe("none");
    expect(mod.overlay).toMatchObject({ kind: "window", key: "agent-tree" });
    // With place:none, the palette entry is the one way to open it that needs no layout or key.
    expect(mod.palette).toEqual([expect.objectContaining({ title: "Agent tree", command: "mod.open", args: { name: "agent-tree" } })]);

    const treeSrc = readFileSync(join(MOD_DIR, "tree.js"), "utf8");
    expect(treeSrc).not.toMatch(/^\s*import\b.*\bfrom\s+["'](herdr|gpui)/m);

    const mainSrc = readFileSync(join(MOD_DIR, "main.js"), "utf8");
    expect(mainSrc).toContain("if (checking()) return;");
    expect(mainSrc).toContain("openOverlay");
    expect(mainSrc).not.toMatch(/\bhc\s*\(/);
    expect(mainSrc).not.toMatch(/\bhc\b.*from\s+["']herdr["']/);

    for (const icon of ["panel.svg", "lead.svg", "crew.svg"]) {
      expect(readFileSync(join(MOD_DIR, icon), "utf8")).toContain("<svg");
    }
  });
});

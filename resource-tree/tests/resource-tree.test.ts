import { test, expect } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// procs.js ships to the app as plain JavaScript with no declarations, so the test types it loosely.
// @ts-expect-error TS7016: no declaration file for a mod's own module
import * as procs from "../mods/resource-tree/procs.js";

const {
  parseSample, buildTree, termsOn, kindOf, sortTree, filterTree, shareOf, fmtCpu, fmtCores, fmtHot,
  jumpOf, visibleRows, allIds, etimeSeconds, fmtAge, ageLevel, REDUCE_AWK, SAMPLE_SCRIPT, WINDOWS_SAMPLE, readProcessSample,
  tagMachine, byMachine, groupOf,
} = procs as any;

const STORE = join(import.meta.dir, "..");

// /proc/<pid>/stat after "(comm) ": state ppid … utime(14) stime(15) … threads(20) … starttime(22) … rss(24).
const stat = (pid: number, comm: string, ppid: number, ticks: number, rssPages: number, startTicks = 0, threads = 1) =>
  `${pid} (${comm}) S ${ppid} 0 0 0 0 0 0 0 0 0 ${ticks} 0 0 0 0 0 ${threads} 0 ${startTicks} 0 ${rssPages} 0`;

// A remote machine "vps" as the mod sees it: prefixed addresses and space/tab ids, unprefixed
// labels and parent (set on that machine). Uptime 100000 s, so a start of 100 ticks is ~1 day old.
const sample = (up: number, t: number) => [
  "@os linux", "@clk 100", "@page 4096", "@ncpu 8", `@uptime ${up}`, "@uid 1000",
  "@MemTotal: 16000000", "@MemAvailable: 6000000", "@stat",
  stat(1, "systemd", 0, 0, 100),
  stat(100, "bash", 1, 0, 1000, 100),
  stat(101, "claude", 100, t, 50000, 200, 12),
  stat(102, "weird) name", 101, 0, 10, 300),
  stat(103, "node", 101, 0, 20, 300),
  stat(200, "bash", 1, 0, 1000),
  stat(201, "node", 200, 0, 2000),
  stat(300, "zsh", 1, 0, 500),
  stat(400, "node", 1, 0, 3000),   // a dev server whose terminal is gone: Detached
  stat(500, "bun", 1, 0, 4000),    // its own systemd unit: Services
  stat(600, "node", 1, 0, 9000),   // someone else's: neither
  "@cg",
  "/proc/400/cgroup:0::/user.slice/user-1000.slice/user@1000.service/app.slice/hc-hold-t7.service",
  "/proc/500/cgroup:0::/user.slice/user-1000.slice/user@1000.service/app.slice/demo-api.service",
  "@args",
  "  100 1000 bash", "  101 1000 claude --strict-mcp-config", "  102 1000 node /x/demo-inspector/0.2.2/mcp-server/src/index.ts",
  "  103 1000 npx -y chrome-devtools-mcp@1.1", "  200 1000 bash", "  201 1000 node /y/typescript/lib/tsserver.js", "  300 1000 zsh",
  "  400 1000 node /srv/app/node_modules/vite/bin/vite.js", "  500 1000 bun run /srv/demo-api/server.ts", "  600 0 node /opt/x.js",
].join("\n");

const spaces = [{ id: "vps/sp1", name: "api", status: "working", active: true,
  tabs: [{ id: "vps/tb1", name: "Fix", status: "working" }, { id: "vps/tb2", name: "Other", status: null }] }];
const raw = [
  { address: "vps/t1", pid: 100, labels: { "herdr.space": "sp1", "herdr.tab": "tb1" }, state: "live", program: { name: "Claude Code", agent: true } },
  { address: "vps/t2", pid: 200, parent: "t1", labels: {}, state: "live" },                                 // a worker of t1
  { address: "vps/t3", pid: 300, labels: { "hc-pane.owner": "t2", "herdr.space": "sp1", "herdr.tab": "tb2" }, state: "live" }, // t2's hc-pane
  { address: "vps/t4", pid: 999, labels: { "herdr.space": "sp1", "herdr.tab": "tb1" }, state: "finished" },
  { address: "vps/t5", labels: {}, state: "live" },                                                         // pid not known yet
  { address: "t9", pid: 100, labels: { "herdr.space": "sp1", "herdr.tab": "tb1" }, state: "live" },         // local: excluded
];

const tree = () => {
  const a = parseSample(sample(100000, 0));
  const b = parseSample(sample(100002, 300), a); // 300 ticks over 2 s at 100 Hz = 150%
  return buildTree(b, termsOn(raw, "vps"), spaces, 0);
};

test("termsOn keeps one machine's live terminals and qualifies parent, hc-pane owner and labels", () => {
  const terms = termsOn(raw, "vps");
  expect(terms.map((t: any) => t.address)).toEqual(["vps/t1", "vps/t2", "vps/t3", "vps/t5"]);
  expect(terms[1].parent).toBe("vps/t1");
  expect(terms[2].parent).toBe("vps/t2");
  expect(terms[0].space).toBe("vps/sp1");
  expect(terms[0].tab).toBe("vps/tb1");
});

test("a remote worker and its hc-pane nest under the terminal that started them, however deep", () => {
  const t = tree();
  expect(t.map((n: any) => n.label)).toEqual(["api", "Not shown", "Services", "Detached"]);
  // One tab holds a root terminal, so the space shows its terminal directly.
  const t1 = t[0].children[0];
  expect(t1.label).toBe("Claude Code");
  expect(t1.children.map((c: any) => c.id)).toEqual(["proc:100", "term:vps/t2"]);
  const t2 = t1.children[1];
  expect(t2.children.map((c: any) => c.id)).toEqual(["proc:200", "term:vps/t3"]);
  expect(t1.mem).toBe((1000 + 50000 + 10 + 20 + 1000 + 2000 + 500) * 4096);
});

test("processes carry live CPU, threads, age and a type, and same-type siblings fold into a group", () => {
  const claude = tree()[0].children[0].children[0].children[0];
  expect(claude.label).toBe("Claude Code");
  expect(claude.cores).toBeCloseTo(1.5);
  expect(claude.cpu).toBeCloseTo(18.75); // 1.5 of 8 logical CPUs
  expect(claude.sub).toBe("pid 101 · 12 threads");
  expect(Math.round(claude.ageS)).toBe(100002 - 2);
  const group = claude.children[0];
  expect(group.kind).toBe("group");
  expect(group.label).toBe("MCP servers ×2");
  expect(group.children.map((c: any) => c.label).sort()).toEqual(["MCP · chrome-devtools", "MCP · demo-inspector"]);
});

test("Services holds your own systemd units, Detached holds orphaned dev tooling, others' processes neither", () => {
  const t = tree();
  const services = t.find((n: any) => n.id === "space:services");
  const det = t.find((n: any) => n.id === "space:detached");
  expect(services.children.map((c: any) => c.pid)).toEqual([500]);
  expect(services.children[0].sub).toContain("demo-api.service");
  expect(det.children.map((c: any) => c.pid)).toEqual([400]);
  expect(det.children[0].label).toBe("node · vite");
  // vps/t5's pid is unknown, so its processes could be misfiled as Detached: the row says so.
  expect(det.sub).toContain("1 terminal still unread");
  expect(t.flatMap((n: any) => n.children).some((c: any) => c.pid === 600)).toBe(false);
});

test("a terminal whose pid is unknown still shows, marked, with nothing counted", () => {
  const hidden = tree().find((n: any) => n.label === "Not shown");
  expect(hidden.children[0]).toMatchObject({ id: "term:vps/t5", mem: 0, cpu: 0, cores: 0 });
  expect(hidden.children[0].sub).toContain("pid unknown");
});

test("jumps use Herdr's machine-qualified ids: space, tab, pane, or peek when there is no pane", () => {
  const t = tree();
  expect(jumpOf(t[0], new Set())).toEqual({ kind: "go", run: [["space.select", { id: "vps/sp1" }]] });
  const t1 = t[0].children[0];
  expect(jumpOf(t1, new Set(["vps/t1"]))).toEqual({ kind: "go", run: [["pane.focus", { terminal: "vps/t1" }]] });
  expect(jumpOf(t1, new Set())).toEqual({ kind: "peek", run: [["terminal.peek", { terminal: "vps/t1" }]] });
  // A process jumps to the terminal that owns it.
  expect(jumpOf(t1.children[0].children[0], new Set(["vps/t1"])).run[0][1]).toEqual({ terminal: "vps/t1" });
  expect(jumpOf(t.find((n: any) => n.id === "space:detached"), new Set())).toBeNull();
  const tab = { kind: "tab", spaceId: "vps/sp1", tabId: "vps/tb2" };
  expect(jumpOf(tab, new Set()).run).toEqual([["space.select", { id: "vps/sp1" }], ["tab.select", { id: "vps/tb2" }]]);
});

test("sorting reorders every level and keeps Services and Detached last", () => {
  const byName = sortTree(tree(), "name");
  expect(byName.map((n: any) => n.label)).toEqual(["api", "Not shown", "Services", "Detached"]);
  const reversed = sortTree(tree(), "name", true);
  expect(reversed.slice(0, 2).map((n: any) => n.label)).toEqual(["Not shown", "api"]);
  expect(reversed.slice(2).map((n: any) => n.label)).toEqual(["Services", "Detached"]);
  const t2 = sortTree(tree(), "mem")[0].children[0].children[1];
  expect(t2.children.map((c: any) => c.id)).toEqual(["proc:200", "term:vps/t3"]);
});

test("search keeps matches with their subtree, opens the path to them, and matches pids", () => {
  const { tree: kept, open } = filterTree(tree(), { query: "chrome devtools" });
  expect(kept.map((n: any) => n.label)).toEqual(["api"]);
  expect(open.has("space:vps/sp1")).toBe(true);
  expect(open.has("term:vps/t1")).toBe(true);
  const rows = visibleRows(kept, open).map((r: any) => r.node.label);
  expect(rows.at(-1)).toBe("MCP · chrome-devtools");
  expect(filterTree(tree(), { query: "400" }).tree.map((n: any) => n.label)).toEqual(["Detached"]);
  expect(filterTree(tree(), { query: "no-such-thing" }).tree).toEqual([]);
});

test("the Show chips drop whole groups, and the size floor drops small terminals and processes", () => {
  const sessionsOnly = filterTree(tree(), { groups: new Set(["sessions"]) }).tree;
  expect(sessionsOnly.map((n: any) => n.label)).toEqual(["api", "Not shown"]);
  const big = filterTree(tree(), { minMem: 100 * 1024 ** 2 }).tree;
  expect(big.map((n: any) => n.label)).toEqual(["api"]);
  expect(big[0].children[0].children.map((c: any) => c.id)).toEqual(["proc:100"]);
});

test("Expand all opens every row with children", () => {
  const ids = allIds(tree());
  expect(ids.has("space:vps/sp1")).toBe(true);
  expect(ids.has("proc:101")).toBe(true);
  expect(ids.has("proc:102")).toBe(false);
});

test("first sample has no CPU delta; a reused pid (another start time) gets none", () => {
  const a = parseSample(sample(100000, 0));
  expect([...a.procs.values()].every((p: any) => p.cores === 0)).toBe(true);
  expect(a.cpu).toBeNull();
  const reused = sample(100002, 300).replace(stat(101, "claude", 100, 300, 50000, 200, 12), stat(101, "claude", 100, 300, 50000, 9999, 12));
  expect(parseSample(reused, a).procs.get(101).cores).toBe(0);
});

test("macOS ps fallback parses owner, memory, CPU and elapsed time", () => {
  const s = parseSample(["@os Darwin", "@ncpu 10", "@memtotal 17179869184", "@uid 501", "@ps",
    "  1     0     0  9000   0.0 3-04:05:06 /sbin/launchd", "  50    1   501  2048  12.5 05:06 /bin/zsh -l"].join("\n"));
  expect(s.procs.get(50)).toMatchObject({ ppid: 1, uid: 501, rss: 2048 * 1024, cores: 0.125, comm: "zsh", ageS: 306 });
  expect(s.procs.get(1).ageS).toBe(3 * 86400 + 4 * 3600 + 5 * 60 + 6);
  expect(s.memTotal).toBe(17179869184);
  expect(s.memUsed).toBeNull();
  expect(s.cpu).toBeCloseTo(1.25); // 12.5% of one core, on ten
  expect(etimeSeconds("nonsense")).toBe(0);
});

test("kindOf names agents, MCP servers, language servers, shells and scripts", () => {
  expect(kindOf("npm exec", "npm exec chrome-devtools-mcp@1.11.0").label).toBe("MCP · chrome-devtools");
  expect(kindOf("node", "node /n/@modelcontextprotocol/server-github/dist/index.js").label).toBe("MCP · github");
  expect(kindOf("claude", "claude --strict-mcp-config").type).toBe("claude");
  expect(kindOf("node", "node /y/typescript/lib/tsserver.js").type).toBe("tsserver");
  expect(kindOf("bash", "bash -c ls").label).toBe("bash -c");
  expect(kindOf("bun", "bun run dev").label).toBe("bun · dev");
});

// The reduction runs in awk on the sampled machine, so these need a POSIX awk and sh; Windows has neither.
const hasAwk = process.platform !== "win32" && spawnSync("awk", ["BEGIN { exit 0 }"]).status === 0;
const MARKER = "MARKERXYZ";
const reduceWith = (keep: number, lines: string[]) =>
  spawnSync("awk", ["-v", `keep=${keep}`, REDUCE_AWK], { input: `${lines.join("\n")}\n`, encoding: "utf8" }).stdout.split("\n").filter(Boolean);

test.skipIf(!hasAwk)("the sampled machine reduces a command line to a program and one script or package, in both ps shapes", () => {
  const commands: [string, string][] = [
    [`node --token ${MARKER}.js app.ts`, "node app.ts"],
    [`python --secret ${MARKER}/file.py worker.py`, "python worker.py"],
    [`node --token ${MARKER} /srv/u/proj/src/index.ts --db ${MARKER}`, "node proj/src/index.ts"],
    [`/usr/bin/curl -H Authorization:${MARKER} https://x/${MARKER}`, "curl"],
    [`bash -lc echo ${MARKER}`, "bash -c"],
    [`bash /srv/u/${MARKER}.sh`, "bash"],
    [`npx -y chrome-devtools-mcp@1.1 --key ${MARKER}`, "npx chrome-devtools-mcp@1.1"],
    [`python3 -c import os;${MARKER}`, "python3"],
    [`uv run --with ${MARKER} server.py`, "uv run server.py"],
    [`mysql -p${MARKER}`, "mysql"],
    [`node ${MARKER}=1`, "node"],
    [`node --inspect ${MARKER}`, "node"],
    ["node /x/demo-inspector/0.2.2/mcp-server/src/index.ts", "node x/demo-inspector/0.2.2/mcp-server/src/index.ts"],
    ["node /srv/app/node_modules/vite/bin/vite.js", "node node_modules/vite/bin/vite.js"],
    ["node /n/@modelcontextprotocol/server-github/dist/index.js", "node @modelcontextprotocol/server-github/dist/index.js"],
    ["python -m http.server 8000", "python http.server"],
    ["bun run dev", "bun run dev"],
    ["claude --strict-mcp-config", "claude"],
    ["[kworker/0:1-events]", "[kworker/0:1-events]"],
    ["-zsh", "-zsh"],
  ];
  const linux = reduceWith(2, commands.map(([c], i) => `  ${i + 10} 1000 ${c}`));
  expect(linux).toEqual(commands.map(([, want], i) => ` ${i + 10} 1000 ${want}`));
  const mac = reduceWith(6, commands.map(([c], i) => `  ${i + 10}     1   501  2048  12.5 05:06 ${c}`));
  expect(mac).toEqual(commands.map(([, want], i) => ` ${i + 10} 1 501 2048 12.5 05:06 ${want}`));
  expect([...linux, ...mac].join("\n")).not.toContain(MARKER);
});

test.skipIf(!hasAwk)("reduced commands still name agents, MCP servers, language servers and scripts, and nothing else is searchable", () => {
  const reduced = reduceWith(2, [
    "  100 1000 bash", `  101 1000 claude --strict-mcp-config --token ${MARKER}`,
    "  102 1000 node /x/demo-inspector/0.2.2/mcp-server/src/index.ts", `  103 1000 npx -y chrome-devtools-mcp@1.1 --key ${MARKER}`,
    "  200 1000 bash", "  201 1000 node /y/typescript/lib/tsserver.js", "  300 1000 zsh",
    `  400 1000 node /srv/app/node_modules/vite/bin/vite.js --secret ${MARKER}`, "  500 1000 bun run /srv/demo-api/server.ts", "  600 0 node /opt/x.js",
  ]);
  const text = sample(100000, 0).split("\n");
  const snap = parseSample([...text.slice(0, text.indexOf("@args") + 1), ...reduced].join("\n"));
  const built = buildTree(snap, termsOn(raw, "vps"), spaces, 0);
  const labels = visibleRows(built, allIds(built)).map((r: any) => r.node.label);
  for (const label of ["Claude Code", "MCP · demo-inspector", "MCP · chrome-devtools", "TypeScript server", "node · vite", "bun · server.ts"]) expect(labels).toContain(label);
  expect(JSON.stringify(built)).not.toContain(MARKER);
  expect(filterTree(built, { query: MARKER }).tree).toEqual([]);
});

test.skipIf(!hasAwk)("the sampling script run for real lists a live process without its arguments", async () => {
  // `; :` keeps sh from replacing itself with sleep, so the marker stays on a live command line.
  const child = spawn("sh", ["-c", "sleep 20; :", "sh", MARKER], { stdio: "ignore" });
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    const run = spawnSync("sh", ["-c", SAMPLE_SCRIPT], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain(MARKER);
    const snap = parseSample(run.stdout);
    expect(snap.procs.get(child.pid)?.args).toBe("sh -c");
  } finally {
    child.kill();
  }
});

test("ages read as minutes, hours or days and colour by day and three days", () => {
  expect([fmtAge(59 * 60), fmtAge(5 * 3600), fmtAge(3 * 86400)]).toEqual(["59m", "5h", "3d"]);
  expect([ageLevel(3600), ageLevel(86400), ageLevel(3 * 86400)]).toEqual(["new", "day", "old"]);
});

// Two machines side by side: this computer (no terminals of its own here) and "vps". The same
// sample serves both, so every pid, "Services" and "Detached" repeats across them.
const machinesTree = () => {
  const local = tagMachine(buildTree(parseSample(sample(100000, 0)), termsOn(raw, null), [], 0), "local");
  const far = tagMachine(tree(), "vps");
  return byMachine([
    { key: "local", label: "This computer", sub: "", cpu: 90, ncpu: 4, tree: local },
    { key: "vps", label: "vps", sub: "", cpu: 80, ncpu: 16, tree: far },
    { key: "build", label: "build", sub: "unavailable on this connection", tree: [] },
  ]);
};

test("every machine gets a heading row over its own tree, with ids that cannot collide", () => {
  const t = machinesTree();
  expect(t.map((n: any) => [n.id, n.kind, n.label])).toEqual([
    ["machine:local", "machine", "This computer"], ["machine:vps", "machine", "vps"], ["machine:build", "machine", "build"],
  ]);
  const vps = t[1];
  expect(vps.children.map((n: any) => n.id)).toEqual(["vps|space:vps/sp1", "vps|space:hidden", "vps|space:services", "vps|space:detached"]);
  expect(vps.children[0].children[0].children[0].id).toBe("vps|proc:100");
  // Both machines show pid 400 under Detached, as different rows.
  const ids = [...allIds(t)];
  expect(ids).toContain("local|space:detached");
  expect(ids).toContain("vps|space:detached");
  expect(new Set(ids).size).toBe(ids.length);
  // The heading carries its machine's totals; the unreadable one stays, with its reason.
  expect(vps.mem).toBe(vps.children.reduce((a: number, n: any) => a + n.mem, 0));
  expect(t[2].sub).toBe("unavailable on this connection");
  expect(t[2].children).toEqual([]);
  expect(groupOf(vps.children[2])).toBe("services");
  // Each machine keeps its own share; 90% and 80% are never added into 170%.
  expect(t.map((n: any) => n.cpu)).toEqual([90, 80, null]);
  // Memory is what the machine says is in use, and unknown is not zero.
  expect(byMachine([{ key: "a", label: "a", mem: null, tree: [] }, { key: "b", label: "b", mem: 7, tree: [] }]).map((n: any) => n.mem)).toEqual([null, 7]);
});

test("sorting keeps the machine order and sorts under each machine as a top level", () => {
  const t = sortTree(machinesTree(), "name");
  expect(t.map((n: any) => n.label)).toEqual(["This computer", "vps", "build"]);
  expect(t[1].children.map((n: any) => n.label)).toEqual(["api", "Not shown", "Services", "Detached"]);
  const r = sortTree(machinesTree(), "name", true);
  expect(r[1].children.map((n: any) => n.label)).toEqual(["Not shown", "api", "Services", "Detached"]);
});

test("filters apply inside every machine, and a search for a machine's name keeps all of it", () => {
  const all = new Set(["sessions", "services", "detached"]);
  const plain = filterTree(machinesTree(), { groups: all });
  expect(plain.tree.map((n: any) => n.label)).toEqual(["This computer", "vps", "build"]); // nothing asked: all stay
  const services = filterTree(machinesTree(), { groups: new Set(["services"]) });
  expect(services.tree.map((n: any) => n.label)).toEqual(["This computer", "vps"]);
  expect(services.tree[1].children.map((n: any) => n.label)).toEqual(["Services"]);
  const vite = filterTree(machinesTree(), { groups: all, query: "vite" });
  expect(vite.tree.map((n: any) => n.label)).toEqual(["This computer", "vps"]);
  expect(vite.open.has("machine:vps")).toBe(true);
  expect(vite.open.has("vps|space:detached")).toBe(true);
  const byName = filterTree(machinesTree(), { groups: all, query: "vps" });
  expect(byName.tree.map((n: any) => n.label)).toEqual(["vps"]);
  expect(byName.tree[0].children.length).toBe(4);
});

test("the panel samples every machine, the others every 10 s, with no machine picker left", () => {
  const main = readFileSync(join(STORE, "mods", "resource-tree", "main.js"), "utf8");
  expect(main).toContain("const FAR_MS = 10000;");
  expect(main).toContain("const everyOf = (machine) => (machine ? FAR_MS : POLL_MS);");
  expect(main).toContain("for (const machine of this.machineList())");
  expect(main).not.toContain("this.choice");
  expect(readFileSync(join(STORE, "mods", "resource-tree", "machine.svg"), "utf8")).toContain("<svg");
});

// --- the maths behind the headline figures -------------------------------------------------------

// A whole sample with only what a case needs: /proc/stat's cpu line, an online count, processes.
const at = (up: number, { cpu = "", online = 8 as number | null, procs = [] as string[], extra = [] as string[] } = {}) => [
  "@os linux", "@clk 100", "@page 4096", ...(online === null ? [] : [`@online ${online}`]), `@uptime ${up}`, "@uid 1000",
  "@MemTotal: 32000000", "@MemAvailable: 8000000", ...(cpu ? [`@cpu cpu  ${cpu}`] : []), ...extra, "@stat", ...procs,
].join("\n");
const two = (a: Parameters<typeof at>[1], b: Parameters<typeof at>[1], gap = 3, opts = {}) => parseSample(at(1000 + gap, b), parseSample(at(1000, a)), opts);

// CIM working sets are bytes. Process time and PID 0's aggregate idle time are 100 ns ticks.
const winSample = (up: number, idle: number, ticks: number, start = 400000000) => [
  "@os windows", "@ncpu 4", "@clk 10000000", "@uptime " + up, "@MemTotal: 1000000", "@MemAvailable: 250000",
  "@disk 12000 8000", "@win", "@idle " + idle,
  "100 4 4096 10000000 100000000 1 pwsh",
  `101 100 8192 ${ticks} ${start} 12 codex`,
  "102 101 2048 1000000 500000000 2 Tool Agent",
  "103 100 4096 1000000 1000000 1 Old", // Parent PID now belongs to a newer process.
  "104 100 0 100000 0 1 invalid/path",
].join("\r\n");

test("Windows CPU uses aggregate idle deltas and process time, with a real terminal tree", () => {
  const a = parseSample(winSample(100, 50000000, 10000000));
  expect(a.cpu).toBeNull();
  // Two seconds on four cores gives eight processor seconds, five idle and three busy.
  const b = parseSample(winSample(102, 100000000, 30000000), a);
  expect(b.cpu).toBeCloseTo(37.5);
  expect(b.procs.size).toBe(4);
  expect(b.procs.get(101)).toMatchObject({ comm: "codex", args: "", rss: 8192, ageS: 62, threads: 12, cores: 1, hotFor: 2 });
  expect(b.procs.get(102).comm).toBe("Tool Agent");
  expect(b.procs.get(103).ppid).toBe(0);
  expect(b.memTotal).toBe(1000000 * 1024);
  expect(b.memUsed).toBe(750000 * 1024);
  expect(b.disk).toEqual({ used: 12000 * 1024, total: 20000 * 1024 });
  const roots = buildTree(b, termsOn(raw, null), []);
  const rows = visibleRows(roots, allIds(roots)).map((r: any) => r.node);
  expect(rows.filter((n: any) => n.kind === "proc").map((n: any) => n.pid)).toEqual([100, 101, 102]);
  expect(rows.find((n: any) => n.kind === "term")).toMatchObject({ address: "t9", mem: 14336, cpu: 25 });
  const agent = rows.find((n: any) => n.pid === 101);
  expect(endable(agent, b)).toBeNull();
  expect(endable({ ...agent, uid: 10 }, { ...b, uid: 10 })).toBeNull();
  expect(endable({ ...agent, uid: -1 }, { os: "linux", uid: -1 })).toBeNull();
  expect(addHistory(addHistory([], a), b).at(-1)).toEqual({ at: 102, cpu: 37.5, mem: 75 });
});

test("Windows counter resets, hidden time and PID reuse do not inherit old CPU", () => {
  const a = parseSample(winSample(100, 50000000, 10000000));
  expect(parseSample(winSample(102, 1, 30000000), a).cpu).toBeNull();
  expect(parseSample(winSample(90, 60000000, 30000000), a).cpu).toBeNull();
  expect(parseSample(winSample(130, 60000000, 30000000), a, { maxGap: 9 }).cpu).toBeNull();
  const reused = parseSample(winSample(102, 60000000, 5000000, 1010000000), a);
  expect(reused.procs.get(101).cores).toBeCloseTo(0.25);
  expect(reused.procs.get(101).hotFor).toBeNull();
  expect(reused.procs.get(102).ppid).toBe(0);
});

test("local Windows uses PowerShell directly and a remote machine remembers its own platform", async () => {
  const calls: string[] = [];
  const windows = winSample(100, 50000000, 10000000);
  const linux = sample(100000, 0);
  const exec = async (command: string, args: string[], opts: { on: string | null }) => {
    calls.push(command + " " + (opts.on ?? "here"));
    if (command === "sh" && opts.on === "other") throw new Error("not installed");
    if (command === "powershell.exe") expect(args).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_SAMPLE]);
    return { code: 0, stdout: command === "sh" ? linux : windows };
  };
  expect(await readProcessSample(exec, null, "windows")).toBe(windows);
  expect(await readProcessSample(exec, "other", "linux")).toBe(windows);
  expect(await readProcessSample(exec, "other", "linux", "windows")).toBe(windows);
  expect(await readProcessSample(exec, "server", "windows")).toBe(linux);
  expect(calls).toEqual(["powershell.exe here", "sh other", "powershell.exe other", "powershell.exe other", "sh server"]);
  expect(WINDOWS_SAMPLE).not.toMatch(/CommandLine|ExecutablePath|Stop-Process|GetOwner/i);
  const fail = async () => ({ code: 1, stdout: "", stderr: "private error" });
  await expect(readProcessSample(fail, null, "windows")).rejects.toThrow("Cannot read Windows process counters");
});

test("the machine's CPU is the share of /proc/stat that wasn't idle or waiting on disk", () => {
  // user nice system idle iowait irq softirq steal guest guest_nice
  const snap = two({ cpu: "1000 0 500 8000 100 0 0 0 0 0" }, { cpu: "1600 0 700 8700 500 0 0 0 0 0" });
  // 800 busy of 1900 ticks; iowait counts as idle and guest isn't counted twice.
  expect(snap.cpu).toBeCloseTo((800 / 1900) * 100);
});

test("counters that wrap, a restarted machine and a long gap give no figure, never a wild one", () => {
  expect(two({ cpu: "9000 0 0 9000" }, { cpu: "10 0 0 10" }).cpu).toBeNull();
  // Restarted: uptime went backwards.
  const before = parseSample(at(5000, { cpu: "1 0 0 1", procs: [stat(7, "node", 1, 500, 10, 100)] }));
  const rebooted = parseSample(at(20, { cpu: "900 0 0 900", procs: [stat(7, "node", 1, 900, 10, 100)] }), before);
  expect([rebooted.cpu, rebooted.procs.get(7).cores]).toEqual([null, 0]);
  // Hidden for a minute: not averaged over the whole gap.
  expect(two({ cpu: "1 0 0 1" }, { cpu: "900 0 0 900" }, 60, { maxGap: 9 }).cpu).toBeNull();
  // Two samples almost on top of each other are too few ticks to divide.
  expect(two({ cpu: "1 0 0 1" }, { cpu: "2 0 0 1" }, 0.02).cpu).toBeNull();
  // A process whose counter ran backwards reads nothing.
  expect(two({ procs: [stat(7, "node", 1, 900, 10, 100)] }, { procs: [stat(7, "node", 1, 100, 10, 100)] }).procs.get(7).cores).toBe(0);
  // iowait running backwards, which the kernel allows, stays inside 0 to 100.
  expect(two({ cpu: "0 0 0 100 900" }, { cpu: "1500 0 0 150 0" }).cpu).toBe(100);
});

test("a process that starts between samples is counted, one that ends just leaves", () => {
  // Uptime 1000 → 1003 s; pid 9 started at 1001 s (100100 ticks) and has used 2 s of CPU since.
  const snap = two({ procs: [stat(8, "gone", 1, 400, 10, 100)] }, { procs: [stat(9, "new", 1, 200, 10, 100100)] });
  expect(snap.procs.has(8)).toBe(false);
  expect(snap.procs.get(9).cores).toBeCloseTo(2 / 3);
});

test("with no CPU count the share is unknown rather than divided by zero", () => {
  for (const online of [0, null]) {
    const procs = (t: number) => [stat(7, "node", 1, t, 10, 100), "@args", "7 1000 node server.js"];
    const snap = two({ online, procs: procs(0) }, { online, procs: procs(300) });
    expect(snap.ncpu).toBeNull();
    const [det] = buildTree(snap, [], [], 0);
    expect([det.cores > 0.9, det.cpu, fmtCpu(det.cpu)]).toEqual([true, null, "—"]);
  }
  expect([shareOf(1, 0), shareOf(1, null), shareOf(Number.NaN, 8)]).toEqual([null, null, null]);
});

test("subtree totals add cores, and no share ever passes 100", () => {
  // Three children each a full core and a bit more, on two logical CPUs: jitter can't make 150%.
  const procs = (t: number) => [stat(10, "bash", 1, 0, 10, 100), ...[11, 12, 13].map((pid) => stat(pid, "node", 10, t, 10, 100))];
  const snap = two({ online: 2, procs: procs(0) }, { online: 2, procs: procs(330) });
  const [det] = buildTree(snap, termsOn([{ address: "t1", pid: 10, labels: {}, state: "live" }], null), [], 0);
  const term = det.children[0];
  expect(term.cores).toBeCloseTo(3.3);
  expect(term.cpu).toBe(100);
  expect(term.hot).toBeCloseTo(3.3);
  const walk = (n: any): number[] => [n.cpu, ...(n.children ?? []).flatMap(walk)];
  expect(walk(det).every((c) => c >= 0 && c <= 100)).toBe(true);
});

test("one core held flat out reads as a small share but is still flagged, and timed", () => {
  const p = (t: number) => ({ online: 16, procs: [stat(7, "node", 1, t, 10, 100)] });
  let snap = parseSample(at(1000, p(0)));
  for (let i = 1; i <= 12; i++) snap = parseSample(at(1000 + 3 * i, p(300 * i)), snap);
  const node = snap.procs.get(7);
  expect(shareOf(node.cores, snap.ncpu)).toBeCloseTo(6.25);
  expect(node.hotFor).toBeCloseTo(36);
  // It stops: the timer starts again.
  expect(parseSample(at(1039, p(3600)), snap).procs.get(7).hotFor).toBeNull();
});

test("inside a container the limit is the machine, for CPU and memory", () => {
  const box = (usage: number) => ({ cpu: "1 0 0 1", online: 16, extra: ["@cpumax 400000 100000", `@cgusage ${usage}`, "@memmax 3221225472", "@memcur 1610612736", "@meminactive 536870912", "@SwapTotal: 100", "@SwapFree: 1"] });
  const snap = two(box(0), box(9_000_000), 3);
  expect([snap.ncpu, snap.hostCpus, snap.limited]).toEqual([4, 16, true]);
  expect(snap.cpu).toBeCloseTo(75); // 3 cores of the 4 it may use
  expect([snap.memTotal, snap.memUsed, snap.swapTotal]).toEqual([3 * 1024 ** 3, 1024 ** 3, 0]);
  // "max" means no limit: the host's figures stand.
  const free = parseSample(at(1, { extra: ["@cpumax max 100000", "@memmax max", "@memcur 5"] }));
  expect([free.ncpu, free.limited, free.memTotal]).toEqual([8, false, 32000000 * 1024]);
});

test("macOS: memory, swap, load and disk come from their own lines, and many busy rows stop at 100", () => {
  const s = parseSample(["@os Darwin", "@ncpu 2", "@memtotal 17179869184", "@memavail 4294967296", "@uid 501",
    "@swap total = 2048.00M  used = 1024.00M  free = 1024.00M  (encrypted)", "@load  3.10 2.00 1.00 ", "@disk 900 100", "@ps",
    "  50 1 501 2048 150,0 05:06 /bin/zsh", "  51 1 501 2048 150.0 05:06 /bin/zsh"].join("\n"));
  expect(s.memUsed).toBe(12 * 1024 ** 3);
  expect([s.swapTotal, s.swapUsed]).toEqual([2 * 1024 ** 3, 1024 ** 3]);
  expect(s.load).toEqual([3.1, 2, 1]);
  expect(s.disk).toEqual({ used: 900 * 1024, total: 1000 * 1024 });
  expect(s.procs.get(50).cores).toBeCloseTo(1.5);
  expect(s.cpu).toBe(100);
});

test("shares and cores read plainly", () => {
  expect([fmtCpu(null), fmtCpu(0), fmtCpu(0.3), fmtCpu(62.6)]).toEqual(["—", "0%", "<1%", "63%"]);
  expect([fmtCores(3.24, 16), fmtCores(1, null), fmtCores(0.01, 1.5)]).toEqual(["3.2 of 16 cores", "1.0 core", "<0.1 of 1.5 cores"]);
  expect([fmtHot(0.93), fmtHot(2.96)]).toEqual(["1 core", "3 cores"]);
});

// --- judgements ----------------------------------------------------------------------------------

// @ts-expect-error TS7016: no declaration file for a mod's own module
import * as judge from "../mods/resource-tree/health.js";
const { addHistory, attention, consumers, endable, endArgs, endFailure, END_SCRIPT, health, leftovers, pathTo, sameProcess, slots, stampRows, step, topConsumers } = judge as any;

const GB = 1024 ** 3;
const calm = { uptime: 100, cpu: 20, memTotal: 32 * GB, memUsed: 16 * GB, psiMem: 0, disk: null };

test("memory is judged by what is available and by stalls, not by swap", () => {
  expect(health(calm)).toMatchObject({ level: "ok", word: "Calm" });
  expect(health({ ...calm, swapTotal: GB, swapUsed: GB }).level).toBe("ok");
  expect(health({ ...calm, memUsed: 28 * GB })).toMatchObject({ level: "watch", word: "Memory tight", mem: "watch" });
  expect(health({ ...calm, memUsed: 31 * GB })).toMatchObject({ level: "bad", word: "Memory full" });
  expect(health({ ...calm, psiMem: 25 }).mem).toBe("bad");
  expect(health({ ...calm, memUsed: null, cpu: null }).level).toBe("ok");
  expect(health({ ...calm, disk: { used: 95, total: 100 } }).disk).toBe("watch");
});

test("the CPU verdict takes half a minute, so one spike stays calm", () => {
  const history = [85, 20, 20, 20].reduce((h, cpu, i) => addHistory(h, { ...calm, uptime: 100 - 9 + i * 3, cpu }), []);
  expect(health({ ...calm, cpu: 95 }, history).cpu).toBe("ok");
  expect(health({ ...calm, cpu: 95 }, [{ at: 99, cpu: 95 }]).cpu).toBe("bad");
});

test("history keeps five minutes, starts again after a restart and leaves gaps empty", () => {
  let h: any[] = [];
  for (const uptime of [10, 100, 400]) h = addHistory(h, { ...calm, uptime });
  expect(h.map((x) => x.at)).toEqual([100, 400]);
  expect(addHistory(h, { ...calm, uptime: 5 }).map((x: any) => x.at)).toEqual([5]);
  const drawn = slots(h, "cpu", 10);
  expect([drawn.length, drawn[9], drawn[5]]).toEqual([10, 20, null]);
  expect(slots([], "cpu", 3)).toEqual([null, null, null]);
});

// A terminal t1 (claude, one hot node under it) with a worker t2, and an old server left behind.
const busy = () => {
  const procs = (t: number) => [
    stat(10, "claude", 1, 0, 2_500_000, 100), stat(11, "node", 10, t, 1000, 100), stat(20, "bash", 1, 0, 100, 100),
    stat(30, "node", 1, 0, 200_000, 100),
  ];
  const extra = ["@cg", "/proc/30/cgroup:0::/u/app.slice/hc-hold-t9.service", "@args", "10 1000 claude", "11 1000 node x/y.js", "20 1000 bash", "30 1000 node vite.js"];
  const sampleAt = (up: number, t: number) => at(up, { online: 16 }) + "\n" + [...procs(t), ...extra].join("\n");
  let snap = parseSample(sampleAt(100000, 0));
  for (let i = 1; i <= 12; i++) snap = parseSample(sampleAt(100000 + i * 3, i * 300), snap);
  const terms = termsOn([
    { address: "t1", pid: 10, name: "lead", labels: { "herdr.space": "s", "herdr.tab": "tb" }, state: "live" },
    { address: "t2", pid: 20, name: "worker", parent: "t1", labels: {}, state: "live" },
  ], null);
  return { snap, tree: buildTree(snap, terms, [{ id: "s", name: "api", tabs: [{ id: "tb", name: "limits" }] }], 0) };
};

test("attention names the terminal holding a core, the memory hog and the leftovers", () => {
  const { snap, tree } = busy();
  const found = attention(tree, snap.memTotal);
  expect(found.map((a: any) => a.title)).toEqual(["lead", "lead", "1 left running without a terminal"]);
  expect(found[0].detail).toBe("Holding 1 core for 36s · api");
  expect(found[1].detail).toContain("over a quarter of memory");
  expect(leftovers(tree)).toMatchObject({ count: 1, mem: 200_000 * 4096 });
  expect(attention([], snap.memTotal)).toEqual([]);
});

test("a worker's memory is its own entry, not its parent's too", () => {
  const { tree } = busy();
  const all = consumers(tree);
  expect(all.map((c: any) => [c.node.label, c.mem / 4096])).toEqual([["lead", 2_501_000], ["worker", 100]]);
  expect(topConsumers([{ label: "a", tree }, { label: "b", tree }], 3).map((c: any) => [c.node.label, c.machine])).toEqual([["lead", "a"], ["lead", "b"], ["worker", "a"]]);
});

test("arrow keys walk the drawn rows, open and close them, and find their parent", () => {
  const { tree } = busy();
  const open = new Set<string>(["space:s"]);
  const first = tree[0].id;
  expect(step(tree, open, null, "down")).toEqual({ select: first });
  expect(step(tree, open, first, "up")).toEqual({ select: first });
  const second = step(tree, open, first, "down").select;
  expect(step(tree, open, second, "right")).toEqual({ open: second });
  expect(step(tree, open, second, "left")).toEqual({ select: first });
  expect(step(tree, open, first, "left")).toEqual({ close: first });
  expect(step([], open, null, "down")).toEqual({});
  expect(pathTo(tree, "proc:11")).toEqual(["space:s", "term:t1", "proc:10", "proc:11"]);
  expect(pathTo(tree, "nope")).toBeNull();
});

test("End is offered only for your own processes that came from a Herdr terminal", () => {
  const { snap, tree } = busy();
  const find = (nodes: any[], pid: number): any => nodes.map((n) => (n.pid === pid ? n : find(n.children ?? [], pid))).find(Boolean);
  expect(endable(find(tree, 10), snap)).toContain("terminal closes");
  expect(endable(find(tree, 10), snap)).toContain("1 process under it may keep running");
  expect(endable(find(tree, 11), snap)).toBe("");
  expect(endable(find(tree, 30), snap)).toBe(""); // left behind in its terminal's hold unit
  const node = find(tree, 30);
  expect(endable({ ...node, unit: "demo-api.service" }, snap)).toBeNull();
  expect(endable({ ...node, unit: "app-foot.scope" }, snap)).toBeNull(); // started outside Herdr
  expect(endable({ ...node, uid: 0 }, snap)).toBeNull();
  expect(endable({ ...node, pid: 1 }, snap)).toBeNull();
  expect(endable({ ...find(tree, 11), key: "herdr-core" }, snap)).toBeNull();
  expect(endable(tree[0], snap)).toBeNull();
});

test("the arguments carry what identifies the process, and a too-young one without a start time is refused", () => {
  expect(endArgs({ pid: 7, start: 123, ppid: 1, ageS: 0 }, 5000)).toEqual(["7", "TERM", "123", "0", "0"]);
  const row = { pid: 7, start: null, ppid: 2, ageS: 60, at: 1000, lag: 500 };
  expect(endArgs(row, 11_000, "KILL")).toEqual(["7", "KILL", "-", "2", "67"]);
  expect(endArgs({ ...row, ageS: 2 }, 11_000)).toBeNull();
  // A reading that took 20 s to arrive can't vouch for a 10 s old process.
  expect(endArgs({ ...row, ageS: 10, lag: 20_000 }, 11_000)).toBeNull();
  // The clock went back, or the row was never stamped: no way to know how long it has been.
  expect(endArgs(row, 500)).toBeNull();
  expect(endArgs({ ...row, at: undefined }, 11_000)).toBeNull();
  expect(endFailure({ code: 0, stdout: "", stderr: "" })).toBeNull();
  expect(endFailure({ code: 4, stdout: "changed\n", stderr: "" })).toContain("belongs to something else");
  expect(endFailure({ code: 1, stdout: "", stderr: "kill: Operation not permitted" })).toContain("not permitted");
});

const end = (args: string[]) => spawnSync("sh", ["-c", END_SCRIPT, "sh", ...args], { encoding: "utf8" });
const startOf = (pid: number) => readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19]!;

test.skipIf(process.platform !== "linux")("the end script signals only the process whose start time still matches", async () => {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  const exited = new Promise((resolve) => child.on("exit", (_code, signal) => resolve(signal)));
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const start = startOf(child.pid!);
    const wrong = end([String(child.pid), "TERM", String(Number(start) + 1), "0", "0"]);
    expect([wrong.status, wrong.stdout.trim()]).toEqual([4, "changed"]);
    expect(child.exitCode).toBeNull();
    expect(end([String(child.pid), "TERM", start, "0", "0"]).status).toBe(0);
    expect(await exited).toBe("SIGTERM");
  } finally {
    child.kill("SIGKILL");
  }
  expect(end(["999999999", "TERM", "1", "0", "0"]).stdout.trim()).toBe("gone");
  for (const bad of [["1", "TERM"], ["-1", "TERM"], ["", "TERM"], ["12 13", "TERM"], ["12", "HUP"]]) expect(end([...bad, "1", "0", "0"]).status).toBe(2);
});

test.skipIf(process.platform === "win32")("without a start time, the parent and age must still fit", async () => {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(end([String(child.pid), "TERM", "-", String(process.pid), "3600"]).stdout.trim()).toBe("changed");
    expect(end([String(child.pid), "TERM", "-", String(process.pid === 2 ? 3 : 2), "0"]).stdout.trim()).toBe("changed");
    expect(child.exitCode).toBeNull();
    expect(end([String(child.pid), "TERM", "-", String(process.pid), "0"]).status).toBe(0);
  } finally {
    child.kill("SIGKILL");
  }
});

test("the panel never adds shares across machines and asks before ending anything", () => {
  const main = readFileSync(join(STORE, "mods", "resource-tree", "main.js"), "utf8");
  expect(main).not.toContain("sessionTotals");
  expect(main).toContain("if (!onScreen(NAME)) return;");
  // END_SCRIPT runs from one place, reached only through the confirm step.
  expect(main.match(/END_SCRIPT, "sh"/g)?.length).toBe(1);
  expect(main.match(/this\.end\(cx\)/g)?.length).toBe(1);
});

test("a busy machine says when no process accounts for it, and shows who is working hardest", () => {
  const snap = { ...calm, cpu: 95, ncpu: 4, procs: new Map([[1, { cores: 0.5 }]]) };
  expect(health(snap).issues[0].detail).toContain("too short-lived to list");
  expect(health({ ...snap, procs: new Map([[1, { cores: 3.5 }]]) }).issues[0].detail).toBeNull();
  const term = (label: string, mem: number, cores: number) => ({ kind: "term", label, children: [{ kind: "proc", mem, cores, children: [] }] });
  const tree = [term("big", 500, 0), term("mid", 400, 0), term("small", 300, 0), term("builder", 10, 3)];
  expect(topConsumers([{ label: "", tree, ncpu: 4 }]).map((c: any) => c.node.label)).toEqual(["big", "mid", "small"]);
  const busiest = topConsumers([{ label: "", tree, ncpu: 4, busy: true }]).at(-1);
  expect([busiest.node.label, busiest.cpu]).toEqual(["builder", 75]);
});

test("every row keeps the time of its own reading, through the copies sorting and filtering make", () => {
  const tree = stampRows([{ label: "a", mem: 1, children: [{ label: "b", mem: 1, kind: "proc", children: [] }] }], 5000, 200);
  expect(filterTree(tree, {}).tree[0].children[0]).toMatchObject({ at: 5000, lag: 200 });
  expect(sortTree(tree, "name")[0].children[0]).toMatchObject({ at: 5000, lag: 200 });
});

test("without a start time, a replaced pid is not taken for the process that was asked about", () => {
  const row = { pid: 7, start: null, ppid: 2, ageS: 60, at: 1_000_000, lag: 0 };
  const later = 1_000_000 + 120_000; // two minutes with the question open
  expect(sameProcess(row, { ppid: 2, ageS: 180 }, later)).toBe(true);
  expect(sameProcess(row, { ppid: 2, ageS: 90 }, later)).toBe(false); // younger than it must be
  expect(sameProcess(row, { ppid: 3, ageS: 180 }, later)).toBe(false);
  expect(sameProcess(row, undefined, later)).toBe(false);
  expect(sameProcess({ ...row, start: 5 }, { ppid: 9, start: 5 }, later)).toBe(true);
  expect(sameProcess({ ...row, start: 5 }, { ppid: 2, start: 6 }, later)).toBe(false);
});

test.skipIf(process.platform === "win32")("a long-open question refuses a reused pid, for TERM and for the later KILL", async () => {
  // A young child stands in for the process that took the pid, under the same parent as the row's.
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const now = Date.now();
    const row = { pid: child.pid, start: null, ppid: process.pid, ageS: 60, at: now - 300_000, lag: 0 };
    for (const signal of ["TERM", "KILL"]) {
      const refused = end(endArgs(row, now, signal));
      expect([refused.status, refused.stdout.trim()]).toEqual([4, "changed"]);
    }
    expect([child.exitCode, child.signalCode]).toEqual([null, null]);
  } finally {
    child.kill("SIGKILL");
  }
});

test("a flagged process stays flagged while its core is contended, and clears once it eases", () => {
  const p = (t: number) => ({ procs: [stat(7, "node", 1, t, 10, 100)] });
  let snap = parseSample(at(1000, p(0)));
  const after = (up: number, ticks: number) => (snap = parseSample(at(up, p(ticks)), snap)).procs.get(7).hotFor;
  expect(after(1010, 800)).toBeNull(); // 0.8 of a core: not yet
  expect(after(1020, 1750)).toBeCloseTo(10); // 0.95
  expect(after(1030, 2550)).toBeCloseTo(20); // 0.8 keeps it
  expect(after(1040, 3150)).toBeNull(); // 0.6 clears it
});

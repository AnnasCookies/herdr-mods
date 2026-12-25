import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

// @ts-expect-error Herdr modules are plain JavaScript without TypeScript declarations.
import { deliverAnnotations } from "../mods/artifact-preview/annotation-send.js";

const marker = "PRIVATE_FIXTURE";
const local = "t17";
const remote = "studio/t10r";
const descriptor = (address = remote) => ({
  path: "/workspace/mock 'name'.html",
  machine: "laptop",
  kind: "html",
  pages: 1,
  title: marker,
  asset: marker,
  directory: marker,
  key: marker,
  text: marker,
  agents: [{ address, createdMs: 123, status: "idle", app: "codex", label: marker }],
});
const mark = {
  type: "box",
  id: "box-1",
  colour: "#012abc",
  page: 1,
  x: 0.2,
  y: 0.1,
  w: 0.4,
  h: 0.3,
  text: "Reduce the spacing",
  size: 2,
  resolved: false,
  images: [] as string[],
  surface: "document",
};
const state = {
  version: 1,
  view: "document",
  marks: [mark],
  edits: [{ id: "text-3", before: "before", after: "after", style: { fontWeight: "700" } }],
};
const term = (address = remote) => ({
  address,
  state: "live",
  created_ms: 123,
  status: { state: "idle", app: "codex" },
});
const ok = (reply: unknown) => ({ code: 0, stdout: JSON.stringify(reply) });

type Reply = { code: number | null; stdout: string };
type Runner = (args: string[], data?: Buffer) => Reply;
function rig(first = term(), last = first, reply = ok({ started: true }), custom = false) {
  const home = mkdtempSync(join(tmpdir(), "review agent-"));
  const root = join(home, ".local", "state", "herdr-review");
  const calls: string[][] = [];
  let lookups = 0;
  // No real core. Only the writer runs, under a temporary home with synthetic inputs.
  const hc: Runner = (args, data) => {
    calls.push(args);
    if (args[0] === "get") return ok(lookups++ ? last : first);
    if (args[0] === "send") return reply;
    const start = args.indexOf("sh");
    if (args[0] !== "exec" || start < 1 || !data) throw new Error("Unexpected call");
    const child = spawnSync("sh", args.slice(start + 1), {
      env: { HOME: home, PATH: process.env.PATH, ...(custom ? { XDG_STATE_HOME: join(home, "private state") } : {}) },
      cwd: home,
      encoding: "utf8",
      input: data,
      timeout: 5000,
    });
    return { code: child.status, stdout: child.stdout };
  };
  return { hc, calls, home, root };
}

const unit = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const dataUrl = (s: string) => "data:image/png;base64," + s;
function chunk(name: string, bytes: Buffer) {
  const result = Buffer.alloc(12 + bytes.length);
  result.writeUInt32BE(bytes.length);
  result.write(name, 4, "ascii");
  bytes.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, 8 + bytes.length)), 8 + bytes.length);
  return result;
}

const fileTests = test.skipIf(process.platform === "win32");

fileTests("remote agent receives only open feedback, explicit edits and private PNGs on its own machine", async () => {
  const r = rig();
  const review = {
    ...state,
    marks: [
      { ...mark, images: [dataUrl(unit)] },
      { ...mark, id: "box-2", text: marker, resolved: true, images: [dataUrl(unit)] },
    ],
  };
  expect(await deliverAnnotations(descriptor(), review, remote, r)).toEqual({ sent: true });
  expect(r.calls.map((a) => a[0])).toEqual(["get", "exec", "exec", "get", "send"]);
  const calls = r.calls.filter((args) => args[0] === "exec");
  for (const args of calls) expect(args.slice(0, 4)).toEqual(["exec", "--on", "studio", "--stdin"]);
  for (const sensitive of [mark.text, marker, unit, descriptor().path])
    expect(JSON.stringify(r.calls)).not.toContain(sensitive);
  const entries = readdirSync(r.root);
  expect(entries).toHaveLength(1);
  const folder = join(r.root, entries[0]!);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(readdirSync(folder).sort()).toEqual(["feedback.json", "image-1.png"]);
  for (const name of readdirSync(folder)) expect(statSync(join(folder, name)).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(folder, "image-1.png")).toString("base64")).toBe(unit);
  const raw = readFileSync(join(folder, "feedback.json"), "utf8");
  expect(raw).not.toContain(marker);
  expect(raw).not.toContain(unit);
  const data = JSON.parse(raw);
  expect(data.file).toEqual({ path: descriptor().path, kind: "html", machine: "laptop" });
  expect(data.edits).toEqual(state.edits);
  expect(data.marks).toHaveLength(1);
  expect(data.marks[0]).toMatchObject({ type: "box", w: mark.w, text: mark.text, images: ["image-1.png"] });
  const send = r.calls.at(-1)!;
  expect(send.slice(0, -1)).toEqual(["send", "--json", "--if", "idle", "--", remote]);
  expect(send.at(-1)).toContain(`/${entries[0]}/feedback.json`);
});

fileTests("a recipient with its own state folder keeps all feedback there", async () => {
  const r = rig(term(), term(), ok({ started: true }), true);
  await deliverAnnotations(descriptor(), state, remote, r);
  expect(readdirSync(join(r.home, "private state", "herdr-review"))).toHaveLength(1);
  expect(r.calls.at(-1)?.at(-1)).toContain("XDG_STATE_HOME");
});

fileTests("local agent gets a chunked attachment without a remote route or any source bytes", async () => {
  const r = rig(term(local));
  const original = Buffer.from(unit, "base64");
  const header = Buffer.from(original.subarray(16, 29));
  header.writeUInt32BE(1024, 0);
  header.writeUInt32BE(512, 4);
  // One filter byte then 1024 two-byte grey pixels per row. Disable compression to exercise chunking.
  const rows = Buffer.alloc(512 * (1 + 2 * 1024));
  const bytes = Buffer.concat([
    original.subarray(0, 8),
    chunk("IHDR", header),
    chunk("sRGB", Buffer.from([0])),
    chunk("pHYs", Buffer.alloc(9)),
    chunk("IDAT", deflateSync(rows, { level: 0 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const review = { ...state, marks: [{ ...mark, images: [dataUrl(bytes.toString("base64"))] }] };
  await deliverAnnotations(descriptor(local), review, local, r);
  const writes = r.calls.filter((args) => args[0] === "exec");
  expect(writes.length).toBeGreaterThan(2);
  for (const args of writes) expect(args).not.toContain("--on");
  expect(readFileSync(join(r.root, readdirSync(r.root)[0]!, "image-1.png")).equals(bytes)).toBe(true);
});

test("no destination fallback, no shell, no blocked agent and no address reuse", async () => {
  for (const target of [local, "studio/t99", "--force", "invalid/../t17", "studio/t17\n", ""]) {
    const r = rig();
    await expect(deliverAnnotations(descriptor(), state, target, r)).rejects.toThrow("chosen agent");
    expect(r.calls).toHaveLength(0);
  }
  for (const other of [
    { ...term(), address: local },
    { ...term(), state: "finished" },
    { ...term(), created_ms: 129 },
    { ...term(), status: { state: "idle", app: "shell" } },
    { ...term(), status: { state: "blocked", app: "codex" } },
    { ...term(), status: { state: "starting", app: "codex" } },
  ]) {
    const r = rig(other);
    await expect(deliverAnnotations(descriptor(), state, remote, r)).rejects.toThrow("chosen agent");
    expect(r.calls.map((a) => a[0])).toEqual(["get"]);
  }
});

fileTests("a recipient change during the write suppresses every send", async () => {
  const r = rig(term(), { ...term(), created_ms: 124 });
  await expect(deliverAnnotations(descriptor(), state, remote, r)).rejects.toThrow("chosen agent");
  expect(r.calls.map((a) => a[0])).toEqual(["get", "exec", "get"]);
});

test("malformed data and completed-only feedback never leave this computer", async () => {
  const r = rig();
  for (const bad of [
    { ...state, marks: [{ ...mark, resolved: true }], edits: [] },
    { ...state, edits: [{ ...state.edits[0], document: marker }] },
    { ...state, marks: [{ ...mark, images: ["data:text/plain;base64,QQ=="] }] },
    { ...state, marks: [{ ...mark, images: [dataUrl(unit + "!")] }] },
    { ...state, marks: [{ ...mark, page: 2 }] },
  ])
    await expect(deliverAnnotations(descriptor(), bad, remote, r)).rejects.toThrow();
  expect(r.calls).toHaveLength(0);
});

test("an old attachment cannot smuggle text, a colour profile, EXIF or bytes after IEND", async () => {
  const r = rig();
  const png = Buffer.from(unit, "base64");
  const extra = ["tEXt", "iTXt", "eXIf", "iCCP"].map((kind) =>
    Buffer.concat([png.subarray(0, 33), chunk(kind, Buffer.from(marker)), png.subarray(33)]),
  );
  for (const bytes of [png.subarray(0, -1), Buffer.concat([png, Buffer.from(marker)]), ...extra]) {
    const review = { ...state, marks: [{ ...mark, images: [dataUrl(bytes.toString("base64"))] }] };
    await expect(deliverAnnotations(descriptor(), review, remote, r)).rejects.toThrow("metadata");
  }
  expect(r.calls).toHaveLength(0);
});

fileTests("a shortcut or truncated transfer fails before notification", async () => {
  const r = rig();
  const other = join(r.home, "elsewhere");
  mkdirSync(other);
  symlinkSync(other, join(r.home, ".local"));
  await expect(deliverAnnotations(descriptor(), state, remote, r)).rejects.toThrow("store");
  expect(readdirSync(other)).toEqual([]);
  const short = rig();
  const hc: Runner = (args, data) => short.hc(args, data?.subarray(0, 4));
  await expect(deliverAnnotations(descriptor(), state, remote, { hc })).rejects.toThrow("store");
  for (const sender of [short, r]) expect(sender.calls.map((a) => a[0])).not.toContain("send");
});

fileTests("private CLI errors never enter browser errors and an ambiguous send is never retried", async () => {
  for (const reply of [{ code: 1, stdout: marker }, { code: 0, stdout: marker }, ok({ sent: false })]) {
    const r = rig(term(), term(), reply);
    const result = await deliverAnnotations(descriptor(), state, remote, r).catch((e: Error) => e);
    expect(result.safeMessage).toContain("not confirmed");
    expect(result.message).not.toContain(marker);
    expect(r.calls.filter((a) => a[0] === "send")).toHaveLength(1);
  }
});

import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
// @ts-expect-error TS7016: Herdr mods ship as plain JavaScript.
import { runBridge } from "../mods/artifact-preview/annotation-bridge.js";
// @ts-expect-error TS7016: Herdr mods ship as plain JavaScript.
import { createAnnotationServer } from "../mods/artifact-preview/annotation-server.js";

const mod = join(import.meta.dir, "..", "mods", "artifact-preview");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const url = (bytes: Buffer) => "data:image/png;base64," + bytes.toString("base64");
const fileTest = test.skipIf(process.platform === "win32");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "annotation-bridge-"));
  const directory = join(root, "annotations");
  const asset = join(root, "source.html");
  writeFileSync(asset, "<h1>Example</h1>");
  mkdirSync(directory, { mode: 0o700 });
  const file = {
    key: "f".repeat(40),
    revision: "html-1280",
    name: "example.html",
    title: "Example",
    kind: "html",
    page: 1,
    pages: 1,
    width: 1280,
    path: "/work/example.html",
    machine: null,
    asset,
    directory,
    agents: [{ address: "t1", label: "Example", status: "idle", createdMs: 1 }],
    initial: { version: 1, view: "picture", marks: [], edits: [] },
  };
  const mark = {
    type: "box",
    id: "one",
    colour: "#714de0",
    size: 3,
    resolved: false,
    text: "Remark",
    x: 0.1,
    y: 0.1,
    w: 0.5,
    h: 0.25,
    page: 1,
    surface: "picture",
    images: [] as string[],
  };
  const state = {
    ...file.initial,
    marks: [mark],
    edits: [{ id: "text-0", before: "Example", after: "New", style: { fontSize: "20px" } }],
  };
  const action = (native: object, options = {}) => runBridge({ ...file, native }, options);
  return { file, mark, root, action, state };
}

fileTest(
  "native and browser share a content-bound review, including edits and screenshots, without stale writes",
  async () => {
    const { file, mark, action, state } = fixture();
    const first = await action({ op: "load" });
    expect(first).toMatchObject({ ok: true, saved: false, state: file.initial });
    expect(readdirSync(file.directory)).toEqual([]);
    const browser = await createAnnotationServer(file);
    const { origin, hash } = new URL(browser.url);
    const headers = { Authorization: "Bearer " + hash.slice(1), "Content-Type": "application/json" };
    const saveWeb = (value: object) =>
      fetch(origin + "/api/save", { method: "POST", headers, body: JSON.stringify({ state: value }) });
    try {
      const initial = { ...state, marks: [{ ...mark, images: [url(png)] }] };
      expect((await saveWeb(initial)).status).toBe(200);
      await expect(action({ op: "save", tag: first.tag, state })).rejects.toThrow("Another editor");
      const loaded = await action({ op: "load" });
      expect(loaded.saved).toBe(true);
      expect(loaded.state.edits).toEqual(state.edits);
      expect(loaded.state.marks[0].images[0]).toMatch(/^[a-f0-9]{64}\.png$/);
      expect(JSON.stringify(loaded)).not.toContain("base64");
      const saved = await action({ op: "save", tag: loaded.tag, state: { ...loaded.state, view: "document" } });
      expect(saved.saved).toBe(true);
      expect(saved.tag).not.toBe(loaded.tag);
      expect((await saveWeb(initial)).status).toBe(409);
      const reopened = await createAnnotationServer(file);
      try {
        const second = new URL(reopened.url);
        const read = await fetch(second.origin + "/api/document", {
          headers: { Authorization: "Bearer " + second.hash.slice(1) },
        });
        expect(await read.json()).toMatchObject({ state: { ...initial, view: "document" }, saved: true });
      } finally {
        await reopened.stop();
      }
      expect(readFileSync(file.asset, "utf8")).toBe("<h1>Example</h1>");
    } finally {
      await browser.stop();
    }
  },
);

fileTest("a different document or viewport cannot receive another review, even before the first save", async () => {
  const { file, action, state } = fixture();
  const { tag } = await action({ op: "load" });
  for (const changes of [{ revision: "html-900" }, { key: "b".repeat(40) }]) {
    await expect(runBridge({ ...file, ...changes, native: { op: "save", tag, state } })).rejects.toThrow("document");
  }
  writeFileSync(file.asset, "<h1>Other</h1>");
  for (const op of ["save", "send", "export", "attach", "paste"]) {
    await expect(action({ op, tag, state })).rejects.toThrow("document");
  }
  expect(readdirSync(file.directory)).toEqual([]);
});

function privateChunk() {
  const bytes = Buffer.from("Comment\0PRIVATE_MARKER");
  const chunk = Buffer.alloc(bytes.length + 12);
  chunk.writeUInt32BE(bytes.length);
  chunk.write("tEXt", 4);
  bytes.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

fileTest(
  "attachments keep only bounded image pixels, with private permissions and no client-controlled paths",
  async () => {
    const { file, root, action, state, mark } = fixture();
    const { tag } = await action({ op: "load" });
    const source = join(root, "screen shot.png");
    writeFileSync(source, privateChunk());
    const { image } = await action({ op: "attach", tag, state, path: source });
    const dir = join(file.directory, "attachments");
    const path = join(dir, image);
    expect(image).toMatch(/^[a-f0-9]{64}\.png$/);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path).includes("PRIVATE_MARKER")).toBe(false);
    expect(readFileSync(source).includes("PRIVATE_MARKER")).toBe(true);
    expect((await action({ op: "attach", tag, state, path: source })).image).toBe(image);
    const use = (filename: string) =>
      action({ op: "save", tag, state: { ...state, marks: [{ ...mark, images: [filename] }] } });
    await expect(use("../source.html")).rejects.toThrow();
    await expect(use(url(png))).rejects.toThrow();
    const link = join(root, "link");
    symlinkSync(source, link);
    await expect(action({ op: "attach", tag, path: link })).rejects.toThrow();
    await expect(action({ op: "attach", tag, path: file.asset })).rejects.toThrow();
    writeFileSync(path, "different");
    await expect(use(image)).rejects.toThrow("changed");
  },
);

test.skipIf(!Bun.Image || process.platform === "win32")("a chosen JPEG or WebP is decoded to a clean PNG", async () => {
  const { file, root, action } = fixture();
  const { tag } = await action({ op: "load" });
  for (const type of ["jpeg", "webp"] as const) {
    const path = join(root, "example." + type);
    writeFileSync(path, await new Bun.Image(png)[type]().buffer());
    const { image } = await action({ op: "attach", tag, path });
    const data = readFileSync(join(file.directory, "attachments", image));
    expect(data.subarray(0, 8)).toEqual(png.subarray(0, 8));
    expect(await new Bun.Image(data).metadata()).toMatchObject({ format: "png", width: 1, height: 1 });
  }
});

fileTest(
  "send and export expand the chosen image from its digest, never starting a browser or a live agent",
  async () => {
    const { file, root, mark, action, state } = fixture();
    const { tag } = await action({ op: "load" });
    const path = join(root, "one.png");
    writeFileSync(path, png);
    const { image } = await action({ op: "attach", tag, path });
    const full = {
      ...state,
      marks: [{ ...mark, images: [url(readFileSync(join(file.directory, "attachments", image)))] }],
    };
    const compact = { ...state, marks: [{ ...mark, images: [image] }] };
    let sent = 0,
      copied = 0;
    const options = {
      deliver(d: unknown, value: unknown, address: string) {
        sent++;
        expect(address).toBe("t1");
        expect(value).toEqual(full);
        return { sent: true };
      },
      copy(d: unknown, value: unknown, source: Buffer, folder: string) {
        copied++;
        expect(value).toEqual(full);
        expect(folder).toBe(root);
        expect(source.toString("utf8")).toBe("<h1>Example</h1>");
        return { path: join(root, "copy.html") };
      },
    };
    expect(await action({ op: "send", tag, state: compact, address: "t1" }, options)).toEqual({ ok: true, sent: true });
    const newer = await action({ op: "save", tag, state });
    await expect(action({ op: "send", tag, state: compact, address: "t1" }, options)).rejects.toThrow("Another editor");
    expect(await action({ op: "export", tag, state: compact, folder: root }, options)).toEqual({
      ok: true,
      path: join(root, "copy.html"),
    });
    expect([sent, copied]).toEqual([1, 1]);
    expect((await action({ op: "load" })).tag).toBe(newer.tag);
  },
);

test.skipIf(process.platform !== "linux")(
  "the CLI touches only a simulated clipboard on paste and never prints image or invalid input data",
  async () => {
    const { file, root } = fixture();
    const launch = join(file.directory, "launch-" + "a".repeat(24) + ".json");
    const request = join(root, "arguments");
    writeFileSync(join(root, "image"), png);
    const run = (native: object, env: Record<string, string> = {}) => {
      writeFileSync(launch, JSON.stringify({ ...file, native }), { mode: 0o600 });
      const result = spawnSync(process.execPath, ["--no-env-file", join(mod, "annotation-bridge.js"), launch], {
        cwd: root,
        env: { PATH: root, HOME: root, ...env },
        encoding: "utf8",
        timeout: 12000,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).not.toContain(file.path);
      expect(result.stdout).not.toContain("PRIVATE_MARKER");
      expect(result.stdout).not.toContain("base64");
      expect(result.stdout.trim().split("\n")).toHaveLength(1);
      return JSON.parse(result.stdout);
    };
    for (const program of ["wl-paste", "xclip"]) {
      writeFileSync(join(root, program), '#!/bin/sh\nprintf "%s" "$*" > arguments\n/bin/cat image\n', { mode: 0o700 });
    }
    const { tag } = run({ op: "load" });
    expect(existsSync(request)).toBe(false);
    expect(run({ op: "paste", tag }, { WAYLAND_DISPLAY: "sample" }).image).toMatch(/^[a-f0-9]{64}\.png$/);
    expect(readFileSync(request, "utf8")).toBe("--no-newline --type image/png");
    expect(run({ op: "paste", tag }, { DISPLAY: ":999" }).ok).toBe(true);
    expect(readFileSync(request, "utf8")).toBe("-selection clipboard -target image/png -out");
    expect(run({ op: "paste", tag })).toMatchObject({ ok: false });
    expect(run({ op: "attach", tag, path: join(root, "PRIVATE_MARKER") })).toMatchObject({ ok: false });
  },
  20000,
);

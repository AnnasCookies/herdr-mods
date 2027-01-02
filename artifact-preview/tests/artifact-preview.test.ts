import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { linkTarget, parseList } from "../mods/artifact-preview/artifacts.js";
import { FIRST_TAB } from "../mods/artifact-preview/config.js";
import { boardBase, boardList, isBoardUrl, LINK_RECORDS_SCRIPT, parseRecord, parseRecords } from "../mods/artifact-preview/links.js";
import { externalRefs, stageBoardHtml, stageHtml } from "../mods/artifact-preview/render.js";
import { canSend } from "../mods/artifact-preview/route.js";

const mod = join(import.meta.dir, "..", "mods", "artifact-preview");
const board = "https://board.example";
const page = board + "/files/report.html";

test("recent files and terminal clicks use the terminal folder without an agent hook", () => {
  expect(FIRST_TAB).toBe("recent");
  const source = { cwd: "/work", machine: null };
  const rows = parseList("15\t52\t./report.html\n", source.cwd);
  expect(rows[0].path).toBe("/work/report.html");
  expect(linkTarget({ raw: "./report.html:2" }, source)).toEqual({ path: rows[0].path, machine: null });
  expect(linkTarget({ raw: "./app.ts" }, source)).toBeNull();
});

test("raw terminal links decode once while a verified path keeps its literal name", () => {
  const source = { machine: "studio", cwd: "/work" };
  expect(linkTarget({ raw: "/reports/File%20finder.html" }, source)).toEqual({ path: "/reports/File finder.html", machine: "studio" });
  expect(linkTarget({ raw: "file:///D:/reports/Jos%C3%A9%20notes.pdf:7" }, source)?.path).toBe("D:/reports/José notes.pdf");
  expect(linkTarget({ raw: "x%2520y.png" }, source)?.path).toBe("/work/x%20y.png");
  expect(linkTarget({ raw: "x%20y.png", path: "/work/x%20y.png" }, source)?.path).toBe("/work/x%20y.png");
  for (const raw of ["%2e%2e/page.html", "bad%2Fpath.html", "bad%5Cpath.md", "%00.png", "%c3.pdf"]) {
    expect(linkTarget({ raw }, source)).toBeNull();
  }
});

test("the default configuration ignores board links and addresses left in shared state", () => {
  expect(boardBase(board)).toBeNull();
  expect(boardList(board)).toEqual([]);
  expect(isBoardUrl(page)).toBe(false);
  expect(isBoardUrl("null/files/report.html")).toBe(false);
  expect(parseRecord(JSON.stringify({ v: 1, harness: "pi", links: [{ url: page }] }))).toBeNull();
});

test("without a board, list, fetch and push stop before running any program", async () => {
  // Run the real feed methods with a private stand-in for Herdr. Shared state imitates an
  // earlier installation that had both a board and automatic uploads switched on.
  const folder = mkdtempSync(join(tmpdir(), "preview-offline-"));
  for (const file of ["feeds", "host", "wire", "config", "artifacts", "review", "scripts", "links", "board"]) {
    const source = readFileSync(join(mod, file + ".js"), "utf8");
    writeFileSync(join(folder, file + ".js"), source.replace('from "herdr"', 'from "./herdr.js"'));
  }
  writeFileSync(join(folder, "kit.js"), "export const onScreen = () => true;");
  writeFileSync(join(folder, "herdr.js"), `
    export const checking = () => false, window = () => ({}), calls = [];
    export const agents = null, appHome = null, focused = null, panes = null, terminals = null;
    export const notify = null, setShared = null, spaces = () => [];
    export const exec = (...args) => calls.push(args);
    export const shared = (k) => k.endsWith(".autopush") ? { "/s1": 1 } : "https://board.example";
  `);
  const { feeds } = await import(join(folder, "feeds.js"));
  const { calls } = await import(join(folder, "herdr.js"));
  const view = Object.create(feeds);
  view.initFeeds();
  view.current = { path: "/work/report.html" };
  view.shown = { kind: "html", size: 123 };
  expect(view.canPush()).toBe(false);
  expect(view.told()).toBe(false);
  expect(view.autoSpaces()).toEqual({});
  view.refreshBoard({ spawn() { throw new Error("Unexpected board request"); } }, true);
  await expect(view.fetchBoard(page)).rejects.toThrow("configured board");
  await expect(view.sendToBoard(view.current)).rejects.toThrow("No board configured");
  expect(calls).toEqual([]);
});

test("only a configured origin enables its own board files", async () => {
  const config = readFileSync(join(mod, "config.js"), "utf8");
  for (const address of [board + "/", board + "/other", "http://board.example:70000", "file:///work"]) {
    const folder = mkdtempSync(join(tmpdir(), "preview-board-"));
    copyFileSync(join(mod, "links.js"), join(folder, "links.js"));
    writeFileSync(join(folder, "config.js"), config.replace("BOARD_ORIGIN = null", "BOARD_ORIGIN = " + JSON.stringify(address)));
    const links = await import(join(folder, "links.js"));
    expect(links.isBoardUrl(page)).toBe(address === board + "/");
    expect(links.isBoardUrl("https://board.example.invalid/files/report.html")).toBe(false);
    expect(links.isBoardUrl(board + "/files/../report.html")).toBe(false);
  }
});

test.skipIf(!Bun.which("sh"))("an optional link record is read from the machine's state folder", () => {
  const state = mkdtempSync(join(tmpdir(), "preview-links-"));
  const dir = join(state, "herdr", "artefact-links");
  const run = (signature: string) => {
    const result = spawnSync("sh", ["-c", LINK_RECORDS_SCRIPT, "sh", signature], {
      env: { ...process.env, HOME: state, XDG_STATE_HOME: state }, encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    return parseRecords(result.stdout, (line: string) => Buffer.from(line, "base64").toString("utf8"));
  };
  expect(run("").records).toEqual([]);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pi-0123456789abcdef01234567.json"), JSON.stringify({
    v: 1, harness: "pi", cwd: "/work", terminal: "t10r", updatedAt: "2026-10-01T11:15:00Z",
    links: [{ path: "/work/report.html", label: "Report", at: "2026-10-01T11:15:00Z" }],
  }));
  const result = run("");
  expect(result.records[0].terminal).toBe("t10r");
  expect(result.records[0].links[0].target).toBe("/work/report.html");
  expect(run(result.sig)).toEqual({ same: true });
});

test("staging preserves embedded images and places the board restrictions first", () => {
  const body = '<img src="data:image/png;base64,' + "A".repeat(1048576) + '"><img src="chart.png">';
  const html = "<html><head></head><body>" + body;
  expect(externalRefs(html)).toEqual({ count: 0, hosts: [], relative: 1 });
  expect(stageHtml(html, "/work")).toContain('<base href="file:///work/">');
  expect(stageHtml(html, null)).toEndWith(body);
  const staged = stageBoardHtml(html, page);
  expect(staged).toStartWith('<meta charset="utf-8"><meta http-equiv="Content-Security-Policy"');
  expect(staged).toEndWith(body);
});

test("feedback cannot be sent to a shell or an agent waiting at a prompt", () => {
  const agents = [{ address: "t1", status: "blocked" }, { address: "t2", status: "idle" }];
  expect(canSend("t3", agents).ok).toBe(false);
  expect(canSend("t1", agents).ok).toBe(false);
  expect(canSend("t2", agents).ok).toBe(true);
});

test("remote HTML carries the local file restriction, and the asset hint strips URL credentials", () => {
  const page = stageHtml('<!doctype html><script src="file:///work/other.js"></script><head></head>', null);
  expect(page.indexOf('Content-Security-Policy')).toBeGreaterThan(0);
  expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('file:///work'));
  const authority = ["sample", "private-marker"].join(":") + "@" + "assets.example";
  expect(externalRefs('<img src="https://' + authority + '/sample">').hosts).toEqual(["assets.example"]);
});

test("feedback cannot silently switch to another agent or include unselected text", async () => {
  const { resolveTarget } = await import("../mods/artifact-preview/route.js");
  const { rangeAnchor, quoteAnchor, toBatch } = await import("../mods/artifact-preview/review.js");
  expect(resolveTarget({ target: "t1" }, [{ address: "t2" }], { agent: "t2" }).address).toBeNull();
  const s = "marker sample marker";
  for (const anchor of [rangeAnchor(s, 7, 13), quoteAnchor(s, "sample")]) {
    expect(anchor.quote).toBe("sample");
    expect(JSON.stringify(anchor)).not.toContain("marker");
    const old = { ...anchor, prefix: "marker", suffix: "marker" };
    const batch = toBatch({ items: [{ id: "first", type: "comment", text: "note", anchor: old }], file: { path: "/work/example" } }, 1);
    expect(JSON.stringify(batch)).not.toContain("marker");
  }
});

test("Windows drive links retain their volume and use a local base URL", () => {
  expect(linkTarget({ path: String.raw`D:\docs\win.html` }, { cwd: "C:/temp" }))
    .toEqual({ path: "D:/docs/win.html", machine: null });
  expect(linkTarget({ raw: String.raw`reports\plot.png` }, { cwd: String.raw`D:\work` })?.path).toBe("D:/work/reports/plot.png");
  expect(stageHtml("<head></head>", String.raw`D:\work\Q&A folder`)).toContain('<base href="file:///D:/work/Q%26A%20folder/">');
  expect(stageHtml("<head></head>", "/")).toContain('<base href="file:///">');
});

test.skipIf(process.platform !== "win32")("Windows helpers browse and read a synthetic file without a Unix shell", () => {
  const dir = mkdtempSync(join(tmpdir(), "preview-win-"));
  const input = join(dir, "sample & spaces.html");
  const page = "<h1>Sample</h1>";
  writeFileSync(input, page);
  const run = (op: string, path: string, ...args: string[]) => spawnSync(process.execPath, [
    "--no-env-file", join(mod, "windows.js"), op, Buffer.from(path).toString("base64"), ...args,
  ], { cwd: dir, encoding: "utf8", timeout: 10000 });
  expect(run("recent", dir).stdout).toContain("sample & spaces.html");
  expect(run("dir", dir).stdout).toContain("sample & spaces.html");
  expect(run("stat", input).status).toBe(0);
  expect(run("chunk", input, "0", String(page.length)).stdout).toBe(Buffer.from(page).toString("base64"));
  expect(run("stat", "relative-path.html").status).not.toBe(0);
  expect(run("stat", input + ":stream").status).not.toBe(0);
});

test("HTML limits are whole MiB and independent of editing and automatic publication", async () => {
  const { htmlLimit, DEFAULT_HTML_MIB, MAX_TEXT_BYTES, INLINE_HTML_BYTES } = await import("../mods/artifact-preview/artifacts.js");
  const { boardLimit, autoSafe, MAX_AUTO_BYTES } = await import("../mods/artifact-preview/board.js");
  expect(DEFAULT_HTML_MIB).toBe(128);
  expect([1, " 81 ", 128, 512].map(htmlLimit)).toEqual([1, 81, 128, 512]);
  for (const value of [0, -1, 513, "125MB", "8.5", true, 2.5, NaN, Infinity, [128]]) expect(htmlLimit(value)).toBeNull();
  expect(MAX_TEXT_BYTES).toBe(1024 ** 2);
  expect(INLINE_HTML_BYTES).toBe(8 * 1024 ** 2);
  expect(boardLimit("html", 128)).toBe(128 * 1024 ** 2);
  expect(boardLimit("html", 512)).toBe(200 * 1024 ** 2);
  expect(boardLimit("pdf", 128)).toBe(25 * 1024 ** 2);
  expect(MAX_AUTO_BYTES).toBe(10 * 1024 ** 2);
  expect(autoSafe("/reports/report.html", 84_468_871)).toBe(false);
});

test("interactive report chunks stay private, ordered and bounded without a real link", async () => {
  const { appendReport } = await import("../mods/artifact-preview/report-transfer.js");
  const { REPORT_HEADER } = await import("../mods/artifact-preview/render.js");
  const home = mkdtempSync(join(tmpdir(), "preview report-"));
  const dir = join(home, "data", "artifact-preview", "reports");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const part = join(dir, ".pending.1234567890");
  writeFileSync(part, "", { mode: 0o600 });
  const arg = ["studio", Buffer.from("/work/report.html").toString("base64"), part, "0", "4"];
  const original = process.cwd();
  try {
    process.chdir(home);
    const load = (args: string[], value = "demo") => appendReport(args, () => Buffer.from(value));
    expect(() => load(arg, "bad")).toThrow();
    expect(() => load(["--help", ...arg.slice(1)])).toThrow();
    expect(() => load([...arg.slice(0, 2), join(home, "outside"), "0", "4"])).toThrow();
    expect(() => load([...arg.slice(0, 3), "0", "4194305"])).toThrow();
    expect(readFileSync(part).length).toBe(0);
    load(arg);
    expect(() => load(arg)).toThrow();
    load([...arg.slice(0, 3), "4", "4"], "page");
    expect(readFileSync(part, "utf8")).toBe(REPORT_HEADER + "demopage");
    expect(REPORT_HEADER).toContain("Content-Security-Policy");
  } finally { process.chdir(original); }
});

test("Herdr transport preserves paths, link records and arbitrary file bytes", async () => {
  const { checkTransport, encodeText, decodeText, encodeBytes, utf8Text } = await import("../mods/artifact-preview/wire.js");
  expect(checkTransport).not.toThrow();
  for (const text of ["", "/project/deliverables/monthly-handoff.html", "D:\\résumé 100%\\図.pdf", "x".repeat(4095) + "💡", JSON.stringify({ title: "一\n'&" })]) {
    const encoded = Buffer.from(text, "utf8").toString("base64");
    expect(encodeText(text)).toBe(encoded);
    expect(decodeText(encoded)).toBe(text);
    expect(utf8Text(new Uint8Array(Buffer.from(text)))).toBe(text);
  }
  const raw = Uint8Array.from({ length: 8205 }, (_, i) => i % 256);
  expect(encodeBytes(raw)).toBe(Buffer.from(raw).toString("base64"));
  expect(() => decodeText("////")).toThrow();
});

test("binary staging preserves complete files and refuses bad lengths or unreserved names", async () => {
  const { decodeCache } = await import("../mods/artifact-preview/windows.js");
  const home = mkdtempSync(join(tmpdir(), "binary-cache-"));
  const cache = join(home, "data", "artifact-preview");
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const from = join(cache, ".pending.1234567890");
  const to = join(cache, "0123456789ab0123456789ab.png");
  const raw = Buffer.alloc(4 * 1024 ** 2 + 1, 0x89);
  raw[0] = 0;
  raw[raw.length - 1] = 255;
  writeFileSync(from, raw.toString("base64"), { mode: 0o600 });
  const before = process.cwd();
  try {
    process.chdir(home);
    expect(() => decodeCache(from, to, raw.length + 10)).toThrow();
    expect(() => decodeCache(from, to, raw.length + 1)).toThrow();
    expect(() => decodeCache(from, join(home, "outside"), raw.length)).toThrow();
    expect(() => decodeCache(to, from, raw.length)).toThrow();
    decodeCache(from, to, raw.length);
    expect(readFileSync(from).equals(raw)).toBe(true);
  } finally { process.chdir(before); }
});

test("a 120605-byte Markdown batch survives the platform writer once, including Unicode and blank lines", async () => {
  const { toBatch, MAX_BATCH_BYTES, MAX_ENCODED_BATCH_BYTES, utf8Bytes } = await import("../mods/artifact-preview/review.js");
  const { WRITE_BATCH_SCRIPT } = await import("../mods/artifact-preview/scripts.js");
  const { encodeText } = await import("../mods/artifact-preview/wire.js");
  const { hunks } = await import("../mods/artifact-preview/diff.js");
  const home = mkdtempSync(join(tmpdir(), "preview-feedback-"));
  const stamp = "2026-12-01T10:10:00Z";
  const item = { id: "e1", type: "edit", before: "", beforeLines: [], after: "" };
  const review = { file: { path: join(home, "report.md"), kind: "markdown" }, items: [item] };
  const body = () => JSON.stringify(toBatch(review, 1, stamp));
  item.after = "# Status\r\n" + "– 📌\n\n".repeat(6500);
  item.after += "x".repeat(120605 - utf8Bytes(body()));
  const exact = body();
  expect(Buffer.byteLength(exact)).toBe(120605);
  const result = hunks("", item.after);
  expect(result.hunks).toHaveLength(1);
  expect(result.hunks[0].after === item.after).toBe(true);
  const older = { ...item, afterLines: item.after.split("\n") };
  expect(JSON.stringify(toBatch({ ...review, items: [older] }, 1, stamp)) === exact).toBe(true);
  expect(older.afterLines.length).toBeGreaterThan(5000);
  const encoded = encodeText(exact);
  const env = { ...process.env, XDG_STATE_HOME: home };
  const id = encodeText("sample");
  const send = (input: string) => {
    if (process.platform === "win32") {
      const stage = join(home, ".pending.1234567890");
      writeFileSync(stage, input);
      return spawnSync(process.execPath, ["--no-env-file", join(mod, "windows.js"), "transfer",
        stage, "", WRITE_BATCH_SCRIPT, id, "1"], { env, cwd: home, encoding: "utf8", timeout: 12000 });
    }
    return spawnSync("sh", ["-c", WRITE_BATCH_SCRIPT, "sh", id, "1"], { input, env, cwd: home, encoding: "utf8", timeout: 12000 });
  };
  const sent = send(encoded);
  expect(sent.status).toBe(0);
  const dir = join(home, "herdr-review", "sample");
  expect(readFileSync(join(dir, "batch-1.json"), "utf8") === exact).toBe(true);
  expect(MAX_ENCODED_BATCH_BYTES).toBe(4 * Math.ceil(MAX_BATCH_BYTES / 3));
  expect(send(encodeText("x".repeat(MAX_BATCH_BYTES + 1))).status).not.toBe(0);
  expect(readdirSync(dir)).toEqual(["batch-1.json"]);
}, 20000);

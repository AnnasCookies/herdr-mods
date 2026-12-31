import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
  for (const file of ["feeds", "host", "config", "artifacts", "review", "scripts", "links", "board"]) {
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

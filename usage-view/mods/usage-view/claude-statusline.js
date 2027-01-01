// Optional Bun command for Claude Code. Herdr never runs it.
// Keep only the public quota fields documented at https://code.claude.com/docs/en/statusline.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { isObject, isPct } from "./usage.js";

function previous(file) {
  let fd;
  try {
    if (lstatSync(file).isSymbolicLink()) throw new Error("Linked snapshot");
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 65536) throw new Error("Invalid snapshot");
    const data = JSON.parse(readFileSync(fd, "utf8"));
    if (!isObject(data) || Object.keys(data).length !== 1 || !Array.isArray(data.anthropic?.windows)) {
      throw new Error("Unrecognised snapshot");
    }
    return data.anthropic;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function save(at, windows) {
  const win32 = process.platform === "win32";
  const state = process.env.XDG_STATE_HOME || (win32 && process.env.LOCALAPPDATA) || join(process.env.HOME || homedir(), ".local", "state");
  if (!isAbsolute(state)) throw new Error("Relative state folder");
  const dir = join(state, "herdr-usage");
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const folder = lstatSync(dir);
  if (!folder.isDirectory() || (!win32 && (folder.uid !== process.getuid() || (folder.mode & 0o022)))) throw new Error("Expected a directory");
  const file = join(dir, "claude.json");
  const last = previous(file);
  // Claude Code redraws the status line between requests. The same figures do not prove a new reading.
  if (last && JSON.stringify(last.windows) === JSON.stringify(windows)) return;
  const tmp = join(dir, ".usage-" + crypto.randomUUID());
  writeFileSync(tmp, JSON.stringify({ anthropic: { at, windows } }), { flag: "wx", mode: 0o600 });
  try {
    renameSync(tmp, file);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
}

async function statusLine() {
  const data = [];
  let size = 0;
  for await (const chunk of Bun.stdin.stream()) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error("Oversized input");
    data.push(chunk);
  }
  const { rate_limits } = JSON.parse(Buffer.concat(data).toString("utf8"));
  const at = Date.now();
  const windows = [];
  for (const [key, lengthMinutes] of [["five_hour", 300], ["seven_day", 10080]]) {
    const limit = rate_limits?.[key];
    if (!limit) continue;
    const { used_percentage: usedPct, resets_at: reset } = limit;
    if (!isPct(usedPct) || !Number.isSafeInteger(reset) || reset * 1000 > at + 35 * 86400000) throw new Error("Invalid quota");
    if (reset * 1000 <= at) continue;
    windows.push({ lengthMinutes, usedPct, resetsAt: new Date(reset * 1000).toISOString() });
  }
  if (!windows.length) return "Claude";
  save(at, windows);
  return windows.map((w) => (w.lengthMinutes === 300 ? "5h " : "7d ") + Math.round(w.usedPct) + "%").join(" · ");
}

try {
  console.log(await statusLine());
} catch {
  // Parser errors can quote private status line fields.
  console.error("Usage could not save Claude limits. Check the input and herdr-usage/claude.json.");
  process.exitCode = 1;
}

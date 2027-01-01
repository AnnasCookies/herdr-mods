// Use the native runtime on a Windows host, including a linked computer with
// no Unix shell. No project file or user-supplied string is evaluated as code.
export const WIN_FILES = String.raw`
import { env } from "node:process";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, delimiter } from "node:path";
import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
const home = homedir();
const state = env.XDG_STATE_HOME || env.LOCALAPPDATA || join(home, ".local", "state");
const quota = join(state, "herdr-usage");
const trusted = (env.PATH || "").split(delimiter).filter(p => isAbsolute(p) && !/node_modules/i.test(p)).join(delimiter);
const installed = () => ["claude", "codex", "agy", "grok"].filter(name => Bun.which(name, { PATH: trusted }));
function bounded(file, limit = 65536) {
  if (!isAbsolute(file) || file.startsWith("\\\\")) process.exit(3);
  let fd;
  try {
    const dir = lstatSync(dirname(file)), item = lstatSync(file);
    if (dir.isSymbolicLink() || item.isSymbolicLink()) process.exit(2);
    if (!dir.isDirectory() || !item.isFile()) process.exit(3);
    fd = openSync(file, "r");
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > limit) process.exit(4);
    const bytes = Buffer.alloc(st.size);
    if (readSync(fd, bytes, 0, st.size, 0) !== st.size) process.exit(3);
    return bytes.toString("utf8").replace(/^\uFEFF/, "").trim();
  } catch (e) {
    if (e.code === "ENOENT") return null;
    process.exit(3);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
`;

export const WIN_MODELS = WIN_FILES + String.raw`
try {
  const root = env.XDG_CONFIG_HOME || join(home, ".config");
  const text = bounded(join(root, "crewdesk", "models.json"));
  if (text === null) process.exit(3);
  console.log(JSON.stringify({ config: JSON.parse(text), installed: installed() }));
} catch { process.exit(2); }
`;

// Win32 does not provide uid or Unix mode bits. Use regular files in the
// user's profile and reject links before reading or replacing quota files.
export function windowsCall(program, args, machine, timeout, cwd) {
  const options = { on: machine, timeout };
  if (!machine && cwd) options.cwd = cwd;
  return ["bun.exe", ["--no-env-file", "-e", program, ...args], options];
}

export function missingShell(message) {
  return /(?:not found|cannot find|could not find|no such file|os error 2\b|ENOENT)/i.test(String(message ?? ""));
}

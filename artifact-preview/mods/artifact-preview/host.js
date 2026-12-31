// What the view and its feeds share with the machines: running a script on one, the terminal in
// front, and the names of things.
import { agents, appHome, exec, focused, panes, shared, spaces, terminals, window } from "herdr";
import { Buffer } from "buffer";
import { createHash } from "crypto";
import { boardBase, boardList, isBoardUrl, nameOf, harnessOf } from "./links.js";
import { cacheSafe } from "./board.js";

export const NAME = "artifact-preview";
export const CACHE = `data/${NAME}`;
export const enc = (value) => Buffer.from(String(value), "utf8").toString("base64");
export const sha1 = (s) => String(createHash("sha1").update(s).digest("hex"));
/** `fs/promises` here has no rename. Both paths are ones this view created. */
export const PROMOTE_SCRIPT = `a=$(printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D); b=$(printf %s "$2" | base64 -d 2>/dev/null || printf %s "$2" | base64 -D); [ ! -L "$a" ] && [ -f "$a" ] && [ ! -L "$b" ] && [ ! -d "$b" ] && chmod 600 "$a" && mv "$a" "$b"`;

/** Local commands start in the app home. A remote `exec` already starts in that machine's home. */
export function runSh(script, args, on, timeout, operation) {
  const opts = on ? { on, timeout } : { cwd: appHome(), timeout };
  if (!on && window()?.platform === "windows") {
    if (!operation) throw new Error("This command needs a Unix shell.");
    return exec("bun", ["--no-env-file", `${appHome()}/mods/${NAME}/windows.js`, operation, ...args], opts);
  }
  return exec("sh", ["-c", script, "sh", ...args], opts);
}

// GPUI's mkdir and writeFile do not accept mode bits. Create the cache
// privately before writing, including installations with a permissive umask.
const CACHE_SCRIPT = `
set -eu
unset CDPATH
umask 077
cd "$1"
[ ! -L data ] || exit 1
mkdir -p data
cd data
temp=$2
shift 2
for part in artifact-preview "$@"; do
  [ ! -L "$part" ] || exit 1
  mkdir -p "$part"
  cd "$part"
  chmod 700 .
done
if [ "$temp" = temp ]; then mktemp .pending.XXXXXXXXXX; fi
`;

export async function secureCache(subdir = "", temp = false) {
  const parts = subdir ? subdir.split("/") : [];
  if (parts.some((p) => !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(p))) throw new Error("Invalid preview cache directory.");
  const r = await runSh(CACHE_SCRIPT, [appHome(), temp ? "temp" : "dir", ...parts], null, 5000, "cache");
  const filename = r.stdout.trim();
  if (r.code !== 0 || (temp && !/^\.pending\.[a-zA-Z0-9]{10}$/.test(filename))) throw new Error("Cannot secure the preview cache.");
  return [appHome(), CACHE, ...parts, ...(temp ? [filename] : [])].join("/");
}

export function dirOf(path) {
  if (/^[a-z]:/i.test(path)) path = path.replaceAll("\\", "/");
  const at = String(path ?? "").lastIndexOf("/");
  if (at === 2 && /^[a-z]:/i.test(path)) return path.slice(0, 3);
  return at > 0 ? path.slice(0, at) : "/";
}

const idOf = (address) => String(address ?? "").slice(String(address ?? "").lastIndexOf("/") + 1);
const machineOf = (address) => (String(address ?? "").includes("/") ? String(address).split("/")[0] : null);
export const boardHost = () => boardBase(shared(`${NAME}.board`));
export const boards = () => boardList(shared(`${NAME}.board`));
/** Where a board file is kept here while it is looked at. One name per address. */
export const boardCachePath = (url) => `${appHome()}/${CACHE}/board/${sha1(url).slice(0, 16)}-${cacheSafe(nameOf(url))}`;

/**
 * The terminal in front, as the link records know it: its id on its machine, what runs there and
 * where. `last` is kept when the keyboard is in a mod, which has no terminal of its own.
 */
export function frontTerminal(last) {
  const f = focused();
  const address = f?.agent ?? f?.shown ?? f?.terminal ?? (last?.space === f?.space ? last?.address : null);
  const space = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
  if (!address) return { address: null, space: space?.id ?? null, machine: space?.machine ?? null };
  const machine = machineOf(address) ?? space?.machine ?? null;
  return {
    address, terminal: idOf(address), machine, space: space?.id ?? null, spaceName: space?.name ?? null,
    ...terminalInfo(address), live: liveTerminals(machineOf(address)), ...spaceTerminals(space),
  };
}

/** What a terminal runs and where, from whichever list knows it. */
function terminalInfo(address) {
  const agent = agents().find((x) => x.address === address);
  const term = terminals().find((x) => x.address === address);
  const f = focused();
  return {
    harness: harnessOf(agent?.app, agent?.program?.key, term?.report?.app, term?.program?.key),
    cwd: panes().find((p) => p.terminal === address)?.cwd ?? term?.cwd ?? (address === f?.terminal ? f?.cwd : null) ?? null,
  };
}

/** Every terminal on one machine now, by id: `{ harness, cwd }`. `null` is this machine. */
export function liveTerminals(machine) {
  return new Map(terminals().filter((x) => (machineOf(x.address) ?? null) === (machine ?? null)).map((x) => [idOf(x.address), terminalInfo(x.address)]));
}

/** The ids of a space's terminals, and its folder: what "latest in this space" means. */
export function spaceTerminals(space) {
  const tabs = new Set((space?.tabs ?? []).map((tab) => tab.id));
  const ids = new Set();
  for (const p of panes()) if (p.terminal && tabs.has(p.tab)) ids.add(idOf(p.terminal));
  for (const a of agents()) if (space && a.space === space.id) ids.add(idOf(a.address));
  return { spaceTerminals: ids, spaceFolder: space?.folder ?? null };
}

/** Captures the currently focused agent/terminal as the opener when a file is dropped or picked. */
export function focusedFrom() {
  const f = focused();
  if (!f) return null;
  const terminal = f.agent ?? f.terminal ?? null;
  if (!terminal) return null;
  const space = spaces().find((s) => s.id === f.space);
  return { terminal, machine: space?.machine ?? null, space: f.space ?? null, tab: f.tab ?? null };
}

/** The focused terminal's folder and machine, when nothing better is known. */
export function where() {
  const f = focused();
  const space = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
  const cwd = f?.cwd ?? space?.folder ?? null;
  return cwd ? { cwd, machine: space?.machine ?? null } : null;
}

/** What a copy of Preview or another mod last asked to have open. */
export function readSharedCurrent() {
  const cur = shared(`${NAME}.current`);
  const target = cur?.url || cur?.path ? cur : shared(`${NAME}.open`);
  if (!target || typeof target !== "object") return null;
  if (target.url) {
    if (!isBoardUrl(target.url, boards())) return null;
    return { ...target, path: boardCachePath(target.url), machine: null };
  }
  return typeof target.path === "string" && target.path ? target : null;
}

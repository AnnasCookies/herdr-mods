// The files and board pages an agent linked in its replies: reading the records a hook writes, and
// deciding which of them belong to the terminal in front. No Herdr or GPUI imports, so tests run it.
import { ALLOW_SHARED_BOARD, BOARD_ORIGIN, LINK_FOLDER } from "./config.js";

export const HARNESSES = new Set(["claude", "codex", "gemini", "grok", "pi", "omp"]);
export const DEFAULT_BOARD = originOf(BOARD_ORIGIN);
/** The contract's limits. A record past them was not written by the hook, so it is not trusted. */
export const MAX_RECORD_BYTES = 64 * 1024;
export const MAX_LINKS = 60;
export const MAX_LABEL = 120;
const MAX_PATH = 1024;
const RECORDS_READ = 60;

/**
 * The record folder on the machine where this runs. "$1" is the signature of the last read, so an
 * unchanged folder costs one short line. Prints `none` when there is no folder, `same`, or `sig <s>`,
 * `home <dir>` and one base64 line per record, newest first. Exit 3: the folder can't be read.
 */
export const LINK_RECORDS_SCRIPT = `
root="\${XDG_STATE_HOME:-$HOME/.local/state}/${LINK_FOLDER}"
[ -d "$root" ] || { echo none; exit 0; }
cd "$root" 2>/dev/null && [ -r . ] || exit 3
files=$(ls -1t 2>/dev/null | grep -E '^(claude|codex|gemini|grok|pi|omp)-[0-9a-f]{24}\\.json$' | head -n ${RECORDS_READ})
sig=$(for f in $files; do stat -c '%n %Y %s %i' "$f" 2>/dev/null || stat -f '%N %m %z %i' "$f"; done | cksum | tr ' ' '-')
[ "$sig" = "$1" ] && { echo same; exit 0; }
echo "sig $sig"
echo "home $HOME"
for f in $files; do
  [ -f "$f" ] && [ ! -L "$f" ] || continue
  head -c ${MAX_RECORD_BYTES + 1} < "$f" | base64 | tr -d '\\n'
  echo
done
`;

/**
 * Which linked files are still there. "$1" is base64 of the paths, one per line; one line comes back
 * for each, \`<size> <mtime>\` or \`-\`.
 */
export const LINK_CHECK_SCRIPT = `
printf %s "$1" | { base64 -d 2>/dev/null || base64 -D; } | while IFS= read -r p; do
  if [ -f "$p" ]; then stat -L -c '%s %Y' "$p" 2>/dev/null || stat -L -f '%z %m' "$p" 2>/dev/null || echo -
  else echo -; fi
done
`;

/** One line of untrusted text: no control characters, bounded. */
export function clean(value, max = MAX_LABEL) {
  if (typeof value !== "string") return "";
  const line = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const absolute = (path) => path.startsWith("/") || /^[a-z]:[\\/]/i.test(path);
const CONTROL = /[\u0000-\u001f\u007f]/;

/** An absent or invalid board must never produce a curl target. */
function originOf(value) {
  const match = typeof value === "string" ? value.trim().match(/^https?:\/\/[A-Za-z0-9.\-]+(?::(\d{1,5}))?\/?$/) : null;
  if (!match || (match[1] && (Number(match[1]) < 1 || Number(match[1]) > 65535))) return null;
  return match[0].replace(/\/$/, "");
}

export function boardBase(value) {
  return ALLOW_SHARED_BOARD ? originOf(value) ?? DEFAULT_BOARD : DEFAULT_BOARD;
}

/** The boards whose pages are opened: the configured one and the usual one. */
export function boardList(value) {
  return [...new Set([boardBase(value), DEFAULT_BOARD].filter(Boolean))];
}

/** True for a file a known board serves. Any other address in a record is not trusted. */
export function isBoardUrl(url, boards = DEFAULT_BOARD) {
  return typeof url === "string" && url.length <= MAX_PATH && [boards].flat().some((board) => board && url.startsWith(`${board}/files/`)) && !/[\s\u0000-\u001f\u007f"'<>\\]/.test(url)
    && !/(^|\/)(\.\.|%2e%2e)(\/|$)/i.test(url);
}

/** The last part of a path or board address, decoded for reading. */
export function nameOf(target) {
  const tail = String(target ?? "").split(/[?#]/)[0].replace(/\/+$/, "");
  const name = tail.slice(Math.max(tail.lastIndexOf("/"), /^[a-z]:/i.test(tail) ? tail.lastIndexOf("\\") : -1) + 1);
  if (!/^https?:/i.test(tail)) return name;
  try { return clean(decodeURIComponent(name), MAX_PATH); } catch { return name; }
}

/** One record file's text, checked. Null for anything that isn't a version 1 record. */
export function parseRecord(text, board = DEFAULT_BOARD) {
  if (typeof text !== "string" || text.length > MAX_RECORD_BYTES) return null;
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || raw.v !== 1 || !HARNESSES.has(raw.harness) || !Array.isArray(raw.links)) return null;
  const links = [];
  for (const item of raw.links.slice(0, MAX_LINKS)) {
    if (!item || typeof item !== "object") continue;
    const hasPath = typeof item.path === "string";
    const hasUrl = typeof item.url === "string";
    if (hasPath === hasUrl) continue;
    if (hasPath && !(absolute(item.path) && item.path.length <= MAX_PATH && !CONTROL.test(item.path))) continue;
    if (hasUrl && !isBoardUrl(item.url, board)) continue;
    const at = Date.parse(item.at);
    const target = hasPath ? item.path : item.url;
    links.push({
      label: clean(item.label) || clean(nameOf(target)),
      path: hasPath ? item.path : null,
      url: hasUrl ? item.url : null,
      target,
      at: Number.isFinite(at) ? at : 0,
      harness: raw.harness,
    });
  }
  if (!links.length) return null;
  const cwd = typeof raw.cwd === "string" && absolute(raw.cwd) && !CONTROL.test(raw.cwd) ? raw.cwd.slice(0, MAX_PATH) : null;
  const terminal = typeof raw.terminal === "string" && /^t[0-9a-z]{1,20}$/.test(raw.terminal) ? raw.terminal : null;
  const updated = Date.parse(raw.updatedAt);
  return { harness: raw.harness, terminal, cwd, updatedAt: Number.isFinite(updated) ? updated : 0, links };
}

/**
 * LINK_RECORDS_SCRIPT output. `decode` turns one base64 line into text.
 * `{ same: true }`, or `{ sig, records }`, or null when the output is not the script's.
 */
export function parseRecords(stdout, decode, board = DEFAULT_BOARD) {
  const lines = String(stdout ?? "").split("\n").filter(Boolean);
  if (lines[0] === "same") return { same: true };
  if (lines[0] === "none") return { sig: "none", records: [] };
  const head = lines[0]?.match(/^sig (\S+)$/);
  if (!head) return null;
  const home = lines[1]?.startsWith("home ") && absolute(lines[1].slice(5)) ? lines[1].slice(5) : null;
  const records = [];
  for (const line of lines.slice(home ? 2 : 1)) {
    const record = parseRecord(decode(line), board);
    if (record) records.push(record);
  }
  return { sig: head[1], home, records };
}

/** What an agent calls itself (`app`) or how it is listed (`program.key`), as a record's harness. */
export function harnessOf(...names) {
  for (const name of names) {
    const key = String(name ?? "").toLowerCase().replace(/-(code|cli|build|agent)$/, "");
    if (HARNESSES.has(key)) return key;
  }
  return null;
}

const trimSlash = (p) => String(p ?? "").replace(/\/+$/, "") || "/";

/** One folder is the other, or inside it. `/` contains nothing here: it would relate every session. */
export function related(a, b) {
  if (!a || !b) return false;
  const x = trimSlash(a);
  const y = trimSlash(b);
  if (x === y) return true;
  if (x === "/" || y === "/") return false;
  return x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

/** Every link of `records`, newest first, one for each target. */
export function mergeLinks(records, cap = MAX_LINKS) {
  const all = records.flatMap((r) => r.links.map((link) => ({ ...link, cwd: r.cwd }))).sort((a, b) => b.at - a.at);
  const seen = new Set();
  const out = [];
  for (const link of all) {
    if (seen.has(link.target)) continue;
    seen.add(link.target);
    out.push(link);
    if (out.length >= cap) break;
  }
  return out;
}

/** The terminal's record says it belongs to another terminal that is there and fits it. */
function claimedElsewhere(record, target) {
  if (record.harness === "codex" || !record.terminal || record.terminal === target.terminal) return false;
  const other = target.live?.get(record.terminal);
  return Boolean(other && other.harness === record.harness && other.cwd && record.cwd && trimSlash(other.cwd) === trimSlash(record.cwd));
}

/**
 * The links to show for `target`: `{ terminal, harness, cwd, spaceTerminals, spaceFolder, live }`.
 * The terminal id is confirmed by harness and folder, because a shared Codex daemon can report
 * another terminal's id. Failing that, the newest session of the same harness in the same folder.
 * Failing that, the space's, then the machine's, and `scope` says which was used.
 */
export function matchLinks(records, target = {}) {
  const { terminal = null, harness = null, cwd = null, spaceTerminals = new Set(), spaceFolder = null } = target;
  const newest = [...(records ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
  const found = (scope, list) => ({ scope, links: mergeLinks(list), cwd: list[0]?.cwd ?? null });
  const fits = (r) => (!harness || r.harness === harness) && (!cwd || !r.cwd || related(r.cwd, cwd));
  if (terminal) {
    const own = newest.filter((r) => r.terminal === terminal && fits(r));
    if (own.length) return found("terminal", own);
  }
  if (harness && cwd) {
    // Codex usually records no terminal (its shared daemon carries the first one's id), so two of
    // them in one folder can't be told apart: both are shown, and `shared` says so.
    const twins = [...(target.live ?? new Map())].some(([id, other]) => id !== terminal && other.harness === harness && other.cwd && trimSlash(other.cwd) === trimSlash(cwd));
    const same = newest.filter((r) => r.harness === harness && r.cwd && trimSlash(r.cwd) === trimSlash(cwd) && !claimedElsewhere(r, target));
    if (same.length) return { ...found("folder", twins ? same : [same[0]]), shared: twins };
  }
  const folderOk = isProjectFolder(spaceFolder);
  const space = newest.filter((r) => (r.terminal && spaceTerminals.has(r.terminal) && (!target.live?.get(r.terminal)?.cwd || !r.cwd || related(r.cwd, target.live.get(r.terminal).cwd)))
    || (folderOk && r.cwd && (trimSlash(r.cwd) === trimSlash(spaceFolder) || r.cwd.startsWith(`${trimSlash(spaceFolder)}/`))));
  if (space.length) return { ...found("space", space), cwd: null };
  if (newest.length) return { ...found("machine", newest), cwd: null };
  return { scope: "none", links: [], cwd: null };
}

/** An absolute folder, with no `..` in it, that is neither the root nor somebody's whole home. */
function isProjectFolder(dir) {
  return Boolean(dir && dir.startsWith("/") && trimSlash(dir) !== "/" && !/\/\.\.(\/|$)/.test(dir) && !/^\/(home|Users)\/[^/]+\/?$|^\/root\/?$/.test(dir));
}

const within = (dir, root) => trimSlash(dir) === trimSlash(root) || dir.startsWith(`${trimSlash(root)}/`);

/**
 * The links automatic push may send for a space. `matchLinks` guesses kindly, because it only shows
 * things; this one leaves out whatever it can't confirm. A terminal id alone proves nothing: ids are
 * used again after a restart, and two cores on one machine both have a `t1`. So a record counts when
 * its folder is inside the space's, or when the terminal it names is in the space, runs the same
 * harness now, and is in that folder or above it.
 */
export function pushableLinks(records, { spaceTerminals = new Set(), spaceFolder = null, live = new Map() } = {}) {
  return mergeLinks((records ?? []).filter((r) => {
    if (!isProjectFolder(r.cwd)) return false;
    if (isProjectFolder(spaceFolder) && within(r.cwd, spaceFolder)) return true;
    const now = r.terminal && spaceTerminals.has(r.terminal) ? live.get(r.terminal) : null;
    return Boolean(now && now.harness && now.harness === r.harness && isProjectFolder(now.cwd) && within(r.cwd, now.cwd));
  }));
}

/**
 * What is new since `seen` (ms): `{ arrivals, seen }`. The first look at a source is its baseline,
 * so old links are never announced. A source with none takes the time of the look, less a minute
 * for a turn that was ending just then: a first record full of old links is not all news.
 */
export function arrivals(links, seen, now = Date.now()) {
  const top = links.reduce((max, l) => Math.max(max, l.at), 0);
  if (seen === undefined) return { arrivals: [], seen: top || now - 60000 };
  return { arrivals: links.filter((l) => l.at > seen), seen: Math.max(seen, top) };
}

/** One record for each path once: `size mtime` lines from LINK_CHECK_SCRIPT, in the order asked. */
export function parseCheck(stdout, paths) {
  const lines = String(stdout ?? "").split("\n");
  const out = new Map();
  paths.forEach((path, i) => {
    const found = lines[i]?.match(/^(\d+) (\d+)/);
    if (found) out.set(path, { size: Number(found[1]), mtime: Number(found[2]) });
    else if (lines[i] === "-") out.set(path, null);
  });
  return out;
}

/** `~` for the machine's home, and the middle cut out of a long path, keeping the file's folder. */
export function shortPath(target, home = null, max = 48) {
  let path = String(target ?? "");
  if (/^https?:\/\//i.test(path)) path = path.replace(/^https?:\/\/[^/]+\/files\//i, "board/");
  else if (home && path.startsWith(`${trimSlash(home)}/`)) path = `~${path.slice(trimSlash(home).length)}`;
  if (path.length <= max) return path;
  const parts = path.split("/");
  const tail = parts.slice(-2).join("/");
  if (tail.length + 6 >= max) return `…${path.slice(-(max - 1))}`;
  return `${path.slice(0, max - tail.length - 2)}…/${tail}`;
}

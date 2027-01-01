// The board, from Preview's side: reading its list, naming what is pushed, and remembering what has
// been. No Herdr or GPUI imports, so tests run it.
import { kindOf, htmlLimit, DEFAULT_HTML_MIB } from "./artifacts.js";
import { clean, isBoardUrl } from "./links.js";

export const BOARD_ROWS = 300;
/** A push by hand, and one nobody asked for. */
export const MAX_PUSH_BYTES = 25 * 1024 ** 2;
export const MAX_AUTO_BYTES = 10 * 1024 ** 2;
// Compatible board servers can impose a lower cap of their own.
export const MAX_BOARD_HTML_BYTES = 200 * 1024 ** 2;
export const boardLimit = (kind, mib) => kind === "html"
  ? Math.min(MAX_BOARD_HTML_BYTES, (htmlLimit(mib) ?? DEFAULT_HTML_MIB) * 1024 ** 2) : MAX_PUSH_BYTES;
export const LEDGER_KEEP = 300;
/** Never source, logs or data files: those are not things anyone meant to publish. */
const AUTO_KINDS = new Set(["image", "svg", "markdown", "html", "pdf"]);

/** `/api/list` as one list, newest first. Names and links are untrusted and bounded. */
export function parseInventory(text, board) {
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object" || typeof raw.previews !== "object" || !Array.isArray(raw.drops)) return null;
  const out = [];
  const add = (entry, project) => {
    if (!entry || typeof entry.url !== "string" || !entry.url.startsWith("/files/")) return;
    const url = `${board}${entry.url}`;
    if (!isBoardUrl(url, board)) return;
    const name = clean(entry.name, 160);
    if (!name) return;
    out.push({
      name,
      project,
      url,
      size: Number.isFinite(entry.size) ? entry.size : 0,
      at: Number.isFinite(entry.mtime) ? entry.mtime : 0,
    });
  };
  for (const [project, items] of Object.entries(raw.previews ?? {})) {
    if (Array.isArray(items)) for (const entry of items) add(entry, clean(project, 60));
  }
  for (const entry of raw.drops) add(entry, null);
  return out.sort((a, b) => b.at - a.at);
}

/** The board stamps what is posted to it with the time of day, which is noise in a row. */
export const boardTitle = (name) => String(name).replace(/^\d{6}-(?=.)/, "");

/** Every word of the query, in the name or the project. */
export function searchBoard(items, query, cap = BOARD_ROWS) {
  const words = String(query ?? "").toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const hits = (items ?? []).filter((i) => {
    const hay = `${i.project ?? "drops"} ${i.name}`.toLocaleLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return { rows: hits.slice(0, cap), more: Math.max(0, hits.length - cap) };
}

/** A folder or repository name as the board will keep it (its `safeName`, with spaces joined). */
export function projectSlug(name) {
  const slug = String(name ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 40);
  return slug || "preview";
}

export function pushUrl(board, project, path) {
  const name = String(path ?? "").split("/").at(-1) || "file";
  return `${board}/drop?project=${encodeURIComponent(projectSlug(project))}&name=${encodeURIComponent(name.slice(-120))}`;
}

/**
 * What reads as private in one part of a path. One pattern for this file and, as an extended regular
 * expression, for the push script, so it keeps to what both read alike. "token" counts alone or
 * after a word that makes it a credential: design-tokens.md is a design file, and flagging it would
 * teach people to click through.
 */
export const PRIVATE_PART = [
  "^\\.",
  "secret|credential|password|passwd|apikey|api[-_]key|private[-_]?key",
  "^tokens?(\\.|$)|(auth|access|api|refresh|session|bearer|bot|deploy|github)[-_]?tokens?",
  "id_(rsa|dsa|ecdsa|ed25519)",
  "\\.(pem|key|p12|pfx|kdbx|ppk|jks|keystore|asc|gpg)$",
  "\\.env($|\\.)|^env$|^env\\.(local|dev|development|staging|prod|production)$",
].join("|");

/** A name or any folder on the way that reads as a secret, dotted folders included. */
export function sensitive(path) {
  const re = new RegExp(PRIVATE_PART, "i");
  return String(path ?? "").split("/").filter(Boolean).some((part) => re.test(part));
}

/** Why an automatic push left a file alone, in the person's words. */
export const REFUSED = {
  private: "its name or folder looks private",
  link: "it has another name elsewhere (a hard link)",
  owner: "someone else owns it",
  outside: "it is outside the project folder",
  kind: "it is a shortcut to another type of file",
  content: "its contents don't match its type",
  key: "it holds a private key",
  moved: "it changed while being read",
};

/** Whether a linked file may be pushed without anyone asking. */
export function autoSafe(path, size) {
  return Boolean(path) && AUTO_KINDS.has(kindOf(path)) && !sensitive(path) && size > 0 && size <= MAX_AUTO_BYTES;
}

/** Pictures and links in Markdown that point at files beside it, which a single-file push leaves behind. */
export function markdownBeside(text) {
  let n = 0;
  for (const m of String(text ?? "").matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
    if (!/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(m[1])) n++;
  }
  return n;
}

/** The name a board file is kept under here: plain characters, with its extension. */
export function cacheSafe(name) {
  const safe = String(name ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  return safe.slice(-60) || "file";
}

/** What the person has to hear before this push. Empty: nothing, one click is enough. */
export function pushWarnings({ path, real = null, kind, relative = 0, told = false }) {
  const out = [];
  if (!told) out.push("The board has no login. Anyone who can reach it can read what you push.");
  if (relative > 0 && (kind === "html" || kind === "markdown")) {
    const files = relative === 1 ? "1 file it points to is" : `${relative} files it points to are`;
    out.push(`Only this file is pushed. ${files} not, so they won't show on the board.`);
  }
  if (real && real !== path) out.push(`It is a shortcut: the file published is ${clean(real, 300)}`);
  if (sensitive(path) || (real && sensitive(real))) out.push("Its name or folder looks private.");
  return out;
}

/** The push script's reply: `{ dup: hash }`, `{ hash, size, url }`, or an Error's message. */
export function parsePush(stdout, board) {
  const lines = String(stdout ?? "").split("\n");
  const dup = lines[0]?.match(/^dup ([0-9a-f]{64})$/);
  if (dup) return { dup: dup[1] };
  const refused = lines[0]?.match(/^refused ([a-z]+)$/);
  if (refused) return { refused: refused[1] };
  const sent = lines[0]?.match(/^sent ([0-9a-f]{64}) (\d+) (\d{3})$/);
  if (!sent) return { error: "The push gave no answer" };
  let reply = null;
  try { reply = JSON.parse(lines.slice(1).join("\n")); } catch { /* a proxy page, or a cut reply */ }
  if (sent[3] !== "200") return { error: `The board refused it (${sent[3]}${reply?.error ? `: ${clean(String(reply.error), 80)}` : ""})` };
  const rel = typeof reply?.url === "string" && reply.url.startsWith("/files/") ? `${board}${reply.url}` : null;
  if (!rel || !isBoardUrl(rel, board)) return { error: "The board answered without a link" };
  return { hash: sent[1], size: Number(sent[2]), url: rel };
}

const sameFile = (e, board, machine, path) => e.board === board && (e.machine ?? null) === (machine ?? null) && e.path === path;

/** The pushed ledger with one more entry, newest first, bounded. */
export function remember(ledger, entry) {
  const rest = (Array.isArray(ledger) ? ledger : []).filter((e) => !(sameFile(e, entry.board, entry.machine, entry.path) && e.hash === entry.hash));
  return [entry, ...rest].slice(0, LEDGER_KEEP);
}

/** Hashes this board already has, newest first. */
export function knownHashes(ledger, board) {
  return [...new Set((Array.isArray(ledger) ? ledger : []).filter((e) => e.board === board).map((e) => e.hash))];
}

/** The entry for bytes this board already has, whatever file they came from. */
export function byHash(ledger, board, hash) {
  return (Array.isArray(ledger) ? ledger : []).find((e) => e.board === board && e.hash === hash) ?? null;
}

/**
 * Whether the open file is on the board: "same" when it was pushed as it now is, "changed" when an
 * earlier version was, null when it never was.
 */
export function boardState(ledger, board, file) {
  const list = (Array.isArray(ledger) ? ledger : []).filter((e) => sameFile(e, board, file.machine, file.path));
  if (!list.length) return null;
  const same = list.find((e) => e.size === file.size && e.mtime === file.mtime);
  return same ? { state: "same", url: same.url } : { state: "changed", url: list[0].url };
}

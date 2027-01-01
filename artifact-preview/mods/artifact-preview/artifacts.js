// What the Preview panel decides, with no Herdr or GPUI in it, so tests can run it.

/** Largest file shown as a picture, and largest read as text. Bigger ones get "Open" only. */
export const MAX_IMAGE_BYTES = 25 * 1024 ** 2;
export const MAX_TEXT_BYTES = 1024 ** 2;
/** Remote PDFs above this are not copied. Local PDFs are rendered in place, with no byte cap. */
export const MAX_PDF_BYTES = 25 * 1024 ** 2;
// Only small pages enter the UI's JavaScript heap. A larger visual preview
// uses a browser on the source machine and returns a bounded PNG.
export const INLINE_HTML_BYTES = 8 * 1024 ** 2;
export const DEFAULT_HTML_MIB = 128;
export const MAX_HTML_MIB = 512;
export function htmlLimit(value) {
  if (typeof value === "string" && /^\d{1,3}$/.test(value.trim())) value = Number(value);
  return Number.isInteger(value) && value > 0 && value <= MAX_HTML_MIB ? value : null;
}
/** Pictures copied into the app home to be drawn; the oldest past this many are dropped. */
export const CACHE_KEEP = 40;

const KINDS = [
  ["image", /\.(png|jpe?g|gif|webp|bmp|ico|tiff?)$/i],
  ["svg", /\.svg$/i],
  ["markdown", /\.(md|markdown|mdx)$/i],
  ["html", /\.html?$/i],
  ["pdf", /\.pdf$/i],
  ["text", /\.(txt|log|json|jsonl|ya?ml|toml|csv|tsv|xml|ts|tsx|js|jsx|mjs|cjs|svelte|css|py|rs|go|sh|sql|diff|patch)$/i],
];

/** How a file is previewed, from its name: image, svg, markdown, html, pdf, text, or null for anything else. */
export function kindOf(path) {
  for (const [kind, re] of KINDS) if (re.test(path ?? "")) return kind;
  return null;
}

/** The editor language for a text file, by extension ("text" when none fits). */
export function languageOf(path) {
  const ext = (path.match(/\.([a-z0-9]+)$/i)?.[1] ?? "").toLowerCase();
  const map = { md: "markdown", markdown: "markdown", ts: "typescript", tsx: "tsx", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
    json: "json", jsonl: "json", yml: "yaml", yaml: "yaml", toml: "toml", py: "python", rs: "rust", go: "go", sh: "bash", css: "css",
    html: "html", htm: "html", svelte: "html", xml: "html", sql: "sql", diff: "diff", patch: "diff" };
  return map[ext] ?? "text";
}

/** The kinds the recent list offers: artefacts an agent makes, not source files. */
export const LISTED = new Set(["image", "svg", "markdown", "html", "pdf"]);

/**
 * Lists recent artefacts under the folder in "$1" (base64, decoded here) (three levels down, last 7 days, newest first), skipping
 * dependency, build-cache and VCS folders. One line each: mtime (s) TAB size TAB path. GNU find
 * prints them itself; elsewhere (macOS) stat does. The folder is a positional argument, never
 * pasted into the script.
 */
export const LIST_SCRIPT = `
d=$(printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D)
cd "$d" 2>/dev/null || exit 3
find . -maxdepth 3 \\( -name node_modules -o -name .git -o -name .svelte-kit -o -name target -o -name dist -o -name .venv -o -name __pycache__ -o -name .cache \\) -prune -o \\
  -type f -mtime -7 \\( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.gif' -o -iname '*.webp' -o -iname '*.svg' -o -iname '*.md' -o -iname '*.html' -o -iname '*.pdf' \\) -print 2>/dev/null |
  head -2000 |
  while IFS= read -r f; do
    if s=$(stat -c '%Y	%s' "$f" 2>/dev/null); then printf '%s\\t%s\\n' "$s" "$f"; else printf '%s\\t%s\\t%s\\n' "$(stat -f %m "$f")" "$(stat -f %z "$f")" "$f"; fi
  done | sort -rn | head -60
`;

const drive = (path) => /^[a-z]:[\\/]/i.test(path);
const slashes = (path) => path.replaceAll("\\", "/");

/** Leave backslashes in POSIX names intact. Windows drive paths use one spelling in the UI. */
export function joinPath(dir, path) {
  if (drive(path)) return slashes(path);
  if (drive(dir)) {
    dir = slashes(dir);
    path = path && slashes(path);
  }
  if (!path || path.startsWith("/")) return path;
  const clean = path.replace(/^\.\//, "");
  return `${(dir ?? "").replace(/\/+$/, "")}/${clean}`;
}

/** LIST_SCRIPT output → [{ path, name, dir, mtime, size, kind }], absolute paths under `root`. */
export function parseList(text, root) {
  const out = [];
  for (const line of (text ?? "").split("\n")) {
    const [mtime, size, ...rest] = line.split("\t");
    const rel = rest.join("\t");
    if (!rel || !/^\d+$/.test(mtime ?? "") || !/^\d+$/.test(size ?? "")) continue;
    const kind = kindOf(rel);
    if (!LISTED.has(kind)) continue;
    const path = joinPath(root, rel);
    const at = path.lastIndexOf("/");
    out.push({ path, name: path.slice(at + 1), dir: rel.replace(/^\.\//, "").slice(0, Math.max(0, rel.replace(/^\.\//, "").lastIndexOf("/"))), mtime: Number(mtime), size: Number(size), kind });
  }
  return out;
}

/** "3m", "2h", "4d": how long ago a file changed. */
export function ago(mtimeS, nowMs = Date.now()) {
  const s = Math.max(0, nowMs / 1000 - mtimeS);
  return s >= 86400 ? `${Math.floor(s / 86400)}d` : s >= 3600 ? `${Math.floor(s / 3600)}h` : s >= 60 ? `${Math.floor(s / 60)}m` : "now";
}

export function fmtSize(bytes) {
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

/**
 * The cache file a picture is drawn from: one name per machine, path, change time, size, inode and
 * subsecond revision, so an edited file shows its new content and two machines' files never share a name.
 * `hash` is a sha1 hex function (crypto in the app, node:crypto in tests).
 */
export function cacheName(hash, { machine, path, mtime, size, inode, rev }) {
  const ext = (path.match(/\.([a-z0-9]+)$/i)?.[1] ?? "bin").toLowerCase();
  return `${hash(JSON.stringify([machine ?? null, path, mtime ?? 0, size ?? 0, inode ?? "", rev ?? ""])).slice(0, 24)}.${ext}`;
}

/** Of the cache's file names, the ones to drop: all but the newest `keep` by their change time. */
export function stale(entries, keep = CACHE_KEEP) {
  return [...entries].sort((a, b) => b.mtime - a.mtime).slice(keep).map((e) => e.name);
}

const escapedByte = /%[0-9a-f]{2}/i;
const control = /[\u0000-\u001f\u007f-\u009f]/;

/** One decoding pass on a terminal link or a missing legacy link. A filename
 * may contain spaces or percent signs, but decoding must not invent a path
 * boundary, a parent component, a home shortcut or a drive prefix. */
export function decodedLinkPath(path) {
  if (typeof path !== "string" || !escapedByte.test(path) || control.test(path)) return null;
  const parts = path.split(/([\\/])/);
  for (let i = 0; i < parts.length; i += 2) {
    if (!escapedByte.test(parts[i])) continue;
    let name;
    try { name = decodeURIComponent(parts[i]); }
    catch { return null; } // An incomplete UTF-8 sequence is not a filename.
    if (control.test(name) || /[\\/:]/.test(name) || /^(?:[. ]+|~)$/.test(name)) return null;
    parts[i] = name;
  }
  const decoded = parts.join("");
  return LISTED.has(kindOf(path)) && kindOf(decoded) === kindOf(path) ? decoded : null;
}

/**
 * What a terminal link click should open: the path on the terminal's machine, or null when it
 * isn't something this panel shows. Herdr gives `link.path` for verified local files; a remote
 * terminal's link has only `raw` (with any :line suffix), resolved against the terminal's folder.
 */
export function linkTarget(link, source) {
  const verified = link?.path != null;
  let raw = verified ? link.path : link?.raw;
  if (typeof raw !== "string" || !raw || control.test(raw)) return null;
  const uri = !verified && /^file:\/\//i.test(raw);
  if (!verified) {
    if (uri) {
      const match = /^file:\/\/([^/]*)(\/[^?#]*)/i.exec(raw);
      if (!match || (match[1] && !/^localhost$/i.test(match[1]) && match[1] !== source?.machine)) return null;
      raw = match[2];
    }
    raw = raw.replace(/(:\d+)+$/, "");
    if (escapedByte.test(raw)) raw = decodedLinkPath(raw);
  }
  if (!raw || !LISTED.has(kindOf(raw))) return null; // source files stay with the usual opener
  let path = drive(raw) || drive(source?.cwd) ? slashes(raw) : raw;
  if (uri && /^\/[a-z]:\//i.test(path)) path = path.slice(1);
  if (drive(path)) return { path, machine: source?.machine ?? null };
  if (path.startsWith("~/")) {
    if (source?.home) path = `${source.home.replace(/\/+$/, "")}/${path.slice(2)}`;
    // Without source.home (LinkClick.source lacks it), keep `~/` so the target machine's shell expands $HOME.
  } else if (!path.startsWith("/")) {
    if (!source?.cwd) return null;
    path = joinPath(source.cwd, path);
  }
  return { path, machine: source?.machine ?? null };
}

/** Extracts opener metadata from a LinkClick `source` for feedback routing. */
export function linkFrom(source) {
  if (!source?.terminal) return null;
  return {
    terminal: source.terminal,
    machine: source.machine ?? null,
    space: source.space ?? null,
    tab: source.tab ?? null,
  };
}

/** Whether a layout block holding `name` is on screen: every node up to it shown, each stack on its branch. */
export function blockShown(node, name, path = []) {
  if (!node) return false;
  if (node.type === "block" && node.content?.mod === name) {
    return [...path, node].every((n, i, all) => !n.hidden && (n.type !== "stack" || !all[i + 1] || n.active === all[i + 1].id));
  }
  return (node.children ?? []).some((c) => blockShown(c, name, [...path, node]));
}

export function hasBlock(node, name) {
  if (!node) return false;
  if (node.type === "block" && node.content?.mod === name) return true;
  return (node.children ?? []).some((c) => hasBlock(c, name));
}

/** The id of the side panel stack child holding `name`, when this layout has one (for the tab bar's button). */
export function panelChildOf(node, name) {
  const find = (n) => (n?.id === "panel-body" ? n : (n?.children ?? []).map(find).find(Boolean));
  const body = find(node);
  return body?.children?.find((c) => hasBlock(c, name))?.id ?? null;
}

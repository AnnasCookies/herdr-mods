// Pure helpers for PDF pages and HTML visuals. No Herdr or GPUI imports, so tests run them directly.

/** Bytes fetched per `exec` so base64 stays under the 8 MiB stdout cut. */
export const CHUNK_BYTES = 4 * 1024 * 1024;
/** Longest screenshot Chromium is asked to draw. Taller pages say so. */
export const MAX_SHOT_HEIGHT = 8000;
/** Bumped when a staged page or flag set changes, so old pictures are not reused. */
export const RENDER_VERSION = 1;
/** Remote PDF originals kept under `data/artifact-preview/pdf/`. */
export const PDF_CACHE_KEEP = 4;
export const HTML_WIDTHS = [900, 1280];
export const DEFAULT_HTML_WIDTH = 1280;

const PDF_ZOOMS = { fit: 1400, large: 2200, max: 3200 };
const REMOTE_POLICY = "default-src http: https: ws: wss: data: blob: 'unsafe-inline' 'unsafe-eval'; object-src 'none'";
// A transferred standalone page must not be able to include neighbouring
// files on the receiving computer. The policy goes before any document bytes.
export const REPORT_HEADER = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${REMOTE_POLICY}">`;
export const REPORT_HEIGHT = 3200;
const PROBE =
  `<script>addEventListener("load",()=>setTimeout(()=>{const d=document.documentElement,b=document.body;d.setAttribute("data-herdr-pv-h",String(Math.max(d.scrollHeight,b?b.scrollHeight:0)))},2500))</script>`;

/** `{ offset, length }` pieces covering `size` bytes. Empty for 0. One piece exactly at the chunk size. */
export function chunkPlan(size, chunk = CHUNK_BYTES) {
  const n = Math.floor(Number(size));
  if (!Number.isFinite(n) || n <= 0) return [];
  const step = Math.max(1, Math.floor(Number(chunk) || CHUNK_BYTES));
  const parts = [];
  for (let offset = 0; offset < n; offset += step) {
    parts.push({ offset, length: Math.min(step, n - offset) });
  }
  return parts;
}

/** A chunk reply is usable only when it is exactly the length that was asked for. */
export function acceptChunk(byteLength, expected) {
  return byteLength === expected;
}

export function zoomPx(id) {
  return PDF_ZOOMS[id] ?? PDF_ZOOMS.fit;
}

/** Fit stays inside the panel width. Large and Max are drawn bigger and scroll both ways. */
export function zoomFit(id) {
  return id === "large" || id === "max" ? "both" : "width";
}

export function clampPage(page, count) {
  const n = Math.max(1, Math.floor(Number(count) || 1));
  const p = Math.floor(Number(page) || 1);
  if (p < 1) return 1;
  if (p > n) return n;
  return p;
}

const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);

/** Index just after the tag's real `>`, skipping quoted attribute values. -1 if the tag never ends. */
function tagEnd(src, i) {
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === ">") return i + 1;
    if (ch === '"' || ch === "'") {
      // An embedded image can be several MiB. Skip its value in one native search.
      i = src.indexOf(ch, i + 1);
      if (i < 0) return -1;
    }
  }
  return -1;
}

/** Index just after the closing raw-text tag, or the end of the page when it is never closed.
 *  Search the original page. A case-folded copy per raw tag blows QuickJS's instruction limit on a 1 MiB file. */
function rawEnd(src, from, name) {
  const re = new RegExp("</" + name + "(?=[\\s/>]|$)", "gi");
  re.lastIndex = from;
  let match = re.exec(src);
  while (match) {
    let j = match.index + match[0].length;
    while (j < src.length && " \t\n\r\f".includes(src[j])) j++;
    if (src[j] === ">") return j + 1;
    match = re.exec(src);
  }
  return src.length;
}

/**
 * Where a real `<head>`, `<html>` or doctype ends, and whether a real `<base>` element exists.
 * Comments, quoted attributes, and the bodies of script, style, textarea and title are not tags.
 */
function scanDocument(src, needBase) {
  // QuickJS copies the whole remaining page for slice(lt). Match at the cursor instead.
  const doctypeTag = /<!doctype\b/iy;
  const openTag = /<\/?\s*([A-Za-z][A-Za-z0-9:-]*)/y;
  let headEnd = -1;
  let htmlEnd = -1;
  let doctypeEnd = -1;
  let hasBase = false;
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    doctypeTag.lastIndex = lt;
    const doctype = doctypeTag.exec(src);
    if (doctype) {
      const end = tagEnd(src, lt + doctype[0].length);
      if (end < 0) break;
      if (doctypeEnd < 0) doctypeEnd = end;
      i = end;
      continue;
    }
    if (src.startsWith("<!", lt) || src.startsWith("<?", lt)) {
      const end = tagEnd(src, lt + 2);
      if (end < 0) break;
      i = end;
      continue;
    }
    openTag.lastIndex = lt;
    const open = openTag.exec(src);
    if (!open) {
      i = lt + 1;
      continue;
    }
    const closing = open[0].startsWith("</");
    const name = open[1].toLowerCase();
    const end = tagEnd(src, lt + open[0].length);
    if (end < 0) break;
    if (!closing) {
      if (name === "head" && headEnd < 0) headEnd = end;
      else if (name === "html" && htmlEnd < 0) htmlEnd = end;
      else if (name === "base") hasBase = true;
      if (headEnd >= 0 && (!needBase || hasBase)) break;
      if (RAW_TEXT.has(name)) {
        i = rawEnd(src, end, name);
        continue;
      }
    }
    i = end;
  }
  return { headEnd, htmlEnd, doctypeEnd, hasBase };
}

function insertAt(src, at, chunk) {
  if (at < 0) return null;
  return src.slice(0, at) + chunk + src.slice(at);
}

/** `file:///` URL whose path segments are encoded, with a trailing slash for `<base>`. */
export function fileBaseHref(dir) {
  const url = fileUrl(dir);
  return url === "file:///" ? url : url.replace(/\/+$/, "") + "/";
}

/** Same encoding, without the trailing slash, for a file Chromium should open. */
export function fileUrl(absPath) {
  const path = String(absPath ?? "");
  const drive = /^[a-z]:[\\/]/i.test(path);
  const parts = (drive ? path.replaceAll("\\", "/") : path).split("/");
  const encoded = parts.map((seg, i) => (i === 0 ? seg : encodeURIComponent(seg))).join("/");
  return (drive ? "file:///" : "file://") + encoded;
}

/**
 * The page plus a height probe, and for a local file a `<base>` so siblings load.
 * Inserted after the real `<head>` (not `<header>`), else after `<html>`, else after the doctype, else at the start.
 * A page that already has a `<base>` element keeps it. `dir` null means a remote file: no base.
 * A tag is real only outside comments, quoted attributes, and script, style, textarea and title.
 */
export function stageHtml(html, dir) {
  const src = String(html ?? "");
  const local = typeof dir === "string" && dir.length > 0;
  const found = scanDocument(src, local);
  const base = local && !found.hasBase ? `<base href="${fileBaseHref(dir)}">` : "";
  const chunk = base + PROBE;
  const at = found.headEnd >= 0 ? found.headEnd : found.htmlEnd >= 0 ? found.htmlEnd : found.doctypeEnd;
  const staged = at >= 0 ? insertAt(src, at, chunk) : chunk + src;
  return local ? staged : restrictRemote(staged);
}

// Both kinds of remote document are rendered from a file on this computer. Put the policy
// before any supplied markup, even a script before <head>. Keep an initial doctype in front.
function restrictRemote(src, insert = "") {
  const lead = /^\s*<!doctype[^>]*>/i.exec(src)?.[0] ?? "";
  return `${lead}<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${REMOTE_POLICY}">${insert}${src.slice(lead.length)}`;
}

export function stageBoardHtml(html, url) {
  const src = String(html ?? "");
  const base = String(url).slice(0, String(url).lastIndexOf("/") + 1).replace(/&/g, "&amp;").replace(/"/g, "%22").replace(/</g, "%3C");
  const own = scanDocument(src, true).hasBase ? "" : `<base href="${base}">`;
  return restrictRemote(src, own + PROBE);
}

// The banner is visible even when the network is off. Never show user information from a URL.
function hostOf(url) {
  const authority = String(url).match(/^https?:\/\/([^/?#]+)/i)?.[1] ?? "";
  const host = authority.slice(authority.lastIndexOf("@") + 1).toLowerCase();
  if (!host) return "";
  return host.length <= 260 && /^(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?$/.test(host) ? host : "unknown host";
}

const SKIP_URL = /^(?:data:|javascript:|mailto:|blob:|#)/i;

function considerUrl(raw, baseWeb, baseHost, web, relative) {
  const url = String(raw ?? "").trim();
  if (!url || SKIP_URL.test(url)) return;
  if (/^https?:\/\//i.test(url)) {
    const host = hostOf(url);
    if (host) web.set(host, (web.get(host) ?? 0) + 1);
    return;
  }
  if (url.startsWith("//")) {
    const host = hostOf(`https:${url}`);
    if (host) web.set(host, (web.get(host) ?? 0) + 1);
    return;
  }
  // A relative URL against a web `<base>` is a web asset, not a sibling file.
  if (baseWeb && !url.startsWith("/") && !url.startsWith("file:")) {
    if (baseHost) web.set(baseHost, (web.get(baseHost) ?? 0) + 1);
    return;
  }
  if (!url.startsWith("/") && !url.startsWith("file:")) relative.count += 1;
}

/**
 * Web assets (scripts, styles, fonts, module imports, srcset) and sibling-file references.
 * `data:` URLs are ignored. `count` is how many web URLs were found; `hosts` is unique.
 */
export function externalRefs(html) {
  // Skip inline payloads for these searches only. Stop at a colon so repeated "data:" in
  // plain text cannot make every match attempt scan the rest of the string.
  const src = String(html ?? "").replace(/\bdata:[^"'\s,:<>]*;base64,[a-z0-9+/=]+/gi, "data:");
  const baseMatch = src.match(/<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const baseHref = baseMatch ? (baseMatch[1] ?? baseMatch[2] ?? baseMatch[3] ?? "") : "";
  const baseWeb = /^https?:\/\//i.test(baseHref);
  const baseHost = baseWeb ? hostOf(baseHref) : "";
  const web = new Map();
  const relative = { count: 0 };
  // `<base href>` is not a request. Relatives against it are handled below.
  const body = src.replace(/<base\b[^>]*>/gi, " ");
  const attr = /\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let found;
  while ((found = attr.exec(body))) considerUrl(found[1] ?? found[2] ?? found[3], baseWeb, baseHost, web, relative);
  const srcset = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  while ((found = srcset.exec(body))) {
    for (const part of (found[1] ?? found[2] ?? "").split(",")) {
      considerUrl(part.trim().split(/\s+/)[0], baseWeb, baseHost, web, relative);
    }
  }
  const imports = /\bimport\s*(?:\(\s*)?["']([^"']+)["']|\bfrom\s+["']([^"']+)["']/g;
  while ((found = imports.exec(body))) considerUrl(found[1] ?? found[2], baseWeb, baseHost, web, relative);
  let count = 0;
  for (const n of web.values()) count += n;
  return { count, hosts: [...web.keys()], relative: relative.count };
}

export function webAssetNote(refs) {
  if (!refs?.count) return null;
  const shown = (refs.hosts ?? []).slice(0, 4).join(", ");
  const noun = refs.count === 1 ? "asset" : "assets";
  return `Uses ${refs.count} web ${noun}${shown ? ` (${shown})` : ""}. Blocked.`;
}

export function htmlBesideNote(relative, machine) {
  const n = Math.floor(Number(relative) || 0);
  if (n <= 0 || !machine) return null;
  const files = n === 1 ? "file" : "files";
  const verb = n === 1 ? "is" : "are";
  const shown = n === 1 ? "isn't" : "aren't";
  return `${n} ${files} beside this page ${verb} on ${machine} and ${shown} shown.`;
}

function commas(n) {
  return String(Math.max(0, Math.floor(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Shown when the page is taller than the screenshot cap. */
export function clipNote(full, shown, max = MAX_SHOT_HEIGHT) {
  const f = Math.floor(Number(full) || 0);
  const s = Math.floor(Number(shown) || 0);
  if (f > s && f > 0) return `Showing the first ${commas(Math.min(s, max))} of ${commas(f)} px`;
  return null;
}

/**
 * A cached shot does not remember the page's full height. At the cap, say the page may continue
 * rather than dropping the warning that the fresh render showed.
 */
export function cachedClipNote(height, max = MAX_SHOT_HEIGHT) {
  const h = Math.floor(Number(height) || 0);
  if (h >= max) return `Showing the first ${commas(max)} px. The page may be taller.`;
  return null;
}

/** Cache file for a rendered page. `fields` already include width, network and the caller’s inputs. */
export function renderName(hash, fields) {
  const hex = hash(JSON.stringify([RENDER_VERSION, ...fields]));
  return `${String(hex).slice(0, 24)}.png`;
}

/** Local and remote PDF pictures. `revision` is the open-time stat, so a replaced file is a new name. */
export function pdfRenderFields(pdfPath, page, px, revision) {
  return [
    "pdf",
    String(pdfPath ?? ""),
    Math.floor(Number(page) || 0),
    Math.floor(Number(px) || 0),
    revision?.inode ?? "",
    revision?.rev ?? "",
    revision?.size ?? 0,
  ];
}

/**
 * True while `job` is still the PDF this view is showing.
 * A prefetch may draw the next page, but it is not current once the file, page or zoom moved.
 */
export function pdfStillCurrent(job, live) {
  if (!job || !live) return false;
  if (job.seq !== live.seq || job.gen !== live.pdfGen) return false;
  if (live.kind !== "pdf") return false;
  if (job.prefetch) return true;
  return live.page === job.page && live.zoom === job.zoom;
}

/** Shown when the file on disk is no longer the revision this view opened. */
export const PDF_CHANGED_NOTE = "This PDF changed since it was opened. Reload.";

/**
 * The open PDF no longer matches the file. The notice is published for a prefetch too,
 * because that draw must not be stored against the revision the view still names.
 * Null when this view has moved on to another file.
 */
export function publishStalePdf(shown, job, live) {
  if (!shown || !job || !live) return null;
  if (job.seq !== live.seq || job.gen !== live.pdfGen) return null;
  if (live.kind !== "pdf") return null;
  return { ...shown, loadingPage: false, error: PDF_CHANGED_NOTE };
}

/**
 * The shown state after a PDF read finishes, or null when the view has moved on.
 * Call this after the last await. A prefetch never publishes.
 */
export function publishPdf(shown, job, payload, live) {
  if (!shown || !pdfStillCurrent(job, live)) return null;
  if (job.prefetch) return null;
  if (payload?.error) return { ...shown, loadingPage: false, error: payload.error };
  return {
    ...shown,
    image: payload.image,
    natural: payload.natural,
    page: job.page,
    loadingPage: false,
    error: undefined,
  };
}

/** One staged HTML file. `viewId` and `token` keep two views, and two renders, off the same path. */
export function stageFileName(viewId, token, width, net) {
  const id = String(viewId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 16) || "v";
  const tok = String(token ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 16) || "t";
  const w = Math.floor(Number(width) || 0);
  return `p${id}-${tok}-${w}-${net ? "on" : "off"}.html`;
}

export function beginStage(dir, viewId, token, width, net) {
  const root = String(dir ?? "").replace(/\/+$/, "");
  return { path: `${root}/${stageFileName(viewId, token, width, net)}`, created: false };
}

export function markStageWritten(job) {
  return job ? { ...job, created: true } : job;
}

/** Only the path this job finished writing. A failed write, or another view's file, is left alone. */
export function stageToUnlink(job) {
  return job?.created && job.path ? job.path : null;
}

/**
 * `STAT_SCRIPT` prints `seconds size inode revision path`.
 * `revision` is GNU `%.9Y` (subsecond, signed before 1970) or, on BSD, `seconds.000000000`.
 * Size stays the second field. The path may contain spaces.
 */
export function parseStat(stdout) {
  const line = String(stdout ?? "").replace(/\r?\n$/, "");
  const parts = line.split(" ");
  if (parts.length < 5) return null;
  const mtime = Number(parts[0]);
  const size = Number(parts[1]);
  const inode = parts[2];
  const rev = parts[3];
  const path = parts.slice(4).join(" ");
  if (!Number.isFinite(mtime) || !Number.isFinite(size) || size < 0) return null;
  if (!/^\d+$/.test(inode) || !/^-?\d+(\.\d+)?$/.test(rev)) return null;
  return { mtime, size, inode, rev, path };
}

/** Same bytes. Integer seconds are not enough: a same-size rewrite inside one second still changes `rev`. */
export function sameRevision(a, b) {
  if (!a || !b) return false;
  return Number(a.size) === Number(b.size) && String(a.inode) === String(b.inode) && String(a.rev) === String(b.rev);
}

/**
 * After the stat that follows the last chunk. `drop` when the view moved during that stat,
 * `changed` when the file is not the one the read started from, otherwise `keep`.
 */
export function afterFetch(before, after, seq, currentSeq) {
  if (seq !== currentSeq) return "drop";
  if (!sameRevision(before, after)) return "changed";
  return "keep";
}

/**
 * Choosing an HTML pin goes back through Visual. A missing picture, or a different width, has to be drawn.
 * An existing picture at the same width is only shown.
 */
export function htmlPinSelection(state, anchor) {
  if (!state || anchor?.kind !== "pin" || anchor.surface !== "html" || state.kind !== "html") return null;
  const width = anchor.width && anchor.width !== state.width ? anchor.width : state.width;
  const widthChanged = width !== state.width;
  const missing = !state.image && !state.htmlError;
  return { mode: "visual", width, clearImage: widthChanged, queue: widthChanged || missing };
}

/**
 * What a non-zero script exit means to the person. `kind` is `pdf` or `html`
 * (exit 7 names the missing tool). Exit 9 uses the last lines of stderr.
 */
export function exitMessage(code, { kind = "pdf", path = "", stderr = "" } = {}) {
  if (code === 2) return "Can't open that path";
  if (code === 3) return `No permission to read ${path}`;
  if (code === 4) return `${path} isn't there any more`;
  if (code === 6) return "This PDF needs a password. Open it in your PDF reader.";
  if (code === 7) {
    return kind === "html"
      ? "Install Chromium or Chrome on this computer to see this page. Text and Source still work."
      : "Install poppler (pdftoppm) on this computer to preview PDFs.";
  }
  if (code === 8) return "It took too long to draw";
  if (code === 9) {
    const lines = String(stderr ?? "").trim().split(/\r?\n/).filter(Boolean).slice(-3).join(" ");
    return lines || "Couldn't draw it";
  }
  return null;
}

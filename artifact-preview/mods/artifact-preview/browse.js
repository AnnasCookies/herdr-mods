// Pure helpers for the Browse tab. No Herdr or GPUI imports.
import { kindOf } from "./artifacts.js";

/** Rows drawn after sort and filter. The rest is a "N more" line, never a silent cut before sorting. */
export const BROWSE_ROW_CAP = 500;

/**
 * `LIST_DIR_SCRIPT` output: real path, `$HOME`, then type, target type, size, mtime, name,
 * all separated by NUL. A record cut off by the 4 MB cap is dropped.
 */
export function parseDir(raw) {
  const text = String(raw ?? "");
  const fields = text.split("\0");
  if (text.endsWith("\0")) {
    if (fields.length && fields[fields.length - 1] === "") fields.pop();
  } else {
    fields.pop();
  }
  if (fields.length < 2 || fields[0] === "") return null;
  const path = fields[0];
  const home = fields[1];
  const entries = [];
  for (let i = 2; i + 4 < fields.length; i += 5) {
    const type = fields[i];
    const target = fields[i + 1];
    const size = Number(fields[i + 2]);
    const mtime = Math.floor(Number(fields[i + 3]) || 0);
    const name = fields[i + 4];
    if (!name || name === "." || name === "..") continue;
    const broken = type === "l" && (target === "N" || target === "L" || target === "?");
    const dir = type === "d" || (type === "l" && target === "d");
    entries.push({
      type,
      target,
      size: Number.isFinite(size) ? size : 0,
      mtime,
      name,
      broken,
      dir,
    });
  }
  return { path, home, entries };
}

/** Folders first, then files, each by name without regard to case. */
export function sortEntries(entries) {
  return [...(entries ?? [])].sort((a, b) => {
    if (Boolean(a.dir) !== Boolean(b.dir)) return a.dir ? -1 : 1;
    const an = String(a.name).toLocaleLowerCase();
    const bn = String(b.name).toLocaleLowerCase();
    if (an < bn) return -1;
    if (an > bn) return 1;
    if (a.name < b.name) return -1;
    if (a.name > b.name) return 1;
    return 0;
  });
}

export function filterEntries(entries, query, dots) {
  const q = String(query ?? "").trim().toLocaleLowerCase();
  return (entries ?? []).filter((entry) => {
    if (!dots && String(entry.name).startsWith(".")) return false;
    if (!q) return true;
    return String(entry.name).toLocaleLowerCase().includes(q);
  });
}

export function prepareListing(parsed, { query = "", dots = false, cap = BROWSE_ROW_CAP } = {}) {
  const entries = filterEntries(sortEntries(parsed?.entries ?? []), query, dots);
  return {
    path: parsed?.path ?? "/",
    home: parsed?.home ?? "",
    rows: entries.slice(0, cap),
    more: Math.max(0, entries.length - cap),
  };
}

export function moreLabel(more) {
  const n = Math.max(0, Math.floor(Number(more) || 0));
  if (n <= 0) return null;
  const grouped = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${grouped} more. Filter to narrow.`;
}

export function parentPath(path) {
  const clean = String(path || "/").replace(/\/+$/, "") || "/";
  if (clean === "/") return "/";
  if (/^[a-z]:$/i.test(clean)) return clean + "/";
  const at = clean.lastIndexOf("/");
  if (at === 2 && /^[a-z]:/i.test(clean)) return clean.slice(0, 3);
  return at <= 0 ? "/" : clean.slice(0, at);
}

export function childPath(dir, name) {
  const base = String(dir || "/").replace(/\/+$/, "");
  if (!base) return `/${name}`;
  return `${base}/${name}`;
}

/** A file row can be opened only when it is a regular file, or a symlink to one, of a previewed kind. */
export function isActionableFile(entry) {
  if (!entry || entry.broken || entry.dir) return false;
  const type = entry.type === "l" ? entry.target : entry.type;
  if (type !== "f") return false;
  return Boolean(kindOf(entry.name));
}

/**
 * What a row click may do against the listing that has actually resolved.
 * A click from an older folder, or while the next folder is still loading, does nothing.
 * A file open carries no listing size or mtime: the caller stats the file at open time.
 * Home is always `~` on the machine now selected, never the previous machine's home path.
 */
export function browseOpenPlan(entry, resolved) {
  if (!resolved || !entry) return null;
  if (entry.listingSeq !== resolved.seq) return null;
  if ((entry.listingMachine ?? null) !== (resolved.machine ?? null)) return null;
  if (entry.listingPath !== resolved.path) return null;
  if (entry.dir && !entry.broken) return { action: "list", path: childPath(resolved.path, entry.name) };
  if (!isActionableFile(entry)) return null;
  return {
    action: "open",
    path: childPath(resolved.path, entry.name),
    machine: resolved.machine ?? null,
    from: null,
    stat: "fresh",
  };
}

export function homeTarget() {
  return "~";
}

/** Clickable crumbs. Home is labelled `~`. `/` is a single crumb. */
export function breadcrumbs(path, home) {
  const clean = String(path || "/").replace(/\/+$/, "") || "/";
  const homeClean = home ? String(home).replace(/\/+$/, "") : "";
  if (clean === "~") return [{ label: "~", path: "~" }];
  if (clean === "/") return [{ label: "/", path: "/" }];
  const drive = /^[a-z]:/i.exec(clean)?.[0] ?? "";
  const crumbs = [{ label: drive + "/", path: drive + "/" }];
  let acc = drive;
  for (const part of clean.slice(drive.length).split("/").filter(Boolean)) {
    acc += `/${part}`;
    crumbs.push({ label: homeClean && acc === homeClean ? "~" : part, path: acc });
  }
  return crumbs;
}

/**
 * Machine strip: This computer, then each named machine from `machines()`.
 * Duplicate names collapse. `layout: "unavailable"` is kept so the row can say it can't be reached.
 */
export function machineList(rows) {
  const out = [{ name: null, label: "This computer", layout: "ready" }];
  for (const row of rows ?? []) {
    if (!row || row.name == null || row.name === "") {
      if (row?.name == null && row?.layout) out[0] = { name: null, label: "This computer", layout: row.layout };
      continue;
    }
    if (out.some((m) => m.name === row.name)) continue;
    out.push({ name: row.name, label: row.name, layout: row.layout ?? "ready" });
  }
  return out;
}

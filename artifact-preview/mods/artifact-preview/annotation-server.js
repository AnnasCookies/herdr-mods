// One short-lived, loopback-only editor per opening. Only the launcher reads paths.
// The browser can request a page number, a save, or delivery to a listed agent.
import { openWindowsFile, requirePrivate, snapshotPage } from "./windows.js";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";

const MiB = 1024 * 1024;
export const MAX_STATE = 32 * MiB;
const IDLE = 30 * 60 * 1000;
const STATIC = new Map([
  ["/", "annotation.html"],
  ["/annotation.css", "annotation.css"],
  ...["client", "document", "export", "model"].map((name) => [`/annotation-${name}.js`, `annotation-${name}.js`]),
]);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
};

const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src data:; connect-src 'self'; frame-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const reply = (body, status = 200) => Response.json(body, { status, headers: HEADERS });
const fail = (status, error) => reply({ error }, status);
const bytes = (body, type) => new Response(body, { headers: { ...HEADERS, "Content-Type": type } });

export function limitedRead(path, max) {
  if (!isAbsolute(path)) throw new Error("Expected an absolute path");
  if (process.platform === "win32" && !lstatSync(path).isFile()) throw new Error("Not a regular file");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Error("File unavailable or too large");
    const data = readFileSync(fd);
    if (data.length !== stat.size) throw new Error("File changed during read");
    return data;
  } finally {
    closeSync(fd);
  }
}

export function privateDirectory(dir) {
  if (!isAbsolute(dir)) throw new Error("Expected a private directory");
  const created = mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (process.platform === "win32") return requirePrivate(dir, created !== undefined);
  if (!stat.isDirectory() || stat.mode & 0o077 || stat.uid !== process.getuid()) {
    throw new Error("Annotations require an owner-only folder");
  }
}

// A changed document or viewport gets a separate record. An mtime-only change does not.
function savedFile(descriptor, source) {
  const { key, directory, revision, kind } = descriptor;
  if (!/^[0-9a-f]{1,128}$/i.test(key) || typeof revision !== "string") throw new Error("Invalid document key");
  const hash = createHash("sha256")
    .update(JSON.stringify([key, revision, kind]))
    .update(source)
    .digest("hex");
  return join(directory, `${hash}.json`);
}

function readSaved(file) {
  try {
    return limitedRead(file, MAX_STATE).toString("utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

// Both editors write from different processes. One exclusive staging file serialises the
// revision check and atomic rename. A competing writer must reload, never overwrite.
export function saveReview(file, previous, data) {
  privateDirectory(dirname(file));
  const temp = `${file}.part`;
  let fd;
  try {
    fd = openSync(temp, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
  let published = false;
  try {
    if (readSaved(file) !== previous) return false;
    writeFileSync(fd, data);
    renameSync(temp, file);
    published = true;
    return true;
  } finally {
    closeSync(fd);
    if (!published) unlinkSync(temp);
  }
}

export async function pdfPage(pdf, page) {
  if (process.platform === "win32") return snapshotPage(pdf, page);
  const cmd = Bun.which("pdftoppm")
    ? ["pdftoppm", "-singlefile", "-f", String(page), "-l", String(page), "-scale-to", "2000", "-png", "-"]
    : [
        "gs",
        "-q",
        "-dSAFER",
        "-dBATCH",
        "-dNOPAUSE",
        "-sDEVICE=png16m",
        "-r160",
        `-dFirstPage=${page}`,
        `-dLastPage=${page}`,
        "-sOutputFile=%stdout",
        "-",
      ];
  // Supply the captured PDF on stdin. A replaced file cannot silently change later pages.
  const child = Bun.spawn(cmd, { stdin: pdf, stdout: "pipe", stderr: "ignore", timeout: 35_000 });
  const parts = [];
  let total = 0;
  for await (const part of child.stdout) {
    total += part.length;
    if (total > 32 * MiB) {
      child.kill();
      throw new Error("Page too large");
    }
    parts.push(part);
  }
  if ((await child.exited) !== 0 || !total) throw new Error("Cannot render PDF page");
  return Buffer.concat(parts, total);
}

// Native commands and the optional browser use the same content-bound save record.
export async function openReview(descriptor, options = {}) {
  const { kind, page, pages, asset, directory, agents = [] } = descriptor;
  const textual = ["text", "markdown", "html"].includes(kind);
  if (
    (!textual && !["pdf", "image", "svg"].includes(kind)) ||
    !Number.isSafeInteger(pages) ||
    pages < 1 ||
    (kind !== "pdf" && pages !== 1) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > pages ||
    !Array.isArray(agents)
  )
    throw new Error("Invalid document");
  privateDirectory(directory);
  const { validateState, importNotes } = await import("./annotation-model.js");
  const validate = options.validate ?? validateState;
  const source = limitedRead(asset, (kind === "pdf" ? 128 : textual ? 8 : 25) * MiB);
  const file = savedFile(descriptor, source);
  const previous = readSaved(file);
  const initial = validate(descriptor.initial, pages);
  const restored = previous === null ? initial : validate(JSON.parse(previous), pages);
  const state = importNotes(restored, initial);
  return { file, previous, state, validate, source, textual };
}

export async function createAnnotationServer(descriptor, options = {}) {
  const { kind, name, title, page, pages, width, asset, picture, agents = [] } = descriptor;
  const review = await openReview(descriptor, options);
  const { file, source, textual, validate } = review;
  let { previous, state } = review;
  const image = kind === "html" && picture ? limitedRead(picture, 32 * MiB) : textual ? null : source;
  const imageType =
    kind === "html"
      ? "image/png"
      : kind === "svg"
        ? "image/svg+xml"
        : (TYPES[extname(name).toLowerCase()] ?? TYPES[extname(asset).toLowerCase()]);
  const token = randomBytes(32).toString("hex");
  const bearer = Buffer.from(`Bearer ${token}`);
  let sending = false;
  let timer;
  const stop = () => {
    clearTimeout(timer);
    return server.stop(true);
  };
  const activity = () => {
    clearTimeout(timer);
    timer = setTimeout(stop, options.idleMs ?? IDLE);
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    development: false,
    idleTimeout: 120,
    maxRequestBodySize: MAX_STATE + 1024,
    error: () => fail(500, "The editor could not handle that request."),
    async fetch(req, host) {
      const authority = `127.0.0.1:${host.port}`;
      const path = new URL(req.url).pathname;
      const origin = req.headers.get("origin");
      // A local launch file navigates to the public, static shell. It has no access to the API.
      const landing = path === "/" && req.method === "GET" && req.headers.get("sec-fetch-mode") === "navigate";
      const site = req.headers.get("sec-fetch-site");
      if (
        req.headers.get("host") !== authority ||
        (origin && origin !== `http://${authority}`) ||
        (site && !landing && !["same-origin", "none"].includes(site))
      )
        return fail(403, "This editor is local.");
      const item = STATIC.get(path);
      if (item && req.method === "GET") return bytes(Bun.file(join(import.meta.dir, item)), TYPES[extname(item)]);
      const provided = Buffer.from(req.headers.get("authorization") ?? "");
      if (provided.length !== bearer.length || !timingSafeEqual(provided, bearer))
        return fail(401, "Reopen the editor from Preview.");
      activity();

      if (req.method === "GET") {
        if (path === "/api/ping") return reply({ ok: true });
        // Only the explicit send confirmation needs to disclose the destination metadata.
        if (path === "/api/destination") return reply({ path: descriptor.path, machine: descriptor.machine ?? null });
        if (path === "/api/document")
          return reply({
            name,
            title,
            kind,
            page,
            pages,
            width,
            state,
            saved: previous !== null,
            text: textual ? source.toString("utf8") : undefined,
            hasPicture: Boolean(image),
            agents: agents.map(({ address, label, status, createdMs }) => ({
              address,
              label,
              status,
              available: Number.isSafeInteger(createdMs) && createdMs > 0,
            })),
          });
        const index = Number(/^\/api\/page\/([1-9]\d*)$/.exec(path)?.[1]);
        if (image && index <= pages) {
          if (kind === "pdf") {
            try {
              return bytes(await pdfPage(source, index), "image/png");
            } catch {
              return fail(422, "Cannot draw this page. Check Poppler or Ghostscript.");
            }
          }
          if (imageType?.startsWith("image/")) return bytes(image, imageType);
        }
      }
      if (req.method === "POST" && path === "/api/close") {
        if (sending) return fail(409, "Wait for delivery before closing.");
        setTimeout(stop, 50);
        return reply({ closed: true });
      }
      if (req.method !== "POST" || !["/api/save", "/api/send"].includes(path)) return fail(404, "No such item.");
      if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
        return fail(415, "Expected JSON.");
      let next, address;
      try {
        const body = await req.json();
        address = body.address;
        next = validate(body.state, pages);
      } catch {
        return fail(400, "The annotations are invalid or too large.");
      }
      const data = JSON.stringify(next);
      if (Buffer.byteLength(data) > MAX_STATE) return fail(413, "Annotations exceed 32 MiB.");
      if (path === "/api/save") {
        try {
          if (!saveReview(file, previous, data))
            return fail(409, "Another editor saved changes. Save a copy before reopening.");
          previous = data;
          state = next;
          return reply({ saved: true });
        } catch {
          return fail(500, "Cannot save. Check permissions and available disk space.");
        }
      }
      if (
        typeof address !== "string" ||
        !agents.some((agent) => agent.address === address && agent.status !== "blocked")
      )
        return fail(409, "Select an available agent.");
      if (sending) return fail(409, "A send is already in progress.");
      sending = true;
      try {
        const deliver = options.deliver ?? (await import("./annotation-send.js")).deliverAnnotations;
        const result = await deliver(descriptor, next, address);
        return result?.sent ? reply({ sent: true }) : fail(502, "The agent did not confirm delivery.");
      } catch (e) {
        return fail(502, e?.safeMessage || "Could not send to this agent. Check the terminal and try again.");
      } finally {
        sending = false;
      }
    },
  });
  activity();
  return { url: `http://127.0.0.1:${server.port}/#${token}`, stop };
}

// Herdr's exec has a deadline. Keep the editor in its own process and wait for a
// readiness message, with no paths, document data or browser token on stdout.
async function launch(path) {
  const ready = Promise.withResolvers();
  const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, "--serve", path], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
    ipc: (message) => {
      if (message === "ready") ready.resolve();
    },
    onExit: () => ready.reject(new Error("Could not open editor")),
  });
  const timeout = setTimeout(() => ready.reject(new Error("Timed out starting editor")), 12_000);
  try {
    await ready.promise;
    child.disconnect();
    child.unref();
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export function readLaunch(path) {
  if (!isAbsolute(path) || !/^launch-[0-9a-f]{24}\.json$/.test(basename(path))) throw new Error("Invalid request");
  const d = JSON.parse(limitedRead(path, MAX_STATE + MiB).toString("utf8"));
  if (dirname(resolve(path)) !== resolve(d.directory)) throw new Error("Unexpected folder");
  if (
    d.temporaryAsset &&
    (!["text", "markdown", "html"].includes(d.kind) || d.asset !== path.replace(/\.json$/, ".txt"))
  ) {
    throw new Error("Unexpected staged asset");
  }
  return d;
}

// Opening the loopback URL directly would put its bearer fragment in the
// desktop opener's process arguments. Only the user's browser can read this file.
export function browserEntry(directory, url) {
  privateDirectory(directory);
  if (!/^http:\/\/127\.0\.0\.1:\d+\/#\w{64}$/.test(url)) throw new Error("Invalid local editor URL");
  const path = join(directory, "open-" + randomBytes(16).toString("hex") + ".html");
  const html = '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Opening Preview</title>' +
    '<script>location.replace(' + JSON.stringify(url) + ')</script>';
  writeFileSync(path, html, { flag: "wx", mode: 0o600 });
  let removed = false;
  const remove = () => {
    if (removed) return;
    unlinkSync(path);
    removed = true;
  };
  return { target: pathToFileURL(path).href, remove };
}

async function serve(path) {
  const d = readLaunch(path);
  let editor;
  try {
    editor = await createAnnotationServer(d);
  } finally {
    unlinkSync(path);
    if (d.temporaryAsset) unlinkSync(d.asset);
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const entry = browserEntry(d.directory, editor.url);
  process.once("exit", entry.remove);
  setTimeout(entry.remove, 60_000).unref();
  if (process.platform === "win32") {
    openWindowsFile(fileURLToPath(entry.target));
    process.send("ready");
    return;
  }
  const browser = Bun.spawn([opener, entry.target], { stdio: ["ignore", "ignore", "ignore"] });
  // Some desktop openers remain attached to the window for its whole lifetime.
  const code = await Promise.race([browser.exited, Bun.sleep(700).then(() => 0)]);
  if (code !== 0) throw new Error("Cannot launch browser");
  browser.unref();
  process.send("ready");
}

if (import.meta.main) {
  try {
    if (process.argv[2] === "--serve") await serve(process.argv[3]);
    else await launch(process.argv[2]);
  } catch {
    console.error(
      "Could not open the annotation editor. Check the browser, file size and annotation folder permissions.",
    );
    process.exit(1);
  }
}

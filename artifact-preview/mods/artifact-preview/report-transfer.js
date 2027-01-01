// Bun runs one bounded leg of a user-requested download. Only counters return
// to the panel. Large buffers never pass through the mod's JavaScript heap.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { CHUNK_BYTES, REPORT_HEADER, stageBoardHtml } from "./render.js";
import { FETCH_CHUNK_SCRIPT } from "./scripts.js";
import { MAX_HTML_MIB } from "./artifacts.js";
import { MAX_BOARD_HTML_BYTES } from "./board.js";

export function appendReport([machine, encoded, destination, start, count], read = fetchPart) {
  const offset = Number(start), length = Number(count);
  const path = Buffer.from(encoded, "base64").toString("utf8");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(machine) ||
      !path.startsWith("/") || !/\.html?$/i.test(path) || /[\x00-\x1f\x7f]/.test(path) ||
      !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
      length < 1 || length > CHUNK_BYTES || offset + length > MAX_HTML_MIB * 1024 ** 2) throw Error("Invalid transfer");
  const dir = join(process.cwd(), "data", "artifact-preview", "reports");
  const file = resolve(destination);
  if (!isAbsolute(destination) || dirname(file) !== dir || !/^\.pending\.[a-zA-Z0-9]{10}$/.test(basename(file)) ||
      !lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) throw Error("Unsafe transfer path");

  const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    const prefix = Buffer.from(REPORT_HEADER);
    if (!info.isFile() || info.nlink !== 1 || info.size !== (offset ? prefix.length + offset : 0) ||
        (process.platform !== "win32" && (info.uid !== process.getuid() || (info.mode & 0o077)))) throw Error("Unexpected transfer file");
    const part = read(machine, encoded, start, count);
    if (part.length !== length) throw Error("Incomplete chunk");
    if (!offset) writeFileSync(fd, prefix);
    writeFileSync(fd, part);
    if (fstatSync(fd).size !== prefix.length + offset + length) throw Error("Incomplete write");
  } finally {
    closeSync(fd);
  }
}

function fetchPart(machine, encoded, start, count) {
  // Do not create a new core if Herdr closed during a transfer.
  if (process.platform === "linux") {
    const runtime = process.env.XDG_RUNTIME_DIR || join("/run/user", String(process.getuid()));
    const socket = process.env.HC_SOCKET || join(runtime, "herdr-core", (process.env.HC_SESSION || "default") + ".sock");
    if (!statSync(socket).isSocket()) throw Error("No Herdr core");
  }
  const r = Bun.spawnSync(["hc", "exec", "--on", machine, "--timeout", "40", "sh", "-c", FETCH_CHUNK_SCRIPT, "sh", encoded, start, count],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 45000, maxBuffer: 8 * 1024 * 1024 });
  if (!r.success) throw Error("Transfer failed");
  return Buffer.from(r.stdout.toString("ascii"), "base64");
}

function boardPage([file, stage, url]) {
  const root = join(process.cwd(), "data", "artifact-preview");
  if (dirname(resolve(file)) !== join(root, "board") || dirname(resolve(stage)) !== join(root, "stage") ||
      !/^https?:\/\//i.test(url) || !/\.html$/.test(stage)) throw Error("Invalid board request");
  const st = lstatSync(file);
  if (!st.isFile() || st.size > MAX_BOARD_HTML_BYTES) throw Error("Invalid board file");
  const source = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const target = openSync(stage, "wx", 0o600);
    let complete = false;
    try {
      writeFileSync(target, "<!doctype html>" + stageBoardHtml("", url));
      const buf = Buffer.alloc(CHUNK_BYTES);
      for (let at = 0; at < st.size;) {
        const n = readSync(source, buf, 0, Math.min(buf.length, st.size - at), at);
        if (!n) throw Error("Incomplete board report");
        writeFileSync(target, buf.subarray(0, n));
        at += n;
      }
      complete = true;
    } finally {
      closeSync(target);
      if (!complete) unlinkSync(stage);
    }
  } finally { closeSync(source); }
}

if (import.meta.main) {
  try {
    const [op, ...args] = Bun.argv.slice(2);
    if (op === "board") boardPage(args);
    else if (op === "pull") appendReport(args);
    else throw Error("Unknown transfer");
  }
  catch { process.exitCode = 1; }
}

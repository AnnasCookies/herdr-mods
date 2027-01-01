// One explicit Herdr action per process. Source bytes, screenshots and the recipient's
// machine never appear in the argument list. Native actions do not start a web server.
import { clipboardPNG } from "./windows.js";
import { createHash } from "node:crypto";
import { lstatSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { limitedRead, MAX_STATE, openReview, privateDirectory, readLaunch, saveReview } from "./annotation-server.js";
import { validateState } from "./annotation-model.js";

const MiB = 1024 * 1024;
const PREFIX = "data:image/png;base64,";
const MAX_IMAGES = 24 * MiB;
const MAX_PNG = Math.floor((MAX_IMAGES - PREFIX.length) / 4) * 3;
const stale = "Another editor saved changes. Save a copy before reopening.";
const invalid = "Choose a valid PNG, JPEG or WebP image that fits the review.";
const tooLarge = "Screenshots must fit within 24 MiB after encoding. Try a smaller crop.";
const hash = (data) => createHash("sha256").update(data).digest("hex");
const tagOf = (file, previous) => basename(file, ".json") + ":" + (previous === null ? "new" : hash(previous));

function fail(message) {
  throw Object.assign(new Error(message), { safeMessage: message });
}

// Keep only the pixel data, palette and transparency. Discard text, EXIF and profiles,
// including on paste. Check CRCs and bound the decompressed scanlines before previewing.
export function pixels(data, fromBrowser = false) {
  if (!data.length || data.length > MAX_PNG || data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
    fail(invalid);
  const parts = [data.subarray(0, 8)];
  const compressed = [];
  const retained = new Map([
    ["sRGB", 1],
    ["gAMA", 4],
    ["cHRM", 32],
    ["pHYs", 9],
    ["cICP", 4],
  ]);
  let expected = 0,
    palette = false,
    transparency = false;
  for (let at = 8; at + 12 <= data.length;) {
    const length = data.readUInt32BE(at),
      end = at + 8 + length;
    const type = data.toString("latin1", at + 4, at + 8);
    if (
      end + 4 > data.length ||
      !/^[a-zA-Z]{4}$/.test(type) ||
      crc32(data.subarray(at + 4, end)) !== data.readUInt32BE(end)
    )
      fail(invalid);
    let keep = true;
    if (at === 8) {
      if (type !== "IHDR" || length !== 13) fail(invalid);
      const w = data.readUInt32BE(16),
        h = data.readUInt32BE(20),
        depth = data[24],
        colour = data[25];
      const channels = [1, 0, 3, 1, 2, 0, 4][colour];
      if (
        !w ||
        !h ||
        w * h > 64 * 1024 * 1024 ||
        !channels ||
        ![1, 2, 4, 8, 16].includes(depth) ||
        (colour === 3 && depth > 8) ||
        (depth < 8 && colour !== 0 && colour !== 3) ||
        data[26] ||
        data[27] ||
        data[28] > 1
      )
        fail(invalid);
      // Interlaced PNGs have seven separately filtered passes.
      const passes = data[28]
        ? [
            [0, 0, 8, 8],
            [4, 0, 8, 8],
            [0, 4, 4, 8],
            [2, 0, 4, 4],
            [0, 2, 2, 4],
            [1, 0, 2, 2],
            [0, 1, 1, 2],
          ]
        : [[0, 0, 1, 1]];
      for (const [x, y, dx, dy] of passes) {
        if (w > x && h > y)
          expected += (1 + Math.ceil((Math.ceil((w - x) / dx) * channels * depth) / 8)) * Math.ceil((h - y) / dy);
      }
      if (expected > 128 * MiB) fail(invalid);
    } else if (type === "PLTE") {
      if (compressed.length || palette || !length || length > 768 || length % 3) fail(invalid);
      palette = true;
    } else if (type === "tRNS") {
      if (compressed.length || transparency || !length || length > 256) fail(invalid);
      transparency = true;
    } else if (type === "IDAT") compressed.push(data.subarray(at + 8, end));
    else if (type === "IEND") {
      if (length || end + 4 !== data.length || !compressed.length || (data[25] === 3 && !palette)) fail(invalid);
      const stream = Buffer.concat(compressed);
      try {
        const { buffer, engine } = inflateSync(stream, { info: true, maxOutputLength: expected });
        if (buffer.length !== expected || engine.bytesWritten !== stream.length) fail(invalid);
      } catch {
        fail(invalid);
      }
      return Buffer.concat([...parts, data.subarray(at)]);
    } else {
      if (!/^[a-z]/.test(type)) fail(invalid);
      // Keep the browser canvas's numeric rendering hints byte-for-byte on a round trip.
      keep = fromBrowser && retained.get(type) === length;
    }
    if (keep) parts.push(data.subarray(at, end + 4));
    at = end + 4;
  }
  fail(invalid);
}

// Decode bytes, never a caller-supplied filename. Use the browser editor's size limit.
// Older versions of Bun can still accept bounded PNG screenshots.
async function attachment(data) {
  if (typeof Bun.Image !== "function") {
    if (data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
      fail("JPEG and WebP require Bun.Image. Attach a PNG instead.");
    return pixels(data);
  }
  try {
    const image = new Bun.Image(data, { maxPixels: 64 * 1024 * 1024 });
    const { format } = await image.metadata();
    if (!["png", "jpeg", "webp"].includes(format)) fail(invalid);
    return pixels(await image.resize(2400, 2400, { fit: "inside", withoutEnlargement: true }).png().buffer());
  } catch {
    fail(invalid);
  }
}

async function clipboard() {
  if (process.platform === "win32") {
    try { return clipboardPNG(); }
    catch { fail("No PNG available. Copy an image or attach a PNG instead."); }
  }
  const wayland = process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === "wayland";
  const cmd =
    process.platform === "darwin"
      ? ["pngpaste", "-"]
      : wayland && Bun.which("wl-paste")
        ? ["wl-paste", "--no-newline", "--type", "image/png"]
        : process.env.DISPLAY && Bun.which("xclip")
          ? ["xclip", "-selection", "clipboard", "-target", "image/png", "-out"]
          : null;
  if (!cmd || !Bun.which(cmd[0]))
    fail("Paste requires wl-paste on Wayland, xclip on X11 or pngpaste on macOS. You can attach a PNG instead.");
  const child = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5000 });
  const parts = [];
  let bytes = 0;
  for await (const part of child.stdout) {
    if ((bytes += part.length) > MAX_PNG) {
      child.kill();
      fail(tooLarge);
    }
    parts.push(part);
  }
  if ((await child.exited) !== 0 || !bytes) fail("No PNG available. Copy an image or attach a PNG instead.");
  return Buffer.concat(parts);
}

function remember(directory, data) {
  privateDirectory(directory);
  const name = hash(data) + ".png",
    file = join(directory, name);
  try {
    writeFileSync(file, data, { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (e.code !== "EEXIST" || !readAttachment(directory, name).equals(data)) throw e;
  }
  return name;
}

function readAttachment(directory, name) {
  if (typeof name !== "string" || !/^[0-9a-f]{64}\.png$/.test(name)) fail(invalid);
  privateDirectory(directory);
  const file = join(directory, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== "win32" && (stat.mode & 0o077 || stat.uid !== process.getuid()))) fail(invalid);
  const data = limitedRead(file, MAX_PNG);
  if (name !== hash(data) + ".png") fail("An attachment changed. Attach the screenshot again.");
  return data;
}

// Herdr's exec output is bounded. Only the file names cross back into the UI.
// The saved state remains self-contained for the browser and for future reopenings.
function compact(directory, state) {
  const marks = state.marks.map((mark) => ({
    ...mark,
    images: mark.images.map((url) =>
      remember(directory, pixels(Buffer.from(url.slice(PREFIX.length), "base64"), true)),
    ),
  }));
  const result = { ...state, marks };
  if (Buffer.byteLength(JSON.stringify(result)) > 7 * MiB)
    fail("This review is too large for the panel. Open it in the browser.");
  return result;
}

function expand(directory, state, pages, extra = 0) {
  if (!Array.isArray(state?.marks) || state.marks.length > 200) fail("Invalid annotation data.");
  let bytes = extra;
  const marks = state.marks.map((mark) => {
    if (!Array.isArray(mark?.images) || mark.images.length > 5) fail("Attach up to five images per annotation.");
    const images = mark.images.map((name) => {
      const data = readAttachment(directory, name);
      if ((bytes += PREFIX.length + 4 * Math.ceil(data.length / 3)) > MAX_IMAGES) fail(tooLarge);
      return PREFIX + data.toString("base64");
    });
    return { ...mark, images };
  });
  return validateState({ ...state, marks }, pages);
}

export async function runBridge(descriptor, options = {}) {
  const action = descriptor.native;
  const directory = join(descriptor.directory, "attachments");
  const { source, file, previous, state } = await openReview(descriptor);
  const tag = tagOf(file, previous);
  if (action.op === "load") return { ok: true, state: compact(directory, state), tag, saved: previous !== null };
  // A filename alone cannot bind a draft to its source because the path may have been reused.
  if (typeof action.tag !== "string" || !action.tag.startsWith(basename(file, ".json") + ":")) {
    fail("The document or page width changed. Reopen annotations for the current version.");
  }
  if (action.op === "paste" || action.op === "attach") {
    const bytes = action.op === "paste" ? await clipboard() : limitedRead(action.path, MAX_PNG);
    const image = await attachment(bytes);
    if (action.state)
      expand(directory, action.state, descriptor.pages, PREFIX.length + 4 * Math.ceil(image.length / 3));
    return { ok: true, image: remember(directory, image) };
  }
  if (action.op !== "export" && action.tag !== tag) fail(stale);
  const full = expand(directory, action.state, descriptor.pages);
  const data = JSON.stringify(full);
  if (Buffer.byteLength(data) > MAX_STATE) fail("Annotations exceed 32 MiB.");
  if (action.op === "save") {
    if (!saveReview(file, previous, data)) fail(stale);
    return { ok: true, saved: true, tag: tagOf(file, data) };
  }
  if (action.op === "send") {
    const deliver = options.deliver ?? (await import("./annotation-send.js")).deliverAnnotations;
    const result = await deliver(descriptor, full, action.address);
    if (!result?.sent) fail("Agent delivery was not confirmed.");
    return { ok: true, sent: true };
  }
  if (action.op === "export") {
    const copy = options.copy ?? (await import("./annotation-copy.js")).exportCopy;
    const result = await copy(descriptor, full, source, action.folder);
    if (!result?.path) fail("Could not save the annotated copy.");
    return { ok: true, path: result.path };
  }
  fail("Unknown annotation action.");
}

if (import.meta.main) {
  let failure = "Cannot open annotations. Check the document and folder permissions.";
  try {
    const launch = readLaunch(process.argv[2]);
    if (["attach", "paste"].includes(launch.native?.op))
      failure = "Cannot read this screenshot. Use a regular PNG, JPEG or WebP file.";
    const result = await runBridge(launch);
    console.log(JSON.stringify(result));
  } catch (error) {
    // Do not echo paths, submitted content or tool output into Herdr logs.
    console.log(JSON.stringify({ ok: false, error: error?.safeMessage || failure }));
  }
}

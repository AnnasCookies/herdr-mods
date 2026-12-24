// Pure image-header dimension parser and contain-fit pin coordinate maths.
// Supports PNG, GIF, JPEG (SOFn), WebP (VP8, VP8L, VP8X), BMP and SVG (width/height/viewBox).

function encodeUtf8(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const lo = str.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return new Uint8Array(out);
}

function decodeAsciiHead(b, maxBytes = 16384) {
  const len = Math.min(b.length, maxBytes);
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(b[i]);
  return out;
}

function toBytes(input) {
  if (!input) return null;
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (typeof input === "string") return encodeUtf8(input);
  return null;
}

function u16BE(b, i) { return (b[i] << 8) | b[i + 1]; }
function u16LE(b, i) { return b[i] | (b[i + 1] << 8); }
function u32BE(b, i) { return ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3]; }
function i32LE(b, i) { return b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24); }
function ascii(b, i, len) {
  let out = "";
  for (let k = 0; k < len && i + k < b.length; k++) out += String.fromCharCode(b[i + k]);
  return out;
}

function parsePng(b) {
  if (b.length < 24) return null;
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47 ||
      b[4] !== 0x0d || b[5] !== 0x0a || b[6] !== 0x1a || b[7] !== 0x0a) return null;
  if (ascii(b, 12, 4) !== "IHDR") return null;
  const width = u32BE(b, 16);
  const height = u32BE(b, 20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseGif(b) {
  if (b.length < 10) return null;
  const sig = ascii(b, 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  const width = u16LE(b, 6);
  const height = u16LE(b, 8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseJpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (i < b.length && b[i] === 0xff) i++;
    if (i >= b.length) return null;
    const marker = b[i++];
    // Standalone markers without length
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS before SOF
    if (i + 2 > b.length) return null;
    const segLen = u16BE(b, i);
    if (segLen < 2 || i + segLen > b.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segLen < 7) return null;
      const height = u16BE(b, i + 3);
      const width = u16BE(b, i + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += segLen;
  }
  return null;
}

function parseWebp(b) {
  if (b.length < 30 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8 ") {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    const width = u16LE(b, 26) & 0x3fff;
    const height = u16LE(b, 28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === "VP8L") {
    if (b[20] !== 0x2f) return null;
    const bits = (b[21]) | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === "VP8X") {
    const width = (b[24] | (b[25] << 8) | (b[26] << 16)) + 1;
    const height = (b[27] | (b[28] << 8) | (b[29] << 16)) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function parseBmp(b) {
  if (b.length < 26 || b[0] !== 0x42 || b[1] !== 0x4d) return null;
  const width = i32LE(b, 18);
  const height = Math.abs(i32LE(b, 22));
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseSvgLength(raw) {
  if (!raw) return null;
  const m = String(raw).trim().match(/^([0-9]*\.?[0-9]+)\s*(px|pt|pc|mm|cm|in)?$/i);
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v) || v <= 0) return null;
  const unit = (m[2] ?? "px").toLowerCase();
  const scale = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 }[unit] ?? 1;
  return v * scale;
}

function parseSvg(b) {
  const head = decodeAsciiHead(b, 16384);
  const tag = head.match(/<svg\b([^>]*)>/i)?.[1];
  if (!tag) return null;
  const attr = (name) => {
    const m = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
    return m ? (m[1] ?? m[2] ?? "") : null;
  };
  const w = parseSvgLength(attr("width"));
  const h = parseSvgLength(attr("height"));
  const vbRaw = attr("viewBox");
  let vbW = null;
  let vbH = null;
  if (vbRaw) {
    const parts = vbRaw.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      vbW = parts[2];
      vbH = parts[3];
    }
  }
  if (w && h) return { width: w, height: h };
  if (vbW && vbH) {
    if (w) return { width: w, height: w * (vbH / vbW) };
    if (h) return { width: h * (vbW / vbH), height: h };
    return { width: vbW, height: vbH };
  }
  return null;
}

/**
 * Extracts natural `{ width, height }` from image bytes (PNG, GIF, JPEG, WebP, BMP, SVG).
 * Returns `null` when the header cannot be parsed.
 */
export function imageSize(bytes, ext = "") {
  const b = toBytes(bytes);
  if (!b || b.length === 0) return null;
  const norm = String(ext ?? "").replace(/^\./, "").toLowerCase();
  if (norm === "svg") return parseSvg(b);
  return parsePng(b) ?? parseGif(b) ?? parseJpeg(b) ?? parseWebp(b) ?? parseBmp(b) ?? parseSvg(b);
}

/**
 * Computes the letterboxed / pillarboxed rectangle (`object-fit: contain`, centred)
 * of an image with `natural` size drawn inside `box`.
 */
export function containRect(box, natural) {
  if (!box || !natural) return null;
  const bw = Number(box.width);
  const bh = Number(box.height);
  const nw = Number(natural.width);
  const nh = Number(natural.height);
  if (!(bw > 0 && bh > 0 && nw > 0 && nh > 0)) return null;
  const scale = Math.min(bw / nw, bh / nh);
  const width = nw * scale;
  const height = nh * scale;
  return {
    x: (bw - width) / 2,
    y: (bh - height) / 2,
    width,
    height,
    scale,
  };
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

/**
 * Converts a pointer position relative to the container into percentage coordinates on the image.
 * Returns `null` when the click falls outside `rect` (on letterbox / pillarbox margins).
 */
export function toPct(point, rect, natural = null) {
  if (!point || !rect || !(rect.width > 0 && rect.height > 0)) return null;
  const px = Number(point.x);
  const py = Number(point.y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  if (px < rect.x || px > rect.x + rect.width || py < rect.y || py > rect.y + rect.height) {
    return null;
  }
  const rx = Math.max(0, Math.min(1, (px - rect.x) / rect.width));
  const ry = Math.max(0, Math.min(1, (py - rect.y) / rect.height));
  const out = {
    xPct: round1(rx * 100),
    yPct: round1(ry * 100),
  };
  if (natural && natural.width > 0 && natural.height > 0) {
    out.xPx = Math.round(rx * natural.width);
    out.yPx = Math.round(ry * natural.height);
    out.width = Math.round(natural.width);
    out.height = Math.round(natural.height);
  }
  return out;
}

/**
 * Converts a stored pin back into container-relative pixel coordinates inside `rect`.
 * Native `xPx`/`yPx` win over the 0.1% figures: on a tall page those round by more than a couple of pixels.
 * Older pins that only stored percentages still resolve.
 */
export function fromPct(pin, rect) {
  if (!pin || !rect || !(rect.width > 0 && rect.height > 0)) return null;
  const nw = Number(pin.width);
  const nh = Number(pin.height);
  const xPx = Number(pin.xPx);
  const yPx = Number(pin.yPx);
  if (nw > 0 && nh > 0 && Number.isFinite(xPx) && Number.isFinite(yPx)) {
    const rx = Math.max(0, Math.min(1, xPx / nw));
    const ry = Math.max(0, Math.min(1, yPx / nh));
    return { x: rect.x + rx * rect.width, y: rect.y + ry * rect.height };
  }
  const xPct = Math.max(0, Math.min(100, Number(pin.xPct) || 0));
  const yPct = Math.max(0, Math.min(100, Number(pin.yPct) || 0));
  return {
    x: rect.x + (xPct / 100) * rect.width,
    y: rect.y + (yPct / 100) * rect.height,
  };
}

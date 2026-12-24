// The native exporter needs neither a web view nor a running editor. Publish a complete,
// script-free document, with a numbered note for every mark, including resolved ones.
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join } from "node:path";
import { clamp, validateState } from "./annotation-model.js";
import { limitedRead, pdfPage } from "./annotation-server.js";
import { imageSize } from "./geometry.js";

const MiB = 1024 * 1024;
const MAX_BYTES = 140 * MiB;
const MAX_PAGES = 100;
const MAX_PIXELS = 48_000_000;
const esc = (s) =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const round = (x) => Number(x.toFixed(3));
const pct = (n) => round(n * 100) + "%";

class CopyError extends Error {
  constructor(message) {
    super(message);
    this.safeMessage = message;
  }
}

const STYLE = `
*{box-sizing:border-box}body{max-width:1160px;margin:auto;padding:24px;background:#f3f4f8;color:#202435;font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
header{margin:16px 0 24px}h1,h2,p,ol,figure,pre{margin:0}h1{font-size:26px;letter-spacing:-.6px}h2{font-size:16px;margin-bottom:12px}
small,header p{color:#61697d}section{padding:18px;border-radius:12px;background:white;margin-bottom:20px}
figure{position:relative;container-type:inline-size;box-shadow:0 0 0 1px #2024351c}
img{display:block;max-width:100%;height:auto}figure img{width:100%}svg{position:absolute;inset:0;width:100%;height:100%}
.box{position:absolute;overflow:hidden;white-space:pre-wrap;padding:.8cqw;line-height:1.25;background:#ffffffed}
ol{list-style:none;padding:0}li{border-left:3px solid var(--ink);padding:4px 12px;margin-top:18px;break-inside:avoid}
li:target{background:#f5f2ff}a{color:inherit;text-decoration:none}a:hover{text-decoration:underline}
li p,pre{white-space:pre-wrap}li img{margin:8px 8px 0 0;max-height:400px;max-width:min(100%,640px);border-radius:6px}
b{display:inline-block;color:white;background:var(--ink);text-align:center;min-width:23px;border-radius:16px;padding:2px 5px;font-size:12px}
del,ins{display:block;padding:6px 9px;white-space:pre-wrap}del{background:#fff2f0}ins{background:#ecf8f2;text-decoration:none}
@media(max-width:600px){body,section{padding:10px}}
@media print{body,section{margin:0;padding:0;background:white}section+section{break-before:page}figure{break-inside:avoid;margin:auto}*{print-color-adjust:exact}}
`;

// Rasterise SVG via stdin, with no base file or folder for resolving linked resources.
// Never embed a source SVG as active markup or pass an untrusted filename to a command.
async function rasterSVG(source) {
  if (!Bun.which("rsvg-convert")) throw new CopyError("Install rsvg-convert to save an SVG as an annotated copy.");
  const proc = Bun.spawn(["rsvg-convert", "--keep-aspect-ratio", "--width", "2400", "--height", "2400"], {
    stdin: source,
    stdout: "pipe",
    stderr: "ignore",
    timeout: 15000,
  });
  const chunks = [];
  let size = 0;
  for await (const chunk of proc.stdout) {
    size += chunk.length;
    if (size > 32 * MiB) {
      proc.kill();
      throw new CopyError("The rendered SVG exceeds 32 MiB.");
    }
    chunks.push(chunk);
  }
  if ((await proc.exited) !== 0 || !size) throw new CopyError("The SVG could not be rendered.");
  return Buffer.concat(chunks, size);
}

// Re-encode pixels before sharing. A camera image can carry GPS tags and even a freshly
// encoded PNG can retain its source profile. Keep only pixels and palette information.
async function raster(source) {
  if (typeof Bun.Image !== "function") {
    if (source.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
      throw new CopyError("This picture needs Bun.Image. Try a PNG instead.");
    const { pixels } = await import("./annotation-bridge.js");
    return pixels(source);
  }
  const bytes = await new Bun.Image(source, { maxPixels: MAX_PIXELS }).png().buffer();
  const keep = [bytes.subarray(0, 8)];
  for (let start = 8; start < bytes.length;) {
    const end = start + 12 + bytes.readUInt32BE(start);
    const type = bytes.toString("ascii", start + 4, start + 8);
    if (["IHDR", "PLTE", "tRNS", "IDAT", "IEND"].includes(type)) keep.push(bytes.subarray(start, end));
    start = end;
  }
  return Buffer.concat(keep);
}

function overlay(m, number, height) {
  const x = round(m.x * 1000),
    y = round(m.y * height),
    w = round(m.w * 1000),
    h = round(m.h * height);
  const ink = m.colour;
  const opacity = m.resolved ? 0.5 : 1;
  let shape = "",
    label = "";
  if (m.type === "box" || m.type === "text") {
    shape = `<rect x="${x}" y="${y}" width="${w}" height="${h}" stroke="${ink}" stroke-width="${m.size}" fill="${ink}" fill-opacity=".14"/>`;
    if (m.type === "text") {
      const s = m.style ?? {};
      // Style values have passed validateStyle's closed list. Text remains plain text.
      const css = `left:${pct(m.x)};top:${pct(m.y)};width:${pct(m.w)};height:${pct(m.h)};opacity:${opacity};border:${m.size / 10}cqw solid ${ink};color:${s.color ?? "#202435"};font:${s.fontStyle ?? "normal"} ${s.fontWeight ?? "400"} ${parseInt(s.fontSize ?? "22", 10) / 10}cqw/1.25 ${s.fontFamily ?? "system-ui"};text-decoration:${s.textDecoration ?? "none"};text-align:${s.textAlign ?? "left"}`;
      label = `<div class="box" style="${css}">${esc(m.text)}</div>`;
      shape = "";
    }
  } else if (m.type === "arrow" || m.type === "pen") {
    const points = m.points.map((p) => [round(p.x * 1000), round(p.y * height)]);
    shape = `<polyline points="${points.join(" ")}"/>`;
    if (m.type === "arrow") {
      const [[x0, y0], [x1, y1]] = points;
      const angle = Math.atan2(y1 - y0, x1 - x0);
      const length = 12 + m.size * 1.2;
      const tip = (d) => [round(x1 - length * Math.cos(angle + d)), round(y1 - length * Math.sin(angle + d))];
      shape += `<polyline points="${tip(-0.52)} ${x1},${y1} ${tip(0.52)}"/>`;
    }
    shape = `<g stroke="${ink}" stroke-width="${m.size}" fill="none" stroke-linecap="round" stroke-linejoin="round">${shape}</g>`;
  }
  const start = m.points?.[0] ?? m;
  const radius = number > 99 ? 16 : 13;
  const cx = round(clamp(start.x * 1000, radius, 1000 - radius)),
    cy = height < radius * 2 ? height / 2 : round(clamp(start.y * height, radius, height - radius));
  const pin = `<a href="#note-${number}"><circle cx="${cx}" cy="${cy}" r="${radius}" fill="${ink}" stroke="white" stroke-width="2"/><text x="${cx}" y="${cy}" fill="white" text-anchor="middle" dominant-baseline="central" font-size="13" font-weight="700">${number}</text></a>`;
  return { label, graphic: `<g opacity="${opacity}">${shape}${pin}</g>` };
}

function figure(png, marks) {
  const dimensions = imageSize(png, "png");
  if (!dimensions) throw new CopyError("Could not read picture dimensions.");
  const height = round((1000 * dimensions.height) / dimensions.width);
  const shapes = marks
    .filter(({ mark }) => mark.type !== "note")
    .map(({ mark, number }) => overlay(mark, number, height));
  return `<figure><img alt="Annotated page" src="data:image/png;base64,${png.toString("base64")}">${shapes.map((s) => s.label).join("")}<svg viewBox="0 0 1000 ${height}" aria-hidden="true">${shapes.map((s) => s.graphic).join("")}</svg></figure>`;
}

function note({ mark: m, number }, visual) {
  const where = m.type === "note" ? "File note" : `${m.type} · ${pct(m.x)} across, ${pct(m.y)} down`;
  const reference =
    m.surface === visual || m.type === "note"
      ? ""
      : " · " + (m.surface === "document" ? "Document view" : "Snapshot view");
  const images = m.images.map((src) => `<img src="${esc(src)}" alt="Screenshot for note ${number}">`).join("");
  return `<li id="note-${number}" style="--ink:${m.colour}"><b>${number}</b> <small>${where}${reference}${m.resolved ? " · Resolved" : ""}</small><p>${esc(m.text)}</p>${images}</li>`;
}

function change(edit) {
  const style = Object.entries(edit.style)
    .map(([k, v]) => esc(k) + " " + esc(v))
    .join(" · ");
  const text =
    edit.before === edit.after
      ? `<p>${esc(edit.after)}</p>`
      : `<del>${esc(edit.before)}</del><ins>${esc(edit.after)}</ins>`;
  return `<li style="--ink:#6954dc"><strong>${esc(edit.id)}</strong>${text}<small>${style}</small></li>`;
}

// Link a complete private file into the chosen folder. Exclusive creation alone cannot
// prevent a partially rendered export being mistaken for the finished copy.
function publish(folder, stem, chunks) {
  const temp = join(folder, ".review-" + crypto.randomUUID() + ".part");
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      for (const chunk of chunks) writeFileSync(fd, chunk);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let i = 1; i <= 1000; i++) {
      const path = join(folder, stem + "-annotated" + (i === 1 ? "" : "-" + i) + ".html");
      try {
        linkSync(temp, path);
        return { path };
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
    }
    throw new CopyError("Choose a different folder for this copy.");
  } finally {
    unlinkSync(temp);
  }
}

export async function exportCopy(descriptor, expandedState, sourceBuffer, folder) {
  let failure = "Choose an existing local folder for the annotated copy.";
  try {
    if (typeof folder !== "string" || !isAbsolute(folder) || !lstatSync(folder).isDirectory())
      throw new CopyError(failure);
    const root = realpathSync(folder);
    const { kind, pages, picture } = descriptor;
    if (!Number.isSafeInteger(pages) || pages < 1 || (kind !== "pdf" && pages !== 1) || pages > MAX_PAGES)
      throw new CopyError("Save a copy supports documents up to 100 pages.");
    failure = "The annotations cannot be exported. Check their contents and size.";
    const state = validateState(expandedState, pages);
    const name = basename(String(descriptor.name || "Review").replaceAll("\\", "/"));
    const stem =
      basename(name, extname(name))
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 100) || "Review";
    const chunks = [];
    let bytes = 0;
    const add = (value) => {
      bytes += Buffer.byteLength(value);
      if (bytes > MAX_BYTES) throw new CopyError("The annotated copy exceeds 140 MiB.");
      chunks.push(value);
    };
    add(
      `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(name)} · Review</title><style>${STYLE}</style></head><body><header><small>ANNOTATED COPY</small><h1>${esc(name)}</h1><p>${state.marks.length} annotations · ${state.edits.length} text edits</p></header>`,
    );
    const numbered = state.marks.map((mark, i) => ({ mark, number: i + 1 }));
    const deadline = Date.now() + 480000;
    for (let page = 1; page <= pages; page++) {
      const marks = numbered.filter((item) => item.mark.page === page);
      const plain = kind === "markdown" || kind === "text";
      const visual = plain ? "document" : "picture";
      add(
        `<section><h2>${kind === "pdf" ? "Page " + page + " of " + pages : kind === "html" ? "Original snapshot" : plain ? "Document" : "Picture"}</h2>`,
      );
      if (plain && !picture) {
        add("<pre>" + esc(sourceBuffer.toString("utf8")) + "</pre>");
      } else {
        let png;
        if (kind === "pdf") {
          if (Date.now() > deadline) throw new CopyError("Preparing this PDF took too long. Try a smaller PDF.");
          failure = "Cannot draw the PDF. Check Poppler or Ghostscript.";
          png = await pdfPage(sourceBuffer, page);
        } else {
          failure = "Cannot prepare the annotated picture. Check the file format and size.";
          if (kind === "image") png = await raster(sourceBuffer);
          else if (kind === "svg") png = await rasterSVG(sourceBuffer);
          else if (plain || kind === "html") {
            failure = "The preview image is unavailable. Render the page again before exporting.";
            if (!picture) throw new CopyError(failure);
            png = await raster(limitedRead(picture, 32 * MiB));
          } else throw new CopyError("This document type is unavailable for export.");
        }
        if (bytes + 4 * Math.ceil(png.length / 3) > MAX_BYTES)
          throw new CopyError("The annotated copy exceeds 140 MiB.");
        add(
          figure(
            png,
            marks.filter(({ mark }) => mark.surface === visual),
          ),
        );
      }
      if (kind === "html" && (state.edits.length || marks.some(({ mark }) => mark.surface === "document")))
        add(
          "<p>Document view annotations and text edits are listed separately. Their positions may differ from this snapshot.</p>",
        );
      add("<ol>");
      for (const item of marks) add(note(item, visual));
      add("</ol></section>");
    }
    if (state.edits.length) {
      add("<section><h2>Text and formatting edits</h2><ol>");
      for (const edit of state.edits) add(change(edit));
      add("</ol></section>");
    }
    add("</body></html>");
    failure = "Could not write the copy. Choose a writable local folder with enough space.";
    return publish(root, stem, chunks);
  } catch (e) {
    if (e instanceof CopyError) throw e;
    throw new CopyError(failure);
  }
}

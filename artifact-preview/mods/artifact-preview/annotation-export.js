import { clamp } from "./annotation-model.js";

export function bitmap(w, h) {
  // Fit very tall reports within browser canvas limits without changing normalised coordinates.
  const c = document.createElement("canvas");
  const scale = Math.min(1, 16000 / Math.max(w, h), Math.sqrt(16000000 / (w * h)));
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  return c;
}

function label(c, m, x, y, w, h, scale) {
  const f = m.style || {};
  const size = parseInt(f.fontSize || "22") * scale;
  const gap = 8 * scale;
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.fillStyle = "#ffffffef";
  c.fillRect(x, y, w, h);
  c.strokeRect(x, y, w, h);
  c.font = [f.fontStyle || "normal", f.fontWeight || "400", size + "px", f.fontFamily || "system-ui"].join(" ");
  c.textAlign = f.textAlign || "left";
  c.textBaseline = "top";
  c.fillStyle = f.color || "#202435";
  const pos = x + (f.textAlign === "center" ? w / 2 : f.textAlign === "right" ? w - gap : gap);
  let top = y + gap;
  function print(text) {
    c.fillText(text, pos, top);
    if (f.textDecoration === "underline") {
      const length = c.measureText(text).width;
      c.fillRect(
        pos - (f.textAlign === "center" ? length / 2 : f.textAlign === "right" ? length : 0),
        top + size,
        length,
        scale,
      );
    }
    top += size * 1.25;
  }
  for (const line of m.text.split("\n")) {
    if (top > y + h) break;
    let part = "";
    for (const ch of line) {
      if (part && c.measureText(part + ch).width > w - 2 * gap) {
        print(part);
        part = "";
      }
      part += ch;
      if (top > y + h) break;
    }
    print(part);
  }
  c.restore();
}

export function rect(m, w, h) {
  return { x: m.x * w, y: m.y * h, width: m.w * w, height: m.h * h };
}

export function drawMarks(canvas, marks, page, surface, w, h, selected = null, zoom = 1) {
  const c = canvas.getContext("2d");
  c.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
  c.clearRect(0, 0, w, h);
  const unit = clamp(w / 1000, 0.45, 8);
  const scale = Math.max(unit, 0.72 / zoom);
  marks.forEach((m, index) => {
    if (m.type === "note" || m.page !== page || m.surface !== surface) return;
    const { x, y, width, height } = rect(m, w, h);
    c.save();
    c.globalAlpha = m.resolved ? 0.5 : 1;
    c.lineWidth = m.size * unit;
    c.strokeStyle = m.colour;
    c.fillStyle = m.colour;
    c.lineJoin = c.lineCap = "round";
    if (m.type === "box") {
      c.fillStyle = m.colour + "24";
      c.fillRect(x, y, width, height);
      c.strokeRect(x, y, width, height);
    } else if (m.type === "text") {
      label(c, m, x, y, width, height, unit);
    } else if (m.points) {
      c.beginPath();
      m.points.forEach((p) => c.lineTo(p.x * w, p.y * h));
      c.stroke();
      if (m.type === "arrow") {
        const [a, b] = m.points;
        const angle = Math.atan2((b.y - a.y) * h, (b.x - a.x) * w);
        const length = (12 + m.size * 1.2) * unit;
        c.beginPath();
        for (const delta of [-0.52, 0.52]) {
          c.moveTo(b.x * w, b.y * h);
          c.lineTo(b.x * w - length * Math.cos(angle + delta), b.y * h - length * Math.sin(angle + delta));
        }
        c.stroke();
      }
    }
    if (selected === m.id && m.type !== "pin") {
      c.save();
      c.lineWidth = 1.5 / zoom;
      c.strokeStyle = "#2f2559";
      c.setLineDash([5 / zoom, 4 / zoom]);
      c.strokeRect(x - 4 / zoom, y - 4 / zoom, width + 8 / zoom, height + 8 / zoom);
      c.setLineDash([]);
      if (m.type === "text" || m.type === "box") {
        c.fillStyle = "#fff";
        c.fillRect(x + width - 5 / zoom, y + height - 5 / zoom, 10 / zoom, 10 / zoom);
        c.strokeRect(x + width - 5 / zoom, y + height - 5 / zoom, 10 / zoom, 10 / zoom);
      }
      c.restore();
    }
    const start = m.points?.[0] ?? m;
    const r = (index < 99 ? 13 : 16) * scale;
    const px = clamp(start.x * w, r, w - r),
      py = clamp(start.y * h, r, h - r);
    c.beginPath();
    c.arc(px, py, r, 0, Math.PI * 2);
    c.fillStyle = m.colour;
    c.shadowColor = "#14223748";
    c.shadowBlur = 6 * scale;
    c.shadowOffsetY = 2 * scale;
    c.fill();
    c.shadowColor = "transparent";
    c.strokeStyle = "#fff";
    c.lineWidth = 2 * scale;
    c.stroke();
    if (selected === m.id) {
      c.beginPath();
      c.arc(px, py, r + 3.5 * scale, 0, Math.PI * 2);
      c.strokeStyle = m.colour;
      c.stroke();
    }
    c.font = "bold " + 13 * scale + "px system-ui";
    c.fillStyle = "#fff";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(String(index + 1), px, py);
    c.restore();
  });
}

export function flatten(image, marks, page) {
  const w = image.naturalWidth,
    h = image.naturalHeight;
  const c = bitmap(w, h),
    overlay = bitmap(w, h);
  const painter = c.getContext("2d");
  painter.drawImage(image, 0, 0, c.width, c.height);
  drawMarks(overlay, marks, page, "picture", w, h, null, 100);
  painter.drawImage(overlay, 0, 0);
  return c;
}

export function download(blob, filename) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename.replace(/[^A-Za-z0-9_. -]/g, "_");
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const esc = (s) =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function notes(marks, page, surface) {
  return marks
    .map((m, i) => {
      if (m.page !== page || m.surface !== surface) return "";
      return (
        '<li style="border-color:' +
        m.colour +
        '"><strong>' +
        (i + 1) +
        " · " +
        esc(m.type) +
        (m.resolved ? " · Resolved" : "") +
        "</strong><p>" +
        esc(m.text) +
        "</p>" +
        m.images.map((pic) => '<img alt="Attached screenshot" src="' + esc(pic) + '">').join("") +
        "</li>"
      );
    })
    .join("");
}

// Generate a stand-alone, script-free copy. Only rasterised pictures and sandboxed,
// sanitised markup are embedded. No local filenames, service URLs or launch tokens.
export async function annotatedCopy(doc, state, getPicture, documentHTML, docSize, progress) {
  const chunks = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; frame-src \'self\' about:; base-uri \'none\'; form-action \'none\'"><title>',
    esc(doc.name),
    " · Annotated</title><style>body{font:15px/1.5 system-ui;background:#f2f3f7;color:#22273a;margin:0 auto;padding:20px;max-width:1320px}h1,h2{overflow-wrap:anywhere}h1{font-size:23px}h2{font-size:16px}section{margin:1em 0;background:white;padding:18px;border-radius:10px;overflow:auto}section+section{break-before:page}li{border-left:4px solid;margin:1em 0;padding:6px 14px;break-inside:avoid;overflow-wrap:anywhere}ol{list-style:none;padding:0}p{white-space:pre-wrap;margin:0}img{width:100%;display:block}li img{max-width:520px;margin-top:8px}.doc{position:relative}iframe{border:0;display:block}.layer{position:absolute;inset:0;height:100%;pointer-events:none}@media print{body,section{margin:0;padding:0;background:white;overflow:visible}img{max-height:95vh;object-fit:contain}.doc{zoom:0.52}}</style></head><body><h1>",
    esc(doc.name),
    "</h1>",
  ];
  let size = 0;
  function push(s) {
    size += s.length;
    if (size > 140 * 1024 * 1024) throw new Error("Copy exceeds 140 MB. Save locally or export one page as PNG.");
    chunks.push(s);
  }
  if (documentHTML) {
    const { w, h } = docSize;
    const layer = bitmap(w, h);
    drawMarks(layer, state.marks, 1, "document", w, h, null, 100);
    push(
      '<section><h2>Document</h2><div class="doc" style="width:' +
        w +
        "px;height:" +
        h +
        'px"><iframe title="Edited document" sandbox width="' +
        w +
        '" height="' +
        h +
        '" srcdoc="' +
        esc(documentHTML) +
        '"></iframe><img class="layer" alt="Mark-up" src="' +
        layer.toDataURL() +
        '"></div><ol>' +
        notes(state.marks, 1, "document") +
        "</ol></section>",
    );
  }
  if (!documentHTML || state.view === "picture" || state.marks.some((m) => m.surface === "picture")) {
    for (let page = 1; page <= doc.pages; page++) {
      progress(page);
      const img = await getPicture(page);
      const flat = flatten(img, state.marks, page);
      push(
        "<section><h2>" +
          (doc.kind === "pdf" ? "Page " + page : "Snapshot") +
          '</h2><img alt="Annotated page" src="' +
          flat.toDataURL() +
          '"><ol>' +
          notes(state.marks, page, "picture") +
          "</ol></section>",
      );
      flat.width = 1;
    }
  }
  chunks.push("</body></html>");
  return new Blob(chunks, { type: "text/html;charset=utf-8" });
}

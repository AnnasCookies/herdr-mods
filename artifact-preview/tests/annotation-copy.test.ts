import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
import { dirname, join } from "node:path";
// @ts-expect-error TS7016: the mod ships as plain JavaScript.
import { exportCopy } from "../mods/artifact-preview/annotation-copy.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const image = "data:image/png;base64," + png.toString("base64");
const fresh = () => mkdtempSync(join(tmpdir(), "herdr-copy-"));
const desc = { name: "report.png", kind: "image", pages: 1, path: "/work/PRIVATE_PATH", machine: "PRIVATE_MACHINE" };
const mark = {
  type: "pin",
  id: "a",
  colour: "#167bd5",
  size: 3,
  resolved: false,
  page: 1,
  surface: "picture",
  x: 0.2,
  y: 0.4,
  w: 0,
  h: 0,
  text: "Check the title",
  images: [] as string[],
};
const review = { version: 1, marks: [mark], edits: [], view: "picture" };
const load = (out: { path: string }) => readFileSync(out.path, "utf8");

test("the standalone copy includes labelled shapes, resolved comments and screenshots, never source metadata", async () => {
  const root = fresh();
  const payload = Buffer.from("Description\0PRIVATE_NOTE");
  const text = Buffer.alloc(12 + payload.length);
  text.writeUInt32BE(payload.length, 0);
  text.write("tEXt", 4);
  payload.copy(text, 8);
  text.writeUInt32BE(crc32(text.subarray(4, -4)), text.length - 4);
  const input = Buffer.concat([png.subarray(0, 33), text, png.subarray(33)]);
  const marks = [
    mark,
    { ...mark, id: "b", type: "box", w: 0.25, h: 0.3, text: "<script>alert(1)</script>", images: [image] },
    {
      ...mark,
      id: "c",
      type: "arrow",
      w: 0.4,
      h: 0.2,
      points: [
        { x: 0.6, y: 0.6 },
        { x: 0.2, y: 0.4 },
      ],
    },
    {
      ...mark,
      id: "d",
      type: "pen",
      w: 0.4,
      h: 0.3,
      points: [
        { x: 0.2, y: 0.5 },
        { x: 0.3, y: 0.7 },
        { x: 0.6, y: 0.4 },
      ],
    },
    {
      ...mark,
      id: "e",
      type: "text",
      w: 0.4,
      h: 0.1,
      style: { fontFamily: "Georgia", fontWeight: "700", fontSize: "28px", color: "#112233" },
      text: "Use <an example>",
    },
    { ...mark, id: "f", type: "note", text: "Already fixed", resolved: true },
  ];
  const result = await exportCopy(desc, { ...review, marks }, input, root);
  const html = load(result);
  expect(result.path).toBe(join(realpathSync(root), "report-annotated.html"));
  if (process.platform !== "win32") expect(statSync(result.path).mode & 0o777).toBe(0o600);
  expect(html).toContain("default-src 'none'");
  expect(html).toContain('href="#note-1"');
  expect(html).toContain('<rect x="200" y="400" width="250" height="300"');
  expect(html).toContain('<polyline points="600,600 200,400"');
  expect(html).toContain('<polyline points="200,500 300,700 600,400"');
  expect(html).toContain("2.8cqw/1.25 Georgia");
  expect(html).toContain("Use &lt;an example&gt;");
  expect(html).toContain("Already fixed");
  expect(html).toContain("Resolved");
  expect(html).toContain(image);
  expect(html.match(/<li id="note-/g)).toHaveLength(marks.length);
  expect(html).not.toMatch(/<script|<iframe|PRIVATE_|file:|https?:/);
  const pixels = Buffer.from(html.match(/src="data:image\/png;base64,([^"]+)"/)![1]!, "base64");
  expect(pixels.includes(Buffer.from("PRIVATE_NOTE"))).toBe(false);
});

test("HTML uses the picture only, distinguishes browser notes and reports text and style edits", async () => {
  const root = fresh();
  const picture = join(root, "page.png");
  writeFileSync(picture, png);
  const source = Buffer.from("<script>HIDDEN_CONTENT</script>");
  const edits = [{ id: "text-0", before: "Old", after: "New <title>", style: { fontWeight: "700", color: "#be3355" } }];
  const marks = [mark, { ...mark, id: "b", surface: "document", text: "An HTML note" }];
  const result = await exportCopy(
    { ...desc, name: "sample.html", kind: "html", picture },
    { ...review, marks, edits },
    source,
    root,
  );
  const html = load(result);
  expect(html).not.toContain("HIDDEN_CONTENT");
  expect(html).toContain("<del>Old</del><ins>New &lt;title&gt;</ins>");
  expect(html).toContain("fontWeight 700");
  expect(html).toContain("Document view");
  expect(html).toContain("An HTML note");
  expect(html).toContain('href="#note-1"');
  expect(html).not.toContain('href="#note-2"');
  await expect(exportCopy({ ...desc, kind: "html" }, review, source, root)).rejects.toThrow("Render the page again");
});

test("text uses escaped source and Markdown can carry a visual document overlay", async () => {
  const root = fresh();
  const plain = { ...desc, name: "notes.md", kind: "markdown" };
  const source = Buffer.from("# Notes\n<img onerror=run()>\n</pre><script>x</script>");
  const state = { ...review, marks: [{ ...mark, surface: "document" }] };
  const first = load(await exportCopy(plain, state, source, root));
  expect(first).toContain("&lt;/pre&gt;&lt;script&gt;x&lt;/script&gt;");
  expect(first).toContain("Check the title");
  expect(first).not.toContain("<script>");
  const picture = join(root, "source.png");
  writeFileSync(picture, png);
  const second = load(await exportCopy({ ...plain, picture }, state, source, root));
  expect(second).toContain('href="#note-1"');
  expect(second).not.toContain("onerror");
});

test.skipIf(!Bun.which("rsvg-convert"))(
  "SVG is rasterised without carrying executable markup into the copy",
  async () => {
    const root = fresh();
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400" onload="PRIVATE_MARKER"><rect width="60" height="40" /></svg>',
    );
    const html = load(await exportCopy({ ...desc, kind: "svg", name: "logo.svg" }, review, svg, root));
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain('viewBox="0 0 1000 500"');
    expect(html).not.toContain("PRIVATE_MARKER");
  },
);

test.skipIf(process.platform === "win32")(
  "copies never replace a file or follow a symlink, even under simultaneous exports",
  async () => {
    const root = fresh();
    const original = join(root, "note-annotated.html");
    writeFileSync(original, "keep");
    symlinkSync(original, join(root, "note-annotated-2.html"));
    const text = { ...desc, kind: "text", name: "../../private/note.txt" };
    const write = () => exportCopy(text, review, Buffer.from("safe"), root);
    const [first, second] = await Promise.all([write(), write()]);
    expect(first.path).not.toBe(second.path);
    expect(dirname(first.path)).toBe(realpathSync(root));
    expect(dirname(second.path)).toBe(realpathSync(root));
    expect(readFileSync(original, "utf8")).toBe("keep");
    expect(readdirSync(root)).toHaveLength(4);
    const nested = join(root, "link");
    symlinkSync(root, nested);
    await expect(exportCopy(text, review, png, nested)).rejects.toThrow("folder");
  },
);

test("invalid state and oversized inputs leave no partial document", async () => {
  const root = fresh();
  await expect(
    exportCopy(desc, { ...review, marks: [{ ...mark, colour: 'red" onload="unexpected' }] }, png, root),
  ).rejects.toThrow("annotations");
  await expect(exportCopy({ ...desc, kind: "pdf", pages: 101 }, review, png, root)).rejects.toThrow("100 pages");
  await expect(exportCopy(desc, review, Buffer.from("not an image"), root)).rejects.toThrow("picture");
  await expect(exportCopy(desc, review, png, "relative")).rejects.toThrow("folder");
  expect(readdirSync(root)).toEqual([]);
});

// Two small blank pages with their dimensions reversed. Each needs its own viewBox.
function twoPages() {
  let text = "%PDF-1.4\n";
  const offsets = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 200 400] >>",
    "<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 400 200] >>",
  ].map((body, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.from(
    text +
      "xref\n0 5\n0000000000 65535 f \n" +
      offsets.join("") +
      "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n" +
      text.length +
      "\n%%EOF\n",
  );
}

test.skipIf(!Bun.which("pdftoppm") && !Bun.which("gs"))(
  "every PDF page is rendered, including pages with no notes",
  async () => {
    const root = fresh();
    const html = load(
      await exportCopy(
        { ...desc, name: "report.pdf", kind: "pdf", pages: 2 },
        { ...review, marks: [{ ...mark, page: 2 }] },
        twoPages(),
        root,
      ),
    );
    const pages = html.split("<section>");
    expect(pages).toHaveLength(3);
    expect(pages[1]).toContain("Page 1 of 2");
    expect(pages[1]).toContain('viewBox="0 0 1000 2000"');
    expect(pages[1]).not.toContain('href="#note-1"');
    expect(pages[2]).toContain("Page 2 of 2");
    expect(pages[2]).toContain('viewBox="0 0 1000 500"');
    expect(pages[2]).toContain('href="#note-1"');
  },
  85000,
);

import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error TS7016: the mod ships as plain JavaScript.
import { browserEntry, createAnnotationServer, privateDirectory } from "../mods/artifact-preview/annotation-server.js";

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
});

function expectOwnerOnly(file: string, mode: number) {
  if (process.platform !== "win32") {
    expect(statSync(file).mode & 0o777).toBe(mode);
    return;
  }
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::InputEncoding = [Text.Encoding]::UTF8
    $path = [Console]::In.ReadToEnd()
    $acl = if ([IO.Directory]::Exists($path)) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or !$acl.Access.Count) {exit 1}
    foreach ($rule in $acl.Access) {
      if ($rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]) -ne $sid) {exit 2}
    }`;
  const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
    { stdin: Buffer.from(file), stdout: "ignore", stderr: "ignore", timeout: 6000 });
  expect(result.exitCode).toBe(0);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "herdr-annotation-"));
  const asset = join(root, "source.txt");
  writeFileSync(asset, "<main>Example</main>");
  return {
    key: "ae".repeat(20),
    revision: "html-1280",
    name: "Design.html",
    title: "Design review",
    kind: "html",
    page: 1,
    pages: 1,
    width: 1280,
    path: "/private/drafts/Design.html",
    machine: "studio",
    agents: [
      { address: "t4", createdMs: 44, label: "Design", status: "working" },
      { address: "studio/t2", createdMs: 123, label: "Code", status: "blocked" },
    ],
    initial: { version: 1, marks: [], edits: [], view: "document" },
    asset,
    directory: join(root, "annotations"),
  };
}

async function editor(file: ReturnType<typeof fixture> & { picture?: string }, options = {}) {
  const service = await createAnnotationServer(file, options);
  stops.push(service.stop);
  const { origin, hash } = new URL(service.url);
  const auth = { Authorization: "Bearer " + hash.slice(1) };
  const get = (path: string) => fetch(origin + path, { headers: auth });
  const post = (path: string, body: unknown) =>
    fetch(origin + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { ...auth, "Content-Type": "application/json" },
    });
  return { origin, hash, auth, get, post };
}

test("the opener only gets a private local file without the bearer or document path", async () => {
  const source = fixture();
  const { origin, hash } = await editor(source);
  const entry = browserEntry(source.directory, origin + "/" + hash);
  const file = new URL(entry.target);
  expect(file.protocol).toBe("file:");
  expect(entry.target).not.toContain(hash.slice(1));
  expect(entry.target).not.toContain(source.path);
  expectOwnerOnly(fileURLToPath(file), 0o600);
  expect(readFileSync(file, "utf8")).toContain(origin + "/" + hash);
  entry.remove();
  expect(existsSync(file)).toBe(false);
});

test("only the opening’s fragment grants access, with no source path in the main document", async () => {
  const file = fixture();
  const first = await editor(file);
  const other = await editor(file);
  const url = first.origin + "/api/document";
  expect(first.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(first.hash).toMatch(/^#[0-9a-f]{64}$/);
  expect(first.hash !== other.hash).toBe(true);
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url, { headers: other.auth })).status).toBe(401);
  const refused: Record<string, string>[] = [
    { Origin: "https://site.example" },
    { Origin: "null" },
    { "Sec-Fetch-Site": "cross-site" },
    { Host: "localhost" },
  ];
  for (const headers of refused) {
    expect((await fetch(url, { headers: { ...first.auth, ...headers } })).status).toBe(403);
  }
  const root = await fetch(first.origin);
  expect(root.status).toBe(200);
  expect(root.headers.get("Content-Security-Policy")).toContain("connect-src 'self'");
  expect(root.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(root.headers.get("X-Frame-Options")).toBe("DENY");
  expect((await root.text()).includes(first.hash.slice(1))).toBe(false);
  expect((await first.get("/annotation-server.js")).status).toBe(404);
  expect((await first.get("/annotation-send.js")).status).toBe(404);
  expect((await first.get("/api/page/1")).status).toBe(404);
  expect((await fetch(first.origin + "/api/destination")).status).toBe(401);
  const result = await first.get("/api/document");
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  const body = (await result.json()) as object;
  expect(body).toMatchObject({ state: file.initial, saved: false, text: "<main>Example</main>" });
  expect(JSON.stringify(body)).not.toContain(file.path);
  expect(JSON.stringify(body)).not.toContain(file.directory);
  expect(JSON.stringify(body)).not.toContain("createdMs");
  expect(await (await first.get("/api/destination")).json()).toEqual({ path: file.path, machine: file.machine });
});

test("save is explicit, private, content-bound and refuses a stale second window", async () => {
  const file = fixture();
  const first = await editor(file);
  const second = await editor(file);
  const state = {
    ...file.initial,
    edits: [{ id: "text-0", before: "Example", after: "Updated", style: { fontWeight: "700" } }],
  };
  expect((await first.post("/api/save", { state: { ...state, path: "ignore" } })).status).toBe(400);
  expect(readdirSync(file.directory)).toEqual([]);
  expect((await first.post("/api/save", { state })).status).toBe(200);
  expect((await second.post("/api/save", { state: file.initial })).status).toBe(409);
  const saved = readdirSync(file.directory);
  expect(saved).toHaveLength(1);
  const record = join(file.directory, saved[0]!);
  expectOwnerOnly(file.directory, 0o700);
  expectOwnerOnly(record, 0o600);
  expect(JSON.parse(readFileSync(record, "utf8"))).toEqual(state);
  expect(readFileSync(file.asset, "utf8")).toBe("<main>Example</main>");
  const later = await editor(file);
  expect(await (await later.get("/api/document")).json()).toMatchObject({ state, saved: true });
  const narrower = await editor({ ...file, revision: "html-900" });
  expect(await (await narrower.get("/api/document")).json()).toMatchObject({ saved: false });
  writeFileSync(file.asset, "<main>Different</main>");
  const changed = await editor(file);
  expect(await (await changed.get("/api/document")).json()).toMatchObject({ state: file.initial, saved: false });
  expect(await (await first.get("/api/document")).json()).toMatchObject({ text: "<main>Example</main>" });
});

test("only an explicit valid send uses the captured agent, and no implementation error is returned", async () => {
  const file = fixture();
  const calls: unknown[] = [];
  const instance = await editor(file, {
    deliver: (original: unknown, state: unknown, address: string) => {
      calls.push([original, state, address]);
      if (calls.length === 1) throw new Error("PRIVATE_MARKER");
      return { sent: true };
    },
  });
  for (const address of ["missing", "studio/t2"]) {
    expect((await instance.post("/api/send", { state: file.initial, address })).status).toBe(409);
  }
  expect((await instance.post("/api/send", { state: {}, address: "t4" })).status).toBe(400);
  expect(calls).toHaveLength(0);
  const send = () => instance.post("/api/send", { state: file.initial, address: "t4" });
  const failed = await send();
  expect(failed.status).toBe(502);
  expect(await failed.text()).not.toContain("PRIVATE_MARKER");
  expect(await (await send()).json()).toEqual({ sent: true });
  expect(calls[1]).toEqual([file, file.initial, "t4"]);
  expect(readdirSync(file.directory)).toEqual([]);
});

test("the image and optional HTML picture are pinned to the actual file at launch", async () => {
  const file = fixture();
  const picture = join(file.directory, "page.png");
  privateDirectory(file.directory);
  writeFileSync(picture, "fixture");
  const html = await editor({ ...file, picture });
  const svg = await editor({ ...file, asset: picture, name: "Page.SVG", kind: "svg" });
  writeFileSync(picture, "replacement");
  const png = await html.get("/api/page/1");
  expect(png.headers.get("Content-Type")).toBe("image/png");
  expect(await png.text()).toBe("fixture");
  expect((await svg.get("/api/page/1")).headers.get("Content-Type")).toBe("image/svg+xml");
  for (const suffix of ["2", "0", "1.5", "1/other", "%2e%2e%2fother"]) {
    expect((await html.get("/api/page/" + suffix)).status).toBe(404);
  }
});

test.skipIf(process.platform === "win32")(
  "the editor refuses linked sources and linked output directories",
  async () => {
    const file = fixture();
    const link = file.asset + ".link";
    symlinkSync(file.asset, link);
    await expect(editor({ ...file, asset: link })).rejects.toThrow();
    const target = file.directory + ".link";
    symlinkSync(file.directory, target);
    await expect(editor({ ...file, directory: target })).rejects.toThrow();
    expect(existsSync(file.asset)).toBe(true);
  },
);

// A pair of blank pages with the dimensions reversed; no private PDF or external generator needed.
function pdf() {
  let text = "%PDF-1.4\n";
  const offsets = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 200 300] >>",
    "<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 300 200] >>",
  ].map((body, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return (
    text +
    "xref\n0 5\n0000000000 65535 f \n" +
    offsets.join("") +
    "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n" +
    text.length +
    "\n%%EOF\n"
  );
}

test.skipIf(!Bun.which("pdftoppm") && !Bun.which("gs"))(
  "each requested PDF page comes from the captured PDF",
  async () => {
    const file = fixture();
    writeFileSync(file.asset, pdf());
    const instance = await editor({ ...file, name: "Two pages.PDF", kind: "pdf", pages: 2 });
    writeFileSync(file.asset, "changed");
    for (const page of [1, 2]) {
      const result = await instance.get("/api/page/" + page);
      expect(result.status).toBe(200);
      const image = Buffer.from(await result.arrayBuffer());
      expect(image.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(image.readUInt32BE(16) > image.readUInt32BE(20)).toBe(page === 2);
    }
    expect((await instance.get("/api/page/3")).status).toBe(404);
  },
  45000,
);

test("all PDF pages share a review and removed native pins stay removed when importing a new one", async () => {
  const { importNotes, validateState, moveMark, outgoing } = await import(
    join(import.meta.dir, "..", "mods", "artifact-preview", "annotation-model.js")
  );
  const mark = {
    id: "native-" + "a".repeat(24),
    type: "pin",
    colour: "#ab12cd",
    x: 0.1,
    y: 0.2,
    w: 0,
    h: 0,
    size: 2,
    text: "A",
    images: [],
    resolved: false,
    page: 2,
    surface: "picture",
  };
  const first = { version: 1, view: "picture", marks: [mark], edits: [] };
  const saved = validateState(importNotes(first, first), 2);
  const other = { ...mark, id: "native-" + "b".repeat(24), page: 1 };
  const restored = importNotes({ ...saved, marks: [] }, { ...first, marks: [mark, other] });
  expect(restored.marks).toEqual([other]);
  expect(outgoing(restored).imported).toBeUndefined();
  expect(outgoing({ ...restored, marks: [{ ...other, resolved: true }] }).marks).toEqual([]);
  expect(moveMark({ ...other, w: 0.5, h: 0.4 }, 2, -1)).toMatchObject({ x: 0.5, y: 0 });
  expect(() => validateState(first, 1)).toThrow();
});

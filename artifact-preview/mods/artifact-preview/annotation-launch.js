// The browser is a separate local process. Only the file the person opened and visible agent
// addresses cross this boundary. In particular, do not serialise Herdr's full agent or view state.
import { agents, appHome, exec, notify, terminals } from "herdr";
import { exists, mkdir, unlink, writeFile } from "fs/promises";
import { CACHE, NAME, sha1, runSh } from "./host.js";
import { clean, nameOf } from "./links.js";

export function annotatable(s) {
  if (!s || s.loading || s.note || s.error) return false;
  if (s.kind === "pdf") return Boolean(s.pdfPath && s.pages);
  if (s.kind === "image" || s.kind === "svg") return Boolean(s.image);
  return ["html", "markdown", "text"].includes(s.kind) && typeof s.text === "string";
}

function choices() {
  const byAddress = new Map(terminals().map((t) => [t.address, t]));
  return agents().map((a) => {
    const t = byAddress.get(a.address);
    return {
      address: a.address,
      label: clean(a.program?.name || a.app || "Agent", 48),
      app: a.app ?? t?.report?.app ?? null,
      status: a.status,
      createdMs: t?.created_ms ?? null,
    };
  });
}

export function startAnnotations(view, cx) {
  const current = view.current;
  const s = view.shown;
  if (!current || view.openingAnnotations || !annotatable(s)) return;
  const directory = `${appHome()}/${CACHE}/annotations`;
  const base = `${directory}/launch-${sha1(Date.now() + ":" + Math.random()).slice(0, 24)}`;
  const temporaryAsset = typeof s.text === "string";
  const picture = s.image ? `${appHome()}/${s.image}` : null;
  const name = clean(nameOf(current.url || current.path), 160);
  const width = view.htmlWidth;
  const page = s.kind === "pdf" ? view.pdfPage : 1;
  const surface =
    (s.kind === "html" && !picture) || s.kind === "markdown" || s.kind === "text" ? "document" : "picture";
  const marks = [];
  for (const item of view.effectiveSession()?.items || []) {
    if (item.type !== "comment") continue;
    const a = item.anchor || {};
    const pin = a.kind === "pin" || a.kind === "pdf_pin";
    const at = a.kind === "pdf_pin" ? a.page : 1;
    if (at < 1 || at > (s.pages || 1) || (a.surface === "html" && a.width !== width)) continue;
    const label = !pin && a.line ? `Line ${a.line} · ` : "";
    marks.push({
      id: "native-" + sha1(String(item.id)).slice(0, 24),
      type: pin ? "pin" : "note",
      page: at,
      surface,
      x: pin ? a.xPct / 100 : 0,
      y: pin ? a.yPct / 100 : 0,
      w: 0,
      h: 0,
      text: (label + (item.text || "")).slice(0, 4000),
      colour: "#6954dc",
      size: 3,
      images: [],
      resolved: false,
    });
  }
  const descriptor = {
    key: sha1(
      JSON.stringify([current.machine ?? null, current.url || current.path, s.kind, s.kind === "html" ? width : null]),
    ),
    name,
    title: clean(current.title || name, 180),
    path: current.url ? name : current.path,
    machine: current.machine ?? null,
    kind: s.kind,
    page,
    pages: s.pages || 1,
    width,
    directory,
    agents: choices(),
    temporaryAsset,
    asset: temporaryAsset ? base + ".txt" : s.pdfPath || picture,
    picture: s.kind === "html" ? picture : null,
    revision: s.kind === "html" ? "html-" + width : "1",
    initial: { version: 1, marks, edits: [], view: s.kind === "html" && !marks.length ? "document" : surface },
  };
  view.openingAnnotations = true;
  cx.notify();
  cx.spawn(async (task) => {
    const created = [];
    try {
      await mkdir(directory, { recursive: true });
      const prepare = await runSh(
        'command -v bun >/dev/null || exit 7; [ ! -L "$1" ] && chmod 700 "$1"',
        [directory],
        null,
        5000,
      );
      if (prepare.code === 7) throw new Error("Install Bun on this computer to open the annotation editor.");
      if (prepare.code !== 0) throw new Error("Could not prepare a private folder for annotations.");
      if (temporaryAsset) {
        await writeFile(descriptor.asset, s.text);
        created.push(descriptor.asset);
      }
      await writeFile(base + ".json", JSON.stringify(descriptor));
      created.push(base + ".json");
      const result = await exec(
        "bun",
        ["--no-env-file", `${appHome()}/mods/${NAME}/annotation-server.js`, base + ".json"],
        { cwd: appHome(), timeout: 30000 },
      );
      if (result.code !== 0) throw new Error("Could not open the local editor. Check Bun and your default browser.");
    } catch (e) {
      notify({ title: "Could not open annotations", body: clean(String(e), 180), level: "error", timeout: 6000 });
    } finally {
      for (const path of created) {
        try {
          if (await exists(path)) await unlink(path);
        } catch {
          console.log("Preview could not clear an annotation launch file");
        }
      }
      view.openingAnnotations = false;
      task.notify();
    }
  });
}

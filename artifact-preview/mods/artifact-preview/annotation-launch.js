// Native tasks and the optional browser editor use the same private, content-bound review file. Only the open file and selected
// agent metadata cross this boundary. In particular, do not serialise Herdr's full agent or view state.
import { agents, appHome, exec, terminals } from "herdr";
import { exists, unlink, writeFile } from "fs/promises";
import { CACHE, NAME, enc, sha1, runSh, secureCache } from "./host.js";
import { clean, nameOf } from "./links.js";
import { RENDER_HTML_SCRIPT } from "./scripts.js";
import { fileUrl, MAX_SHOT_HEIGHT, exitMessage } from "./render.js";

export function annotatable(s) {
  if (!s || s.loading || s.note || s.error) return false;
  if (s.kind === "pdf") return Boolean(s.pdfPath && s.pages);
  if (s.kind === "html" && s.large) return Boolean(s.image);
  if (s.kind === "image" || s.kind === "svg") return Boolean(s.image);
  return ["html", "markdown", "text"].includes(s.kind) && typeof s.text === "string";
}

export function choices() {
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

function describe(view, base, native, recipient) {
  const current = view.current;
  const s = view.shown;
  if (!current || !s) throw new Error("Reopen the file to continue.");
  const directory = `${appHome()}/${CACHE}/annotations`;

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
  return {
    key: sha1(
      JSON.stringify([current.machine ?? null, current.url || current.path, s.kind, s.kind === "html" ? width : null]),
    ),
    // Large reports are annotated against the rendered image. Neither editor
    // needs the source HTML or the data embedded in it.
    name: s.large ? name + ".png" : name,
    title: clean(current.title || name, 180),
    path: current.url ? name : current.path,
    machine: current.machine ?? null,
    kind: s.large ? "image" : s.kind,
    page,
    pages: s.pages || 1,
    width,
    directory,
    // A native send may only use the agent and start time displayed for confirmation.
    agents: native ? (recipient ? [recipient] : []) : choices(),
    temporaryAsset,
    asset: temporaryAsset ? base + ".txt" : s.pdfPath || picture,
    picture:
      s.kind === "html" && !s.large
        ? picture
        : native && view.annotations?.picture
          ? `${appHome()}/${view.annotations.picture.image}`
          : null,
    ...(native ? { native } : {}),
    revision: s.kind === "html" ? "html-" + width : "1",
    initial: { version: 1, marks, edits: [], view: s.kind === "html" && !s.large && !marks.length ? "document" : surface },
  };
}

// Without a browser window, rasterise plain source using the same 900 px preformatted
// layout as the optional editor. Escape all text before embedding it. The shell only receives paths.
async function textSheet(descriptor, base, created) {
  const src = base + ".html";
  const output = base + ".png";
  const make = await exec("bun", ["--no-env-file", "-e", TEXT_SHEET, descriptor.asset, src], {
    cwd: appHome(),
    timeout: 10000,
  });
  if (make.code !== 0) throw new Error("Could not prepare the text view.");
  created.push(src);
  const result = await runSh(
    RENDER_HTML_SCRIPT,
    [enc(fileUrl(src)), enc(output), "900", String(MAX_SHOT_HEIGHT), "off"],
    null,
    50000,
    "html",
  );
  if (result.code !== 0)
    throw new Error(
      exitMessage(result.code, { kind: "html" }) || "Cannot draw this text. Add a file note or use the browser editor.",
    );
  const [width, height, full] = result.stdout.trim().split(/\s+/).map(Number);
  if (!(width && height) || full > height) {
    created.push(output);
    throw new Error("This text exceeds the drawing area. Add a file note or use the browser for the full document.");
  }
  return { image: `${CACHE}/annotations/${output.split("/").pop()}`, natural: { width, height } };
}

const TEXT_SHEET = `
const [input,out] = process.argv.slice(-2);
const text = (await Bun.file(input).text()).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
await Bun.write(out,'<!doctype html><meta charset="utf-8"><style>body{margin:0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:16px/1.6 ui-monospace,monospace;padding:42px;margin:0}</style><pre>'+text+'</pre><script>document.documentElement.setAttribute("data-herdr-pv-h",Math.max(600,document.querySelector("pre").scrollHeight))</script>');
`;

export async function dropSheet(picture) {
  if (!picture?.image) return;
  try {
    await unlink(`${appHome()}/${picture.image}`);
  } catch {
    console.log("Preview could not clear a generated text picture");
  }
}

// Only a deliberate request with no native operation ever starts the browser helper.
export async function annotationTask(view, native, recipient = null) {
  const directory = `${appHome()}/${CACHE}/annotations`;
  const base = `${directory}/launch-${sha1(Date.now() + ":" + Math.random()).slice(0, 24)}`;
  const descriptor = describe(view, base, native, recipient);
  const text = view.shown.text;
  const created = [];
  try {
    await secureCache("annotations");
    const prepare = await runSh(
      'command -v bun >/dev/null || exit 7; [ ! -L "$1" ] && chmod 700 "$1"',
      [directory],
      null,
      5000,
      "prepare",
    );
    if (prepare.code === 7) throw new Error("Install Bun on this computer to open annotations.");
    if (prepare.code !== 0) throw new Error("Could not prepare a private folder for annotations.");
    if (descriptor.temporaryAsset) {
      await writeFile(descriptor.asset, text);
      created.push(descriptor.asset);
    }
    if (native?.op === "text") return await textSheet(descriptor, base, created);
    await writeFile(base + ".json", JSON.stringify(descriptor));
    created.push(base + ".json");
    const helper = native ? "annotation-bridge.js" : "annotation-server.js";
    const timeout = native?.op === "export" ? 560000 : native?.op === "send" ? 240000 : 30000;
    const result = await exec("bun", ["--no-env-file", `${appHome()}/mods/${NAME}/${helper}`, base + ".json"], {
      cwd: appHome(),
      timeout,
    });
    if (!native) {
      if (result.code !== 0) throw new Error("Could not open the browser editor. Check your default browser.");
      return;
    }
    let reply;
    try {
      reply = JSON.parse(result.stdout);
    } catch {
      throw new Error("No reply from the local annotation helper. Check the Preview installation.");
    }
    if (!reply?.ok || result.code !== 0)
      throw new Error(clean(reply?.error, 220) || "The annotation action could not be completed.");
    return reply;
  } finally {
    for (const path of created) {
      try {
        if (await exists(path)) await unlink(path);
      } catch {
        console.log("Preview could not clear an annotation launch file");
      }
    }
  }
}

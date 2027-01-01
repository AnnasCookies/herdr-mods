// Ctrl-click (Cmd-click on macOS) a picture, Markdown, HTML, SVG or PDF path in a terminal, or the
// address of such a file on the board: it opens in the Preview side panel when this layout has one,
// else in a Preview window.
import { layout, openOverlay, run, setShared, shared } from "herdr";
import { LISTED, kindOf, linkFrom, linkTarget, panelChildOf } from "./artifacts.js";
import { boardList, isBoardUrl, nameOf } from "./links.js";

function boardTarget(url) {
  return isBoardUrl(url, boardList(shared("artifact-preview.board"))) && LISTED.has(kindOf(nameOf(url))) ? { url, machine: null } : null;
}

export async function handleLink({ link, source }) {
  const target = link.kind === "file" ? linkTarget(link, source) : link.kind === "url" ? boardTarget(link.url) : null;
  if (!target) return "pass";
  // A literal percent escape may remain after decoding once (e.g. %2520).
  // Reloading a click must never decode it again as a legacy path.
  const payload = { ...target, ...(target.path ? { literalPath: true } : {}), from: linkFrom(source), at: Date.now() };
  // Every Preview copy follows `current`; `open` stays as an alias for one release.
  setShared("artifact-preview.current", payload);
  setShared("artifact-preview.open", payload);
  const child = panelChildOf(layout(), "artifact-preview");
  if (child) {
    run("layout.select", { stack: "panel-body", child });
    run("layout.show", { id: "panel" });
  } else {
    openOverlay({ mod: "artifact-preview", kind: "window", key: "artifact-preview", width: 900, height: 760, keep: true });
  }
  return "handled";
}

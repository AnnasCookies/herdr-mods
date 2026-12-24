import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Exercise an actual frame. The DOM, CSS parser, focus events and reloaded copy are browser APIs.
function chromium() {
  for (const name of ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome"]) {
    const path = Bun.which(name);
    if (path) return path;
  }
  const root = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(root)) return null;
  const glob = new Bun.Glob("chromium_headless_shell-*/*/*headless*shell");
  return [...glob.scanSync({ cwd: root, absolute: true, onlyFiles: true })].sort().at(-1) ?? null;
}

const bin = chromium();
test.skipIf(!bin)(
  "HTML editing isolates active content, preserves nested markup and restores formatted text",
  async () => {
    const mod = join(import.meta.dir, "..", "mods", "artifact-preview");
    const entry = join(mod, "annotation-document.js");
    const result = await Bun.build({ entrypoints: [entry], target: "browser", format: "esm" });
    expect(result.success).toBe(true);
    const bundle = await result.outputs[0]!.text();
    const root = mkdtempSync(join(tmpdir(), "preview-text-"));
    const source = `<!doctype html><html><head>
    <meta http-equiv="refresh" content="0; url=https://leak.invalid/">
    <style>body{margin:0} h1{font-size:32px;color:red} p{background:url(https://leak.invalid/background)}</style>
    <script>window.ran=true</script></head>
    <body onload="window.ran=true"><h1>Headline</h1><p>A <strong>word</strong> here</p>
    <a href="https://leak.invalid/">Link</a><img src="https://leak.invalid/image" onerror="window.ran=true">
    <iframe src="https://leak.invalid/frame"></iframe><form action="https://leak.invalid/post"><button>Submit</button></form></body></html>`;
    const html = `<!doctype html><body><iframe></iframe><output></output><script type="module">
    ${bundle}
    const input = ${JSON.stringify(source).replaceAll("<", "\\u003c")};
    const frame = document.querySelector("iframe");
    const report = document.querySelector("output");
    const verify = (ok, name) => { if (!ok) throw new Error(name); };
    try {
      let edits = [], selected, size;
      const settings = { width: 900, onSelect: v => selected = v, onSize: v => size = v, onChange: v => edits = v };
      const view = await mountDocument(frame, input, settings);
      const doc = frame.contentDocument;
      verify(frame.sandbox.value === "allow-same-origin" && !frame.contentWindow.ran, "sandbox");
      verify(size.width === 900 && size.height > 0 && doc.querySelector("h1").offsetHeight > 0, "dimensions");
      verify(!doc.querySelector("script,iframe,link,form,[onload],[onerror],[href]"), "active elements");
      view.setEditing(true);
      const title = doc.querySelector("h1");
      title.focus();
      verify(selected.style.fontSize === "32px", "initial format");
      title.textContent = "New heading";
      title.blur();
      verify(view.format("fontFamily", "Georgia") && view.format("fontSize", "40px"), "format after blur");
      verify(!view.format("fontFamily", "url(https://leak.invalid)") && !view.format("fontSize", "800px"), "format allowlist");
      const bold = doc.querySelector("strong");
      bold.focus();
      bold.textContent = "change";
      view.finish();
      verify(edits.length === 2 && edits[0].before === "Headline" && edits[1].after === "change", "changed runs");
      const saved = view.exportHTML();
      verify(!/leak[.]invalid|data-run|data-active|data-wrapper|data-editor|contenteditable|onload|onerror/i.test(saved), "clean export");
      verify(saved.includes("A <strong>change</strong> here") && saved.includes("Content-Security-Policy"), "nested text and policy");
      view.destroy();
      const restored = await mountDocument(frame, input, { ...settings, edits });
      verify(restored.exportHTML() === saved, "reopen");
      restored.destroy();
      report.textContent = "verified";
    } catch (e) { report.textContent = e.message; }
  </script></body>`;
    const file = join(root, "case.html");
    writeFileSync(file, html);
    const child = spawnSync(
      bin!,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--disable-extensions",
        "--disable-background-networking",
        "--proxy-server=http://127.0.0.1:9",
        "--host-resolver-rules=MAP * ~NOTFOUND",
        "--user-data-dir=" + join(root, "profile"),
        "--virtual-time-budget=5000",
        "--dump-dom",
        pathToFileURL(file).href,
      ],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout.match(/<output>(.*?)<\/output>/)?.[1]).toBe("verified");
  },
  25_000,
);

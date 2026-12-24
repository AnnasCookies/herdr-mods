# Preview

Open a picture, Markdown document, PDF or HTML report beside a terminal. Browse the files on a connected machine, pin a comment to an image or queue a proposed edit for an agent. Recent files work as soon as you install the mod.

![Preview](preview.png)

## What you see

The 32 px header shows the title, the current agent or space when known, and controls for following links, refreshing and opening a separate window. Below it, **Recent** lists files by age. Each 40 px row has a 14 px icon, a 12 px title and a 10.5 px detail line. The active row uses the theme's selection colour. **Browse** has a machine selector, folder controls and a name filter. **Links** shows files recorded by an optional agent hook. A configured board adds a fourth tab.

Opening a file replaces the list with a back button, title, path, size and viewer. The bottom bar takes comments and shows the feedback queue. Pins are numbered in the accent colour. A new pin uses the theme's warning colour until saved.

## How it behaves

- Click a row, drag in a file or Ctrl-click a supported terminal path (Cmd-click on macOS). In Recent or Links, use the up and down arrows and Enter. Escape returns to the list. With a list of neighbours, `[` and `]` step through files. The left and right arrows change pages in PDFs and step through neighbours elsewhere.
- Click a picture, PDF page or HTML screenshot to drop a pin. Select text to comment or choose **Note on file**. **Edit** keeps a draft. **Queue edits** records proposed changes without writing to the original. The queue can send feedback to a live agent. It refuses shells and agents waiting at a prompt.
- **Follow** starts off. When enabled, it opens newly recorded links matched to the terminal or folder unless you have a comment or edit open. A notice lets you open other arrivals.
- HTML opens as a screenshot at 1280 px. Switch to 900 px to check a narrower page. Use **Open in browser** on a local page for interaction. **Load web assets** allows network requests for the current page.

### Click to annotate

Open a file and choose **Click to annotate** in the Preview header. A private editor opens in your default browser on the computer running Herdr. The original stays untouched. Install Bun and a recent desktop browser on that computer. On Linux the opener is `xdg-open`. PDF pages also need Poppler or Ghostscript.

![Annotation tools and the right-hand list](editor.png)

| Tool | Gesture |
| --- | --- |
| Pin (**P**) | Click to add a numbered note or drag to highlight a region |
| Area (**R**) | Drag a coloured rectangle. Hold Shift for a square |
| Arrow (**A**) or pen (**D**) | Drag towards the target or draw freehand |
| Text (**T**) | Click or drag a text box. Enter text on the right and adjust type, size, weight, italics, underline, colour or alignment |
| Select (**V**) | Drag a mark to move it. Drag the lower-right corner of a selected rectangle or text box to resize it. Arrow keys nudge, Shift moves faster |
| Hand (**H**) | Drag to pan, Ctrl or Cmd with the wheel to zoom, **F** to fit the width |
| Edit text (**E**, HTML) | Click into an element, change the text, use the formatting controls, then press Enter. Escape cancels typing |

Use the panel button at the top right to show or hide the list. Select a note to return to its page. Paste an image with Ctrl or Cmd + V, or choose **Add image**. Each mark can hold five screenshots. Duplicate, resolve, reopen or delete a mark from the list. Use Undo and Redo for changes. The editor imports queued Preview comments as a starting point, including pins across PDF pages and HTML pins for the current width. The original feedback queue is separate.

HTML has two views when a screenshot is available. **HTML** is a static, editable copy with scripts, links, external assets and active content disabled. **Snapshot** shows the rendered picture, useful for dynamic pages. Each view has its own coordinates. Text and Markdown use the source text. Positions are fractions of page size, so check alignment after text edits that change page layout.

- **Save** or Ctrl or Cmd + S keeps an editable review in the app’s local `data/artifact-preview/annotations/` folder. Reopen the same document and width to continue. A change to the source bytes opens a separate review. Saving refuses a stale second window.
- **Save a copy** downloads an offline annotated HTML file with notes and screenshots, or opens the print dialogue for a PDF. Pictures, snapshots and individual PDF pages can be flattened to PNG. **Edited HTML** exports the static text and formatting changes alone. A copy can include original content, including hidden text. Highlighting does not redact it.
- **Send to agent** displays the file reference and asks you to pick a live recipient and confirm. It shares open notes with their positions and screenshots, and the full before and after text of each edited run, even for formatting-only changes. Resolved marks and the original document are excluded. Review sensitive content before sending. The editor checks the recipient again, never substitutes another agent, and does not retry an uncertain send.

## Built from

Copy `mods/artifact-preview/` into the `mods/` folder of your Herdr app home. Leave the folder name unchanged. Run `herdr-app check` on the installed folder. Open **Preview artefacts** in the palette or run `herdr-app do mod.open --name artifact-preview`. The mod starts undocked. To use it in a layout, add a block with `"content": { "mod": "artifact-preview" }`. A terminal click selects that block in a `panel-body` stack and shows `panel`, or opens a separate window if the layout has no such block.

The main view is a vertical stack of header, controls, scrollable body and feedback bar. The default window is 560 × 680 px. The pop-out uses 900 × 760 px. The overlay and pane properties distinguish a window or tab from a docked panel. The view uses Herdr's theme, focus, agents, terminals, panes, spaces, machines and layout. Built-in text views and an editor display documents. File icons and controls use the supplied SVG files and Herdr's Files and Workspace Chrome icons.

### Access and dependencies

- While visible, Preview uses Herdr's `exec` to run `sh` and standard Unix file utilities on the relevant machine. Recent searches three levels under the current folder for files changed in the last seven days. Browse lists one folder at a time. Preview uses `readTextFile` or reads the selected file in chunks. A remote file is transferred to this computer for display.
- PDF rendering uses Poppler (`pdfinfo` and `pdftoppm`) or Ghostscript. Visual HTML uses a local headless Chromium browser with a temporary profile. Opening externally uses the system opener. The preview cache, including rendered pages and copies of remote files, lives under `data/artifact-preview/` in the Herdr app home. Shared state under `artifact-preview.*` keeps paths, recent selections, drafts, comments, sending history and switches.
- Sending feedback writes a JSON file under `herdr-review/<agent>/` in the receiving machine's state folder and calls `hc send` with a summary and the file path. The agent may be on another machine. Verify the target and contents before sending.

- `annotation-launch.js` stages only the selected document and limited recipient metadata in an owner-only folder. `annotation-server.js` runs under Bun and serves the editor on a random port on 127.0.0.1. Each opening needs its own temporary key. Do not share the launch URL. **End session** closes the service. It also expires after 30 minutes without activity. Save before refreshing or closing.
- `annotation-client.js` draws the marks, `annotation-document.js` prepares the sandboxed text view and `annotation-export.js` creates copies. The editor re-encodes pasted images as PNGs. Anything visible in those pixels remains visible. The editor accepts up to 200 marks and 200 text edits, up to 24 MiB of encoded screenshots and 32 MiB of total review data. The local PDF limit in the editor is 128 MiB.
- A confirmed annotation send uses `hc get` for identity checks, `hc exec` with standard input for private files and `hc send` for a short reference. The receiving machine needs a Unix shell, `base64` and `wc`. Its `~/.local/state/herdr-review/annotations-…/` folder contains `feedback.json` and attachments. A failed transfer may leave partial files there. The separate native feedback queue stores drafts in Herdr shared state, which other local mods can read.

### Optional link feed

An agent hook can write records to `herdr/artefact-links/` under `$XDG_STATE_HOME` (default `~/.local/state`) on the terminal's machine. Use one file per session, named with the harness, a hyphen, 24 lowercase hexadecimal characters and `.json`. Choose a fresh identifier per session. Supported harnesses are `claude`, `codex`, `gemini`, `grok`, `pi` and `omp`.

For example, `pi-0123456789abcdef01234567.json` can contain this record. Replace the paths, terminal ID and timestamps with the actual values. Omit the terminal ID if unknown. Write the completed record atomically at the end of a turn.

```json
{
  "v": 1,
  "harness": "pi",
  "cwd": "/work",
  "terminal": "t3",
  "updatedAt": "2026-10-01T11:15:00Z",
  "links": [
    { "path": "/work/report.html", "label": "Report", "at": "2026-10-01T11:15:00Z" }
  ]
}
```

Preview checks up to 60 records, each up to 64 KiB, with up to 60 links per record. It matches by terminal, folder, space or machine and shows the scope. Keep the record folder writable only by trusted processes.

### Optional board

The board is disabled by default. Enabling automatic uploads requires confirmation for that board and space. Old permissions without a destination are ignored. To use your own compatible service, set `BOARD_ORIGIN` in `config.js` to a bare HTTP or HTTPS origin such as `"https://board.example"`. Leave `ALLOW_SHARED_BOARD` false. No server is bundled.

The board client uses `curl` to read `GET /api/list` and fetch files under `/files/`. The list must contain `previews` (a map of project names to arrays) and `drops` (an array). Entries carry `name`, `url` starting with `/files/`, `size` in bytes and `mtime` in milliseconds. Uploads use Git when available to identify the project, a SHA-256 utility to check for duplicates, and `POST /drop?project=…&name=…` with the raw file. A successful response is HTTP 200 with a JSON `url` under `/files/`.

## Watch out

- Use trusted input. The HTML renderer executes page scripts. It blocks web assets by default, but local pages can use nearby files. Remote HTML copies omit neighbouring files. The screenshot stops at 8,000 px.
- Text editing is limited to 1 MiB. HTML up to 8 MiB can still be shown visually. Images and remote PDFs have a 25 MiB limit. Browse shows up to 500 matching rows. A feedback batch is limited to 64 KiB.
- The board client sends no login. Anyone who can reach an open board may read uploaded files. Manual uploads send one file up to 25 MiB from its machine. **Auto-push** is off by default and applies per space to newly linked images, PDFs, HTML and Markdown up to 10 MiB. Its checks cannot detect confidential prose. Leave it off for sensitive work.
- The shell commands require a Unix-like system. Local browsing and visual rendering are unavailable on Windows.

## Done when

- In an empty Herdr setup, the mod check passes and the window opens on Recent with no board or push controls.
- Browse opens a local Markdown file without a hook. Editing and queueing a change leaves its contents on disk unchanged.
- An HTML file with an embedded image renders at both widths with web access off. A PDF pin stays on its own page.
- The sample record appears under Links on the machine where you wrote it. A URL for an unconfigured board is ignored. Run `bun test` from this recipe's folder for the standalone tests.

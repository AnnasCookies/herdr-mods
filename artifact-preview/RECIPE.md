# Crewdesk · Preview & annotate

Annotate images, PDFs, HTML and text inside Herdr. Pin comments, draw boxes, paste screenshots and send feedback to an agent or save a copy. The optional browser editor also lets you change HTML text and formatting.

![Pin, draw and comment directly inside Herdr](preview.png)

## What you see

The 32 px header shows the title, the current agent or space when known, and controls for following links, refreshing and opening a separate window. Below it, **Recent** lists files by age. Each 40 px row has a 14 px icon, a 12 px title and a 10.5 px detail line. The active row uses the theme's selection colour. **Browse** has a machine selector, folder controls and a name filter. **Links** shows files recorded by an optional agent hook. A configured board adds a fourth tab.

Opening a file replaces the list with a back button, title, path, size and viewer. The bottom bar takes comments and shows the feedback queue. Pins are numbered in the accent colour. A new pin uses the theme's warning colour until saved.

![HTML report open in Preview](files.png)

## How it behaves

- Click a row, drag in a file or Ctrl-click a supported terminal path (Cmd-click on macOS). In Recent or Links, use the up and down arrows and Enter. Escape returns to the list. With a list of neighbours, `[` and `]` step through files. The left and right arrows change pages in PDFs and step through neighbours elsewhere.
- Click a picture, PDF page or HTML screenshot to drop a pin. Select text to comment or choose **Note on file**. **Edit** keeps a draft. **Queue edits** records proposed changes without writing to the original. The queue can send feedback to a live agent. It refuses shells and agents waiting at a prompt.
- **Follow** starts off. When enabled, it opens newly recorded links matched to the terminal or folder unless you have a comment or edit open. A notice lets you open other arrivals.
- HTML opens as a screenshot at 1280 px. Switch to 900 px to check a narrower page. Use **Open in browser** on a local page for interaction. **Load web assets** allows network requests for the current page.

### Zoom and scroll

- Hold **Ctrl** (or **⌘** on macOS) and turn the wheel over a picture, HTML snapshot or PDF. The page zooms around the pointer. Trackpad pinch works where Herdr reports it. Use **−** and **+** for steps, or click the percentage for **100%**.
- Scroll normally to move vertically. Hold **Shift** to move sideways or drag the scrollbars. **Fit** shows the whole picture and **Width** fills the panel. For sharper PDF details, **Large** and **Max** request a higher resolution.
- The native annotation canvas has the same zoom gestures. Switching between Preview and Annotate keeps the area you were inspecting in view. Pins stay attached to their original points.
- On Markdown, HTML text and read-only source, the buttons change the text size. Zoom affects only the current view. It never edits the file.

### Large HTML reports

Select **HTML · 128 MiB** in Preview to change the maximum for this computer. Pick a preset or enter a whole number from 1 to 512 MiB and choose **Apply**. If the report exceeds your limit, **Raise to …** saves the smallest whole MiB that fits and retries. The setting only applies to HTML in Preview. A terminal can have its own source limit.

For a self-contained report above 8 MiB, choose the action that fits the job.

| You want to | Choose |
| --- | --- |
| Review a report on a linked Unix computer | Open the link. A headless Chromium browser on that computer draws the first 3,200 px. Herdr receives a snapshot, reduced to 1,024 px if the picture is too large to send. The status shows where it is rendering. |
| Comment on what you can see | **Annotate**. Pins, drawing tools and saved reviews use the snapshot at the selected width. Direct HTML editing is unavailable for these large files. |
| Use filters, search the data or see the whole page | **Open full report**. For remote files confirm **Copy & open**. A progress bar tracks the bytes received. **Cancel** stops after the current chunk. Only open trusted reports. The browser can run their scripts and contact websites. |
| Preview when the linked computer lacks Chromium | **Render here** after the rendering error. This copies the file for local rendering. The desktop needs Bun, the connected `hc` CLI and a Chromium browser. |

Remote copies include only the selected file. Neighbouring assets stay on the source computer. Preview reuses a copy while the file revision matches and keeps the two latest completed copies in the private `data/artifact-preview/reports/` cache. A local report opens in place. Neither workflow needs a board.

### Annotate inside Herdr

Choose **Annotate** in the file header. The drawing tools replace the normal Preview controls in the same pane or window. On a wide display the note list sits on the right. In a narrow side panel **Notes** switches between the page and the list.

| Tool | What to do |
| --- | --- |
| Pin (**P**) | Click to add a numbered comment or drag to highlight a region |
| Area (**R**) | Drag a rectangle in either direction. Hold Shift for a square |
| Arrow (**A**) or pen (**D**) | Drag towards the target or draw freehand. Choose a colour and line width |
| Text (**T**) | Click or drag a box. Type in the note field. Change the font, size, weight, italics, underline, alignment or ink colour in the toolbar |
| Select (**V**) | Drag a mark to move it. Drag the lower-right handle to resize a box. Arrow keys nudge and Shift moves faster |
| Pan (**H**) | Drag to move around the page. Scroll vertically or Shift-scroll horizontally. Use **Fit** (**F**), **Width**, the zoom buttons or click the percentage for actual size |

Click a note to return to its position and PDF page. Open or hide the list with **Notes**. Choose **New file note** for a comment about the whole file. Use **Done** or Ctrl+Enter to finish typing. The note controls also let you duplicate, resolve, reopen and delete marks. Use the undo and redo buttons, or Ctrl+Z and Ctrl+Y with focus on the canvas.

Paste screenshots into the note field, choose **Paste screenshot**, attach a file or drop a picture on the editor. Click a thumbnail to inspect it. Each note can hold five pictures. The editor imports queued comments without clearing the original feedback queue. While annotating, incoming links wait until you leave the review.

- **Save** (Ctrl+S) stores a private editable review for this document and width. Open the same file again to continue. The original stays untouched. The back button asks before discarding changes. Save before closing a window or reloading a mod.
- **Save a copy** creates an offline HTML file in Downloads or a local folder you choose. It includes the visible pages, all notes, pasted images and text changes, including resolved notes. A name already in use gets a numbered alternative. A highlight does not redact what lies beneath it.
- **Send to agent** displays the file reference and asks you to select a live recipient and confirm. It shares the reference, open marks and screenshots, and the full before and after text of each edited HTML run, even for formatting-only changes. Resolved notes and the original file are excluded. The editor checks the recipient again and never substitutes a different agent.

### Optional browser editor

Choose **Browser editor** only when you want a separate browser window. If the review has unsaved changes, choose **Save and open** to carry them over. Save there, then select **Reload** in Herdr. Both editors use the same review. A stale window cannot overwrite a newer save.

![Browser editor with direct HTML formatting](editor.png)

For inline changes to the underlying HTML, switch to **HTML**, choose **Edit text** (**E**) and click an element. Press Enter to apply or Escape to cancel. This static copy omits scripts, navigation, remote assets and active content. **Snapshot** shows the rendered page and shares positions with Herdr. The two views can differ. HTML-view notes and text changes appear separately in Herdr’s list and exported copy. Use the browser for a PNG of the current picture or PDF page, an edited HTML document or print to PDF.

## Built from

Copy `mods/artifact-preview/` into the `mods/` folder of your Herdr app home. Leave the folder name unchanged. Run `herdr-app check` on the installed folder. Open **Preview artefacts** in the palette or run `herdr-app do mod.open --name artifact-preview`. The mod starts undocked. To use it in a layout, add a block with `"content": { "mod": "artifact-preview" }`. A terminal click selects that block in a `panel-body` stack and shows `panel`, or opens a separate window if the layout has no such block.

The main view is a vertical stack of header, controls, scrollable body and feedback bar. The default window is 560 × 680 px. The pop-out uses 900 × 760 px. The overlay and pane properties distinguish a window or tab from a docked panel. The view uses Herdr's theme, focus, agents, terminals, panes, spaces, machines and layout. Built-in text views and an editor display documents. File icons and controls use the supplied SVG files and Herdr's Files and Workspace Chrome icons.

### Access and dependencies

- On Unix, while visible, Preview uses Herdr's `exec` to run `sh` and standard Unix file utilities on Unix machines. Windows uses its native helper. Recent searches three levels under the current folder for files changed in the last seven days. Browse lists one folder at a time. Preview uses `readTextFile` or reads the selected file in chunks. Large HTML on a linked computer uses the snapshot route above. Other remote files are copied to this computer for display.
- Local Windows previews use `windows.js` with Bun, owner-restricted NTFS cache directories and built-in Windows PowerShell. For visual HTML, use an installed desktop Edge or Chrome. Windows PDF pages use `Windows.Data.Pdf`.
- On Unix, PDF rendering uses Poppler (`pdfinfo` and `pdftoppm`) or Ghostscript. Visual HTML uses headless Chromium with a temporary profile on the rendering computer. Opening externally uses the system opener. The preview cache, including rendered pages and copies of remote files, lives under `data/artifact-preview/` in the Herdr app home. Shared state under `artifact-preview.*` keeps paths, recent selections, drafts, comments, sending history and switches.
- Sending feedback writes a JSON file under `herdr-review/<agent>/` in the receiving machine's state folder and calls `hc send` with a summary and the file path. The agent may be on another machine. Verify the target and contents before sending.

- **Annotate** requires Bun on the computer running Herdr. Use Bun 1.4.5 or newer for JPEG and WebP attachment conversion. Herdr draws the page and all marks with native GPUI controls. Text and Markdown use a plain source view drawn by local headless Chromium. HTML uses the current Preview screenshot. No browser window or local server is needed for the native controls.
- The native editor reads clipboard images only on paste. Linux uses `wl-paste` on Wayland or `xclip` on X11. macOS can use `pngpaste`. Windows loads a PNG through its native clipboard API. Without a clipboard helper the file picker and dropping a PNG still work. Pasted images are cached in an owner-only folder under `data/artifact-preview/annotations/attachments/`. Local cached copies can outlive notes.
- `annotation-bridge.js` reads the same content-bound review as the browser helper. Native **Save a copy** supports up to 100 PDF pages and 140 MiB of output. The destination must support hard links. SVG copies use `rsvg-convert`. Long text that cannot fit the native rendering limit can still take file notes or open in the browser.
- `annotation-launch.js` stages only the selected document and limited recipient metadata in an owner-only folder. Only the optional browser editor starts a service. `annotation-server.js` runs under Bun and serves the editor on a random port on 127.0.0.1. The browser reads a short-lived, owner-only launch file. Each opening needs its own temporary key. Do not share the launch URL. **End session** closes the service. It also expires after 30 minutes without activity. Save before refreshing or closing.
- `annotation-client.js` draws the marks, `annotation-document.js` prepares the sandboxed text view and `annotation-export.js` creates copies. The editor re-encodes pasted images as PNGs. Anything visible in those pixels remains visible. The editor accepts up to 200 marks and 200 text edits, up to 24 MiB of encoded screenshots and 32 MiB of total review data. The local PDF limit in the editor is 128 MiB.
- A confirmed annotation send uses `hc get` for identity checks, `hc exec` with standard input for private files and `hc send` for a short reference. A linked receiving machine needs a Unix shell, `base64` and `wc`. On local Windows, Bun writes the review directly under user-only permissions. Its `herdr-review/annotations-…/` folder under `$XDG_STATE_HOME` (default `~/.local/state`) contains `feedback.json` and attachments. A failed transfer may leave partial files there. The separate native feedback queue stores drafts in Herdr shared state, which other local mods can read.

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

To share a report between machines, configure the same trusted board on each one. Choose **Push** on the source file, then **Board** on the other machine. To share only an annotated snapshot, **Save a copy** and push that exported HTML file from a Unix computer. Check its visible content, notes and attachments first. The board shares files. Saved reviews stay local and do not synchronise live.

The board client uses `curl` to read `GET /api/list` and fetch files under `/files/`. The list must contain `previews` (a map of project names to arrays) and `drops` (an array). Entries carry `name`, `url` starting with `/files/`, `size` in bytes and `mtime` in milliseconds. Uploads use Git when available to identify the project, a SHA-256 utility to check for duplicates, and `POST /drop?project=…&name=…` with the raw file. A successful response is HTTP 200 with a JSON `url` under `/files/`.

## Watch out

- Use trusted input. The HTML renderer executes page scripts. It blocks web assets by default, but local pages can use nearby files. Remote HTML copies omit neighbouring files. For HTML up to 8 MiB the screenshot stops at 8,000 px. See [large HTML reports](#large-html-reports) for bigger pages.
- Source editing is limited to 1 MiB. Images and remote PDFs have a 25 MiB limit. Browse shows up to 500 matching rows. Each feedback batch can contain up to 4 MiB of UTF-8 JSON, including the original and replacement text. Large Markdown pastes use one edit for the changed span. If the batch is too large, the editor stays open so you can split the change. If delivery fails, the queue keeps your edits.
- The board client sends no login. Anyone who can reach an open board may read uploaded files. Manual uploads send one file from its machine. For HTML the limit is the smaller of your preview setting and 200 MiB, subject to server limits. Above 25 MiB, sharing HTML always asks you to confirm. Other files retain the 25 MiB limit. **Auto-push** is off by default and applies per space to newly linked images, PDFs, HTML and Markdown up to 10 MiB. Its checks cannot detect confidential prose. Leave it off for sensitive work.
- On Windows, stick to local drive paths. The local helper rejects network shares and skips linked folders. A linked machine still needs a Unix shell for remote browsing and agent uploads. Local Windows board uploads remain disabled.

## Done when

- Open **Annotate**, add an area and a coloured text box, paste a screenshot, save and reopen. The marks and image remain, without any browser launch. Selecting a note on a different PDF page returns to that page.
- Open the browser editor explicitly. After saving there, reload the native editor to see the same annotations.

- In an empty Herdr setup, the mod check passes and the window opens on Recent with no board or push controls.
- Browse opens a local Markdown file without a hook. Editing and queueing a change leaves its contents on disk unchanged.
- Set the HTML limit below a large report’s size, reopen it and raise the limit from the warning. Annotate the snapshot. A cancelled interactive copy must leave the browser closed.
- An HTML file with an embedded image renders at both widths with web access off. A PDF pin stays on its own page.
- The sample record appears under Links on the machine where you wrote it. A URL for an unconfigured board is ignored. Run `bun test` from this recipe's folder for the standalone tests.

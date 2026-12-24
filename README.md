# Herdr mods

Five panels and two tab bars for the [Herdr desktop app](https://herdr.dev). Choose a single panel or add a side panel to your workspace. Each folder includes the source, a screenshot, a build recipe and tests. The screenshots use sample data.

[![Agent map showing two groups of agents and a design task waiting for input](agent-tree/map.png)](agent-tree/RECIPE.md)

## Choose a panel

| Panel | What it does | What you need |
| --- | --- | --- |
| [Agent tree and map](agent-tree/RECIPE.md) | Follow a lead and its helpers, jump to the next blocked agent or copy a Mermaid diagram | Herdr |
| [Resources](resource-tree/RECIPE.md) | Find the process using CPU or memory and jump to its terminal | Linux or macOS process tools |
| [Preview](artifact-preview/RECIPE.md) | Annotate inside Herdr, save a copy or send feedback. Open the optional browser editor for inline HTML changes | Unix shell and Bun. Chromium for HTML or text snapshots, Poppler or Ghostscript for PDF |
| [Usage](usage-view/RECIPE.md) | Compare quota windows and see which subscription may run out first | Quota snapshots. Includes a sample and an optional Claude Code status line |
| [Session recovery](session-recovery/RECIPE.md) | Save a list of agent terminals and compare it after a restart | Herdr. Recovery of a conversation stays with its agent |

| [Resources](resource-tree/RECIPE.md) | [Preview](artifact-preview/RECIPE.md) |
| --- | --- |
| ![Resource readings and terminal tree](resource-tree/preview.png) | ![An HTML report in Preview](artifact-preview/preview.png) |
| [Usage](usage-view/RECIPE.md) | [Session recovery](session-recovery/RECIPE.md) |
| ![Provider limits](usage-view/preview.png) | ![Comparing agent terminals after a restart](session-recovery/preview.png) |

[![The annotation editor with a highlighted paragraph, drawing tools and comments](artifact-preview/native.png)](artifact-preview/RECIPE.md#annotate-inside-herdr)

## Install one panel

A mod runs trusted JavaScript. Read its recipe, the [access table](#what-the-mods-can-access) and its source before installing. You can ask an agent in Herdr to install a folder from this repository or copy it yourself.

1. Download or clone this repository. Inside the folder you chose, copy **only the folder inside `mods/`** into your Herdr home’s `mods/` directory. Leave any existing folder alone.
2. Run `herdr-app check` on the installed folder. Herdr reloads it automatically. Use `herdr-app status` to check for errors.
3. Pick the panel in the command palette. For Agent tree choose **Agent map**, or use the docked tree in the sheet layout.

For example, from the repository root in a Unix shell, these commands install Resources if the name is free.

```sh
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
target="$home/mods/resource-tree"
mkdir -p "$home/mods" &&
  mkdir "$target" &&
  cp -R resource-tree/mods/resource-tree/. "$target/" &&
  herdr-app check "$target" &&
  herdr-app do mod.open --name resource-tree
```

All mods use `"place": "none"`. Installing one leaves your existing layout in place.

## Put panels beside your terminals

- [Sheet tabs and side panel](sheet-tabs-resources/RECIPE.md) adds the five panels beside Files and Changes. Install those panels first, then the tab bar and its example `panels.json`. See the recipe for leaving out a panel.
- [Compact tabs and Resources](tabs-resources/RECIPE.md) gives you a smaller bar with Files, Changes and Resources. Install Resources and this tab bar, then use `compact-resources.json`.

Each example has its own layout name. Switch back to your usual layout at any time.

![Sheet tabs with panel buttons](sheet-tabs-resources/preview.png)

## What the mods can access

| Mod | Programs, files and connections | What persists |
| --- | --- | --- |
| Agent tree | Herdr’s agent and terminal lists, including titles, labels and folder names. Uses pane focus, peek and optional clipboard copy | Folds, filters and map view settings |
| Resources | Runs shell process and system tools locally and on connected machines while shown. Can signal an eligible process after confirmation | Sorting, filters and summary preferences |
| Preview | Reads files on the selected machine, runs renderers, can send feedback to a selected terminal and can open files externally. HTML runs scripts. Web assets start blocked. The board starts disabled. Pasting uses a local clipboard helper. Only the optional browser editor starts a temporary loopback service. Only a confirmed send shares editor feedback | Preview cache, paths, drafts, comments, review history and explicitly saved annotations |
| Usage | Runs a shell reader for quota snapshots. Other machines are opt-in. The optional status line reads JSON on standard input and saves only Claude quota fields | Last local figures, preferences and an attention mark |
| Session recovery | Reads Herdr terminal metadata. Offers pane focus, peek and copying a fixed picker command. No automatic resume | A confirmed list of addresses, agent kinds and creation times in Herdr shared state |
| Both tab bars | Use Herdr’s tab, window and layout commands. Opening a panel also gives that panel the access above | Per-space panel choices and, for sheet tabs, sidebar settings |

## Checks and licences

Run `bun test` with [Bun](https://bun.sh) at the repository root or inside one mod’s folder. Resources tests start short-lived processes to verify stop requests. Tested on Linux with Herdr app 0.1.21 and herdr-core 0.1.23. macOS and Windows have not been tested.

Original code is [MIT licensed](LICENSE). See [third-party credits](THIRD_PARTY.md) for Herdr and icon licensing. Each installable folder carries the licence texts.

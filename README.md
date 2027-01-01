# Crewdesk for Herdr

**Pick your next agent, follow the crew and mark up the result without leaving [Herdr](https://herdr.dev).** Start with one panel or put all five beside your terminals. Two alternative tab bars and an optional crew launcher are included.

[Download the latest release](https://github.com/AnnasCookies/herdr-mods/releases/latest) · [Install one panel](#install-one-panel) · [Try the model picker](crewdesk/README.md) · [Access and privacy](#what-the-mods-can-access)

[![Agent map showing two crews and a design task waiting for input](agent-tree/map.png)](agent-tree/RECIPE.md)

## Mission Control

| [1 · Choose a harness](usage-view/RECIPE.md) | [2 · Plan the crew](crewdesk/README.md) |
| --- | --- |
| ![Usage recommends Codex and shows remaining quota and reset times](usage-view/preview.png) | ![A proposed implementer and two reviewers on separate providers](usage-view/planner.png) |
| **Usage** puts the next harness first. It keeps the last pick with its age if readings expire. Check Claude Code, Codex, Agy and Grok against the time left before their limits reset. | **Plan crew** compares the models you allow. Preview a solo task, a review or a panel. Copy the plan or start labelled terminals from the optional launcher. |

**3 · Follow the work.** Open [Agent map](agent-tree/RECIPE.md) to find a blocked agent, jump to its terminal or copy the tree as Mermaid. The launcher supplies the parent and crew labels. Existing agents appear too.

**4 · Review the result.** Open [Preview](artifact-preview/RECIPE.md) and choose **Annotate**. Draw a box, add a note, paste a screenshot, then **Save**, **Save a copy** or **Send to agent**. Use the optional browser editor to change HTML text and formatting directly.

**Large HTML reports** can render on a linked computer. Only the snapshot travels to Herdr. Choose **Open full report** to search or filter the complete page, or **HTML · 128 MiB** to [set your own limit](artifact-preview/RECIPE.md#large-html-reports).

[![An annotated document in Herdr with coloured highlights and a list of comments](artifact-preview/preview.png)](artifact-preview/RECIPE.md#annotate-inside-herdr)

| [Resources](resource-tree/RECIPE.md) | [Session recovery](session-recovery/RECIPE.md) |
| --- | --- |
| ![CPU and memory by machine, process and terminal](resource-tree/preview.png) | ![Comparing agent terminals after a restart](session-recovery/preview.png) |
| Track a busy process back to a terminal. Supports Windows, Linux and macOS. | Save terminal identities before a restart. See which returned and which to check manually. |

All screenshots show synthetic projects, figures and model names.

## Try the model picker offline

With [Bun](https://bun.sh) installed, run this in the extracted release. It uses fictional data and starts no agents.

```sh
bun --no-env-file crewdesk/crewdesk.js --demo --preset panel --mode fallback
```

The default **Distinct** policy requires a different provider per seat. **Fallback** permits sharing if needed. **Same** keeps everyone on one provider. Missing usage is a separate opt-in. Known limits and sample readings still block a provider. [Set up your models and launch a crew](crewdesk/README.md).

The panel includes the planner. To start terminals, download the complete release and keep `crewdesk/` next to `usage-view/`. The launcher assigns roles and opens interactive agents. You decide what to send them. It includes no central service, accounts or automated deliberation.

## Install one panel

A mod runs trusted JavaScript. Read its recipe, the [access table](#what-the-mods-can-access) and its source before installing. You can ask an agent in Herdr to install a folder from this repository or copy it yourself.

1. Download or clone this repository. Inside the folder you chose, copy **only the folder inside `mods/`** into your Herdr home’s `mods/` directory. Leave any existing folder alone.
2. Run `herdr-app check` on the installed folder. Herdr reloads it automatically. Use `herdr-app status` to check for errors.
3. Pick the panel in the command palette. Search for **Crewdesk** to find the panels. For Agent tree choose **Agent map**, or use the docked tree in the sheet layout.

For example, from the repository root in a Unix shell, these commands install Usage if the name is free.

```sh
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
target="$home/mods/usage-view"
mkdir -p "$home/mods" &&
  mkdir "$target" &&
  cp -R usage-view/mods/usage-view/. "$target/" &&
  herdr-app check "$target" &&
  herdr-app do mod.open --name usage-view
```

### Windows

Install Bun for **Usage** and **Preview**. Run the following in PowerShell from the extracted release to install a single panel. Change `$name` to `'resource-tree'` for Resources. The example stops if the target already exists.

```powershell
$ErrorActionPreference = 'Stop'
$name = 'usage-view'
$root = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME '.config/herdr-app' }
$target = Join-Path $root "mods/$name"
if (Test-Path -LiteralPath $target) { throw 'This mod is already installed.' }
Copy-Item -LiteralPath (Join-Path $PWD "$name/mods/$name") -Destination $target -Recurse
herdr-app check $target | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Check failed. See the report above.' }
herdr-app do mod.open --name $name
```

**Resources** uses built-in Windows PowerShell and CIM for CPU, memory, disk and process readings. Wait for two samples for CPU. Use Task Manager to end Windows processes. **Preview** uses Windows PDF support and a Chromium-based browser for local HTML. **Usage** can read Windows snapshots and check a linked Unix host from the same panel. [Set up Windows quota sources](usage-view/RECIPE.md#windows).

### Linux and macOS

For Preview, install Bun and a Unix shell, Chromium for HTML or text snapshots and Poppler or Ghostscript for PDFs. [See renderer and clipboard requirements](artifact-preview/RECIPE.md). For quota checks, start with [Usage setup](usage-view/RECIPE.md).

All mods use `"place": "none"`. Installing one leaves your existing layout in place.

## Check quotas on a machine that stays signed in

Open **Usage → Check on** and choose the trusted computer where you use your agents. For example, choose **workstation** on a laptop. When a provider cannot return a current reading there, Usage tries the laptop for that provider. Each card shows where its figures came from. **This computer** is the default on a new installation.

[![The quota source menu in Usage with local and linked computers](usage-view/source.png)](usage-view/RECIPE.md#choose-a-quota-source)

Choose **Refresh** in the header to check all harnesses. **Auto · 5 min** keeps readings current even when the pane is hidden. It starts off. [Set up the linked computer and quota writers](usage-view/RECIPE.md#choose-a-quota-source) for Claude Code, Codex, Agy and Grok. The crew planner uses the selected quota source. Your models and agent terminals stay local.

## Put panels beside your terminals

- [Sheet tabs and side panel](sheet-tabs-resources/RECIPE.md) adds the five panels beside Files and Changes. Install those panels first, then the tab bar and its example `panels.json`. See the recipe for leaving out a panel.
- [Compact tabs and Resources](tabs-resources/RECIPE.md) gives you a smaller bar with Files, Changes and Resources. Install Resources and this tab bar, then use `compact-resources.json`.

Each example has its own layout name. Switch back to your usual layout at any time.

[![Sheet tabs with panel buttons](sheet-tabs-resources/preview.png)](sheet-tabs-resources/RECIPE.md)

[![Compact tabs with Resources](tabs-resources/preview.png)](tabs-resources/RECIPE.md)

## What the mods can access

| Mod | Programs, files and connections | What persists |
| --- | --- | --- |
| Agent tree | Herdr’s agent and terminal lists, including titles, labels and folder names. Uses pane focus, peek and optional clipboard copy | Folds, filters and map view settings |
| Resources | Runs shell process and system tools locally and on connected machines while shown. Windows readings are read-only. On Linux and macOS it can signal an eligible process after confirmation | Sorting, filters and summary preferences |
| Preview | Reads files on the selected machine, runs renderers, can send feedback to a selected terminal and can open files externally. HTML runs scripts. Web assets start blocked. The board starts disabled. Pasting uses a local clipboard helper. Only the optional browser editor starts a temporary loopback service. Only a confirmed send shares editor feedback | Preview cache, paths, drafts, comments, review history and explicitly saved annotations |
| Usage | Reads quota snapshots with Bun on Windows or a shell on Unix. Choosing a linked computer permits snapshot reads and enabled checks there. Refresh and optional five-minute background checks use signed-in Agy and Grok CLIs, which can contact their providers. Plan crew reads your local model list and checks for installed commands. Copying uses the clipboard | Normalised quota snapshots, the last pick and its time, preferences and attention marks. Optional Claude status line saves quota fields only |
| Crew launcher | Reads a local model list and quota files. `--check-on` uses Herdr core to read snapshots on a named computer. Only `--launch` opens agents in the current folder. Each agent inherits its own permissions and may contact its provider | Herdr terminals, model IDs, crew labels and the usual state of each harness |
| Session recovery | Reads Herdr terminal metadata. Offers pane focus, peek and copying a fixed picker command. No automatic resume | A confirmed list of addresses, agent kinds and creation times in Herdr shared state |
| Sheet layout’s Spaces list | Reads linked machine status and Git metadata for space folders. Can reconnect a rebuilt machine when you choose **Connect** | Machine folds, reconnect state and space colours |
| Both tab bars | Use Herdr’s tab, window and layout commands. Opening a panel also gives that panel the access above | Per-space panel choices and, for sheet tabs, sidebar settings |

**Keep private files private.** Only open trusted HTML. Page scripts run during rendering and local pages can reference nearby files. Check the destination, comments and pasted images before sending. A saved copy can contain the original document and your annotations. Keep quota and model files outside your checkout.

For a bug report, share the panel name, app version and a minimal example with invented data. Omit terminal histories, provider output, sign-in details, real reports and full configuration folders. For a sensitive issue, use [private vulnerability reporting](SECURITY.md). Never put private evidence in a public issue.

## Checks and licences

Run `bun test` with [Bun](https://bun.sh) at the repository root or inside one mod’s folder. Resources tests start short-lived processes to verify stop requests. Tested on Linux and Windows with Herdr app 0.1.21 and herdr-core 0.1.23. Platform-specific tests run where the required tools are available. macOS remains untested.

Original code is [MIT licensed](LICENSE). See [third-party credits](THIRD_PARTY.md) for Herdr and icon licensing. Each installable folder carries the licence texts.

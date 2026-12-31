# Crewdesk model picker

Pick a model for an implementer and up to two reviewers, using the same quota windows as [Usage](../usage-view/RECIPE.md). You choose which models are eligible. The picker starts nothing unless you ask for a launch.

## Try it offline

From this repository, run a simulated review with Bun. The demo does not inspect your installed agents, quota files or terminals.

```sh
bun --no-env-file crewdesk/crewdesk.js --demo
bun --no-env-file crewdesk/crewdesk.js --demo --preset panel --mode fallback
```

The first command picks Codex and Claude from example data. In the second, two providers cover three seats. The result says **shared provider** so you can tell which reviews are independent. Demo model names are fictional.

## Plan inside Herdr

Open **Provider usage & quota** and click **Plan crew**. On the first visit choose **Copy example JSON**, follow the setup below and reopen the planner. Choose **Solo**, **Review** or **Panel**, then **Distinct**, **Fallback** or **Same**. **Copy plan** copies the roles and models as plain text. Nothing starts. The panel uses the [selected quota source](../usage-view/RECIPE.md#choose-a-quota-source). The CLI rechecks the plan before launching. It has its own explicit source option and cannot see your panel preferences.

![A three-seat plan in Herdr with fictional model names](../usage-view/planner.png)

## Choose a policy

| Mode | When two seats need a model |
| --- | --- |
| `strict` (default) | Require a different provider per seat. Stop if the full crew cannot be filled. |
| `fallback` | Prefer seats with verified capacity, then as many different providers as possible. Keep reviewers separate from the implementer where possible. If one provider has room, it can fill all roles. |
| `same` | Use a single provider for the whole crew. You can assign different models to each role. |

Omitting the preset selects **review**, which starts two terminals on launch. Choose `--preset solo` for just the implementer, `--preset review` for one reviewer or `--preset panel` for two. Role assignments are considered together so the only eligible reviewer stays available for review. The lead is the existing terminal and is excluded from the diversity calculation.

**No readings?** Use `--mode same --allow-unknown` to try the first configured provider that can cover every role. This is an explicit choice for that invocation. It can spend quota you cannot currently measure. With fresh readings the picker still prefers them over unknown capacity. In the panel, **Allow unknown** also covers failed refreshes. These seats say **Unknown** and rank after verified capacity. Neither flag overrides a known cap, a disabled provider, a check still in progress or a malformed reading. **Use fallback** appears only when allowing shared providers can fill all roles.

## Set up your models

Keep `crewdesk/` and `usage-view/` beside each other. The picker imports modules from Usage. You can use it without installing the GUI panel. Real plans need Bun and installed harnesses on an absolute PATH outside the project. Windows uses native executables and the Windows quota reader. Other hosts need a Unix shell. For launches, open Herdr on this computer first.

1. Copy [models.example.json](models.example.json) to `$XDG_CONFIG_HOME/crewdesk/models.json` (normally `~/.config/crewdesk/models.json`). Create the directory first. Only you should have write access to the folder and file. Remove harnesses you do not use. Replace each placeholder with a model ID accepted by the installed CLI. Use the full Agy model identifier, including its effort suffix when required.
2. Use only `claude`, `codex`, `agy` and `grok`. The picker fixes the command and provider family for each. Configure `model` by ID only, without flags, prompt text or credentials. Model availability and sign-in are checked by your harness at startup.
3. To separate roles, give one entry `"roles": ["implementer"]` and another `"roles": ["reviewer"]`. Omitting roles permits both. The first compatible model per provider and role wins. Remove a provider's entries to exclude it.
4. Supply [quota snapshots](../usage-view/RECIPE.md). The CLI reads local files by default. It never asks a provider for a reading. Remove any sample figures before running a real plan. Readings labelled Demo, sample, example, synthetic or fixture are excluded even with `--allow-unknown`.

Use the absolute path to the downloaded picker from **the project you want the crew to work in**. Set `picker` and `models` for your chosen locations.

```sh
picker="$HOME/Tools/herdr-mods/crewdesk/crewdesk.js"
models="${XDG_CONFIG_HOME:-$HOME/.config}/crewdesk/models.json"

bun --no-env-file "$picker" --config "$models" --dry-run
bun --no-env-file "$picker" --config "$models" --mode fallback --json
bun --no-env-file "$picker" --config "$models" --mode same --allow-unknown
```

### Windows PowerShell

Keep the same config file as the panel. From your project folder, use the full path to the downloaded picker. For example, if you extracted the collection to `Tools` in your profile, use the following dry run.

```powershell
$picker = Join-Path $HOME 'Tools/herdr-mods/crewdesk/crewdesk.js'
$models = Join-Path $HOME '.config/crewdesk/models.json'
bun.exe --no-env-file $picker --config $models --dry-run
```

For an intentional launch use `--launch --lead $env:HC_TERMINAL_ID --run site-review` in a running Herdr terminal. Windows checks for a running core first.

### Use a linked quota source

When the computer where you keep quota files is called **workstation** in `hc machine ls`, you can plan with its snapshots from another computer.

```sh
bun --no-env-file "$picker" --config "$models" --check-on workstation --dry-run
```

Include the same `--check-on workstation` when launching. Herdr runs a fixed read-only quota command on the selected computer. Stale or missing figures fall back to your local files, provider by provider. The report identifies which providers used the link. A known cap still blocks selection. The model list, installation checks, project and new terminals stay local. The demo never connects to another machine.

## Start the selected agents

Run from an existing Herdr terminal. A launch needs both a local lead address and a new short run name. Use a fresh name each time, starting with a lower-case letter and using up to 18 lower-case letters, digits, underscores or hyphens.

```sh
bun --no-env-file "$picker" --config "$models" --mode fallback \
  --launch --lead "$HC_TERMINAL_ID" --run site-review
```

The picker calls `hc get` to check the lead, then `hc run` with an explicit parent, a model flag and the labels `crew.run`, `crew.role` and `crew.lead`. Codex also receives `--no-daemon`. Each new agent gets its own interactive terminal in the current folder. Follow the returned addresses in [Agent tree and map](../agent-tree/RECIPE.md) or `hc ls`. The picker sends no tasks or files. Give the implementer the writing role. Ask reviewers to inspect only, or use separate worktrees.

Check the active model and any trust or sign-in prompts in each new terminal. Harnesses still use their normal startup behaviour, tools and project settings. Launch only in trusted folders with trusted executables.

## How limits work

The usual order follows Usage’s comparison of allowance used with time elapsed. The picker prefers providers that are on pace. A verified provider marked **At risk** can still fill a seat within the configured reserve. Changing the visual order of the cards never changes the plan. The default reserve is 5%, so **95% used holds a provider back**. Raise `reservePct` to hold back more. Any live window at that threshold blocks the provider, even on an old reading. A model-specific cap is treated conservatively because labels can be abbreviated.

Missing, stale, reset or undated readings cannot prove headroom. The picker excludes them by default. An unreadable or malformed snapshot can stop planning. Readings are snapshots. They cannot reserve capacity. Concurrent agents may reach a limit between samples.

The picker rechecks the plan before each start and verifies each new terminal’s name, command, parent and labels. If the chosen seats change or a terminal fails those checks, it stops. If any launch fails, inspect `hc ls` before retrying. Already started terminals remain open. Exit codes are 0 for a complete plan or launch, 1 for an incomplete plan or launch, and 2 for invalid input or an unavailable dependency.

Run `bun test crewdesk/tests` for synthetic checks including incomplete launches, changed leads, stale readings and the no-start default.

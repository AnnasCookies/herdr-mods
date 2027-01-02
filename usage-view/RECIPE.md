# Crewdesk · Usage & limits

Choose which harness to use next. Compare Claude Code, Codex, Agy and Grok quotas, see what resets first and refresh supported plans without keeping a conversation open.

![Usage](preview.png)

## What you see

**Use … first** names the current choice and shows its remaining allowance and reset time. An amber **Last pick** shows the age of the previous recommendation when readings expire or a check is under way. It cannot supply quota to the crew planner. A disabled or exhausted harness cannot appear as the last pick.

A dot shows pace or a neutral status such as **Quota only**. An exclamation mark flags a problem. A red card shows an active limit or the last recorded cap before reset. Hover over the status to see why. Use the refresh button in the header to check every harness.

Each bar shows the share **used**. Its tick shows the share of time elapsed. A bar well past its tick can be a warning even at a modest percentage. Hover for the source, reading age and reset details. The cards stack below 560 px. [See the 320 px sidebar](docked.png). Choose **Best first** to put the recommended harness at the top or **Best last** to put it at the bottom. Both update as readings change. In **Manual**, drag a card onto another to move it into that position. Your order survives a reload and switching between modes. The recommendation stays independent of the card order.

## How it behaves

The panel compares quota used with time elapsed in the longest window and penalises fast spending in shorter windows. Close scores favour the earlier reset. Stale, failed, exhausted or conflicting readings cannot earn first place. The panel pauses its recommendation during a refresh. A harness is marked **At risk** if any current account window has used at least 90%, is at least ten percentage points ahead of the clock or is forecast to run out early. If all current options are at risk, the panel withholds its recommendation. **Demo** figures can illustrate a ranking on their own but cannot authorise a crew.

Choose **Plan crew** to preview a local team. Save your model choices in `$XDG_CONFIG_HOME/crewdesk/models.json` (normally `~/.config/crewdesk/models.json`). Use **Copy example JSON** or [the example file](../crewdesk/models.example.json) and replace the placeholder IDs. Make the file writable only by you. Reopen the planner to reload it. The planner checks which commands are available locally. It never starts a model or sends prompts.

![A local three-seat plan with sample names](planner.png)

**Solo** selects an implementer. **Review** adds one reviewer and **Panel** adds two. **Distinct** requires different providers, **Fallback** allows sharing and **Same** requires it. **Allow unknown** permits missing, stale or unsuccessfully refreshed quota only for this preview. The planner uses verified providers first. Known caps, disabled providers, invalid readings and the reserve still apply. **Distinct** keeps providers separate until you choose **Use fallback**, offered only when it can fill the crew. [Launch a crew from your terminal](../crewdesk/README.md) using the complete download. The launcher checks local snapshots again. Use `--check-on workstation` to select the same linked computer.

## Choose a quota source

Use one computer where the provider tools are already signed in. The examples call it **workstation**. Replace that name with a linked machine from your own Herdr setup.

1. On the computer running the panel, check `hc machine ls`. If you already use `ssh workstation` and have not linked it yet, run `hc machine add workstation` and follow Herdr’s prompts. The panel never creates a connection or asks for a password.
2. On the chosen computer, install the tools or quota writers for the providers you use. Check **Get real readings** below. The mod itself only needs installing on the computer showing Usage. For fallback, set up any local providers you want available too.
3. In **Usage**, open the computer menu below the recommendation and select a machine. Choose **Refresh** once. Look for its name and the age on each card. **Local** means the panel used this computer’s file. The selection survives a reload.
4. Optionally enable **Auto · 5 min** to check the named machine in the background. If a provider cannot supply an update there, only that provider falls back to the current computer.

![Choosing a computer for quota checks](source.png)

| Choice | What happens |
| --- | --- |
| **This computer** | The initial setting. Reads and checks stay local. Select it again to turn off access to linked machines. |
| **A machine by name** | Prefers a current reading there, even if a local file is newer. A missing, stale or failed reading falls back locally. If the link drops, the choice is remembered and checked again when it reconnects. No third computer is queried. |
| **All connected** | Compares snapshots across linked machines. Manual checks can try other machines. Automatic checks and the crew planner use the local computer. |

Use the same provider accounts on both computers. If a card stays on **Local**, check that `hc machine ls` shows a working link and that the provider can report quota in a shell on the selected machine. Figures are never added together. A known active cap still counts. **Plan crew** uses the selected quotas with your local models and commands. Choosing a source never transfers credentials or starts an agent on it. Herdr carries the fixed reader and the quota files over its existing connection. Keep those files limited to the fields below.

## Built from

Copy `mods/usage-view/` into your Herdr home’s `mods/` folder. Choose **Provider usage & quota** in the palette or add `"content": {"mod":"usage-view"}` to a layout. The window opens at 640 × 580. The panel uses Herdr’s theme, provider icons, overlays, machine list and visibility state. It saves preferences and last local readings in mod storage and publishes an attention mark to the tab bar.

`main.js` uses Herdr’s `exec` to run a fixed reader every 45 seconds while visible. A Windows desktop runs Bun locally. A linked Unix machine uses its own shell. `sources.js` reads from `$XDG_STATE_HOME/herdr-usage/` (normally `~/.local/state/herdr-usage/`). No account or writer is required to open the panel. Each computer resolves its own state folder. The panel saves the chosen machine name, preferences, last recommendation and its reading time locally. When a selected machine’s layout is unavailable, Usage asks the Herdr core to confirm that the link is connected. An amber **!** beside the computer means local fallback. Hover to see the reason.

### Windows

Make sure `bun.exe` and the provider CLIs you use are on the Windows PATH seen by Herdr. You can check with `hc exec bun.exe --version`. Native Windows checks need no WSL or Git shell.

- Quota files live in `%LOCALAPPDATA%\herdr-usage` unless you set `XDG_STATE_HOME`. Use `usage.json` for a custom writer. The other files are `claude.json`, `agy.json` and `grok.json`.
- For **Plan crew**, put `models.json` in `%USERPROFILE%\.config\crewdesk` unless you set `XDG_CONFIG_HOME`. Use a private directory and regular files.
- Select a linked computer from the computer menu if it holds your signed-in sessions. Missing results can fall back to native Windows providers. Choose **This computer** for local checks only.
- If a CLI reports that you need to sign in, complete its usual sign-in from a terminal on that computer. **Refresh** cannot sign in for you.

### Get real readings

| Harness | Source | With the conversation closed |
| --- | --- | --- |
| Agy | [Agy usage command](https://antigravity.google/docs/cli/commands/usage/) via `agy --no-server usage --json` | Reads Gemini five-hour and weekly buckets. Excludes third-party models |
| Grok | [Grok 2 usage command](https://forum.cursor.com/t/enable-grok-usage-json-for-plan-usage-limits-outside-the-interactive-tui/181335) via `grok usage --json` | Shows the measured percentage and reset. If Grok returns a null period, **Quota only** means there is no reliable pace estimate. Grok 1 is skipped even if it lists the command |
| Claude Code | Optional [status line](#use-claude-code-readings) or your own writer | Shows the latest snapshot. Only new readings advance its age |
| Codex | Your own `usage.json` writer | Shows the latest snapshot. Refresh cannot create new figures |

**Refresh** asks supported Agy and Grok CLIs for quota and rereads the selected snapshots. For Claude Code and Codex, the public build reads the files supplied by your writers. Install Bun and sign in with the relevant CLI first. The commands may contact the provider or its local service. They run outside your project without a prompt. A missing CLI, unsupported response or failed request leaves the last good file untouched. The panel reports a short error without displaying CLI output.

**Auto · 5 min** starts off. When enabled, Usage rechecks missing or ageing Agy and Grok readings every five minutes, even if another pane is active. Copies share a cooldown. Turning it off stops hidden checks. **Refresh** always reads the files again. **Rechecked** means the files were read during the one-minute cooldown for provider calls. Hold Shift to retry those calls immediately.

If the local reader fails, a current reading from your chosen machine can still supply the recommendation. Hover over the amber **!** beside its name to check which source is unavailable. Known limits still apply. Crew planning waits for the local reader to recover.

The [Sheet example](../sheet-tabs-resources/examples/panels.json) starts the timer when the layout opens. Other layouts start Usage on first display. A standalone window needs to stay open. No system service is installed. The panel saves only the timestamp, window lengths, percentages and resets in `agy.json` and `grok.json` with owner-only access. No CLI output, account names or sign-in data go into those files.

### Try it

This shell example uses Bun to write **sample figures** with reset times relative to now. It stops if the file already exists. Open Usage or wait for its next automatic file read. Leave **Auto · 5 min** off and avoid **Refresh** for an offline demo.

```sh
bun --no-env-file -e '
  import { mkdirSync, writeFileSync } from "node:fs";
  import { join } from "node:path";
  const dir = join(process.env.XDG_STATE_HOME || join(process.env.HOME, ".local", "state"), "herdr-usage");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const at = Date.now();
  const quota = (usedPct, hours) => ({
    at, plan: "Demo",
    windows: [{ lengthMinutes: 300, usedPct, resetsAt: new Date(at + hours * 3600000).toISOString() }]
  });
  const data = { google: quota(18, 2), anthropic: quota(84, 2), openai: quota(26, 1), xai: quota(39, 3) };
  writeFileSync(join(dir, "usage.json"), JSON.stringify(data), { flag: "wx", mode: 0o600 });
'
```

### Use Claude Code readings

The optional `claude-statusline.js` runs under Bun as a [Claude Code status line](https://code.claude.com/docs/en/statusline). If you already have a status line, keep it unless you want to replace it. This is the complete setting for the supplied one in a Unix shell, assuming Herdr's default home.

```json
{
  "statusLine": {
    "type": "command",
    "command": "cd / && bun --no-env-file \"$HOME/.config/herdr-app/mods/usage-view/claude-statusline.js\""
  }
}
```

The command receives Claude Code's status line JSON on standard input. It prints a compact line such as `5h 27% · 7d 42%` and saves only the reading time, percentages, window lengths and reset times to `herdr-usage/claude.json` with owner-only permissions. It does not open transcripts, inspect logins or contact a provider.

Claude Code can supply `rate_limits.five_hour` and `rate_limits.seven_day` after a subscriber's first response. If neither window arrives, the command prints `Claude` and leaves the previous file alone. Repeated identical values keep their original time. For overlapping sources real readings beat demo data. A current cap wins until reset, then the newest usable reading wins. Use only one writer per file.

### Supply your own readings

Have your quota tool replace the file atomically when it obtains new figures. Keep the original reading time when the data has not changed. Include just the providers you use. Leave out credentials, account identifiers and conversation data.

| Field | Meaning |
| --- | --- |
| Top-level keys | Any of `google`, `anthropic`, `openai`, `xai` |
| `at` | Reading time in Unix milliseconds, a positive integer |
| `plan` | Optional text shown on the card |
| `windows` | Up to 16 objects for this provider |
| `lengthMinutes` | Integer from 1 to 50,400, e.g. 300 for five hours or 10,080 for a week. Use `null` if unknown |
| `usedPct` | Number from 0 to 100, including decimals |
| `resetsAt` | UTC time such as `2027-01-02T12:30:00Z` or `null` if unknown |
| `model` | Optional name for a model-specific window. Such a limit can warn but does not reduce account-wide headroom |

## Watch out

- The panel needs Bun on Windows or a Unix shell elsewhere and readable, regular files of at most 64 KiB each. Use an absolute state folder. The collector refuses links at the file and its immediate parent. Exit 2 means a link, 3 an invalid path, unreadable file or wrong file type, and 4 an oversized file.
- Without a writer the example stays a snapshot. A successful CLI check can supply a real reading. Readings older than 10 minutes (15 for Grok), or dated more than five minutes ahead, cannot earn a recommendation. A malformed replacement can leave the last good reading visible with a warning.
- A reset more than 35 days from the reading is invalid. A forecast uses average consumption so far and requires at least 10% of both time and quota gone with consumption at least ten percentage points ahead of the clock.
- One card represents one subscription per provider. Select **This computer** when machines use different accounts.

## Done when

1. `herdr-app check` on the installed mod exits successfully. A fresh installation shows the setup hint and no invented figures.
2. With no other quota files the sample produces four Demo cards. The heading identifies simulated readings. Resize across 560 px to check both layouts.
3. Replace a reading with 100% and refresh. The card turns red and the recommendation skips that harness. Once it resets, the row shows a dash.
4. Run `bun test` from the exported Usage folder to exercise the collector and quota calculations on synthetic data.

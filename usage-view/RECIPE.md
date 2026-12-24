# Usage

Find the subscription nearest its limit, see how fast you are using it and compare time left with allowance left. Usage displays the readings you supply in a small JSON file. Use the optional Claude Code status line, connect another quota writer, or try the included sample.

![Usage](preview.png)

## What you see

- A 32 px header shows **Usage**, controls for sorting and connected machines when available, Refresh and a pop-out or close button.
- An 8 px status dot and a 14 px headline flag the tightest limit. A line beneath gives the reset time and, when two or more providers have current figures, suggests the one with the most room.
- Gemini, Claude, OpenAI and Grok each have a card with their icon, plan, reading age and a row for each allowance. Below 560 px the cards stack. In a wider panel they sit two by two.
- Each 5 px bar fills to the percentage used. Its tick marks the share of the period already gone. The theme's accent changes to the working colour at 70% and the blocked colour at 90%. A forecast can turn the bar to the working colour earlier. Old readings fade and reset windows show a dash.

## How it behaves

Open **Provider usage & quota** in the palette. Refresh reads the snapshot again. The panel polls every 45 seconds while visible and pauses while hidden. Hover a bar for the amount left, the reset time and any projected run-out time. Hover the provider heading for the reading's age and source.

In the wider view the sort button switches between fixed order and most room first. When Herdr has named machines, the monitor button switches between this computer alone and all available machines. Readings from the other machines only appear while that option is on. The panel prefers usable, recent figures and never adds machines together. Different current reset times can indicate two accounts.

The headline uses the theme's done colour for calm, working for a warning, blocked for a limit at or above 95%, and dim when no current reading is available. Old warnings use the past tense. These colours describe usage. Agent status and keyboard focus do not change the figures.

## Built from

Copy `mods/usage-view/` into the `mods/` directory of your Herdr home. It opens in its own 640 × 580 window or as a block with `"content": { "mod": "usage-view" }`. It needs no custom props. A vertical panel holds the header, notices and a scrolling column containing the summary and cards. The shared drawing helpers in `kit.js` use the theme, provider icons and Herdr's shipped workspace controls. The mod includes its own refresh, sort, panel and pop-out icons.

`main.js` uses Herdr's `exec` to run a fixed `sh` command with `wc` and `head`. The public `sources.js` reads `$XDG_STATE_HOME/herdr-usage/usage.json`, defaulting to `$HOME/.local/state/herdr-usage/usage.json`. It also checks for the optional Claude snapshot, `claude.json`, beside that file. Each selected machine reads its own files through Herdr. The mod makes no provider requests, runs no quota writer, and needs no sign-in. It uses `machines`, `window`, `layout`, `props`, `panes` and `focused` to decide which readings to request, `settings` and `theme` for display and `openOverlay` and `closeOverlay` for the window. It remembers preferences and the last local readings in mod storage. `shared` and `setShared` expose an attention mark and its reset time to other panels.

### Try it

This shell example uses Bun to write **sample figures** with reset times relative to now. It stops if the file already exists. Open Usage or click Refresh afterwards.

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

The command receives Claude Code's status line JSON on standard input. It prints a compact line such as `5h 27% · 7d 42%` and saves only the reading time, percentages, window lengths and reset times to `herdr-usage/claude.json` with owner-only permissions. It does not open transcripts, inspect logins or contact a provider. No helper runs inside Herdr.

Claude Code can supply `rate_limits.five_hour` and `rate_limits.seven_day` after a subscriber's first response. If neither window arrives, the command prints `Claude` and leaves the previous file alone. Repeated identical values keep their original time. The helper file takes precedence for Claude, even when it has aged. The other cards always use `usage.json`. Use only one writer per file.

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

- The panel needs a Unix shell and readable, regular files of at most 64 KiB each. Use an absolute state folder. The collector refuses links at the file and its immediate parent. Exit 2 means a link, 3 an invalid path, unreadable file or wrong file type, and 4 an oversized file.
- Without a writer the example stays a snapshot. Refresh cannot renew it. Readings older than 10 minutes (15 for Grok), or dated more than five minutes ahead, cannot earn a recommendation. A malformed replacement can leave the last good reading visible with a warning.
- A reset more than 35 days from the reading is invalid. A forecast uses average consumption so far and requires at least 10% of both time and quota gone with consumption at least ten percentage points ahead of the clock.
- One card represents one subscription per provider. Leave the monitor off when machines use different accounts.

## Done when

1. `herdr-app check` on the installed mod exits successfully. A fresh installation shows the setup hint and no invented figures.
2. With no Claude helper file the sample produces four Demo cards. Claude shows 84% and prompts a warning. Resize across 560 px to check both layouts.
3. Replace a reading with 100% and refresh. Its active account-wide limit leads the summary. Once it resets, the row shows a dash.
4. Run `bun test` from the exported Usage folder to exercise the collector and quota calculations on synthetic data.

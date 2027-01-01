# Crewdesk · Session recovery

Save a list of agent terminals before a restart. See which agents came back, jump to live terminals and find the ones that need a manual check.

![Session recovery](preview.png)

## What you see

- A 32 px header shows **Session recovery** in 12.5 px medium type, the number of live
  agents on ready machines and a pop-out or close button.
- Below it, the date and time of the last snapshot in UTC and its agent count sit above
  **Replace snapshot…** and **Clear…**. Before the first save you see **Save snapshot…**.
  The controls wrap on narrow panels.
- A scrolling list starts with **Check manually**, then **Unconfirmed**, **Same terminal**
  and **New since snapshot**. Empty groups disappear. Without a saved list you see **Live
  agents**. Each group has a count.
- Rows are at least 44 px high. They show a status mark, the agent type in 12 px text,
  the terminal address in 11 px muted text and a badge. A remote address includes its
  machine name. The right edge holds **Show** or **Copy command** where available.

## How it behaves

- **Save snapshot…**, **Replace snapshot…** and **Clear…** ask for confirmation. Cancelling
  keeps the previous list. Saving replaces the whole list, including any entries on machines
  that are now offline. Clearing leaves running terminals alone.
- The list updates as Herdr reports changes. A working agent has a spinning ring, a blocked
  agent a filled dot in the theme's blocked colour, a done agent a filled dot in the done
  colour and an idle agent a hollow ring. Unknown status leaves a blank space.
- **Kept** means the core keeps that terminal. **Keep off** warns that it does not.
  **Keep unknown** means the terminal did not report this flag. A kept terminal may return
  as a shell, so check the conversation before continuing.
- **Show** focuses the terminal's pane or shows a temporary peek if it has no pane.
  **Copy command** copies a fixed session picker or list command for a missing agent.
  Hover to read it first. Run it yourself on the original machine, in the original project,
  and check that the conversation is not already open elsewhere. The panel never runs it.
- An address that now holds a different agent or a newer terminal appears under **Check
  manually**. The replacement gets its own live row. A missing start time or unrecognised
  agent type leaves the match unconfirmed. The panel makes no claim about an unavailable
  machine.

## Built from

Copy `mods/session-recovery` into your Herdr home's `mods` folder, leaving the recipe,
screenshot and tests out. The mod starts undocked. Choose **Session recovery** in the
command palette or run `herdr-app do mod.open --name session-recovery`. The window opens
at 620 × 660 px. A layout can also use a block with `"content": {"mod": "session-recovery"}`.

The view uses `gpui-kit` and `gpui-base` with the bundled `kit.js` for the header, buttons,
badges and status marks. The header uses the bundled pop-out icon and Herdr's
`workspace-chrome` close icon. The working ring is Herdr's `workspace-chrome` spinner.
The `overlay` prop switches the header between open and close actions. The panel uses
`theme`, `props`, `openOverlay`, `closeOverlay`, `machines`, `terminals`, `panes` and
`run` with `pane.focus` or `terminal.peek`. It writes a command to the clipboard only
when you ask.

The panel uses `shared` and `setShared` for `session-recovery.snapshot`. Other mods in the
same Herdr home can read this list. It stores a format version, the save time, terminal
addresses including machine names, recognised agent types and terminal creation times
when known. It saves no titles, working folders, prompts, transcript text, command lines or
conversation identifiers. It launches no helper, opens no external files and makes no
network requests. Herdr supplies the current terminal metadata for connected machines.

## Watch out

A match compares the terminal address, creation time and agent type. Even with all three
unchanged, somebody may have started another conversation in the same terminal. A missing
terminal may have been closed deliberately. The snapshot does not back up conversations,
change keep settings, resume work or answer prompts.

The panel recognises Claude Code, Codex, Pi, OMP, Gemini, Grok and Antigravity. Other
agents appear as **Agent**. Agy appears as **Agy (Antigravity)** even when launched
inside PowerShell. When a saved Agy terminal is missing, **Copy command** gives you
`agy conversations list` to find the conversation yourself. It never resumes a
conversation automatically. Unrecognised agents have no copy action.
A shell or other ordinary program is excluded from the saved list. Each group displays up
to 400 entries. Saving is unavailable while there are no live agents or more than 400.

## Done when

1. Run `herdr-app check` on the installed mod folder and `bun test` in the folder containing
   this recipe. The tests use synthetic terminals and never need a running conversation.
2. Save a list in a window with agents, close the panel and reopen it. The saved time and
   agent count should remain. **Show** should take you to the intended terminal.
3. Check that an unavailable machine gives **Unconfirmed**, a reused address never counts
   as a match and **Copy command** only changes the clipboard.
4. Cancel **Clear…** and check that the list remains. Confirm it and check that the panel
   returns to **Live agents** without closing anything.

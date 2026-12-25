# Crewdesk · Agent tree & map

Track a crew across terminals and machines. See who is working for whom, jump to a blocked agent and copy a Mermaid diagram. Open **Agent map** from the palette or dock **Agent tree** beside your terminals.

![Agent tree](preview.png)

## What you see

The tree has a 32 px header, a count and **Open map**. Up to five agents needing input appear above search. The filters are **All**, **Active** and **Crews**, with a machine selector when relevant. Each generation adds 16 px of indentation. Rows are 28 px high or 40 px with a second line for context. A solid guide is a recorded parent. A dotted one is inferred from crew labels.

![Agent map](map.png)

The map groups cards by machine and crew. A card shows a name, status, time and the work in progress. An outline and a **Needs you** label mark a blocked agent. The top bar holds search, zoom, fit, direction, copy and pin controls. The status counts double as filters. Selecting a card brings up its details, parent, children and labels.

## How it behaves

- A spinner means working, a red badge means blocked, a filled dot means done and a ring means idle. Folded branches show the most urgent status in the branch. An unreachable machine is marked separately.
- In the tree click a row to go to its terminal, or use the lead button to go up the tree. A chevron folds the branch. Search expands matching paths without changing the saved folds.
- With the tree focused use **↑/↓** or **k/j** to select, **←/→** to fold or expand, **Enter** to go, **l** to visit the lead, **/** to search and **m** to open the map.
- In the map drag or scroll to pan. Ctrl+scroll zooms. **f** fits, **t** changes direction, **n** selects the next blocked agent, the arrows move between cards and **Enter** goes to the selected terminal. **c** copies the diagram as Mermaid. Escape clears the selection or filter before closing. The pin keeps the map open after a jump.
- If a terminal has a pane, the jump focuses it. Otherwise Herdr opens a peek. The panel never starts an agent.

## Follow a crew

[The optional crew launcher](../crewdesk/README.md) starts terminals with an explicit parent and the labels `crew.run`, `crew.role` and `crew.lead`. Other launchers can use the same convention. Pick **Crews** to narrow the tree. A recorded parent wins over an inferred link. A review running entirely inside one process has no separate terminal to display.

## Built from

Copy `mods/agent-tree/` into your Herdr home. Run `herdr-app do mod.open --name agent-tree` for the map. To put the tree in a layout, use a block with `"content": {"mod":"agent-tree"}`. The [sheet tabs layout](../sheet-tabs-resources/RECIPE.md) includes this block. Use `"props":{"view":"map"}` in the content for a docked map.

`main.js` draws the tree and selects the view. `data.js` reads Herdr’s terminals, agents, machines and spaces. `tree.js` builds the forest. `map.js` lays it out and prepares the Mermaid text. `mapview.js` draws the cards and curves. `kit.js` supplies controls. The art combines bundled SVGs, Herdr’s program icons and shipped workspace controls. See [credits](../THIRD_PARTY.md).

Herdr supplies the focus, theme, layout and window state. The mod runs `pane.focus` and `terminal.peek` and uses Herdr overlays. No external programs, network requests or personal files are needed. It remembers folds, filters and machine choice in local storage and map position, orientation, zoom and pin preferences in `agentTree.map` in shared state. Copy commands write to the clipboard only on request.

## Watch out

The first available relationship wins. A recorded parent comes first, then a `crew.lead` target, then a lead with the same `crew.run` on the same machine. A crew with a missing lead can have a placeholder. Loops are broken. A common tab or space alone does not make a parent. A plain terminal can appear as a parent. Watchers are omitted.

Tree output is capped at 500 rows. Use a filter when the list is longer. Terminal names, labels, titles and folder names may be personal. Check the copied diagram before sharing it.

## Done when

A live child appears under its recorded parent, a labelled child has a dotted link and unrelated agents stay separate. Filtering and clearing restores the same folds. The selected row and the keyboard target agree. Map fit, turn and navigation work with both a crew and a single agent. Run `bun test` in this folder for the tree, layout, Mermaid and packaging checks.

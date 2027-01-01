# Crewdesk · Sheet tabs & side panel

Keep Files, Changes, Resources, Preview and the agent tools one click away. This tab bar brings the five Crewdesk panels into a single sidebar with an example layout.

![Sheet tabs and side panel](preview.png)

## What you see

A strip across the top contains the active space’s tabs, a new-tab button and a group of panel buttons on the right. The tabs are 35 px high. The active tab joins the sheet. A 14 px icon and a label identify each view when space permits. **Tools** holds Agent tree, Usage and Session recovery. The current view has the selection fill. A coloured dot signals attention even while another view is open.

**Settings → Look → Compact header** reduces the top inset from 11 to 3 px without shrinking the tabs, search field or window buttons. Switch it off for the original spacing. Drag an empty part of the row to move the window.

The Spaces list groups linked computers under tinted headings with larger names. A stronger border identifies the active computer. Click a heading to fold it or **+** to create a space on that machine. The connection dot remains separate from the colour of the heading.

## How it behaves

Click to switch tabs, double-click to rename, drag to reorder and right-click for the tab menu. Working agents spin, blocked and done tabs have status marks and idle tabs have no alert. The buttons become icons, then a single menu, as the window narrows. In the menu use the arrow keys and Enter, or click the small arrow to pop a custom panel out. A blocked alert takes precedence over a working alert.

Select a view to show it. Select it again to hide it. **Side panel** commands in the palette open views or move to the next or previous view. One panel follows the window by default. Choose **Per space** in the layout’s settings to remember a different view in each space.

## Built from

1. Copy `mods/sheet-tabs-resources/` into the app’s mods directory. The tab bar itself runs no external programs, reads no personal files and makes no network calls. The panels it opens have their own permissions. Read [the access table](../README.md#what-the-mods-can-access) first.
2. For the supplied layout also install `resource-tree`, `artifact-preview`, `agent-tree`, `usage-view` and `session-recovery` from their separate folders. To use fewer, leave their blocks out of the layout’s `panel-body` stack. Remove the zero-width `usage-timer` block as well if leaving out Usage. Remove the link handler too if leaving out Preview.
3. Copy `examples/panels.json` into your layouts folder under a free name. Choose it with `herdr-app do layout.switch --name panels`. Your existing layout is still available.

The example adapts Herdr’s main layout, keeping the shipped agent list, sidebar menus, pane frames, Files and Changes. `main.js` and `sidebar.js` use Herdr’s sheet tabs, tab and pane lists, theme, layout settings, window controls and menu overlays. The SVG feet and layout preview come from the shipped sheet tabs. `side.js` handles the panel, its pop-up and the optional strip. `panel.js` and `estate.js` decide which views fit. The strip uses `{"part":"strip"}` in a separate block when a layout already supplies a tab bar.

For an existing Sheet layout, copy the `compact_header` option from the example and change the mod in `sidebar-top` and `spaces` to `sheet-tabs-resources`. Keep their respective `top` and `spaces` props. The first time, machine groups start expanded. `spaces.js` reads linked computer status, watches local repository folders and asks Git for branch and worktree details on the relevant machine. Choosing **Connect** for a rebuilt machine removes and re-adds that pairing. The mod remembers folds and interrupted reconnects locally.

The example's zero-width `usage-timer` block starts Usage when the layout opens. Give it the same content and props as the Usage panel so they share the setting. Background checks require **Auto · 5 min** in Usage.

The mod selects a child of `panel-body` and shows or hides `panel`. It keeps per-space choices in local storage, shares sidebar width through Herdr and reads `panel.attention.<id>` marks. Files and Changes also respect the app’s own panel choices.

## Watch out

The tab bar belongs in a layout, so it has no standalone pop-out. Keep both stack IDs and use one copy to control the panel. A copied tab bar needs a compatibility check after app upgrades. The screenshot shows the controls with Resources open, cropped to the top of a test window.

## Done when

The panel starts hidden. Resources opens, Preview takes its place, and clicking Preview again closes it. With limited width the same views remain reachable from the menu. Run `bun test` here to verify the layout, menu commands, attention marks and per-space behaviour.

# Crewdesk · Compact tabs & Resources

Add a compact tab bar with Files, Changes and Resources. The example layout keeps process monitoring beside your terminals and needs only the Resources panel.

![Compact tabs and Resources](preview.png)

## What you see

Tabs occupy a scrolling row on the left. The active tab has a raised fill and a close button. The right side has **+**, then Files, Changes and Resources. The panel below opens beside the active terminal. The screenshot shows the top of a sample window.

## How it behaves

Click a tab to select it, double-click to rename, drag to reorder and right-click for the tab menu. Scroll to move between tabs. Working tabs show a spinner, blocked or done tabs show a dot in the corresponding theme colour and idle tabs show no mark. Hover highlights the target.

Click Resources to open the tree and again to hide it. In the layout settings, choose **Per space** to keep each space’s panel choice. Otherwise the same panel follows the window.

## Built from

Install `mods/tabs-resources/` and the separate [Resources](../resource-tree/RECIPE.md) mod. Copy `examples/compact-resources.json` to a free name in your layouts folder, then use `herdr-app do layout.switch --name compact-resources`. The two tab bars are alternatives.

The example is a column with a 36 px top block and a row below. The row holds the active tab and a hidden `panel` containing the `panel-body` stack. The bar is an adaptation of Herdr’s shipped tabs. It reads the active space, panes, layout and enabled stock panels, opens the app’s new-tab and context menus and uses tab and layout commands. No props are required. The bar uses the shipped spinner, Files, Changes and close icons. Per-space choices live in local storage under `panels`.

The bar runs no external programs, reads no personal files and makes no network calls. Opening Resources starts its process sampler on connected machines.

## Watch out

This is a layout component. Opening it as a separate panel will not replace your tab bar. Files and Changes depend on Herdr’s own panel settings. Keep the block IDs from the example. Copied tab bars do not receive upstream edits.

## Done when

The supplied layout loads with the panel closed. Clicking Resources opens the tree. Switching between two spaces restores their separate choices when that option is enabled. Run `bun test` here to check the wiring.

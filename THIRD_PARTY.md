# Third-party code and artwork

## Herdr

[Herdr desktop app](https://github.com/herdrdev/herdr-app) by the Herdr authors, under the [Apache License 2.0](LICENSES/Apache-2.0.txt). The following files use or adapt shipped code.

- **Agent tree** follows the shipped agents list in `mods/sheet-side/agents.js`. In `tree.js`, `CLEAN_TITLE_RE` extracts the expression from `clean` and `fmtAge` adapts `age` to take two times. In `main.js`, `mark` adapts the status indicator. The source marks these portions.
- **Sheet tabs and side panel** adapts `mods/sheet-tabs/main.js` from Herdr 0.1.21. It uses the local panel controller, adds the selector and strip, and points its asset references to this mod. The shipped `sidebar.js`, `foot-left.svg`, `foot-right.svg` and `preview.svg` accompany it. `spaces.js` adapts the Spaces list, keyboard shortcut labels and view from `mods/sheet-side/spaces.js`, `menus.js` and `main.js` in Herdr 0.1.21. It adds tinted machine headings, a stronger active border and a search row that follows the compact header setting. The example layout adapts the shipped main layout with a new tab bar, panel stack, link handler and panel settings.
- **Compact tabs** adapts the shipped `mods/tabs/main.js` from Herdr 0.1.10. It adds a Resources button and per-space panel selection.

Herdr draws its own program icons and shipped controls from the installed application at runtime. Those runtime assets stay with the app. Screenshots show Herdr with example data.

## Icons

The bundled line icons include designs based on [Lucide and Feather](https://lucide.dev/license). See [the ISC and MIT notices](LICENSES/Lucide.txt). Copies of the notices accompany each installable folder.

The toolbar symbols in `artifact-preview/mods/artifact-preview/annotation.html` come from the Lucide 1.88.0 icon data. The native toolbar uses the same geometry in the separate `an-*.svg` icons. The line geometry is unchanged.

# Herdr mods

Mods for the [Herdr](https://herdr.dev) desktop app. Each folder is one mod: its files under
`mods/<name>/`, a `RECIPE.md` that says what it shows and how it is built, and the tests of its
logic.

| Mod | What it shows |
| --- | --- |
| [Agent tree](agent-tree/RECIPE.md) | Every live agent on every connected machine as a tree of who started whom, with one click to an agent or its lead |

## Adding one

Ask your agent in Herdr to add the mod's folder, for example
`https://github.com/AnnasCookies/herdr-mods/tree/main/agent-tree`. It reads the recipe and the
files first and tells you what the mod runs.

By hand: copy `agent-tree/mods/agent-tree/` into the `mods/` folder of your Herdr home, which is
`~/.config/herdr-app` unless `HERDR_APP_HOME` names another, then check the folder you copied:

```sh
herdr-app check ~/.config/herdr-app/mods/agent-tree
```

With `HERDR_APP_HOME` set, check `"$HERDR_APP_HOME/mods/agent-tree"` instead.

To remove a mod, delete its folder.

The mods here add themselves with `"place": "none"`, so nothing appears until you open one.
Open the command palette and choose the mod by its name, or run `herdr-app do mod.open --name agent-tree`.

## What each one touches

A Herdr mod is trusted JavaScript with command and network access, so read the files before
you add one, and do not rely on a summary. Each recipe says under "Built from" what its mod
runs, reads and writes.

| Mod | Runs programs | Network | Files | Keeps |
| --- | --- | --- | --- | --- |
| Agent tree | No | No | None of yours; the app draws its icons | Folded rows (by terminal address, or by machine and run name for a group row), the mode and the machine filter, in the mod's local storage |

## Tests

The logic of each mod is kept apart from its view and tested with [Bun](https://bun.sh):

```sh
cd agent-tree && bun test
```

## Versions

Checked on Herdr app 0.1.21 with herdr-core 0.1.23 on Linux: each mod loads under
`herdr-app check`, its logic passes its tests, and its recipe says what was tried in a running
window. Not checked on macOS or Windows.

## Licence

MIT, see [LICENSE](LICENSE). Three short pieces are taken or adapted from Herdr's own mods,
which are under the Apache License 2.0. They are marked where they stand and listed in
[THIRD_PARTY.md](THIRD_PARTY.md). Each mod's own folder carries both licence texts, and its two
source files name both licences at the top, so a copy of the folder alone is complete.

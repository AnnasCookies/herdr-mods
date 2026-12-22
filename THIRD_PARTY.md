# Third-party code

## Herdr (`herdrdev/herdr-app`)

Licensed under the Apache License, Version 2.0. A copy is in
[LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt).

Agent tree follows Herdr's shipped agents list (`mods/sheet-side/agents.js`) so that the two
read alike. Three pieces come from that file. Each carries a comment where it stands, saying
where it is from and what was changed:

- `agent-tree/mods/agent-tree/tree.js`, `CLEAN_TITLE_RE`: the expression that strips status
  glyphs from a title, taken as it is from `clean`; it has a name here, and `cleanTitle`
  exports its use.
- `agent-tree/mods/agent-tree/tree.js`, `fmtAge`: adapted from `age`; it takes the start time and
  the clock, not a duration.
- `agent-tree/mods/agent-tree/main.js`, `mark`: the status mark, taken with its layout changed
  only.

Their copyright belongs to Herdr's authors. On 2026-12-22 the upstream file carried no
copyright line of its own and the repository had no NOTICE file, so there is none to repeat
here.

Agent tree also draws three icons that belong to Herdr's shipped `workspace-chrome` mod
(`spinner.svg`, `chevron-right.svg`, `chevron-down.svg`). They are read from the app at run
time and are not copied into this repository.

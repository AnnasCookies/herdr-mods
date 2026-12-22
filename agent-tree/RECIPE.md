# Agent tree

A panel that draws every live agent on this computer and on each connected machine as a tree of
who started whom. A solid line is a parent the core recorded; a dotted line is a link worked out
from labels, for when the parent has ended or was never recorded. Each row shows the agent's
status, how long it has been in it and where it lives, and one click goes to the agent or to its
lead.

![Agent tree](preview.png)

## What you see

Top to bottom, on the theme's `surface` colour:

1. **Header**, 34px, 1px `border` line below. A 14px tree icon in `muted`, then "Agent tree" in
   13px semibold. At the right one button, 22px high: `⤢` when the panel is docked (pops it out
   as a 460 by 680 window), `×` when it is the popped-out window.
2. **Controls**, 10px side padding, 1px `border` line below.
   - A search field, 26px high, 6px corners, `raised` fill, placeholder "Search agents, crews,
     roles, tabs…". Its border turns `accent` while it holds text, and a "Clear" button appears
     beside it.
   - Three chips, 20px high with 10px corners and 11px text: "All", "Active", "Crews". The chosen
     one has an `accent` border and `selected` fill. Right-aligned on the same line: a machine
     button ("All machines ▾"), `⊞` (expand all) and `⊟` (collapse all). The line wraps when the
     panel is narrow.
   - The machine button opens one more line of chips: "All", "This computer", then one for each
     machine Herdr lists and each machine an open space is on.
3. **Rows**, scrolling, 6px padding. Roots are grouped under 10.5px semibold `dim` headings:
   "this computer" first, then each machine by name. The headings appear once there is a
   machine other than this one. A row is 28px high. It is 38px, with a second line, when the
   panel is at least 380px wide and the agent has a place or a title that differs from its
   name. Left to right:
   - indent guides in 12px cells, then an 11px chevron on rows that have children;
   - the program's 14px icon when it has one; a group row has an icon of its own;
   - the name in 12px: the terminal's own name, and with none its program's name ("Claude
     Code"), then its role label, then its address. It is semibold on a group, on a row
     labelled `crew.role=lead`, and on an agent that has children and no lead above it;
   - small 10px badges on `raised`: the role label ("lead", "reviewer"); "lead" in `accent` on
     an agent that has children and no lead above it, unless its role label already says lead;
     "parent ended" in `dim` (see "Who sits under whom");
   - "(lead gone)" beside a group row;
   - the machine name in 10px `dim` on a remote row;
   - the place, "space/tab", in 10.5px `dim`: after the machine name on a 28px row, and on the
     second line after the title on a 38px row;
   - at the right: a "lead" button on a row that has a lead to go to (on hover, and always
     while the agent is blocked; the icon alone when the panel is narrower than 380px), the
     number of children when the row is folded, the age ("<1m", "5m", "2h", "3d") and the
     status mark. The lead button takes the age's place while it shows.
4. **Footer**, 10px `dim`, 1px `border` line above: "Enter focus · l jump to lead · ←/→ fold ·
   / search · solid = parent, dotted = crew".

A solid guide is a 1.5px line in the `input` colour. On a row it passes it has a square branch
at the row's middle and carries on below; on the last row of a run it turns a 5px rounded corner
and stops. A dotted guide is 2px dots in `dim`, 5px apart, with two more for the branch. Both
are drawn to the row's own height, so a guide runs unbroken from row to row.

With nothing to show the rows area reads "No live agents." or "Nothing matches the current
filter.". Past 500 rows it stops and reads "<n> more — narrow the filter".

## How it behaves

**Status marks.** Working: a 12px spinner in `working`, one turn every 900ms. Blocked: a pill
reading "Needs you" in `blocked` on a 15% `blocked` fill, cut to "!" when the panel is narrower
than 380px. Done: a 7px filled dot in `done`. Idle: a 7px ring in `idle` (`dim` when the theme
has no `idle`), and the name drops to `muted` unless the row is selected. An `error` status
counts as blocked. A folded row shows the most urgent status of itself and the rows beneath it,
in the order blocked, done, working, idle.

**Who appears.** Every live terminal that is an agent: Herdr lists it as one, its program is an
agent, or it reports one of the four statuses. A live plain terminal appears when it is the
recorded parent of a shown row, when a shown row's `crew.lead` label names it, or when it is
labelled `crew.role=lead` for a run that has a shown row. Terminals labelled
`crew.role=watcher` are left out.

**Who sits under whom.** The first of these that names a live, shown terminal:

1. the parent the core recorded when the terminal was started (solid);
2. the terminal named in its `crew.lead` label (dotted);
3. for a terminal with a `crew.run` label that is not itself labelled lead: the terminal on
   the same machine with the same `crew.run` and `crew.role=lead` (dotted);
4. for the same terminal when no such lead is live: a group row "crew <run>" marked "(lead
   gone)" (dotted).

An agent whose recorded parent has ended, and that has neither a live `crew.lead` target nor a
`crew.run` label, becomes a root with the "parent ended" badge. A recorded parent link that
would close a loop is dropped, and that agent carries the same badge. Nothing is inferred from
sharing a tab or a space.

**Order.** Roots: this computer, then the machines Herdr lists in its order, then any other
machine by name. Within a machine the most urgent tree comes first, then the most recent, then
by address. Children: the same without the machine.

**Clicks.** A row selects it and goes there: to its pane when it has one, to the agent
otherwise; a plain terminal is shown in a peek; a group row folds. The chevron folds and
unfolds. The "lead" button goes to the nearest row above labelled lead, else to the topmost
agent above, else to the topmost plain terminal above.

**Keys.** They work once the panel has the keyboard, which a click on a row gives it. `down`
or `j` and `up` or `k` move the selection, and start at the first row when no shown row is
selected. `enter` goes there, `l` goes to its lead, `left` folds, `right` unfolds, `/` moves to
the search field and `escape` leaves it.

**Filters.** "Active" keeps working and blocked agents with the rows above them. "Crews" keeps
trees that hold a link of either kind, a `crew.run` label or a "parent ended" badge, so an
agent with none of these drops out. The machine filter keeps one machine's rows, with the rows
above them even when those are on another machine. Search matches the name, role, run, title,
address and tab name; while it holds text every match is shown unfolded with the rows above it,
and folding is paused.

**What it remembers.** Folded rows (by terminal address or group id), the mode and the machine
filter, in the mod's local storage (`agentTree.collapsed`, `agentTree.mode`,
`agentTree.machine`). A folded row not seen for 30 days is forgotten the next time the panel
draws.

**What moves.** Herdr draws the panel again when its own lists change. Ages are drawn again
every 30 seconds, and only while the window and this panel are on screen.

## Built from

- One mod, `mods/agent-tree/`:
  - `main.js`, the view;
  - `tree.js`, the tree logic, with no `herdr` or `gpui` import so `bun test` runs it without a
    window;
  - `mod.json`: `"place": "none"`, an overlay window 460 by 680 with the key `agent-tree`, and a
    palette entry "Agent tree" that runs `mod.open {name: "agent-tree"}`;
  - art: `panel.svg`, `lead.svg` and `crew.svg`, 16 by 16 line icons drawn in `currentColor`.
- `herdr` functions: `terminals`, `agents`, `machines`, `spaces`, `panes`, `focused`, `layout`,
  `props`, `theme`, `window`, `checking`, `run`, `openOverlay`, `closeOverlay`.
- Commands it runs: `pane.focus {pane}`, `agent.focus {terminal}`, `terminal.peek {terminal}`.
- Shipped mod it uses: `workspace-chrome`, for `spinner.svg`, `chevron-right.svg` and
  `chevron-down.svg`.
- Labels it reads: `crew.run`, `crew.role`, `crew.lead`, `herdr.space`, `herdr.tab`,
  `herdr.pinned`.
- Programs it runs: none. It calls neither `exec` nor `hc` and reaches no network. It opens no
  file of yours: the app draws the mod's own three icons, the three from `workspace-chrome`
  and each program's icon. Everything else comes from Herdr's own lists.
- The status mark, the age format and the expression that strips status glyphs from a title
  are Herdr's own, from its shipped agents list (`mods/sheet-side/agents.js`, Apache License
  2.0), so the two lists read alike.

To get the dotted links from your own tooling, label what it starts. Here `t12` stands for the
lead's terminal address, which `hc ls` shows:

```sh
hc run --name lead --label crew.run=docs-pass --label crew.role=lead claude
hc run --name reviewer --label crew.run=docs-pass --label crew.role=reviewer --label crew.lead=t12 codex
```

The example needs `hc` and the two agents it names. The mod needs neither.

## Watch out

- Read labels and `parent` from `terminals()`. The `hc ls` summary does not carry labels.
- A remote address is `machine/t12`, but a recorded `parent` or a `crew.lead` label can be bare
  (`t12`). Qualify it with the child's own machine before looking it up.
- Attach every recorded parent first, then the label links, in two passes. In one pass the
  order of the list can let a label link take a child whose recorded parent comes later.
- A plain terminal that a `crew.lead` label names, or that is labelled lead of a run, stays in
  the tree even when every agent that pointed at it ended up under a recorded parent. It then
  shows as a root with nothing beneath it.
- Draw each guide to its row's height, 28 or 38px. One sized for the short row leaves gaps on
  the tall one, and the list's 1px gap between rows needs bridging too.
- Keep the pieces of a solid guide from overlapping. The theme's `input` colour can be
  translucent, and a stretch drawn twice shows as a brighter one.
- A group row needs an id of its own: `crew:<machine>/<run>`, and `crew:/<run>` on this
  computer, so two machines running the same run name stay apart.
- The tree is only as deep as the parents the core recorded and the labels you set. `hc run`
  from inside a terminal records that terminal as the parent. An agent started another way may
  have none, and then it is a root.
- A row's age counts from its last status change when Herdr gives one, and from when the
  terminal was created otherwise.
- A remembered machine filter outlives its machine. If that machine is gone the panel reads
  "Nothing matches the current filter." until "All" is chosen.
- Under `herdr-app check`, `checking()` is true: start no timer and write no local storage.
- It keeps one timer, the 30-second age tick. A hidden copy still has it, so the tick must test
  `window()?.visible` and whether this copy is shown before it redraws.
- The spinner and the chevrons belong to `workspace-chrome`. If that mod is removed they do not
  draw, though a click where the chevron was still folds.
- The blocked pill's fill is the theme's `blocked` colour with `26` appended, which is 15%
  alpha only for a six-digit hex colour.
- Removing the mod leaves its three keys in local storage.
- Limits: 500 rows; folding is kept for 30 days.
- Checked on Herdr app 0.1.21 with herdr-core 0.1.23 on Linux: it loads under `herdr-app
  check`, the tree logic passes its tests, and the picture above is that build in a running
  window, in the dark theme, showing made-up agents. Clicks and keys were not tried there. Not
  checked on macOS or Windows.

## Done when

- `herdr-app check mods/agent-tree` passes.
- `bun test` in this folder passes.
- An agent started by another with `hc run` sits under it on a solid guide, and a click on it
  focuses its pane.
- A terminal labelled only `crew.lead=t12` sits under `t12` on a dotted guide.
- With that parent ended and both carrying the same `crew.run` label, the child sits under
  "crew <run>" "(lead gone)" on a dotted guide.
- A blocked child under a folded parent puts "Needs you" on the parent's row.
- On a row with two lines, each guide joins the rows above and below it.
- Under `herdr-app check` it starts no timer and writes nothing.

# Crewdesk · Resources

Find the process using your CPU or memory, trace it back to its Herdr terminal and compare connected machines. Open **Resources** from the palette or dock it using either sample layout.

![Resources](preview.png)

## What you see

- A 32 px header and one summary per machine. Each summary shows memory, CPU, load where available and free space on the disk holding your home folder. The 5 px meters use the theme’s accent, warning and blocked colours. The tiny charts cover up to five minutes.
- **Needs attention** calls out sustained load or a leftover process. **Using most** links to the most demanding terminals. A jump shows the pane when one exists, or opens a peek.
- **All processes** groups terminals by machine, space and tab. An indented tree shows programs, process IDs, thread counts, age, memory and CPU. Services and detached processes have their own groups. Below 440 px the panel drops the memory bar. Below 340 px it also drops age and the tiny charts.

## How it behaves

Click a heading to sort, then again to reverse it. Choose a group, limit the list to 100 MB and over, expand all or search by name, PID or program. Search opens paths to matches and leaves your folds alone. Use the arrow keys to walk and fold the tree, Enter to jump and Escape to cancel a confirmation or clear search or selection. Hover for the meaning of each meter and action.

Working agents have a spinner, blocked ones need attention, done ones have a filled dot and idle ones have a ring. Agent state and a busy CPU are independent.

On Linux and macOS **End process…** asks before sending a termination signal. A process still present after the request can be force-ended with another confirmation. A force end can lose unsaved work. Leave the panel on the read-only path by using the tree and jump controls.

## Built from

Copy `mods/resource-tree/` into your Herdr home. It has no required props or other custom mods. `main.js` draws the panel with `kit.js`, its bundled SVGs, the app’s program icons and shipped workspace controls. `procs.js` takes samples and builds the tree. `health.js` handles thresholds, history, process identity and the two stop actions.

The panel uses Herdr’s machines, spaces, terminals and panes. While visible it runs a reader through Herdr’s `exec` on this computer and **each connected machine**, normally every three and ten seconds respectively. On Linux and macOS the reader uses `sh`. It uses `hc get` when a terminal PID is missing. The shell reads Linux process statistics, pressure and cgroup files or uses macOS process and memory tools. It runs `ps`, `awk`, `df` and standard system utilities. It lists local icon files. The process sampler reduces command lines on the sampled machine before returning names and counters. Script and package names can still be identifying.

On Windows the reader uses Windows PowerShell and CIM. No Unix shell, extra package or administrator access is required. It reads system counters, process and parent IDs, executable names, start times, thread counts, CPU times and working set sizes. It requests no command lines, executable paths or account names. For a new remote link the panel tries the Unix reader first and remembers when the Windows reader succeeds.

The mod uses Herdr connections and has no separate web service. Sorting, group and size filters and folded summaries are in local storage. Search text and samples stay in the view. The end action runs a fixed shell script on the selected machine to recheck the process before `kill`. It only offers eligible processes owned by the current user that originated in a Herdr terminal. It excludes system services, PID 1 and Herdr itself.

## Watch out

- One machine’s whole CPU allowance is 100%. A single core can stay saturated on an otherwise quiet machine. CPU deltas need two samples on Linux and Windows. macOS uses the system’s averaged CPU reading.
- Memory is resident size. Shared pages can appear in several rows. Linux service grouping uses systemd units. Windows provides working set sizes and groups processes under Herdr terminals. Windows monitoring is read-only. Use Task Manager for process control. The Services and Detached groups rely on Unix ownership information.
- The drawn tree stops at 2,000 rows. Narrow a large list with search. A failed machine keeps its last figures, marked old, for up to a minute.

## Done when

- A clean `herdr-app check` loads the panel without starting the sampler. Opening it shows a machine summary and a second sample fills in CPU on Linux and Windows.
- Filtering and returning to All restores the list. A terminal opens in its pane or a peek.
- `bun test` in this folder verifies CPU accounting, filtering, command reduction and rejection of changed PIDs. The signal tests use their own short-lived sleep processes.

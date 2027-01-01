// What the Resources tree shows, with no gpui-kit or herdr imports, so bun can test it directly.
// Every machine is sampled on that machine (exec with `on`), so one module serves this computer
// and any remote one: ids from that machine's labels are qualified with its name here.

/**
 * Reduces each `ps` line to what the tree needs to name a process, on the machine being sampled,
 * so a full command line never leaves it: arguments can hold tokens, passwords and private paths.
 * The first `keep` fields pass through; the command becomes the program's name and, for a shell,
 * `-c` when it runs inline code, or for an interpreter (node, bun, python…) `run`/`exec`/`x` and one
 * script or package name cut to its last path parts. Every other program is its name alone.
 * A word is taken only when it is made of path characters, and after an option only when it looks
 * like a file or a package; reading stops at inline code (-c, -e, --eval, -p, --print).
 * Plain POSIX awk in single quotes inside a template literal: no single quote, backslash or backtick.
 */
export const REDUCE_AWK = `
function base(w,   n, s) { if (substr(w, 1, 1) == "[") return w; n = split(w, s, "/"); return s[n] }
function safe(w) { return w ~ "^[A-Za-z0-9_@./+-]+$" }
function filelike(w) {
  return tolower(w) ~ "[.](js|mjs|cjs|jsx|ts|mts|cts|tsx|py|rb|pl|jar|sh)$" || index(w, "node_modules/") > 0 || substr(w, 1, 1) == "@"
}
function tail(w,   n, s, i, from, out) {
  n = split(w, s, "/"); from = 0
  for (i = 1; i <= n && !from; i++) if (s[i] == "node_modules") from = i
  for (i = 1; i <= n && !from; i++) if (substr(s[i], 1, 1) == "@") from = i
  for (i = 1; i <= n && !from; i++) if (tolower(s[i]) ~ "^mcp[-_]?server$") from = (i > 3 ? i - 3 : 1)
  if (!from) from = (n > 2 ? n - 2 : 1)
  out = s[from]
  for (i = from + 1; i <= n; i++) out = out "/" s[i]
  return out
}
function reduce(line,   n, w, i, k, exe, name, shell, out, lead) {
  n = split(line, w)
  if (n == 0) return ""
  exe = base(w[1]); out = exe
  name = tolower(exe); sub("^-", "", name)
  shell = name ~ "^(sh|bash|zsh|fish|dash|nu|pwsh|xonsh|ksh)$"
  if (!shell && name !~ "^(node|nodejs|bun|bunx|deno|npm|npx|pnpm|uv|uvx|ruby|perl|java|python[0-9.]*)$") return out
  lead = 1
  for (i = 2; i <= n && i <= 32; i++) {
    k = w[i]
    if (substr(k, 1, 1) == "-") {
      if (shell) { if (k ~ "^-[a-z]*c$") return out " -c"; continue }
      if (k == "-c" || k == "-e" || k == "-p" || k == "--eval" || k == "--print") return out
      lead = (k == "-m" || k == "-y" || k == "--yes" || k == "--")
      # An option value may look exactly like a script path. Skip it before checking filelike.
      if (!lead && !index(k, "=")) i++
      continue
    }
    if (shell || !safe(k)) return out
    if (k == "run" || k == "exec" || k == "x") { out = out " " k; lead = 1; continue }
    if (lead || filelike(k)) return out " " tail(k)
  }
  return out
}
{
  rest = $0; head = ""
  for (i = 1; i <= keep; i++) { sub("^ +", "", rest); head = head " " $i; sub("^[^ ]+", "", rest) }
  sub("^ +", "", rest)
  print head " " reduce(rest)
}
`;

/**
 * One shell script per machine, run through `exec("sh", ["-c", SAMPLE_SCRIPT], { on })`.
 * Linux reads /proc so CPU is a delta between samples (ps's %cpu is a lifetime average, which
 * never shows a burst), and gets threads, start time, owner and systemd unit too. The machine's
 * own CPU comes from /proc/stat, so work by processes that ended between samples still counts.
 * Inside a container with a CPU or memory limit (cgroup v2: the files exist at the root only
 * there), the limit is the machine. macOS falls back to ps: its %cpu is a decaying average, and
 * it has no units, so Services stays empty there.
 * Both pass ps through REDUCE_AWK. Without awk the pipe prints nothing and processes are named
 * from their short name only (Linux) or not listed (macOS): never the raw command line.
 * Everything here is a read of a file or one small program: no smaps (PSS costs about a second
 * of system time over a few hundred processes).
 */
export const SAMPLE_SCRIPT = `
if [ -r /proc/self/stat ]; then
  echo "@os linux"
  echo "@clk $(getconf CLK_TCK 2>/dev/null || echo 100)"
  echo "@page $(getconf PAGESIZE 2>/dev/null || echo 4096)"
  echo "@ncpu $(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 0)"
  echo "@uptime $(cut -d' ' -f1 /proc/uptime)"
  echo "@uid $(id -u)"
  awk '/^cpu / { print "@cpu " $0 } /^cpu[0-9]/ { n++ } END { print "@online " n+0 }' /proc/stat 2>/dev/null
  awk '/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ { print "@" $1 " " $2 }' /proc/meminfo
  echo "@load $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)"
  for r in cpu memory; do
    [ -r /proc/pressure/$r ] && awk -v r=$r '/^some / { sub("avg60=", "", $3); print "@psi_" r " " $3 }' /proc/pressure/$r 2>/dev/null
  done
  if [ -r /sys/fs/cgroup/cpu.max ]; then
    echo "@cpumax $(cat /sys/fs/cgroup/cpu.max)"
    awk '/^usage_usec / { print "@cgusage " $2 }' /sys/fs/cgroup/cpu.stat 2>/dev/null
  fi
  if [ -r /sys/fs/cgroup/memory.max ]; then
    echo "@memmax $(cat /sys/fs/cgroup/memory.max)"
    echo "@memcur $(cat /sys/fs/cgroup/memory.current)"
    awk '/^inactive_file / { print "@meminactive " $2 }' /sys/fs/cgroup/memory.stat 2>/dev/null
  fi
  df -Pk "$HOME" 2>/dev/null | awk 'NR == 2 { print "@disk " $3 " " $4 }'
  echo "@stat"
  cat /proc/[0-9]*/stat 2>/dev/null
  echo "@cg"
  grep -H '[.]service$' /proc/[0-9]*/cgroup 2>/dev/null
  echo "@args"
  ps -eo pid=,uid=,args= 2>/dev/null | awk -v keep=2 '${REDUCE_AWK}'
else
  echo "@os $(uname -s)"
  echo "@ncpu $(sysctl -n hw.ncpu 2>/dev/null || echo 0)"
  echo "@memtotal $(sysctl -n hw.memsize 2>/dev/null || echo 0)"
  echo "@uid $(id -u)"
  vm_stat 2>/dev/null | awk '/page size of/ { for (i = 1; i < NF; i++) if ($i == "of") size = $(i + 1) } /^Pages (free|inactive|speculative):/ { v = $NF; sub("[.]", "", v); n += v } END { if (size && n) print "@memavail " sprintf("%.0f", n * size) }'
  echo "@swap $(sysctl -n vm.swapusage 2>/dev/null)"
  echo "@load $(sysctl -n vm.loadavg 2>/dev/null | tr -d '{}')"
  df -Pk "$HOME" 2>/dev/null | awk 'NR == 2 { print "@disk " $3 " " $4 }'
  echo "@ps"
  ps -axo pid=,ppid=,uid=,rss=,pcpu=,etime=,args= 2>/dev/null | awk -v keep=6 '${REDUCE_AWK}'
fi
`;

// Built-in Windows PowerShell and CIM. Keep command lines, paths and account
// details on the sampled machine. CPU counters count 100 ns ticks. PID 0 is
// the machine's aggregate idle time, so short-lived work still counts.
export const WINDOWS_SAMPLE = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$os = Get-CimInstance -ClassName Win32_OperatingSystem -Property TotalVisibleMemorySize,FreePhysicalMemory,LastBootUpTime
$boot = $os.LastBootUpTime.ToUniversalTime()
$rows = Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,CreationDate,ThreadCount
$up = [Diagnostics.Stopwatch]::GetTimestamp() / [Diagnostics.Stopwatch]::Frequency
'@os windows'
'@clk 10000000'
'@ncpu ' + [Environment]::ProcessorCount
'@uptime ' + $up.ToString('R', [Globalization.CultureInfo]::InvariantCulture)
'@MemTotal: ' + $os.TotalVisibleMemorySize
'@MemAvailable: ' + $os.FreePhysicalMemory
$root = [IO.Path]::GetPathRoot($HOME)
if ($root -match '^[A-Za-z]:') {
  $drive = [IO.DriveInfo]::new($root)
  if ($drive.IsReady) {
    $free = $drive.AvailableFreeSpace
    '@disk {0} {1}' -f [long](($drive.TotalSize - $free) / 1KB), [long]($free / 1KB)
  }
}
'@win'
foreach ($row in $rows) {
  if ($row.ProcessId -eq 0) {
    if ($null -ne $row.KernelModeTime) { '@idle ' + $row.KernelModeTime }
    continue
  }
  if ($null -eq $row.CreationDate -or $null -eq $row.WorkingSetSize) { continue }
  $name = ($row.Name -replace '\.exe$', '') -replace '[^\p{L}\p{Nd}_.+ -]', '_'
  $start = ($row.CreationDate.ToUniversalTime() - $boot).Ticks
  $ticks = [long]$row.KernelModeTime + [long]$row.UserModeTime
  '{0} {1} {2} {3} {4} {5} {6}' -f $row.ProcessId, $row.ParentProcessId, $row.WorkingSetSize, $ticks, $start, $row.ThreadCount, $name
}
`;

export const powershellArgs = (script) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script];

// Herdr reports only the local platform. For a remote link try its last
// successful reader first. A Git shell on Windows can run uname but cannot
// provide native Windows PIDs, so reject that sample before trying CIM.
export async function readProcessSample(exec, machine, platform, lastOS) {
  const options = { on: machine, timeout: machine ? 15000 : 8000 };
  const windows = machine ? lastOS === "windows" : platform === "windows";
  for (const useWindows of machine ? [windows, !windows] : [windows]) {
    let result;
    try {
      result = useWindows
        ? await exec("powershell.exe", powershellArgs(WINDOWS_SAMPLE), options)
        : await exec("sh", ["-c", SAMPLE_SCRIPT], options);
    } catch {
      // A missing executable rejects the call. Only a remote platform is unknown.
      if (machine) continue;
      throw new Error(useWindows ? "Cannot start Windows PowerShell." : "Cannot start sh.");
    }
    const { code, stdout } = result;
    if (useWindows && code === 0 && /^@os windows\s/.test(stdout)) return stdout;
    if (!useWindows && /^@os (linux|Darwin)\s/.test(stdout)) return stdout;
    if (!machine) break;
  }
  throw new Error(windows ? "Cannot read Windows process counters. Check PowerShell and CIM." : "Cannot read process counters on this machine.");
}

/** ps's elapsed time, "[[dd-]hh:]mm:ss", in seconds. */
export function etimeSeconds(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return 0;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/** A process is keeping a core busy from this much of one. */
export const HOT_CORES = 0.9;
/** Once flagged, it stays so until it falls below this, so a contended core doesn't blink. */
const COOL_CORES = 0.7;
/** Two samples closer than this are too few clock ticks apart to divide, s. */
const MIN_GAP = 0.5;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** `part` of `whole` as 0 to 100, or null when either isn't known. Never divides by nothing. */
export const shareOf = (part, whole) =>
  Number.isFinite(part) && Number.isFinite(whole) && whole > 0 ? clamp((part / whole) * 100, 0, 100) : null;

/** The machine's busy share between two readings of /proc/stat's "cpu" line, or null (wrap, reboot). */
function statShare(now, before) {
  if (!now || !before || now.length < 4 || before.length < 4) return null;
  // user nice system idle iowait irq softirq steal; guest time is already inside user.
  const sum = (f) => f.slice(0, 8).reduce((a, b) => a + b, 0);
  const total = sum(now) - sum(before);
  if (!(total > 0)) return null;
  // iowait is allowed to run backwards by the kernel, so idle is held inside the total.
  const idle = clamp(now[3] + (now[4] ?? 0) - before[3] - (before[4] ?? 0), 0, total);
  return shareOf(total - idle, total);
}

/**
 * Parses the script's output into a snapshot. `prev` is the previous snapshot from the same
 * machine. Linux and Windows CPU need it. It is ignored when the machine has restarted or more than
 * `maxGap` seconds of its own uptime have passed, so a wall clock change can't skew anything
 * and CPU never averages over a hidden spell.
 *
 * CPU is kept in cores (1 = one logical CPU flat out; hyper-threads and both kinds of core on a
 * hybrid part each count as one). `ncpu` is what 100% means: the logical CPUs online, or a
 * container's quota. `cpu` is the whole machine's share of that, null until it can be measured.
 * Proc: { pid, ppid, comm, args, rss, cores, hotFor, threads, ageS, uid, unit, ticks?, start? }
 * `args` is the reduced command REDUCE_AWK printed (program, then at most a script or package), never the full line.
 */
export function parseSample(text, prev, { maxGap = Infinity } = {}) {
  const snap = {
    os: "", ncpu: null, hostCpus: null, limited: false, cpu: null, memTotal: 0, memUsed: null, swapTotal: 0, swapUsed: null,
    load: null, psiCpu: null, psiMem: null, disk: null, uid: -1, uptime: null, stat: null, usage: null,
    procs: new Map(), children: new Map(),
  };
  let clk = 100, page = 4096, memAvail = null, swapFree = null, online = 0, listed = 0, quota = null, section = "";
  let memMax = null, memCur = null, memInactive = 0;
  const args = new Map(), uids = new Map(), units = new Map();
  // An empty or odd value is "not known", never 0.
  const num = (v) => (v.trim() && Number.isFinite(Number(v.trim())) ? Number(v.trim()) : null);
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("@")) {
      const space = line.indexOf(" ");
      const tag = line.slice(1, space > 0 ? space : undefined), value = space > 0 ? line.slice(space + 1) : "";
      if (["stat", "cg", "args", "ps", "win"].includes(tag)) { section = tag; continue; }
      const words = value.trim().split(/\s+/);
      if (tag === "os") snap.os = value.trim();
      else if (tag === "clk") clk = num(value) || 100;
      else if (tag === "page") page = num(value) || 4096;
      else if (tag === "ncpu") listed = num(value) ?? 0;
      else if (tag === "online") online = num(value) ?? 0;
      else if (tag === "uptime") snap.uptime = num(value);
      else if (tag === "idle") snap.idle = num(value);
      else if (tag === "uid") snap.uid = num(value) ?? -1;
      else if (tag === "cpu") snap.stat = words.slice(1).map(Number);
      else if (tag === "MemTotal:") snap.memTotal = (num(value) ?? 0) * 1024;
      else if (tag === "MemAvailable:") memAvail = num(value) === null ? null : num(value) * 1024;
      else if (tag === "SwapTotal:") snap.swapTotal = (num(value) ?? 0) * 1024;
      else if (tag === "SwapFree:") swapFree = num(value) === null ? null : num(value) * 1024;
      else if (tag === "memtotal") snap.memTotal = num(value) ?? 0;
      else if (tag === "memavail") memAvail = num(value);
      else if (tag === "swap") {
        // macOS: "total = 2048.00M  used = 1021.25M  free = …"
        const size = (name) => { const m = new RegExp(`${name} = ([\\d.]+)([KMG])`).exec(value); return m ? Number(m[1]) * 1024 ** ("KMG".indexOf(m[2]) + 1) : null; };
        snap.swapTotal = size("total") ?? 0; snap.swapUsed = size("used");
      } else if (tag === "load") snap.load = words.length >= 3 && words.every((w) => num(w) !== null) ? words.slice(0, 3).map(Number) : null;
      else if (tag === "psi_cpu") snap.psiCpu = num(value);
      else if (tag === "psi_memory") snap.psiMem = num(value);
      else if (tag === "cpumax") { const [q, period] = words.map(Number); quota = q > 0 && period > 0 ? q / period : null; }
      else if (tag === "cgusage") snap.usage = num(value);
      else if (tag === "memmax") memMax = num(value); // "max" (no limit) reads as null
      else if (tag === "memcur") memCur = num(value);
      else if (tag === "meminactive") memInactive = num(value) ?? 0;
      else if (tag === "disk") {
        const [used, avail] = words.map(Number);
        if (used >= 0 && avail >= 0 && used + avail > 0) snap.disk = { used: used * 1024, total: (used + avail) * 1024 };
      }
      continue;
    }
    if (!line.trim()) continue;
    if (section === "stat") {
      // comm is parenthesised and may hold spaces or ")", so split on the last ") ".
      const open = line.indexOf(" ("), close = line.lastIndexOf(") ");
      if (open < 0 || close < 0) continue;
      const pid = Number(line.slice(0, open));
      const f = line.slice(close + 2).split(" ");
      if (!pid || f.length < 22) continue;
      // f[0] is field 3 (state): ppid is field 4, utime 14, stime 15, threads 20, starttime 22, rss 24.
      snap.procs.set(pid, {
        pid, ppid: Number(f[1]), comm: line.slice(open + 2, close), args: "",
        ticks: Number(f[11]) + Number(f[12]), threads: Number(f[17]), start: Number(f[19]),
        rss: Number(f[21]) * page, cores: 0, hotFor: null, ageS: 0, uid: -1, unit: "",
      });
    } else if (section === "win" && snap.os === "windows") {
      const m = /^(\d+) (\d+) (\d+) (\d+) (-?\d+) (\d+) ([\p{L}\p{N}_.+ -]{1,255})$/u.exec(line);
      if (!m) continue;
      const [pid, ppid, rss, ticks, start, threads] = m.slice(1, 7).map(Number);
      if (!pid || ![pid, ppid, rss, ticks, start, threads].every(Number.isSafeInteger)) continue;
      snap.procs.set(pid, {
        pid, ppid, rss, ticks, start, threads, comm: m[7], args: "",
        cores: 0, hotFor: null, ageS: 0, uid: -1, unit: "",
      });
    } else if (section === "cg") {
      // cgroup v2: "/proc/<pid>/cgroup:0::/user.slice/.../<unit>"; the last part names the systemd unit.
      const m = /^\/proc\/(\d+)\/cgroup:0::.*\/([^/]+)$/.exec(line);
      if (m) units.set(Number(m[1]), m[2]);
    } else if (section === "args") {
      const m = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line);
      if (m) { args.set(Number(m[1]), m[3]); uids.set(Number(m[1]), Number(m[2])); }
    } else if (section === "ps") {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(\S+)\s(.*)$/.exec(line);
      if (!m) continue;
      const a = m[7].trim();
      snap.procs.set(Number(m[1]), {
        pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), rss: Number(m[4]) * 1024,
        // ps gives a percentage of one core, with a comma in some locales.
        cores: (Number(m[5].replace(",", ".")) || 0) / 100, hotFor: null,
        ageS: etimeSeconds(m[6]), comm: a.split(" ")[0].split("/").pop(), args: a, threads: 0, unit: "",
      });
    }
  }
  snap.hostCpus = online > 0 ? online : listed > 0 ? listed : null;
  snap.limited = quota !== null && (snap.hostCpus === null || quota < snap.hostCpus);
  snap.ncpu = snap.limited ? quota : snap.hostCpus;
  if (memMax !== null && memMax > 0 && memCur !== null && (!snap.memTotal || memMax < snap.memTotal)) {
    snap.memTotal = memMax;
    snap.memUsed = clamp(memCur - memInactive, 0, memMax);
    snap.limited = true;
    // The host's swap and pressure say nothing about this limit.
    swapFree = null; snap.swapTotal = 0; snap.psiMem = null;
  } else if (memAvail !== null && snap.memTotal) snap.memUsed = clamp(snap.memTotal - memAvail, 0, snap.memTotal);
  if (snap.swapUsed === null && snap.swapTotal && swapFree !== null) snap.swapUsed = clamp(snap.swapTotal - swapFree, 0, snap.swapTotal);
  // CPU and age run on the machine's own uptime clock, so a slow round trip to a remote
  // machine doesn't stretch or shrink the interval.
  let dt = prev?.uptime != null && snap.uptime != null ? snap.uptime - prev.uptime : 0;
  if (prev?.os !== snap.os || !(dt >= MIN_GAP && dt <= maxGap)) dt = 0;
  for (const p of snap.procs.values()) {
    if (args.has(p.pid)) p.args = args.get(p.pid);
    if (uids.has(p.pid)) p.uid = uids.get(p.pid);
    if (units.has(p.pid)) p.unit = units.get(p.pid);
    if (p.start != null && snap.uptime) p.ageS = Math.max(0, snap.uptime - p.start / clk);
    if (p.ticks != null && dt) {
      const before = prev.procs.get(p.pid);
      // A reused pid is a different process (another start time): no delta against the old one.
      const same = before && before.start === p.start;
      let used = null;
      if (same) used = p.ticks - before.ticks;
      // Started since the last sample: all of its time was spent inside this interval.
      else if (p.start / clk >= prev.uptime) used = p.ticks;
      if (used > 0) p.cores = Math.min(used / clk / dt, snap.hostCpus ?? Infinity);
      const held = same && before.hotFor !== null ? before.hotFor : null;
      if (p.cores >= (held === null ? HOT_CORES : COOL_CORES)) p.hotFor = (held ?? 0) + dt;
    }
    // Windows retains the original parent PID after it exits. A newer
    // occupant of that PID is unrelated and must not inherit this subtree.
    if (snap.os === "windows" && snap.procs.get(p.ppid)?.start > p.start) p.ppid = 0;
    push(snap.children, p.ppid, p.pid);
  }
  if (snap.os === "windows") {
    if (dt && snap.ncpu === prev.ncpu && snap.ncpu > 0 && snap.idle != null && prev.idle != null && snap.idle >= prev.idle) {
      const total = dt * clk * snap.ncpu;
      snap.cpu = shareOf(total - (snap.idle - prev.idle), total);
    }
  } else if (snap.os !== "linux") {
    let sum = 0;
    for (const p of snap.procs.values()) sum += p.cores;
    snap.cpu = snap.procs.size ? shareOf(sum, snap.ncpu) : null;
  } else if (dt) {
    snap.cpu = snap.limited && quota !== null
      ? snap.usage !== null && prev.usage !== null && snap.usage >= prev.usage ? shareOf((snap.usage - prev.usage) / 1e6 / dt, quota) : null
      : statShare(snap.stat, prev.stat);
  }
  return snap;
}

/** Appends to the list at `key` (made on first use). Not a spread: copying per child is quadratic, slow in QuickJS. */
function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

const INTERPRETERS = new Set(["node", "nodejs", "bun", "bunx", "deno", "npm", "npx", "pnpm", "python", "uv", "uvx", "ruby", "perl", "java"]);
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "nu", "pwsh", "powershell", "cmd", "xonsh", "ksh"]);

/**
 * A readable name for an MCP server from its first words: a package (`chrome-devtools-mcp@1.1`,
 * `@modelcontextprotocol/server-github`), else the folder above a `mcp-server/` directory
 * (plugin caches: `.../demo-inspector/0.2.2/mcp-server/src/index.ts`).
 */
function mcpName(text) {
  const pkg = text.match(/@modelcontextprotocol\/(?:server-)?([\w.-]+)/) ?? text.match(/(?:^|[\s/])([\w.-]*mcp[\w.-]*?)(?:@[\d.]+)?(?=[\s/]|$)/i);
  if (pkg && !/^mcp[-_]?server$/i.test(pkg[1])) return pkg[1].replace(/^mcp[-_]|[-_]mcp$/i, "");
  const parts = text.split(/\s+/).find((w) => /\/mcp[-_]?server\b/i.test(w))?.split("/") ?? [];
  const at = parts.findIndex((s) => /^mcp[-_]?server$/i.test(s));
  for (let i = at - 1; i >= 0; i--) if (parts[i] && !/^v?\d+(\.\d+)*$/.test(parts[i])) return parts[i];
  return "";
}

/**
 * What a process is: `key` picks the icon and colour, `type` groups siblings, `label` is for people.
 * `args` is the reduced command from the sampled machine. Goes by the executable first.
 */
export function kindOf(comm, args = "") {
  const words = (args || comm).split(/\s+/).filter(Boolean);
  const exe = (words[0] ?? "").split("/").pop().replace(/^-/, "").toLowerCase();
  let key = comm.replace(/-MainThread$/, "").split(/[\s/:]/)[0].toLowerCase() || exe;
  if (/^python[\d.]*$/.test(key) || /^python[\d.]*$/.test(exe)) key = "python";
  if (INTERPRETERS.has(exe)) key = exe === "nodejs" ? "node" : exe;
  if (key === "claude" || exe === "claude" || /@anthropic-ai\/claude-code|claude-code\/cli/.test(args)) return { key: "claude", type: "claude", label: "Claude Code" };
  if (key === "codex" || exe === "codex") return { key: "codex", type: "codex", label: "Codex" };
  if (/tsserver|typescript-language-server|typingsInstaller/.test(args)) return { key: "tsc", type: "tsserver", label: "TypeScript server" };
  const lead = words.slice(0, 3).join(" ");
  if (/mcp|@modelcontextprotocol/i.test(lead)) return { key: "mcp", type: "mcp", label: `MCP · ${mcpName(lead) || "server"}` };
  if (SHELLS.has(exe) || SHELLS.has(key)) {
    const name = SHELLS.has(exe) ? exe : key;
    return { key: "shell", type: "shell", label: words.slice(1).some((w) => /^-[a-z]*c$/.test(w)) ? `${name} -c` : name };
  }
  let label = key;
  if (INTERPRETERS.has(key)) {
    // node .../node_modules/@scope/pkg/dist/x.js → @scope/pkg; bun run dev → dev.
    const script = words.slice(1).find((w) => !w.startsWith("-") && !/^(run|exec|x)$/.test(w)) ?? "";
    const pkg = /node_modules\/(?:\.bin\/)?((?:@[^/]+\/)?[^/]+)/.exec(script)?.[1];
    const name = pkg ?? script.split("/").filter((s) => s && !/^(\.|dist$|build$|bin$|src$|index\.m?[jt]s$|cli\.m?[jt]s$)/.test(s)).pop() ?? "";
    if (name) label = `${key} · ${name}`;
  }
  return { key, type: key, label };
}

/** A stable colour for anything without a brand colour, as Herdr gives unlisted programs one. */
export function hashColour(text) {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360, s = 0.45, l = 0.42;
  const f = (n) => {
    const k = (n + hue / 30) % 12, a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

const BRAND = {
  claude: "#d97757", codex: "#10a37f", node: "#417e38", bun: "#b8693a", deno: "#2f3a45", python: "#3776ab",
  git: "#f05032", docker: "#2496ed", postgres: "#336791", psql: "#336791", nvim: "#4f8a3a", go: "#00add8",
  npm: "#cb3837", cargo: "#a5422b", tsc: "#3178c6", tsserver: "#3178c6", vite: "#646cff", esbuild: "#b08d00",
  ssh: "#4b5563", shell: "#3f4a5a", mcp: "#6d4fd6", "herdr-core": "#0f766e", sqlite3: "#0f80cc", redis: "#d82c20",
};
export const colourOf = (kind) => BRAND[kind.type] ?? BRAND[kind.key] ?? hashColour(kind.key);

/** "11.0 GB", "231 MB". */
export function fmtMem(bytes) {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** A share of one machine: "—" while unmeasured, "<1%" rather than a zero that isn't one. */
export const fmtCpu = (pct) => (pct === null || pct === undefined ? "—" : pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct)}%`);

/** "3.2 of 16 cores", the detail behind a share. */
export function fmtCores(cores, ncpu) {
  const used = cores > 0 && cores < 0.05 ? "<0.1" : (cores || 0).toFixed(1);
  if (!ncpu) return `${used} core${used === "1.0" ? "" : "s"}`;
  return `${used} of ${Number.isInteger(ncpu) ? ncpu : ncpu.toFixed(1)} cores`;
}

/** "1 core", "3 cores": the flag for processes running flat out, however small the share. */
export const fmtHot = (cores) => { const n = Math.max(1, Math.round(cores)); return `${n} core${n === 1 ? "" : "s"}`; };

/** "3d", "5h", "12m": how long something has run. */
export const fmtAge = (s) => (s >= 86400 ? `${Math.floor(s / 86400)}d` : s >= 3600 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 60)}m`);

/** How old something is, for colour: "new" (under a day), "day" (1 to 3 days), "old" (3 days or more). */
export const ageLevel = (s) => (s >= 3 * 86400 ? "old" : s >= 86400 ? "day" : "new");

const byMem = (a, b) => b.mem - a.mem || a.label.localeCompare(b.label);
// Cores add up; shares are worked out from them afterwards (setShares), so they never pass 100.
const total = (nodes) => nodes.reduce((acc, n) => ({ mem: acc.mem + n.mem, cores: acc.cores + n.cores, hot: acc.hot + n.hot }), { mem: 0, cores: 0, hot: 0 });

/**
 * Siblings of the same type (2 or more) fold into one group node with their totals, so the tree reads
 * "MCP servers ×6" before the six servers. Everything still drills down to single processes.
 */
function groupSiblings(nodes, parentId) {
  const byType = new Map();
  for (const n of nodes) push(byType, n.type, n);
  const out = [];
  for (const [type, list] of byType) {
    if (list.length < 2) { out.push(list[0]); continue; }
    const first = list[0];
    out.push({
      id: `grp:${parentId}:${type}`, kind: "group", type, key: first.key, colour: first.colour,
      label: `${type === "mcp" ? "MCP servers" : first.label.replace(/ · .*/, "")} ×${list.length}`,
      sub: "", ...total(list), children: list.sort(byMem),
    });
  }
  return out.sort(byMem);
}

/** One process and everything under it, with subtree totals. Guards against ppid cycles. */
export function procNode(snap, pid, seen = new Set()) {
  const p = snap.procs.get(pid);
  if (!p || seen.has(pid)) return null;
  seen.add(pid);
  const kind = kindOf(p.comm, p.args);
  const children = (snap.children.get(pid) ?? []).map((c) => procNode(snap, c, seen)).filter(Boolean);
  const below = total(children);
  const hot = p.hotFor !== null || p.cores >= HOT_CORES ? p.cores : 0;
  return {
    id: `proc:${pid}`, kind: "proc", pid, type: kind.type, key: kind.key, colour: colourOf(kind), label: kind.label,
    sub: [`pid ${pid}`, p.threads > 1 ? `${p.threads} threads` : ""].filter(Boolean).join(" · "),
    args: p.args || p.comm, ageS: p.ageS ?? 0, ppid: p.ppid, start: p.start ?? null, uid: p.uid, unit: p.unit,
    own: { mem: p.rss, cores: p.cores, hotFor: p.hotFor }, mem: p.rss + below.mem, cores: p.cores + below.cores, hot: hot + below.hot,
    children: groupSiblings(children, `proc:${pid}`),
  };
}

const machineOfAddress = (a) => (a.includes("/") ? a.split("/")[0] : null);

/**
 * terminals() entries that run on one machine, shaped for buildTree. Remote addresses carry a
 * `machine/` prefix and so do spaces()' ids, but labels and `parent` set on that machine don't,
 * so they are qualified here: after this, every id compares directly with Herdr's.
 * @param list    terminals() output
 * @param machine null for this computer, else its name
 * @param pids    address → pid learnt from `hc get`, for entries without one
 */
export function termsOn(list, machine, pids = new Map()) {
  const q = (a) => (a && machine && !a.includes("/") ? `${machine}/${a}` : a ?? null);
  return list
    .filter((t) => !["finished", "exited", "dead"].includes(t.state) && machineOfAddress(t.address) === machine)
    .map((t) => {
      const labels = t.labels ?? {};
      return {
        address: t.address, name: t.name ?? null, program: t.program ?? null, status: t.status ?? null,
        pid: t.pid ?? pids.get(t.address) ?? null,
        // `hc-pane run` panes (dev servers a worker opened) carry no hc parent, only this label.
        parent: q(t.parent ?? labels["hc-pane.owner"] ?? null),
        space: q(labels["herdr.space"] ?? null), tab: q(labels["herdr.tab"] ?? null),
        where: labels.where ?? t.where ?? t.cwd ?? null, branch: labels["wtree.branch"] ?? null,
        turn: t.turn ?? null, created: t.created_ms ?? null,
      };
    });
}

/**
 * The sessions: space › tab › terminal › its processes, every level carrying the totals of what's
 * under it. A terminal another started (hc `parent`, or `hc-pane.owner`) nests under it however
 * deep; one whose parent has gone stays a root. Terminals no space shows go under "Not shown".
 * @param snap   parseSample() result for this machine
 * @param terms  termsOn() output for this machine
 * @param spaces SpaceInfo[] on this machine (ids already machine-qualified by Herdr)
 */
export function sessionTree(snap, terms, spaces, now = Date.now()) {
  const spaceById = new Map(spaces.map((s) => [s.id, s]));
  const tabName = new Map(spaces.flatMap((s) => (s.tabs ?? []).map((t) => [t.id, t.name])));
  const byAddr = new Map(terms.map((t) => [t.address, t]));
  const under = (a, p) => { for (let x = p, n = 0; x && n < 64; x = byAddr.get(x)?.parent, n++) if (x === a) return true; return false; };
  const parentOf = (t) => (t.parent && byAddr.has(t.parent) && !under(t.address, t.parent) ? t.parent : null);
  const workers = new Map();
  for (const t of terms) { const p = parentOf(t); if (p) push(workers, p, t); }
  const node = (t) => {
    const proc = t.pid ? procNode(snap, Number(t.pid)) : null;
    if (proc) { owned(proc, t.address); proc.root = true; }
    const subs = (workers.get(t.address) ?? []).map(node).sort(byMem);
    const children = [...(proc ? [proc] : []), ...subs];
    return {
      id: `term:${t.address}`, kind: "term", address: t.address, program: t.program, status: t.status,
      label: t.name || t.program?.name || t.address, args: t.where ?? "",
      ageS: t.created ? Math.max(0, (now - t.created) / 1000) : proc?.ageS ?? 0,
      sub: [t.address, t.turn ? `${t.turn} turns` : "", proc ? t.branch ?? t.where : "pid unknown"].filter(Boolean).join(" · "),
      ...total(children), children,
    };
  };
  const bySpace = new Map();
  for (const t of terms) {
    if (parentOf(t)) continue;
    const spaceId = t.space && spaceById.has(t.space) ? t.space : "hidden";
    const tabId = spaceId !== "hidden" && t.tab && tabName.has(t.tab) ? t.tab : "loose";
    const tabs = bySpace.get(spaceId) ?? new Map();
    push(tabs, tabId, node(t));
    bySpace.set(spaceId, tabs);
  }
  return [...bySpace].map(([spaceId, tabs]) => {
    const s = spaceById.get(spaceId);
    const tabNodes = [...tabs].map(([tabId, list]) => ({
      id: `tab:${spaceId}:${tabId}`, kind: "tab", spaceId: s ? spaceId : null, tabId: tabId === "loose" ? null : tabId,
      label: tabId === "loose" ? (s ? "No tab" : "Not shown") : tabName.get(tabId),
      sub: `${list.length} terminal${list.length === 1 ? "" : "s"}`, ...total(list), children: list.sort(byMem),
    })).sort(byMem);
    return {
      id: `space:${spaceId}`, kind: "space", spaceId: s ? spaceId : null, label: s?.name ?? "Not shown",
      sub: s ? "" : "terminals no space shows", status: s?.status ?? null,
      // One tab is just noise between the space and its terminals.
      ...total(tabNodes), children: tabNodes.length === 1 ? tabNodes[0].children : tabNodes,
    };
  }).sort(byMem);
}

/** Marks a terminal's own processes (not its workers, built separately) with the terminal they belong to, for jumping. */
function owned(n, address) {
  n.owner = address;
  for (const c of n.children ?? []) owned(c, address);
}

// Dev tooling worth flagging when it runs with no terminal; desktop apps also hang off systemd, so they're left out.
const DEV = new Set(["node", "bun", "bunx", "deno", "npm", "npx", "pnpm", "python", "uv", "uvx", "claude", "codex", "tsc", "go", "cargo", "java"]);

/** A systemd service of its own, as opposed to herdr-core's hold units (hc-hold-*), where escaped terminal processes land. */
const isService = (unit) => unit.endsWith(".service") && !unit.startsWith("hc-hold-") && !/^user@\d+\.service$/.test(unit);

/**
 * Processes of yours whose parent has gone (adopted by pid 1 or a systemd manager) and that are dev
 * tooling. Two groups: Services (each runs as its own systemd unit, so it's meant to) and Detached
 * (escaped a terminal: dev servers, MCPs, daemons and stopped workers nobody ended). Shown with their
 * age, never killed. `unknown`: live terminals whose pid isn't known yet, whose processes could be
 * counted here by mistake, so the Detached line says so.
 */
export function detached(snap, inTerminals, unknown = 0) {
  if (snap.os === "windows") return []; // No Unix ownership or reparenting semantics.
  const reapers = new Set([1, ...[...snap.procs.values()].filter((p) => p.comm === "systemd" || p.comm === "launchd").map((p) => p.pid)]);
  const roots = [...snap.procs.values()].filter((p) => {
    if (p.uid !== snap.uid || !reapers.has(p.ppid) || inTerminals.has(p.pid)) return false;
    const k = kindOf(p.comm, p.args);
    return k.type === "mcp" || DEV.has(k.key);
  });
  const group = (id, label, sub, list) => {
    const nodes = list.map((p) => {
      const n = procNode(snap, p.pid);
      return n && { ...n, sub: [n.sub, isService(p.unit) ? p.unit : ""].filter(Boolean).join(" · ") };
    }).filter(Boolean);
    return nodes.length ? { id, kind: "space", spaceId: null, label, sub, status: null, ...total(nodes), children: nodes.sort(byMem) } : null;
  };
  const note = unknown ? ` · ${unknown} terminal${unknown === 1 ? "" : "s"} still unread, may show here` : "";
  return [
    group("space:services", "Services", "systemd user services", roots.filter((p) => isService(p.unit))),
    group("space:detached", "Detached", `parent gone · not in any terminal${note}`, roots.filter((p) => !isService(p.unit))),
  ].filter(Boolean);
}

/** The whole tree for one machine: its sessions, then Services and Detached. */
export function buildTree(snap, terms, spaces, now = Date.now()) {
  const inTerminals = new Set(terms.map((t) => Number(t.pid)).filter(Boolean));
  const unknown = terms.filter((t) => !t.pid || !snap.procs.has(Number(t.pid))).length;
  return setShares(withAges([...sessionTree(snap, terms, spaces, now), ...detached(snap, inTerminals, unknown)]), snap.ncpu);
}

/** Gives every row `cpu`, its share of this machine (null while the CPU count is unknown). */
function setShares(tree, ncpu) {
  for (const n of tree) {
    n.cpu = shareOf(n.cores, ncpu);
    n.ncpu = ncpu;
    if (n.children?.length) setShares(n.children, ncpu);
  }
  return tree;
}

/** Fills `ageS` on groups, tabs and spaces from their oldest child, so every level can sort by age. */
export function withAges(tree) {
  for (const n of tree) {
    if (n.children?.length) withAges(n.children);
    if (!n.ageS) n.ageS = Math.max(0, ...(n.children ?? []).map((c) => c.ageS ?? 0));
  }
  return tree;
}

/** Which Show chip a top-level row answers to: "services", "detached" or "sessions". */
export const groupOf = (n) => n.group ?? (n.id === "space:services" ? "services" : n.id === "space:detached" ? "detached" : "sessions");

/**
 * Makes one machine's tree safe to show beside others: pids, "Not shown" and the Services and
 * Detached groups repeat across machines, so every id gets the machine's key in front. Top-level
 * rows keep their Show group in `group`, since their ids no longer say it. Mutates and returns the tree.
 */
export function tagMachine(tree, key) {
  const walk = (n) => { n.id = `${key}|${n.id}`; for (const c of n.children ?? []) walk(c); };
  for (const n of tree) { n.group = groupOf(n); walk(n); }
  return tree;
}

/**
 * One heading row per machine over its tagged tree, in the order given (this computer first).
 * `parts`: [{ key, label, sub, cpu, ncpu, mem, tree }]. `cpu` and `mem` are that machine's own
 * figures (null when unread), not a sum of the rows: machines are never added together. A machine that can't be read keeps its row, with the reason as
 * `sub` and nothing under it.
 */
export const byMachine = (parts) => parts.map(({ key, label, sub = "", cpu = null, ncpu = null, mem, tree }) => ({
  id: `machine:${key}`, kind: "machine", spaceId: null, label, sub, status: null, ...total(tree), ...(mem === undefined ? {} : { mem }), cpu, ncpu,
  ageS: Math.max(0, ...tree.map((n) => n.ageS ?? 0)), children: tree,
}));

/** The rows to draw: depth-first, only under expanded nodes. */
export function visibleRows(tree, expanded, depth = 0, out = []) {
  for (const n of tree) {
    out.push({ node: n, depth, open: expanded.has(n.id), leaf: !n.children?.length });
    if (n.children?.length && expanded.has(n.id)) visibleRows(n.children, expanded, depth + 1, out);
  }
  return out;
}

/** Every id with children, for Expand all. */
export function allIds(tree, out = new Set()) {
  for (const n of tree) if (n.children?.length) { out.add(n.id); allIds(n.children, out); }
  return out;
}

/**
 * Where a row can jump to, given the terminals that have a pane: a space, a tab, a terminal's pane
 * ("go"), a terminal with no pane ("peek"), or a process's own terminal. Null when there's nowhere.
 * Ids are Herdr's own (machine-qualified), so a remote row jumps to the remote terminal.
 */
export function jumpOf(n, paneTerms) {
  if (n.kind === "space" && n.spaceId) return { kind: "go", run: [["space.select", { id: n.spaceId }]] };
  if (n.kind === "tab" && n.tabId) return { kind: "go", run: [["space.select", { id: n.spaceId }], ["tab.select", { id: n.tabId }]] };
  const address = n.kind === "term" ? n.address : n.owner;
  if (!address) return null;
  return paneTerms.has(address)
    ? { kind: "go", run: [["pane.focus", { terminal: address }]] }
    : { kind: "peek", run: [["terminal.peek", { terminal: address }]] };
}

const SORTS = {
  mem: (a, b) => b.mem - a.mem,
  cpu: (a, b) => b.cores - a.cores || b.mem - a.mem,
  age: (a, b) => (b.ageS ?? 0) - (a.ageS ?? 0),
  name: (a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }),
};
export const SORT_KEYS = Object.keys(SORTS);

/**
 * A copy of the tree with every level sorted: "mem", "cpu", "age" (oldest first) or "name" (A to Z).
 * `reverse` flips it. Services and Detached stay last either way.
 */
export function sortTree(tree, key, reverse = false, top = true) {
  const base = SORTS[key] ?? SORTS.mem;
  const cmp = reverse ? (a, b) => base(b, a) : base;
  // Fixed order at the bottom: Services, then Detached.
  const last = (n) => (!top ? 0 : groupOf(n) === "services" ? 1 : groupOf(n) === "detached" ? 2 : 0);
  // A machine row is a heading: what is under it sorts as a top level does, and the machines
  // themselves keep their order (this computer first), so the panel doesn't reshuffle every sample.
  const sorted = tree.map((n) => (n.children?.length ? { ...n, children: sortTree(n.children, key, reverse, n.kind === "machine") } : n));
  return tree[0]?.kind === "machine" ? sorted : sorted.sort((a, b) => last(a) - last(b) || cmp(a, b));
}

const hay = (n) => [n.label, n.sub, n.args, n.address, n.pid].filter((x) => x !== undefined && x !== null).join(" ").toLowerCase();

/**
 * Narrows the tree. `groups`: which top-level groups to keep ("sessions", "services", "detached");
 * `minMem`: drop smaller terminals, processes and groups; `query`: words that must all appear in a row
 * (name, pid, address, reduced command). A matching row keeps its subtree; its ancestors stay so the
 * path shows. Totals are left as they were. Returns { tree, open }: `open` holds the ancestors of
 * matches, to expand while searching.
 */
export function filterTree(tree, { groups, minMem = 0, query = "" } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tree[0]?.kind === "machine") {
    // Filter inside each machine. A search for a machine's name keeps all of it (its rows don't
    // repeat the name). A machine left empty by a filter goes; with no filter at all it stays,
    // so an unreadable machine still shows its reason.
    const open = new Set();
    const asked = words.length > 0 || minMem > 0 || Boolean(groups && groups.size < 3);
    const kept = tree.flatMap((m) => {
      if (words.length && words.every((w) => m.label.toLowerCase().includes(w))) { open.add(m.id); return [m]; }
      const r = filterTree(m.children, { groups, minMem, query });
      if (!r.tree.length && asked) return [];
      for (const id of r.open) open.add(id);
      if (words.length) open.add(m.id);
      return [{ ...m, children: r.tree }];
    });
    return { tree: kept, open };
  }
  const open = new Set();
  const small = (n) => (n.kind === "proc" || n.kind === "term" || n.kind === "group") && n.mem < minMem;
  // Keep a matched row's subtree, but still apply the size filter inside it.
  const prune = (n) => (n.children?.length ? { ...n, children: n.children.filter((c) => !small(c)).map(prune) } : n);
  const walk = (nodes) => nodes.flatMap((n) => {
    if (small(n)) return [];
    if (words.length && words.every((w) => hay(n).includes(w))) return [prune(n)];
    const kids = walk(n.children ?? []);
    // A space or tab whose rows were all filtered away goes too; a big terminal or process stays
    // even when everything under it is small.
    if (!kids.length) return words.length || (n.children?.length && (n.kind === "space" || n.kind === "tab")) ? [] : [prune(n)];
    if (words.length) open.add(n.id);
    return [{ ...n, children: kids }];
  });
  const kept = tree.filter((n) => !groups || groups.has(groupOf(n)));
  return { tree: walk(kept), open };
}

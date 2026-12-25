// Run from the shared checkout with Bun. A dry plan never invokes a harness or Herdr core.
import { lstatSync, closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { COLLECT_SCRIPT, readSources } from "../usage-view/mods/usage-view/sources.js";
import { PickerError, harnesses, modelArgs, planCrew } from "../usage-view/mods/usage-view/picker.js";

const leadPattern = /^t[a-z0-9]{1,19}$/;
const runPattern = /^[a-z][a-z0-9_-]{0,17}$/;

const help = `Crewdesk · local crew planner
  bun --no-env-file crewdesk/crewdesk.js --demo
  bun --no-env-file crewdesk/crewdesk.js --config <file> [options]
  --preset solo|review|panel     One implementer, with zero, one or two reviewers
  --mode strict|fallback|same    Different providers, permit sharing, or require sharing
  --allow-unknown                Also consider stale or missing readings
  --dry-run                      Plan only (the default)
  --json                         Print a structured plan and any launch receipts
  --launch --lead tN --run NAME  Start interactive agents in the current folder
No launch by default. No prompts or task text are sent. Read README.md before launching.`;

function requireRule(valid, message) {
  if (!valid) throw new PickerError(message);
}

export function parseArgs(args) {
  const out = {};
  const flags = ["--dry-run", "--json", "--demo", "--launch", "--allow-unknown", "--help"];
  const named = ["--config", "--lead", "--run", "--preset", "--mode"];
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    requireRule(!Object.hasOwn(out, key), "Duplicate option. See --help.");
    if (flags.includes(key)) out[key] = true;
    else {
      requireRule(named.includes(key), "Unknown option. See --help.");
      const value = args[++i];
      requireRule(value && !value.startsWith("-"), "Missing option value. See --help.");
      out[key] = value;
    }
  }
  if (out["--help"]) return out;
  requireRule(
    Boolean(out["--config"]) !== Boolean(out["--demo"]),
    "Use --config with a model file or try --demo.",
  );
  if (out["--launch"]) {
    requireRule(!out["--demo"] && !out["--dry-run"], "The demo and --dry-run cannot launch agents.");
    requireRule(leadPattern.test(out["--lead"] ?? ""), "Launch needs --lead tN for an existing local terminal.");
    requireRule(
      runPattern.test(out["--run"] ?? ""),
      "Launch needs --run and a short name of up to 18 lower-case letters, digits, underscores or hyphens.",
    );
  } else requireRule(!out["--lead"] && !out["--run"], "Use --lead and --run only with --launch.");
  return out;
}

function configFile(path) {
  let fd;
  try {
    const parent = lstatSync(dirname(path));
    if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o022)) throw new Error();
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const meta = fstatSync(fd);
    if (!meta.isFile() || meta.size > 65536 || meta.uid !== process.getuid() || (meta.mode & 0o022)) throw new Error();
    const config = JSON.parse(readFileSync(fd, "utf8"));
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error();
    return config;
  } catch {
    throw new PickerError("Use an owned, regular model JSON file up to 64 KiB. Only you may write it.");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The only shell script is the panel's constant read-only collector. Limit what it inherits
// and turn any error into a refusal, even if the user opted in to missing quota.
function collect() {
  const { HOME, XDG_STATE_HOME } = process.env;
  const env = { PATH: "/usr/bin:/bin", HOME, XDG_STATE_HOME };
  requireRule(
    HOME && isAbsolute(HOME) && (!XDG_STATE_HOME || isAbsolute(XDG_STATE_HOME)),
    "Use an absolute home and state folder.",
  );
  const result = Bun.spawnSync(["/bin/sh", "-c", COLLECT_SCRIPT], {
    cwd: "/",
    env,
    timeout: 6000,
    stderr: "ignore",
  });
  requireRule(result.exitCode === 0, "Cannot read quota files. See the Usage recipe.");
  return readSources(result.stdout.toString("utf8"));
}

function example(now) {
  const models = ["claude", "codex", "agy", "grok"].map((harness, i) => ({
    harness,
    model: ["claude-demo", "gpt-demo", "gemini-demo", "grok-demo"][i],
  }));
  const reading = (usedPct) => ({
    at: now,
    windows: [{ lengthMinutes: 300, usedPct, resetsAt: new Date(now + 120 * 60000).toISOString() }],
  });
  return {
    models,
    snapshot: readSources(JSON.stringify({ anthropic: reading(41), openai: reading(22), google: reading(100) })),
  };
}

// Absolute argv[0] avoids a template replacing a command. Do not resolve executables
// through the checkout being opened, or a relative working folder in PATH.
function executable(name, cwd) {
  const path = (process.env.PATH ?? "")
    .split(":")
    .filter((part) => isAbsolute(part))
    .join(":");
  const bin = Bun.which(name, { PATH: path, cwd: "/" });
  if (!bin) return null;
  let file;
  try {
    file = realpathSync(bin);
    for (const target of [bin, file]) {
      for (const st of [statSync(target), statSync(dirname(target))]) {
        if ((st.mode & 0o022) || (st.uid !== 0 && st.uid !== process.getuid())) return null;
      }
    }
  } catch {
    return null;
  }
  const inProject = (p) => {
    const rel = relative(cwd, p);
    return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
  };
  if (inProject(bin) || inProject(file)) return null;
  return bin;
}

function core(cwd) {
  requireRule(process.platform === "linux" || process.platform === "darwin", "Live launches need a Unix desktop.");
  if (process.platform === "linux") {
    const runtime = process.env.XDG_RUNTIME_DIR || join("/run/user", String(process.getuid()));
    const socket =
      process.env.HC_SOCKET || join(runtime, "herdr-core", (process.env.HC_SESSION || "default") + ".sock");
    let up = false;
    try {
      up = isAbsolute(socket) && statSync(socket).isSocket();
    } catch {
      up = false;
    }
    requireRule(up, "Open Herdr first. No local core socket found.");
  }
  const bin = executable("hc", cwd);
  requireRule(bin, "Install hc outside the current project.");
  // The running core owns its launch environment. The client only needs local connection settings.
  const { HOME, XDG_RUNTIME_DIR, XDG_CONFIG_HOME, HC_SOCKET, HC_SESSION, HC_TERMINAL_ID, TMPDIR } = process.env;
  const env = {
    HOME,
    XDG_RUNTIME_DIR,
    XDG_CONFIG_HOME,
    HC_SOCKET,
    HC_SESSION,
    HC_TERMINAL_ID,
    TMPDIR,
    PATH: "/usr/bin:/bin",
  };
  return (args) => {
    const result = Bun.spawnSync([bin, ...args], {
      cwd: "/",
      env: Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)),
      stdin: "ignore",
      stderr: "ignore",
      timeout: 60000,
    });
    requireRule(result.exitCode === 0, "Herdr refused or did not confirm a request.");
    return JSON.parse(result.stdout.toString("utf8"));
  };
}

const label = (k, v) => ["--label", k + "=" + v];

export function launch(plan, { cwd, lead, run, programs, recheck, hc }) {
  const started = [];
  function inspect(address) {
    const info = hc(["get", address, "--json"]);
    requireRule(
      info.address === address && info.state === "live" && Number.isSafeInteger(info.created_ms),
      "A terminal is unavailable.",
    );
    return info;
  }
  try {
    requireRule(leadPattern.test(lead) && runPattern.test(run), "Invalid local lead or run name.");
    requireRule(plan.seats.length > 0, "No complete crew.");
    const parent = inspect(lead);
    for (const [i, seat] of plan.seats.entries()) {
      const name = run + "-" + (i === 0 ? "build" : "review-" + i);
      const args = modelArgs(seat);
      requireRule(isAbsolute(programs[args[0]] ?? ""), "Harness unavailable.");
      // If the quota or ordering changes, stop rather than starting a different crew.
      requireRule(inspect(lead).created_ms === parent.created_ms, "Lead changed.");
      requireRule(
        JSON.stringify(recheck().seats) === JSON.stringify(plan.seats),
        "Quota or availability changed. Review a new plan.",
      );
      const command = [programs[args[0]], ...args.slice(1)];
      const result = hc([
        "run",
        "--bg",
        "--json",
        "--name",
        name,
        "--cwd",
        cwd,
        "--parent",
        lead,
        ...label("crew.run", run),
        ...label("crew.role", seat.role),
        ...label("crew.lead", lead),
        "--",
        ...command,
      ]);
      requireRule(leadPattern.test(result.address), "Unconfirmed launch.");
      started.push({ name, address: result.address });
      const live = inspect(result.address);
      requireRule(
        live.parent === lead &&
          live.name === name &&
          JSON.stringify(live.argv) === JSON.stringify(command) &&
          live.labels?.["crew.run"] === run &&
          live.labels?.["crew.lead"] === lead &&
          live.labels?.["crew.role"] === seat.role,
        "Unexpected terminal, command or labels.",
      );
    }
    return { started };
  } catch (error) {
    const why = error instanceof PickerError ? error.message : "Herdr did not confirm the launch.";
    return { started, error: why + " Check hc ls before retrying. Existing terminals were left in place." };
  }
}

function summary(report) {
  const lines = [
    (report.demo ? "DEMO · " : report.launch ? "LAUNCH · " : "PLAN · ") +
      [report.preset, report.mode, report.diversity].join(" · "),
  ];
  lines.push("  " + report.explanation);
  for (const s of report.seats)
    lines.push("  " + s.role + "  " + modelArgs(s).join(" ") + (s.unknown ? "  [quota " + s.reason + "]" : ""));
  if (report.diversity === "shared provider")
    lines.push("  Some roles use the same provider. Check which reviews are independent.");
  for (const s of report.excluded) lines.push("  Skipped " + s.harness + " " + s.model + " (" + s.reason + ")");
  for (const s of report.started ?? []) lines.push("  Started " + s.name + " in " + s.address);
  if (report.error) lines.push(report.error);
  return lines.join("\n");
}

export function main(argv) {
  const options = parseArgs(argv);
  if (options["--help"]) {
    console.log(help);
    return 0;
  }
  const demo = Boolean(options["--demo"]),
    live = Boolean(options["--launch"]);
  const fixture = demo ? example(Date.now()) : null;
  const config = demo ? { models: fixture.models } : configFile(options["--config"]);
  if (options["--mode"]) config.mode = options["--mode"];
  if (options["--preset"]) config.preset = options["--preset"];
  const cwd = realpathSync(process.cwd());
  const programs = demo ? {} : Object.fromEntries(harnesses.map((name) => [name, executable(name, cwd)]));
  const plan = () => {
    const snapshot = demo ? fixture.snapshot : collect();
    const installed = demo
      ? harnesses
      : harnesses.filter((name) => programs[name] && executable(name, cwd) === programs[name]);
    return planCrew(config, snapshot, installed, { allowUnknown: Boolean(options["--allow-unknown"]) });
  };
  const report = { ...plan(), demo, launch: live };
  if (!report.seats.length)
    report.error = "No complete crew fits this policy. Check readings, installed harnesses and role assignments.";
  else if (live)
    Object.assign(
      report,
      launch(report, {
        cwd,
        lead: options["--lead"],
        run: options["--run"],
        programs,
        recheck: plan,
        hc: core(cwd),
      }),
    );
  console.log(options["--json"] ? JSON.stringify(report) : summary(report));
  return report.error ? 1 : 0;
}

if (import.meta.main) {
  try {
    process.exitCode = main(Bun.argv.slice(2));
  } catch (error) {
    // File, shell and parse errors can contain sensitive paths or data.
    console.error(
      error instanceof PickerError
        ? error.message
        : "Could not prepare the crew. Check the quota files and local installation.",
    );
    process.exitCode = 2;
  }
}

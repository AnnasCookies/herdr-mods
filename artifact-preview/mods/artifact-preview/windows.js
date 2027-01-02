// Bun helper for local Windows Preview jobs. The operation is chosen by the mod.
// Never put a user path in a command string, or load a project's configuration.
import { closeSync, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve, relative } from "node:path";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { LINK_FOLDER } from "./config.js";
import { MAX_BATCH_BYTES, MAX_ENCODED_BATCH_BYTES } from "./review.js";

const MiB = 1024 * 1024;
const decode = (s) => Buffer.from(s, "base64").toString("utf8");
const normal = (s) => s.replaceAll("\\", "/");
const fail = (code) => { throw Object.assign(new Error("Preview helper failed"), { status: code }); };
function local(raw) {
  let name = normal(raw);
  if (name === "~" || name.startsWith("~/")) name = join(homedir(), name.slice(2));
  // Device paths, network shares and alternate data streams require a different trust boundary.
  if (!/^[a-z]:[\\/]/i.test(name) || /[:\x00-\x1f]/.test(name.slice(2))) fail(2);
  return resolve(name);
}

const powershell = () => join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
function native(script, input, timeout = 6000) {
  const data = Buffer.from(JSON.stringify(input)).toString("base64");
  const body = '$ErrorActionPreference="Stop"; $ProgressPreference="SilentlyContinue"; $v=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + data + '")) | ConvertFrom-Json;\n' + script;
  const r = Bun.spawnSync([powershell(), "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(body, "utf16le").toString("base64")],
    { stdin: "ignore", stderr: "ignore", stdout: "pipe", timeout, maxBuffer: 32 * MiB });
  if (!r.success) fail(9);
  return r.stdout;
}

// NTFS does not enforce POSIX mode bits. Restrict only the dedicated generated
// directories, never the person's Documents folder or the Herdr home itself.
const lock = String.raw`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($folder in $v.folders) {
  $item = Get-Item -LiteralPath $folder -Force
  if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "link" }
  $acl = [IO.Directory]::GetAccessControl($folder)
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) { throw "owner" }
  if (!$acl.AreAccessRulesProtected -or $acl.Access.Count -ne 1 -or
      $acl.Access[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]) -ne $sid -or
      $acl.Access[0].AccessControlType -ne 'Allow' -or $acl.Access[0].InheritanceFlags -ne 'ContainerInherit, ObjectInherit') {
    if (!$v.create) { throw "permissions" }
    $clean = [Security.AccessControl.DirectorySecurity]::new()
    $clean.SetAccessRuleProtection($true,$false)
    $clean.SetOwner($sid)
    $clean.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    [IO.Directory]::SetAccessControl($folder,$clean)
  }
}`;
const checked = new Set();
export function requirePrivate(dir, created = false) {
  const path = local(dir);
  if (!lstatSync(path).isDirectory()) fail(3);
  if (checked.has(path)) return;
  // An inherited ACL can grant other accounts access. Restrict a freshly
  // created directory before writing into it. Only validate existing ones.
  native(lock, { folders: [path], create: created });
  checked.add(path);
}

function cache([home, action, ...parts]) {
  if (resolve(home).toLowerCase() !== process.cwd().toLowerCase() || parts.some((p) => !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(p))) fail(2);
  let folder = local(home);
  const folders = [];
  for (const part of ["data", "artifact-preview", ...parts]) {
    folder = join(folder, part);
    if (!existsSync(folder)) mkdirSync(folder);
    if (!lstatSync(folder).isDirectory()) fail(3);
    if (folder !== join(home, "data")) folders.push(folder);
  }
  native(lock, { folders, create: true });
  if (action !== "temp") return "";
  const name = ".pending." + crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  closeSync(openSync(join(folder, name), "wx"));
  return name;
}

const pdfScript = String.raw`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 }
$result = $methods | Where-Object { $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq ("IAsyncOperation"+[char]96+"1") } | Select-Object -First 1
$action = $methods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq "IAsyncAction" } | Select-Object -First 1
function Wait-Result($operation, $type) {
  $task = $result.MakeGenericMethod($type).Invoke($null, @($operation))
  return $task.GetAwaiter().GetResult()
}
$file = Wait-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($v.path)) ([Windows.Storage.StorageFile])
$doc = Wait-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
if (!$v.page) { [Console]::Write($doc.PageCount); exit 0 }
$page = $doc.GetPage($v.page - 1)
$stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$options = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
if ($page.Size.Width -ge $page.Size.Height) { $options.DestinationWidth = $v.px } else { $options.DestinationHeight = $v.px }
$operation = $page.RenderToStreamAsync($stream, $options)
$null = $action.Invoke($null, @($operation)).GetAwaiter().GetResult()
$stream.Seek(0)
$bytes = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
$bytes.CopyTo([Console]::OpenStandardOutput())
$bytes.Dispose()
$page.Dispose()
`;

export function renderPDF(path, page, px) {
  if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(px) || px < 1 || px > 8192) fail(2);
  const data = native(pdfScript, { path: local(path), page, px }, 35000);
  if (!page) return data.toString().trim();
  if (!data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) fail(9);
  return data;
}

export function snapshotPage(buffer, page) {
  const work = mkdtempSync(join(tmpdir(), "herdr-preview-"));
  const path = join(work, "source.pdf");
  try {
    native(lock, { folders: [work], create: true });
    writeFileSync(path, buffer, { flag: "wx" });
    return renderPDF(path, page, 2000);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function clipboardPNG() {
  return native(String.raw`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$image=[Windows.Forms.Clipboard]::GetImage()
if (!$image -or ($image.Width * $image.Height -gt 67108864)) { throw "clipboard" }
$buffer = [IO.MemoryStream]::new()
$image.Save($buffer,[Drawing.Imaging.ImageFormat]::Png)
$buffer.WriteTo([Console]::OpenStandardOutput())
$buffer.Dispose()
$image.Dispose()`, {});
}

export function openWindowsFile(path) {
  native("Start-Process -FilePath $v.path", { path: local(path) });
}

function html(url, output, width, max, network, snapshot) {
  if (!url.startsWith("file:///") || ![900,1280].includes(width) || !Number.isInteger(max) || max < 200 || max > 8000) fail(2);
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const browsers = ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe", "BraveSoftware/Brave-Browser/Application/brave.exe"];
  const options = roots.flatMap((root) => browsers.map((file) => join(root, file)));
  // Some Windows distributions keep Edge under a versioned EdgeCore folder.
  for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean)) {
    const dir = join(root, "Microsoft", "EdgeCore");
    if (!existsSync(dir)) continue;
    for (const version of readdirSync(dir).filter((v) => /^\d+(\.\d+){3}$/.test(v)).sort()) {
      options.unshift(join(dir, version, "msedge.exe"));
    }
  }
  const exe = options.find(existsSync);
  if (!exe) fail(7);
  const work = mkdtempSync(join(dirname(output), "headless-"));
  try {
    const args = [exe, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
      "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--mute-audio",
      "--force-device-scale-factor=1", "--virtual-time-budget=5000", "--user-data-dir=" + join(work, "profile")];
    if (network !== "on") args.push("--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
    const draw = (height, flag) => {
      const result = Bun.spawnSync([...args, "--window-size=" + width + "," + height, flag, url],
        { cwd: work, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: snapshot ? 40000 : 20000, maxBuffer: 24 * MiB });
      if (!result.success) fail(9);
      return result.stdout;
    };
    const dom = snapshot ? "" : draw(800, "--dump-dom").toString();
    const full = Number(/data-herdr-pv-h="(\d+)"/.exec(dom)?.[1] || 0);
    const height = snapshot ? max : Math.min(max, Math.max(200, full || 2400));
    const png = join(work, "shot.png");
    draw(height, "--screenshot=" + png);
    if (!statSync(png).size) fail(9);
    renameSync(png, output);
    return [width, height, full].join(" ");
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

function fileInfo(path) {
  const st = statSync(path, { bigint: true });
  if (!st.isFile()) fail(4);
  return { size: String(st.size), mtime: String(st.mtimeNs / 1000000000n), inode: String(st.ino), rev: String(st.mtimeNs) };
}

function slice(path, offset, size) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(size) || size < 1 || size > 4 * MiB) fail(2);
  const fd = openSync(path, "r");
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || offset + size > st.size) fail(3);
    const data = Buffer.alloc(size);
    if (readSync(fd, data, 0, size, offset) !== size) fail(3);
    return data.toString("base64");
  } finally { closeSync(fd); }
}

function listDirectory(path) {
  const rows = [normal(path), normal(homedir())];
  let length = 0;
  for (const item of readdirSync(path, { withFileTypes: true })) {
    if (item.isSymbolicLink()) continue;
    const type = item.isDirectory() ? "d" : item.isFile() ? "f" : null;
    if (!type) continue;
    const st = statSync(join(path, item.name), { throwIfNoEntry: false });
    if (!st) continue;
    length += Buffer.byteLength(item.name) + 60;
    if (length > 4000000) fail(3);
    rows.push(type, type, st.size, st.mtimeMs / 1000, item.name);
  }
  return rows.join("\0") + "\0";
}

function recent(root) {
  const rows = [];
  const cutoff = Date.now() - 7 * 86400000;
  function scan(dir, depth) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (rows.length >= 2000) break;
      if (item.isSymbolicLink() || /^(node_modules|\.git|\.svelte-kit|target|dist|\.venv|__pycache__|\.cache)$/i.test(item.name)) continue;
      const path = join(dir, item.name);
      if (item.isDirectory() && depth < 3) {
        try { scan(path, depth + 1); }
        catch (e) { if (!["EACCES", "EPERM", "ENOENT"].includes(e.code)) throw e; }
      } else if (item.isFile() && /\.(png|jpe?g|gif|webp|svg|md|html?|pdf)$/i.test(item.name)) {
        const st = statSync(path, { throwIfNoEntry: false });
        if (st?.mtimeMs >= cutoff) rows.push([Math.floor(st.mtimeMs / 1000), st.size, normal(relative(root, path))]);
      }
    }
  }
  scan(root, 1);
  return rows.sort((a, b) => b[0] - a[0]).slice(0, 60).map((row) => row.join("\t")).join("\n");
}

function records(previous) {
  const dir = join(local(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")), LINK_FOLDER);
  if (!existsSync(dir)) return "none";
  if (!lstatSync(dir).isDirectory()) fail(3);
  const files = readdirSync(dir).filter((name) => /^(claude|codex|gemini|grok|pi|omp)-[a-f0-9]{24}\.json$/.test(name))
    .map((name) => ({name, st: lstatSync(join(dir, name))})).filter(({st}) => st.isFile() && st.size <= 65536)
    .sort((a,b) => b.st.mtimeMs - a.st.mtimeMs).slice(0,60);
  const sig = createHash("sha256").update(JSON.stringify(files.map(({ name, st }) => [name, st.mtimeMs, st.size]))).digest("hex");
  if (sig === previous) return "same";
  return ["sig " + sig, "home " + normal(homedir()), ...files.map(({ name, st }) => st.size ? slice(join(dir, name), 0, st.size) : "")].join("\n");
}

function recipientFolder(id, exclusive) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) fail(2);
  const root = join(local(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")), "herdr-review");
  const dir = join(root, id);
  mkdirSync(root, { recursive: true });
  if (!lstatSync(root).isDirectory()) fail(3);
  if (exclusive || !existsSync(dir)) mkdirSync(dir);
  if (!lstatSync(dir).isDirectory()) fail(3);
  native(lock, { folders: [dir], create: true });
  return dir;
}

export function saveWindowsFeedback(folder, files) {
  const dir = recipientFolder(folder, true);
  for (const { name, data } of files) {
    if (!/^(feedback\.json|image-[0-9]+\.png)$/.test(name)) fail(2);
    writeFileSync(join(dir, name), data, { flag: "wx" });
  }
}

function transfer([stage, machine, script, encodedId, counter]) {
  const temp = local(stage);
  if (!/^\.pending\.[a-z0-9]{10}$/i.test(basename(temp)) || !lstatSync(temp).isFile() || statSync(temp).size > MAX_ENCODED_BATCH_BYTES) fail(3);
  const payload = readFileSync(temp);
  if (machine) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(machine)) fail(2);
    const r = Bun.spawnSync(["hc", "exec", "--stdin", "--on", machine, "--timeout", "20", "sh", "-c", script, "sh", encodedId, counter],
      { stdin: payload, stdout: "pipe", stderr: "ignore", timeout: 25000 });
    if (!r.success) fail(3);
    return r.stdout;
  }
  const dir = recipientFolder(decode(encodedId), false);
  const raw = decode(payload.toString());
  if (Buffer.byteLength(raw) > MAX_BATCH_BYTES) fail(2);
  const batch = JSON.parse(raw);
  let n = Number(counter);
  if (!Number.isSafeInteger(n) || n < 1) fail(2);
  for (const name of readdirSync(dir)) {
    const number = /^batch-(\d+)\.json$/.exec(name);
    if (number) n = Math.max(n, Number(number[1]) + 1);
  }
  if (!Number.isSafeInteger(n)) fail(2);
  const destination = join(dir, "batch-" + n + ".json");
  const contents = JSON.stringify({ ...batch, batch: n });
  if (Buffer.byteLength(contents) > MAX_BATCH_BYTES) fail(2);
  writeFileSync(destination, contents, { flag: "wx" });
  return normal(destination);
}

// Convert only a private, reserved cache file. The final name stays
// untouched until every byte has been decoded and written successfully.
export function decodeCache(from, to, length) {
  const root = join(process.cwd(), "data", "artifact-preview");
  const dir = dirname(from);
  if ((dir !== root && dir !== join(root, "pdf")) || dirname(to) !== dir ||
      !/^\.pending\.[a-z0-9]{10}$/i.test(basename(from)) || !/^[a-f0-9]{24}\.[a-z0-9]+$/.test(basename(to)) ||
      !Number.isSafeInteger(length) || length < 1 || length > 25 * MiB ||
      !lstatSync(dir).isDirectory() || !lstatSync(from).isFile()) fail(2);
  const fd = openSync(from, "r+");
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size !== 4 * Math.ceil(length / 3)) fail(3);
    const bytes = Buffer.from(readFileSync(fd, "ascii"), "base64");
    if (bytes.length !== length) fail(3);
    for (let offset = 0; offset < length;) {
      const n = writeSync(fd, bytes, offset, length - offset, offset);
      if (!n) fail(3);
      offset += n;
    }
    ftruncateSync(fd, length);
    if (fstatSync(fd).size !== length) fail(3);
  } finally { closeSync(fd); }
}

function run(op, args) {
  const [first, second, third, fourth, fifth] = args;
  const path = () => local(decode(first));
  switch (op) {
    case "transfer": return transfer(args);
    case "cache": return cache(args);
    case "open-report": {
      const file = path();
      if (dirname(file).toLowerCase() !== join(process.cwd(), "data", "artifact-preview", "reports").toLowerCase() ||
          !/^[a-f0-9]{24}\.html$/.test(basename(file)) || !lstatSync(file).isFile()) fail(2);
      openWindowsFile(file);
      return "";
    }
    case "prepare": requirePrivate(first); return "";
    case "links": return records(first);
    case "check-links": return decode(first).trimEnd().split("\n").map((value) => {
      try { const { size, mtime } = fileInfo(local(value)); return size + " " + mtime; }
      catch (e) { if (e.code || e.status) return "-"; throw e; }
    }).join("\n");
    case "dir": return listDirectory(path());
    case "recent": return recent(path());
    case "stat": {
      const p = path();
      const { mtime, size, inode, rev } = fileInfo(p);
      return [mtime, size, inode, rev, normal(p)].join(" ");
    }
    case "chunk": return slice(path(), Number(second), Number(third));
    case "html": return html(decode(first), local(decode(second)), Number(third), Number(fourth), fifth, args[5] === "snapshot");
    case "pdf-info": return renderPDF(path(), 0, 1);
    case "pdf-page": {
      const bytes = renderPDF(path(), Number(third), Number(fourth));
      writeFileSync(local(decode(second)), bytes, {flag:"wx"});
      return "";
    }
    case "promote-binary":
    case "promote": {
      const from = path(), to = local(decode(second));
      if (dirname(from) !== dirname(to) || !lstatSync(from).isFile() || (existsSync(to) && !lstatSync(to).isFile())) fail(3);
      if (op === "promote-binary") decodeCache(from, to, Number(third));
      renameSync(from, to); return "";
    }
    case "prune": {
      const dir = local(first);
      return readdirSync(dir).filter((name) => /^[a-f0-9]{24}\.[a-z0-9]+$/.test(name))
        .map((name) => ({name, st:lstatSync(join(dir, name))})).filter(({st}) => st.isFile())
        .sort((a,b) => b.st.mtimeMs - a.st.mtimeMs).slice(Number(second)).map(({name}) => name).join("\n");
    }
    default: fail(2);
  }
}

if (import.meta.main) {
  try {
    if (process.platform !== "win32") fail(2);
    process.stdout.write(run(Bun.argv[2], Bun.argv.slice(3)));
  } catch (error) {
    process.exitCode = error.status || (error.code === "ENOENT" ? 4 : 3);
  }
}

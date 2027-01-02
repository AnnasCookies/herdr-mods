import { MAX_BATCH_BYTES, MAX_ENCODED_BATCH_BYTES } from "./review.js";

// Shell scripts run on local or remote machines via `exec("sh", ["-c", SCRIPT, "sh", ...])`.
// Kept in a pure module so unit tests execute the exact script under `sh`.

/**
 * `lim <seconds> command…` for scripts that must not run for ever: GNU `timeout`, `gtimeout`, and
 * where neither exists (macOS) a watchdog in the shell itself. A timed-out command exits 124 or 137.
 * The watchdog's output is closed so it can't hold the caller's pipe open.
 */
export const LIMIT_SH = `
lim() {
  s=$1; shift
  if command -v timeout >/dev/null 2>&1; then timeout -k 2 "$s" "$@"
  elif command -v gtimeout >/dev/null 2>&1; then gtimeout -k 2 "$s" "$@"
  else
    "$@" &
    job=$!
    ( n=0; while [ "$n" -lt "$s" ]; do sleep 1; kill -0 "$job" 2>/dev/null || exit 0; n=$((n + 1)); done; kill -9 "$job" ) >/dev/null 2>&1 &
    dog=$!
    wait "$job"; code=$?
    kill "$dog" 2>/dev/null
    return "$code"
  fi
}`;

/**
 * Atomically writes a human-review batch JSON file on the target agent's machine.
 * Arguments are an encoded target ID and an optional minimum batch number.
 * The base64 JSON comes from stdin. No review text ever enters a process argument.
 * Atomically claim the next free filename and stamp its number into the JSON.
 */
export const WRITE_BATCH_SCRIPT = `
set -eu
unset CDPATH
umask 077
b64d() { printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D; }
id=$(b64d "$1" | tr -cd 'A-Za-z0-9_-' | sed 's/^-*//' | cut -c1-64)
[ -n "$id" ] || id=agent
state="\${XDG_STATE_HOME:-$HOME/.local/state}"
case "$state" in /*) ;; *) exit 1 ;; esac
while [ "$state" != / ] && [ "\${state%/}" != "$state" ]; do state=\${state%/}; done
[ "$state" != / ] || exit 1
if [ -z "\${XDG_STATE_HOME:-}" ]; then [ ! -L "$HOME/.local" ] || exit 1; fi
[ ! -L "$state" ] || exit 1
mkdir -p "$state"
cd "$state"
for part in herdr-review "$id"; do
  [ ! -L "$part" ] || exit 1
  mkdir -p "$part"
  cd "$part"
  chmod 700 .
done
root="$state/herdr-review/$id"
n=1
case "\${2:-}" in
  ''|*[!0-9]*) ;;
  *) [ "$2" -ge 1 ] && n="$2" ;;
esac
for f in "$root"/batch-*.json; do
  [ -e "$f" ] || continue
  base=\${f##*/batch-}
  num=\${base%.json}
  case "$num" in
    ''|*[!0-9]*) continue ;;
  esac
  if [ "$num" -ge "$n" ]; then n=$((num + 1)); fi
done
raw=$(mktemp "$root/.raw.XXXXXX")
tmp=$(mktemp "$root/.batch.XXXXXX")
trap 'rm -f "$raw" "$tmp"' EXIT
if base64 -d </dev/null >/dev/null 2>&1; then
  base64 -d > "$raw"
else
  base64 -D > "$raw"
fi
[ -s "$raw" ] && [ "$(wc -c < "$raw")" -le ${MAX_BATCH_BYTES} ] || exit 1
while :; do
  dest="$root/batch-$n.json"
  sed '1s/"batch":[[:space:]]*[0-9][0-9]*/"batch":'"$n"'/' < "$raw" > "$tmp"
  [ "$(wc -c < "$tmp")" -le ${MAX_BATCH_BYTES} ] || exit 1
  chmod 600 "$tmp"
  [ ! -L "$dest" ] && [ ! -d "$dest" ] || exit 1
  if ln "$tmp" "$dest" 2>/dev/null; then
    rm -f "$raw" "$tmp"
    break
  fi
  [ -e "$dest" ] || exit 1
  n=$((n + 1))
done
trap - EXIT
printf '%s\\n' "$dest"
`;

// GPUI exec has no stdin argument. Feed an owner-only temporary file to the
// destination's shell via the core. The local shell receives only fixed scripts,
// the generated temporary path, the route and the batch counter.
export const TRANSFER_BATCH_SCRIPT = `
set -eu
[ ! -L "$1" ] && [ -f "$1" ] || exit 1
[ "$(wc -c < "$1")" -le ${MAX_ENCODED_BATCH_BYTES} ] || exit 1
exec < "$1"
if [ -n "$2" ]; then
  exec hc exec --stdin --on "$2" --timeout 20 sh -c "$3" sh "$4" "$5"
fi
exec hc exec --stdin --timeout 20 sh -c "$3" sh "$4" "$5"
`;

/**
 * One slice of a file, base64 on one line. Arguments: path, offset, length (bytes).
 * Runs on the file's machine. Exit 2 bad args, 3 unreadable, 4 missing.
 */
export const FETCH_CHUNK_SCRIPT = `
p=$(printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D)
case "$2$3" in ''|*[!0-9]*) exit 2 ;; esac
[ -f "$p" ] || exit 4
[ -r "$p" ] || exit 3
tail -c "+$(($2 + 1))" < "$p" | head -c "$3" | base64 | tr -d '\\n'
`;

/**
 * One folder, NUL-separated: real path, $HOME, then type, target type, size, mtime, name.
 * Stops at 4 MB. A symlink's target type is what it points at (`N` when broken, on GNU find).
 */
export const LIST_DIR_SCRIPT = `
p=$(printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D) || exit 2
case "$p" in ""|"~") p=$HOME ;; "~/"*) p="$HOME/$(printf %s "$p" | cut -c3-)" ;; esac
case "$p" in /*) ;; *) exit 2 ;; esac
[ -d "$p" ] || exit 4
cd "$p" 2>/dev/null && [ -r . ] || exit 3
printf '%s\\0%s\\0' "$(pwd -P)" "$HOME"
if find . -maxdepth 0 -printf '' 2>/dev/null; then
  find . -mindepth 1 -maxdepth 1 -printf '%y\\0%Y\\0%s\\0%T@\\0%f\\0' 2>/dev/null
else
  for f in * .[!.]* ..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    y=f; [ -d "$f" ] && y=d; l=$y; [ -L "$f" ] && l=l
    printf '%s\\0%s\\0%s\\0%s\\0%s\\0' "$l" "$y" "$(stat -L -f %z "$f" 2>/dev/null || echo 0)" "$(stat -L -f %m "$f" 2>/dev/null || echo 0)" "$f"
  done
fi | head -c 4000000
`;

/** Page count of a local PDF. pdfinfo, else Ghostscript. Exit 6 password, 7 no tool, 9 unreadable. */
export const PDF_INFO_SCRIPT = `
set -u
src=$(printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D)
[ -f "$src" ] || exit 4
${LIMIT_SH}
if command -v pdfinfo >/dev/null 2>&1; then
  out=$(lim 15 pdfinfo "$src" 2>&1); rc=$?; [ "$rc" = 124 ] || [ "$rc" = 137 ] && exit 8; n=$(printf '%s\\n' "$out" | sed -n 's/^Pages:[[:space:]]*\\([0-9][0-9]*\\)$/\\1/p' | head -n 1)
elif command -v gs >/dev/null 2>&1; then
  out=$(lim 15 gs -q -dNODISPLAY -dSAFER "--permit-file-read=$src" "-sPV=$src" -c 'PV (r) file runpdfbegin pdfpagecount = quit' 2>&1); rc=$?
  [ "$rc" = 124 ] || [ "$rc" = 137 ] && exit 8
  n=$(printf '%s\\n' "$out" | sed -n 's/^\\([0-9][0-9]*\\)$/\\1/p' | tail -n 1)
else exit 7; fi
if [ -z "$n" ] || [ "$n" -lt 1 ]; then case "$out" in *[Pp]assword*) exit 6 ;; esac; exit 9; fi
printf '%s\\n' "$n"
`;

/**
 * One PDF page as a PNG whose long side is at most the given pixels.
 * pdftoppm, else Ghostscript at the DPI that gives an A4 page that long side.
 */
export const RENDER_PDF_SCRIPT = `
set -u
umask 077
b64d() { printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D; }
src=$(b64d "$1"); out=$(b64d "$2"); page=$3; px=$4
case "$page" in ''|*[!0-9]*) exit 2 ;; esac
case "$px" in ''|*[!0-9]*) exit 2 ;; esac
[ "$page" -ge 1 ] || exit 2
[ "$px" -ge 1 ] || exit 2
[ -f "$src" ] || exit 4
${LIMIT_SH}
tmp="$out.$$"
trap 'rm -f "$tmp.png" "$tmp.err"' EXIT
if command -v pdftoppm >/dev/null 2>&1; then
  lim 30 pdftoppm -png -scale-to "$px" -f "$page" -l "$page" -singlefile "$src" "$tmp" 2> "$tmp.err"; rc=$?
elif command -v gs >/dev/null 2>&1; then
  lim 30 gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=png16m "-r$((px * 72 / 842))" -dTextAlphaBits=4 -dGraphicsAlphaBits=4 \\
    "-dFirstPage=$page" "-dLastPage=$page" "-sOutputFile=$(printf %s "$tmp" | sed 's/%/%%/g').png" "$src" > "$tmp.err" 2>&1; rc=$?
else exit 7; fi
[ "$rc" = 124 ] || [ "$rc" = 137 ] && exit 8
if [ ! -s "$tmp.png" ]; then grep -qi password "$tmp.err" && exit 6; tail -n 3 "$tmp.err" >&2; exit 9; fi
mv "$tmp.png" "$out"
`;

/**
 * Headless Chromium screenshot of one page. Prints "width height fullHeight".
 * Without the basic password store, the first web request waits for the desktop's keyring and the
 * page never finishes. The profile is thrown away after each page, so it has nothing to keep there.
 * Network stays off unless the fifth argument is "on". Never passes --no-sandbox.
 */
export const RENDER_HTML_SCRIPT = `
set -u
umask 077
b64d() { printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D; }
page=$(b64d "$1"); out=$(b64d "$2")
case "$3" in ''|*[!0-9]*) exit 2 ;; esac
case "$4" in ''|*[!0-9]*) exit 2 ;; esac
w=$3; max=$4; net=\${5:-off}; mode=\${6:-measure}
bin=
for b in chromium chromium-browser google-chrome-stable google-chrome microsoft-edge brave; do
  command -v "$b" >/dev/null 2>&1 && { bin=$b; break; }
done
if [ -z "$bin" ]; then
  for b in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" "/Applications/Chromium.app/Contents/MacOS/Chromium" \\
    "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/*/headless_shell; do
    [ -x "$b" ] && bin=$b
  done
fi
[ -n "$bin" ] || exit 7
work=$(mktemp -d "\${TMPDIR:-/tmp}/herdr-pv.XXXXXX") || exit 1
trap 'rm -rf "$work"' EXIT
trap 'exit 130' HUP INT TERM
cd "$work" || exit 1
${LIMIT_SH}
go() {
  set -- --headless=new --disable-gpu --hide-scrollbars --no-first-run --no-default-browser-check \\
    --disable-extensions --disable-background-networking --disable-component-update --disable-sync --mute-audio \\
    --password-store=basic --use-mock-keychain \\
    --force-device-scale-factor=1 --virtual-time-budget=5000 "--user-data-dir=$work/profile" "$@"
  [ "$net" = on ] || set -- --proxy-server=http://127.0.0.1:9 '--proxy-bypass-list=<-loopback>' \\
    '--host-resolver-rules=MAP * ~NOTFOUND' --force-webrtc-ip-handling-policy=disable_non_proxied_udp "$@"
  lim "$budget" "$bin" "$@"
}
# A large document can exceed the DOM dump buffer even before its first
# screen is painted. Capture a single viewport without serialising the DOM.
if [ "$mode" = snapshot ]; then
  budget=40
  h=$max
  full=0
else
  budget=20
  go "--window-size=$w,800" --dump-dom "$page" > dom.html 2> err.txt; rc=$?
  [ "$rc" = 124 ] || [ "$rc" = 137 ] && exit 8
  h=$(sed -n 's/.*data-herdr-pv-h="\\([0-9][0-9]*\\)".*/\\1/p' dom.html | head -n 1)
  full=\${h:-0}; [ -n "$h" ] || h=2400
  [ "$h" -ge 200 ] || h=200
  [ "$h" -le "$max" ] || h=$max
fi
go "--window-size=$w,$h" "--screenshot=$work/shot.png" "$page" > /dev/null 2> err.txt; rc=$?
[ "$rc" = 124 ] || [ "$rc" = 137 ] && exit 8
[ -s shot.png ] || { tail -n 3 err.txt >&2; exit 9; }
mv shot.png "$out.$$" && mv "$out.$$" "$out" || exit 1
printf '%s %s %s\\n' "$w" "$h" "$full"
`;

// Render on the linked Unix computer. One bounded screenshot crosses the
// link, regardless of the size of the HTML. Never include browser diagnostics
// or paths in the reply. A second, smaller viewport handles dense images.
export const REMOTE_REPORT_SCRIPT = `
set -eu
umask 077
decode() { printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D; }
encode() { printf %s "$1" | base64 | tr -d '\\n'; }
p=$(decode "$1"); size=$2; width=$3; height=$4; net=$5
case "$size" in ''|*[!0-9]*) exit 2 ;; esac
[ "$size" -gt 0 ] && [ "$size" -le 536870912 ] || exit 2
[ -f "$p" ] && [ -r "$p" ] || exit 3
stage=$(mktemp -d /tmp/herdr-report.XXXXXXXX) || exit 1
trap 'rm -f "$stage/page.html" "$stage/shot.png"; rmdir "$stage"' EXIT
decode "$6" > "$stage/page.html"
prefix=$(wc -c < "$stage/page.html")
head -c "$size" < "$p" >> "$stage/page.html"
[ "$(wc -c < "$stage/page.html")" -eq "$((size + prefix))" ] || exit 11
draw() (
  set -- "$(encode "file://$stage/page.html")" "$(encode "$stage/shot.png")" "$width" "$height" "$net" snapshot
  ${RENDER_HTML_SCRIPT}
)
draw >/dev/null 2>&1 || exit $?
if [ "$(wc -c < "$stage/shot.png")" -gt 6000000 ]; then
  height=1024
  draw >/dev/null 2>&1 || exit $?
fi
[ "$(wc -c < "$stage/shot.png")" -le 6000000 ] || exit 12
base64 < "$stage/shot.png" | tr -d '\\n'
`;

/** The project a pushed file belongs to: its repository (a worktree counts as its repository), else its folder. */
export const PROJECT_SCRIPT = `
p=$(printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D)
real=$(realpath "$p" 2>/dev/null || readlink -f "$p" 2>/dev/null)
[ -n "$real" ] || exit 4
d=$(dirname "$real")
cd "$d" 2>/dev/null || exit 4
if c=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) && [ "\${c##*/}" = .git ]; then basename "$(dirname "$c")"
elif c=$(git rev-parse --show-toplevel 2>/dev/null); then basename "$c"
else basename "$d"; fi
printf '%s\\n' "$real"
`;

/**
 * Posts one file to the board from the machine it is on. The board has no login and a link is
 * untrusted text, so the file is opened once, what was opened is resolved to its real path, and
 * that same open file is what gets checked, copied and sent: a shortcut swapped in between changes
 * nothing. An automatic push fails closed on anything it can't prove.
 *
 * Arguments: path, address, hashes the board already has (space separated), all base64; the byte
 * limit; "auto" or "hand"; then base64 again: the real path the person agreed to ("hand"), the
 * space's folder, the linking session's folder and the pattern for private names ("auto").
 * Prints \`dup <sha256>\`, \`refused <reason>\`, or \`sent <sha256> <size> <status>\` and the reply.
 * Exit 3 unreadable, 4 missing, 7 no curl or hash tool, 10 too big, 11 empty, 12 board
 * unreachable, 13 no longer the file that was agreed to.
 */
export const PUSH_SCRIPT = `
set -u
umask 077
b64d() { printf %s "$1" | base64 -d 2>/dev/null || printf %s "$1" | base64 -D; }
resolve() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null; }
refuse() { echo "refused $1"; exit 0; }
kind() {
  case "$(printf %s "$1" | tr 'A-Z' 'a-z')" in
    *.png) echo png ;; *.jpg|*.jpeg) echo jpg ;; *.gif) echo gif ;; *.webp) echo webp ;; *.bmp) echo bmp ;;
    *.svg) echo svg ;; *.md|*.markdown) echo md ;; *.html|*.htm) echo html ;; *.pdf) echo pdf ;;
  esac
}
src=$(b64d "$1"); url=$(b64d "$2"); known=$(b64d "$3")
case "$4" in ''|*[!0-9]*) exit 2 ;; esac
mode=$5
[ -f "$src" ] || exit 4
[ -r "$src" ] || exit 3
command -v curl >/dev/null 2>&1 || exit 7
exec 9< "$src" || exit 3
if [ -e /proc/self/fd/9 ]; then
  real=$(readlink /proc/self/fd/9)
  facts=$(stat -L -c '%h %u' /proc/self/fd/9 2>/dev/null)
else
  real=$(resolve "$src")
  held=$(stat -f '%d %i %l %u' <&9 2>/dev/null)
  [ -n "$held" ] && [ "$held" = "$(stat -f '%d %i %l %u' "$real" 2>/dev/null)" ] && [ "$(resolve "$real")" = "$real" ] || refuse moved
  facts=\${held#* * }
fi
[ -n "$real" ] && [ -f "$real" ] || refuse moved
if [ "$mode" != auto ]; then
  [ "$real" = "$(b64d "$6")" ] || exit 13
else
  [ "\${facts%% *}" = 1 ] || refuse link
  [ "\${facts##* }" = "$(id -u)" ] || refuse owner
  printf '%s\\n' "$real" | tr '/' '\\n' | grep -Eiq -e "$(b64d "$9")"
  [ $? = 1 ] || refuse private
  type=$(kind "$real")
  [ -n "$type" ] && [ "$type" = "$(kind "$src")" ] || refuse kind
  home=$(cd "\${HOME:-/nonexistent}" 2>/dev/null && pwd -P)
  [ -n "$home" ] || refuse outside
  # Never the filesystem root, the home folder or anything above it.
  within() {
    [ -n "$1" ] && root=$(cd "$1" 2>/dev/null && pwd -P) || return 1
    [ "$root" != / ] || return 1
    case "$home/" in "$root"/*) return 1 ;; esac
    case "$real" in "$root"/*) return 0 ;; esac
    return 1
  }
  folder=$(b64d "$7"); cwd=$(b64d "$8")
  # The session's own folder counts only as a repository root: below the space's folder it adds nothing.
  within "$folder" || { within "$cwd" && [ -e "$root/.git" ]; } || refuse outside
fi
work=$(mktemp -d "\${TMPDIR:-/tmp}/herdr-push.XXXXXX") || exit 1
trap 'rm -rf "$work"' EXIT
trap 'exit 130' HUP INT TERM
head -c "$(($4 + 1))" <&9 > "$work/body" || exit 3
size=$(wc -c < "$work/body" | tr -d ' ')
[ "$size" -le "$4" ] || exit 10
[ "$size" -gt 0 ] || exit 11
if [ "$mode" = auto ]; then
  sig=$(head -c 12 "$work/body" | od -An -tx1 | tr -d ' \\n')
  case "$type:$sig" in
    png:89504e470d0a1a0a*|jpg:ffd8ff*|gif:474946383761*|gif:474946383961*|webp:52494646????????57454250|bmp:424d*|pdf:255044462d*) ;;
    svg:*|md:*|html:*)
      [ "$(LC_ALL=C tr -d '\\000' < "$work/body" | wc -c | tr -d ' ')" = "$size" ] && iconv -f UTF-8 -t UTF-8 "$work/body" >/dev/null 2>&1 || refuse content ;;
    *) refuse content ;;
  esac
  LC_ALL=C grep -aEq -e '-----BEGIN [A-Z0-9 ]*PRIVATE KEY' "$work/body"
  [ $? = 1 ] || refuse key
fi
if command -v sha256sum >/dev/null 2>&1; then hash=$(sha256sum < "$work/body" | cut -d' ' -f1)
elif command -v shasum >/dev/null 2>&1; then hash=$(shasum -a 256 < "$work/body" | cut -d' ' -f1)
else exit 7; fi
case " $known " in *" $hash "*) echo "dup $hash"; exit 0 ;; esac
status=$(curl -q -g -sS -m 60 -o "$work/reply" -w '%{http_code}' -X POST -H 'content-type: application/octet-stream' --data-binary "@$work/body" "$url") || exit 12
echo "sent $hash $size $status"
head -c 4000 "$work/reply"
`;

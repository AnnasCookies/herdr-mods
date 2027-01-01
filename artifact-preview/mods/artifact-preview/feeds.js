// What arrives from outside: the link records, what is still there, the board and pushes to it.
// Methods of the Preview view, mixed in by main.js; its state is set up in initFeeds().
import { appHome, checking, exec, notify, setShared, shared, spaces, window } from "herdr";
import { unlink } from "fs/promises";
import { Buffer } from "buffer";
import { CACHE_KEEP, LISTED, kindOf, fmtSize } from "./artifacts.js";
import { fileKey, normaliseStore } from "./review.js";
import { PROJECT_SCRIPT, PUSH_SCRIPT } from "./scripts.js";
import { onScreen } from "./kit.js";
import {
  LINK_RECORDS_SCRIPT, LINK_CHECK_SCRIPT, clean, isBoardUrl, nameOf, parseRecords, matchLinks, pushableLinks, arrivals, parseCheck,
} from "./links.js";
import {
  MAX_PUSH_BYTES, MAX_AUTO_BYTES, boardLimit, parseInventory, projectSlug, pushUrl, autoSafe, markdownBeside, pushWarnings, parsePush, remember, knownHashes, byHash, boardState, boardTitle,
  sensitive, PRIVATE_PART, REFUSED,
} from "./board.js";
import {
  NAME, CACHE, enc, sha1, PROMOTE_SCRIPT, runSh, secureCache, dirOf, boardHost, boardCachePath, frontTerminal, focusedFrom, spaceTerminals, liveTerminals, boards,
} from "./host.js";

const LINKS_MS = 4000;
const REMOTE_LINKS_MS = 10000;
const CHECK_MS = 15000;
const BOARD_MS = 30000;
const PUSH_CLAIM_MS = 120000;
const SKIPPED_KEEP = 20;
const decodeLine = (line) => Buffer.from(line, "base64").toString("utf8");

export const feeds = {
  /** What the link records, the board and pushes are up to. Kept apart so a test can set it up alone. */
  initFeeds() {
    this.front = null;            // the terminal in front, as frontTerminal() gives it
    this.records = new Map();     // machine → { sig, records, home, error, at, busy }
    this.checks = new Map();      // machine → { seen: Map<path, {size, mtime}|null>, key, at, busy }
    this.matched = { scope: "none", links: [], cwd: null };
    this.matchedKey = "";
    this.seenLinks = new Map();   // machine|terminal → newest link time seen
    this.newTargets = new Set();
    this.fresh = null;            // a link that arrived while something else was open
    this.boardItems = [];
    this.boardError = null;
    this.boardAt = 0;
    this.boardBusy = false;
    this.pushAsk = null;          // a push waiting for a yes
    this.pushing = false;
    this.autoBusy = false;
    this.autoTried = new Set();
    this.cursor = -1;
    this.trail = [];              // what Previous and Next step through
    this.trailAt = -1;
    this.wasShown = false;
  },

  /** The one timer. Nothing is asked of any machine while this copy is not being looked at. */
  tick(cx) {
    if (this.annotations || checking() || !onScreen(NAME)) { this.wasShown = false; return; }
    const back = !this.wasShown;
    this.wasShown = true;
    this.followFront(cx);
    this.refreshList(cx, back);
    this.refreshLinks(cx, back);
    if (this.tab === "board" && this.view === "list") this.refreshBoard(cx, back);
  },

  /** Notices that the focused terminal changed, and works its links out again. True when it did. */
  followFront(cx) {
    const front = frontTerminal(this.front);
    const key = `${front.machine ?? ""}|${front.address ?? ""}|${front.cwd ?? ""}|${front.harness ?? ""}|${front.space ?? ""}`;
    const changed = key !== this.frontKey;
    this.front = front;
    this.frontKey = key;
    if (changed) {
      this.cursor = -1;
      this.fresh = null;
      this.newTargets = new Set();
      this.takeLinks(cx);
    }
    return changed;
  },

  feed(machine) {
    const key = machine ?? "";
    if (!this.records.has(key)) this.records.set(key, { sig: "", records: [], home: null, error: null, at: 0, busy: false, read: false });
    return this.records.get(key);
  },

  /** Spaces switched to push their new links by themselves, as `machine/space` → since when. */
  autoSpaces() {
    const origin = boardHost();
    const saved = shared(`${NAME}.autopush`);
    // Old grants did not identify a destination. A manual push must never revive them.
    return origin && saved?.origin === origin && saved.spaces && typeof saved.spaces === "object" ? saved.spaces : {};
  },

  autoKey(space) {
    return space ? `${space.machine ?? ""}/${space.id}` : null;
  },

  refreshLinks(cx, force) {
    if (checking() || !onScreen(NAME)) return;
    const wanted = new Set([this.front?.machine ?? null]);
    const auto = this.autoSpaces();
    for (const space of spaces()) if (auto[this.autoKey(space)]) wanted.add(space.machine ?? null);
    for (const machine of wanted) this.readLinks(cx, machine, force);
  },

  /** One machine's records. Each machine has its own flight, so a slow one holds up no other. */
  readLinks(cx, machine, force) {
    const feed = this.feed(machine);
    if (feed.busy || (!force && Date.now() - feed.at < (machine ? REMOTE_LINKS_MS : LINKS_MS))) return;
    feed.busy = true;
    cx.spawn(async (cx) => {
      let changed = false;
      try {
        const r = await runSh(LINK_RECORDS_SCRIPT, [feed.sig], machine, 15000, "links");
        if (r.code !== 0) throw new Error(r.code === 3 ? "The links folder can't be read" : clean(r.stderr, 160) || `exit ${r.code}`);
        const found = parseRecords(r.stdout, decodeLine, boards());
        if (!found) throw new Error("The links folder gave an unreadable answer");
        changed = Boolean(feed.error) || !feed.read || !found.same;
        if (!found.same) Object.assign(feed, { sig: found.sig, records: found.records, home: found.home ?? null });
        feed.error = null;
        feed.read = true;
      } catch (e) {
        const message = `Couldn't read links${machine ? ` on ${machine}` : ""}: ${clean(e instanceof Error ? e.message : String(e), 160)}`;
        changed = feed.error !== message;
        feed.error = message;
        feed.read = true;
      } finally {
        feed.at = Date.now();
        feed.busy = false;
      }
      if (changed) {
        this.takeLinks(cx);
        cx.notify();
      }
      this.checkLinks(cx, machine);
      this.autoPush(cx, machine);
    });
  },

  /** Matches the records to the terminal in front, and acts on anything new. */
  takeLinks(cx) {
    const front = this.front;
    if (!front) return;
    const feed = this.feed(front.machine);
    this.matched = matchLinks(feed.records, front);
    if (!feed.read) return;
    const key = `${front.machine ?? ""}|${front.address ?? ""}`;
    const found = arrivals(this.matched.links, this.seenLinks.get(key));
    this.seenLinks.set(key, found.seen);
    if (!found.arrivals.length) return;
    for (const link of found.arrivals) this.newTargets.add(link.target);
    const newest = found.arrivals[0];
    const mine = this.matched.scope === "terminal" || this.matched.scope === "folder";
    // Unsaved words are never thrown away for a new file, follow or not.
    const busy = Boolean(this.annotations || this.composer || this.editing);
    if (mine && !busy && shared(`${NAME}.follow`) === true) {
      this.openLink(newest, cx);
    } else {
      this.fresh = { link: newest, machine: front.machine };
      cx.notify();
    }
  },

  /** Which linked files are still there, for the rows and for what may be pushed. */
  checkLinks(cx, machine, force = false) {
    const key = machine ?? "";
    if (!this.checks.has(key)) this.checks.set(key, { seen: new Map(), key: "", at: 0, busy: false });
    const check = this.checks.get(key);
    const paths = [...new Set(this.feed(machine).records.flatMap((r) => r.links.map((l) => l.path)).filter(Boolean))].slice(0, 400);
    const wanted = paths.join("\n");
    if (check.busy || !paths.length || (!force && wanted === check.key && Date.now() - check.at < CHECK_MS)) return;
    check.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await runSh(LINK_CHECK_SCRIPT, [enc(`${wanted}\n`)], machine, 15000, "check-links");
        if (r.code !== 0) return;
        const seen = parseCheck(r.stdout, paths);
        const changed = JSON.stringify([...seen]) !== JSON.stringify([...check.seen]);
        check.seen = seen;
        check.key = wanted;
        if (changed) { cx.notify(); this.autoPush(cx, machine); }
      } catch (e) {
        // The rows stay as they were: unknown is not the same as gone, and opening says which.
        console.log(`${NAME}: couldn't check linked files: ${e}`);
      } finally {
        check.at = Date.now();
        check.busy = false;
      }
    });
  },

  fileInfo(machine, path) {
    return this.checks.get(machine ?? "")?.seen.get(path);
  },

  openLink(link, cx) {
    const machine = link.url ? null : this.front?.machine ?? null;
    this.trail = this.matched.links.map((l) => ({
      path: l.url ? boardCachePath(l.url) : l.path,
      url: l.url ?? null,
      machine: l.url ? null : this.front?.machine ?? null,
      title: l.label,
      from: focusedFrom(),
    }));
    this.trailAt = this.matched.links.findIndex((l) => l.target === link.target);
    this.newTargets.delete(link.target);
    this.open({ path: link.url ? boardCachePath(link.url) : link.path, url: link.url ?? null, machine, title: link.label, from: focusedFrom() }, cx);
  },

  /** Opens a row of a list, remembering its neighbours for Previous and Next. */
  openFrom(targets, at, cx) {
    this.trail = targets;
    this.trailAt = at;
    this.open(targets[at], cx);
  },

  step(delta, cx) {
    const next = this.trailAt + delta;
    if (next < 0 || next >= this.trail.length) return;
    this.trailAt = next;
    this.open(this.trail[next], cx);
  },

  showList(cx, tab = null) {
    if (this.editing) this.exitEditMode(cx);
    this.view = "list";
    this.transfer = null;
    this.reportConfirm = false;
    this.limitOpen = false;
    if (tab) this.tab = tab;
    // The list marks what is new on its rows, so the notice has been answered.
    if (this.tab === "links") this.fresh = null;
    this.cursor = -1;
    this.keys?.focus();
    this.followFront(cx);
    this.refreshList(cx, false);
    this.refreshLinks(cx, false);
    if (this.tab === "board") this.refreshBoard(cx, false);
    cx.notify();
  },

  showTab(tab, cx) {
    this.tab = tab;
    this.cursor = -1;
    this.keys?.focus();
    if (tab === "browse") this.openBrowse(cx);
    if (tab === "board") this.refreshBoard(cx, true);
    if (tab === "recent") this.refreshList(cx, true);
    if (tab === "links") this.refreshLinks(cx, true);
    cx.notify();
  },

  refreshBoard(cx, force) {
    if (checking() || this.boardBusy || !onScreen(NAME) || (!force && Date.now() - this.boardAt < BOARD_MS)) return;
    const host = boardHost();
    if (!host) return;
    this.boardBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("curl", ["-q", "-g", "-sS", "-f", "-m", "10", "--max-filesize", "6000000", `${host}/api/list`], { cwd: appHome(), timeout: 15000 });
        if (r.code !== 0) throw new Error(clean(r.stderr, 160) || `curl exit ${r.code}`);
        const items = parseInventory(r.stdout, host);
        if (!items) throw new Error("its list wasn't understood");
        this.boardItems = items;
        this.boardError = null;
      } catch (e) {
        this.boardError = `Can't read the board at ${host}: ${clean(e instanceof Error ? e.message : String(e), 160)}. Check the connection, then read it again.`;
      } finally {
        this.boardAt = Date.now();
        this.boardBusy = false;
        cx.notify();
      }
    });
  },

  boardTargets(items) {
    return items.map((item) => ({ path: boardCachePath(item.url), url: item.url, machine: null, title: boardTitle(item.name), from: focusedFrom() }));
  },

  /** A board file, copied here to be looked at. Read again each open: a page can be rewritten in place. */
  async fetchBoard(url, path) {
    if (!isBoardUrl(url, boards())) throw new Error("That address isn't on the configured board");
    await secureCache("board");
    const part = `${path}.${sha1(`${Date.now()}:${Math.random()}`).slice(0, 8)}.part`;
    try {
      const limit = boardLimit(kindOf(path), this.htmlLimitMiB());
      const r = await exec("curl", ["-q", "-g", "-sS", "-f", "-m", "90", "--max-filesize", String(limit), "-o", part, url], { cwd: appHome(), timeout: 95000 });
      if (r.code === 22) throw new Error("It isn't on the board any more");
      if (r.code === 63) throw new Error(`Board download exceeds ${fmtSize(limit)}. Check the file limit or open it in your browser.`);
      if (r.code !== 0) throw new Error(`Can't fetch it from the board: ${clean(r.stderr, 160) || `curl exit ${r.code}`}`);
      const moved = await runSh(PROMOTE_SCRIPT, [enc(part), enc(path)], null, 10000, "promote");
      if (moved.code !== 0) throw new Error("Couldn't keep the board's copy");
      this.prune(`${appHome()}/${CACHE}/board`, CACHE_KEEP);
    } finally {
      await unlink(part).catch(() => {});
    }
  },

  ledger() {
    const saved = shared(`${NAME}.pushed`);
    return Array.isArray(saved) ? saved : [];
  },

  told() {
    const host = boardHost();
    return Boolean(host) && shared(`${NAME}.board.told`) === host;
  },

  /** How the open file stands on the board, from what was pushed here and what it is now. */
  openState() {
    const c = this.current;
    const s = this.shown;
    if (!c) return null;
    if (c.url) return { state: "same", url: c.url };
    return boardState(this.ledger(), boardHost(), { machine: c.machine, path: c.path, size: s?.size, mtime: s?.mtime });
  },

  canPush() {
    const s = this.shown;
    return Boolean(boardHost() && this.current && !this.current.url && s && !s.loading && !s.error && s.kind !== null && s.size > 0
      && !(window()?.platform === "windows" && !this.current.machine));
  },

  /** The Push button. Anything the person ought to hear is said first and waits for a yes. */
  push(cx) {
    if (!this.canPush() || this.pushing) return;
    const s = this.shown;
    const c = this.current;
    const file = { path: c.path, machine: c.machine ?? null, size: s.size, mtime: s.mtime };
    const relative = s.kind === "html" ? s.refs?.relative ?? 0 : s.kind === "markdown" ? markdownBeside(s.text) : 0;
    this.askPush(cx, file, { key: this.currentKey(), kind: s.kind, relative });
  },

  /** By hand, a file automatic push left alone: it always asks, and says why it was left. */
  pushSkipped(cx, entry) {
    if (this.pushing) return;
    const file = { path: entry.path, machine: entry.machine, size: entry.size, mtime: entry.mtime };
    this.askPush(cx, file, { key: "hand", kind: kindOf(entry.path), why: `Automatic push left it because ${REFUSED[entry.reason] ?? "it couldn't be checked"}.` });
  },

  /** Finds the file really meant, on its machine, then asks or pushes. */
  askPush(cx, file, { key, kind, relative = 0, why = null }) {
    const origin = boardHost();
    if (!origin) return;
    const seq = (this.askSeq = (this.askSeq ?? 0) + 1);
    this.pushAsk = null;
    cx.spawn(async (cx) => {
      const { project, real, error } = await this.projectFor(file);
      if (seq !== this.askSeq || boardHost() !== origin) return;
      if (error) {
        notify({ title: "Couldn't push to the board", body: error, level: "error", timeout: 6000 });
        return;
      }
      const warnings = [...(why ? [why] : []), ...pushWarnings({ path: file.path, real, kind, relative, told: this.told() })];
      const limit = boardLimit(kind, this.htmlLimitMiB());
      if (file.size > limit) {
        notify({ title: "Too large for the board", body: `This file is ${fmtSize(file.size)}. The limit is ${fmtSize(limit)}.`, level: "warning", timeout: 6000 });
        return;
      }
      if (kind === "html" && file.size > MAX_PUSH_BYTES) {
        warnings.push(`Share the full ${fmtSize(file.size)} report, including any embedded data? Anyone with board access can read it.`);
      }
      if (!warnings.length) { this.doPush(cx, file, project, real, origin); return; }
      this.pushAsk = { key, file, warnings, project, real, origin, limit: Math.min(limit, file.size || MAX_PUSH_BYTES) };
      cx.notify();
    });
  },

  async projectFor(file) {
    try {
      const r = await runSh(PROJECT_SCRIPT, [enc(file.path)], file.machine, 10000);
      const [name, ...rest] = r.stdout.split("\n");
      const real = rest.join("\n").replace(/\n$/, "");
      if (r.code === 0 && real) return { project: projectSlug(name), real };
      return { error: "Couldn't find the file on its machine" };
    } catch (e) {
      return { error: `Couldn't find the file: ${e instanceof Error ? e.message : String(e)}` };
    }
  },

  /**
   * Sends one file from the machine it is on. The script copies it, hashes the copy and skips bytes
   * the board already has. `how` is `{ real }` for a push the person agreed to, or
   * `{ auto, folder, cwd }`, which the script may refuse. Returns the board address, `{ refused }`,
   * or throws what to tell the person.
   */
  async sendToBoard(file, project, max, how) {
    const host = boardHost();
    if (!host) throw new Error("No board configured");
    if (how.origin !== host) return null;
    const claims = { ...(shared(`${NAME}.pushing`) ?? {}) };
    const claim = `${file.machine ?? ""}\n${file.path}`;
    if (Date.now() - (claims[claim] ?? 0) < PUSH_CLAIM_MS) return null;
    setShared(`${NAME}.pushing`, { ...claims, [claim]: Date.now() });
    try {
      const name = project || (await this.projectFor(file)).project || dirOf(file.path).split("/").at(-1);
      // Recheck after resolving the project. An earlier file in this queue can take a while.
      if (boardHost() !== host || (how.auto && (!this.told() || this.autoSpaces()[how.key] !== how.since))) return null;
      const r = await runSh(
        PUSH_SCRIPT,
        [enc(file.path), enc(pushUrl(host, name, file.path)), enc(knownHashes(this.ledger(), host).join(" ")), String(max),
          how.auto ? "auto" : "hand", enc(how.real ?? ""), enc(how.folder ?? ""), enc(how.cwd ?? ""), enc(PRIVATE_PART)],
        file.machine,
        90000,
      );
      const why = { 3: "No permission to read it", 4: "It isn't there any more", 7: "curl and a SHA-256 tool are needed on that machine", 10: `Too big for the board (over ${fmtSize(max)})`, 11: "The file is empty", 12: "Can't reach the board", 13: "The shortcut now points somewhere else: push again to check it" };
      if (r.code !== 0) throw new Error(why[r.code] ?? (clean(r.stderr, 160) || `exit ${r.code}`));
      const done = parsePush(r.stdout, host);
      if (done.error) throw new Error(done.error);
      if (done.refused) return { refused: done.refused };
      const hash = done.dup ?? done.hash;
      const url = done.url ?? byHash(this.ledger(), host, hash)?.url;
      setShared(`${NAME}.pushed`, remember(this.ledger(), {
        board: host, hash, url, path: file.path, machine: file.machine, size: file.size, mtime: file.mtime, at: Date.now(),
      }));
      this.unskip(file);
      return { url, already: Boolean(done.dup) };
    } finally {
      const left = { ...(shared(`${NAME}.pushing`) ?? {}) };
      delete left[claim];
      setShared(`${NAME}.pushing`, left);
    }
  },

  /** What automatic push left alone, for the Board view. */
  skipped() {
    const list = shared(`${NAME}.skipped`);
    return Array.isArray(list) ? list : [];
  },

  skip(file, reason) {
    const rest = this.skipped().filter((e) => !(e.path === file.path && e.machine === file.machine));
    setShared(`${NAME}.skipped`, [{ ...file, reason }, ...rest].slice(0, SKIPPED_KEEP));
  },

  unskip(file) {
    const list = this.skipped();
    const rest = list.filter((e) => !(e.path === file.path && e.machine === file.machine));
    if (rest.length !== list.length) setShared(`${NAME}.skipped`, rest);
  },

  /** Keeps the entry, so the same file isn't tried and reported again. */
  dismissSkipped(cx, entry) {
    setShared(`${NAME}.skipped`, this.skipped().map((e) => (e.path === entry.path && e.machine === entry.machine ? { ...e, dismissed: true } : e)));
    cx.notify();
  },

  doPush(cx, file, project, real, origin, limit = MAX_PUSH_BYTES) {
    if (!origin || origin !== boardHost()) return;
    this.pushAsk = null;
    this.pushing = true;
    setShared(`${NAME}.board.told`, boardHost());
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const max = Math.min(limit, boardLimit(kindOf(file.path), this.htmlLimitMiB()));
        const sent = await this.sendToBoard(file, project, max, { real, origin });
        if (sent) notify({ title: sent.already ? "Already on the board" : "On the board", body: sent.url, level: "success", timeout: 3500 });
        this.boardAt = 0;
      } catch (e) {
        notify({ title: "Couldn't push to the board", body: e instanceof Error ? e.message : String(e), level: "error", timeout: 6000 });
      } finally {
        this.pushing = false;
        cx.notify();
      }
    });
  },

  /** A one-off push does not grant permission to publish future files. */
  toggleAuto(cx) {
    const origin = boardHost();
    const space = spaces().find((s) => s.id === this.front?.space);
    const key = this.autoKey(space);
    if (!origin || !key) return;
    const saved = { ...this.autoSpaces() };
    if (saved[key]) {
      delete saved[key];
      setShared(`${NAME}.autopush`, { origin, spaces: saved });
      this.pushAsk = null;
    } else {
      this.pushAsk = { key: "auto", auto: key, origin,
        warnings: [`Share new files from ${clean(space.name || space.id, 60)} automatically? Anyone who can reach the board can read them.`] };
    }
    cx.notify();
  },

  confirmPush(cx, ask) {
    if (!ask || ask !== this.pushAsk) return;
    this.pushAsk = null;
    cx.notify();
    if (!ask.origin || ask.origin !== boardHost()) return;
    if (ask.auto) {
      const space = spaces().find((s) => s.id === this.front?.space);
      if (ask.auto !== this.autoKey(space)) return;
      setShared(`${NAME}.board.told`, ask.origin);
      setShared(`${NAME}.autopush`, { origin: ask.origin, spaces: { ...this.autoSpaces(), [ask.auto]: Date.now() } });
    } else if (ask.key === "hand" || ask.key === this.currentKey()) {
      this.doPush(cx, ask.file, ask.project, ask.real, ask.origin, ask.limit);
    }
  },

  /** Links that arrived in a switched-on space since it was switched on, one at a time. */
  autoPush(cx, machine) {
    if (this.autoBusy || checking() || !this.told()) return;
    const origin = boardHost();
    const auto = this.autoSpaces();
    const ledger = this.ledger();
    const queue = [];
    for (const space of spaces()) {
      const key = this.autoKey(space);
      const since = auto[key];
      if (!Number.isSafeInteger(since) || since <= 0 || (space.machine ?? null) !== (machine ?? null)) continue;
      const links = pushableLinks(this.feed(machine).records, { ...spaceTerminals(space), live: liveTerminals(machine) });
      for (const link of links) {
        const info = link.path ? this.fileInfo(machine, link.path) : null;
        if (!info || link.at <= since) continue;
        const file = { path: link.path, machine: machine ?? null, size: info.size, mtime: info.mtime };
        if (this.skipped().some((e) => e.path === file.path && e.machine === file.machine && e.size === file.size && e.mtime === file.mtime)) continue;
        if (!autoSafe(link.path, info.size)) {
          if (sensitive(link.path) && LISTED.has(kindOf(link.path))) { this.skip(file, "private"); cx.notify(); }
          continue;
        }
        const tried = `${machine ?? ""}|${link.path}|${info.size}|${info.mtime}`;
        if (this.autoTried.has(tried) || boardState(ledger, boardHost(), file)?.state === "same") continue;
        this.autoTried.add(tried);
        queue.push({ file, how: { auto: true, origin, key, since, folder: space.folder ?? null, cwd: link.cwd ?? null } });
      }
    }
    if (!queue.length) return;
    this.autoBusy = true;
    cx.spawn(async (cx) => {
      for (const { file, how } of queue) {
        try {
          const sent = await this.sendToBoard(file, null, MAX_AUTO_BYTES, how);
          if (sent?.refused) this.skip(file, sent.refused);
        } catch (e) {
          notify({ title: `Couldn't push ${clean(nameOf(file.path), 60)}`, body: e instanceof Error ? e.message : String(e), level: "error", timeout: 6000 });
        }
        cx.notify();
      }
      this.autoBusy = false;
    });
  },

  reviewStore() {
    return normaliseStore(shared(`${NAME}.reviews`));
  },

  saveReviewStore(store) {
    setShared(`${NAME}.reviews`, store);
  },

  currentKey() {
    return this.current ? fileKey(this.current.machine ?? null, this.current.path) : null;
  },

  effectiveSession(store = this.reviewStore()) {
    const key = this.currentKey();
    if (!key) return null;
    const saved = store.sessions[key];
    if (saved) {
      return {
        ...saved,
        from: this.current?.from ?? saved.from ?? null,
      };
    }
    return {
      file: { path: this.current.path, machine: this.current.machine ?? null, kind: this.shown?.kind ?? kindOf(this.current.path) },
      from: this.current.from ?? null,
      target: null,
      items: [],
      draft: null,
      sent: [],
      updatedAt: "",
    };
  },
};

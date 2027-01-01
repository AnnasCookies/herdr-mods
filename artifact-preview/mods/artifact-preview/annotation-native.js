// Herdr owns the window, pointer and keyboard. Only explicit actions talk to the
// local file helper. Neither drafts nor pasted pictures go in Herdr shared state.
import { ScrollHandle, TextareaState } from "gpui-base";
import { home, pickFiles, pickFolder, notify } from "herdr";
import { annotationTask, dropSheet } from "./annotation-launch.js";
import { clamp, moveMark, palette } from "./annotation-model.js";
import { zoomPage } from "./annotation-geometry.js";
import { clean, nameOf } from "./links.js";

const SHORTCUTS = { v: "select", h: "hand", p: "pin", r: "box", a: "arrow", d: "pen", t: "text" };
const ink = {
  fontFamily: "system-ui",
  fontSize: "22px",
  fontWeight: "400",
  fontStyle: "normal",
  textDecoration: "none",
  color: "#202435",
  textAlign: "left",
};
const id = () => "mark-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
const shown = (m, filter) => filter === "all" || (filter === "resolved") === m.resolved;

export function annotate(view, cx) {
  if (view.annotations) return;
  const n = new NativeReview(view);
  view.annotations = n;
  view.keys?.focus();
  if (view.shown.kind === "html" && view.htmlMode !== "visual") view.setHtmlMode("visual", cx);
  n.load(cx);
}

export class NativeReview {
  constructor(view) {
    this.view = view;
    this.width = view.bodyWidth;
    this.height = view.bodyHeight;
    this.surface = ["text", "markdown"].includes(view.shown.kind) ? "document" : "picture";
    this.zoom = ["pdf", "html", "markdown", "text"].includes(view.shown.kind) ? "width" : "fit";
    // Keep the inspected detail in view when the note list changes the
    // available width. Never transfer a position to another page or file.
    if (view.shown.image && view.viewport?.pan?.src === view.shown.image && this.surface === "picture") {
      this.zoom = view.viewport.zoom;
      this.pan = { ...view.viewport.pan, page: this.page, surface: this.surface };
    }
    this.state = null;
    this.tool = "pin";
    this.colour = palette[0];
    this.style = { ...ink };
    this.size = 3;
    this.selected = null;
    this.filter = "all";
    this.rail = view.width >= 660;
    this.busy = null;
    this.back = [];
    this.forward = [];
    this.listScroll = ScrollHandle.new();
    this.field = TextareaState.new({ placeholder: "Add a comment or paste a screenshot…", rows: 3 });
    this.field.set_soft_wrap(true);
    this.field.on("change", (_, cx) => {
      if (!this.active || this.busy || !this.mark || this.setting) return;
      const text = this.field.value();
      if (text.length > 4000) {
        this.setValue(text.slice(0, 4000));
        this.error = "Each note can hold 4,000 characters.";
      }
      const value = text.slice(0, 4000);
      if (this.mark.text !== value) this.patch({ text: value }, cx, "typing");
    });
    this.field.on("focus", () => {
      this.typing = true;
    });
    this.field.on("blur", () => {
      this.typing = false;
      this.group = null;
    });
    this.field.on("paste_other", (_, cx) => this.attachment(cx, "paste"));
    this.field.on("submit", (_, cx) => this.done(cx));
  }

  get page() {
    return this.view.shown?.kind === "pdf" ? this.view.pdfPage : 1;
  }
  get active() {
    return this.view.annotations === this;
  }
  get mark() {
    return this.state?.marks.find((m) => m.id === this.selected);
  }
  get dirty() {
    return this.state !== this.saved && Boolean(this.state);
  }
  get compact() {
    return this.view.width < 660;
  }
  get visible() {
    return this.state?.marks.filter((m) => shown(m, this.filter)) ?? [];
  }
  get reference() {
    return this.view.current.url ? clean(nameOf(this.view.current.url), 160) : this.view.current.path;
  }

  dispose() {
    if (!this.active) return;
    if (this.view.viewport && this.pan?.src && this.pan.src === this.view.shown.image && this.surface === "picture") {
      this.view.viewport.zoom = this.zoom;
      this.view.viewport.pan = this.pan;
    }
    this.view.annotations = null;
    this.field.release();
    this.listScroll.release();
    if (this.picture) void dropSheet(this.picture);
  }

  setValue(next) {
    if (this.field.value() === next) return;
    this.setting = true;
    try {
      this.field.set_value(next);
    } finally {
      this.setting = false;
    }
  }

  // A late task may complete after another view has opened. Never write its response into that view.
  run(cx, label, fn) {
    if (this.busy || !this.active) return;
    this.busy = label;
    this.ask = null;
    this.drag = null;
    this.error = null;
    this.field.blur();
    cx.notify();
    cx.spawn(async (task) => {
      try {
        await fn(task);
      } catch (e) {
        if (this.active) this.error = clean(e?.message || "The annotation action failed.", 230);
      } finally {
        if (this.active) {
          this.busy = null;
          task.notify();
        }
      }
    });
  }

  load(cx) {
    this.run(cx, "Opening review…", async () => {
      const reply = await annotationTask(this.view, { op: "load" });
      if (!this.active) return;
      this.tag = reply.tag;
      this.state = { ...reply.state, view: this.surface };
      this.saved = this.state;
      this.selected = null;
      this.setValue("");
      this.back = [];
      this.forward = [];
      this.group = null;
      this.browserOpen = false;
      this.status = reply.saved ? "Saved locally" : "Local review";
      if (this.surface === "document" && !this.picture) {
        const sheet = await annotationTask(this.view, { op: "text" });
        if (this.active) this.picture = sheet;
        else await dropSheet(sheet);
      }
    });
  }

  async persist() {
    const state = this.state;
    const answer = await annotationTask(this.view, { op: "save", tag: this.tag, state });
    this.tag = answer.tag;
    this.saved = state;
    this.status = "Saved locally";
  }

  save(cx, after = null) {
    this.run(cx, "Saving…", async (task) => {
      await this.persist();
      if (!this.active) return;
      if (after === "exit") {
        this.dispose();
        task.notify();
        return;
      }
      if (after === "browser") await this.launchBrowser();
      else notify({ title: "Annotations saved locally", level: "success", timeout: 1800 });
    });
  }

  async launchBrowser() {
    await annotationTask(this.view, null);
    this.browserOpen = true;
  }

  request(action, cx) {
    if (this.busy) return;
    this.field.blur();
    this.view.keys?.focus();
    this.drag = null;
    if (action === "copy") {
      this.ask = action;
      cx.notify();
      return;
    }
    if (this.dirty && action !== "send") {
      this.ask = action;
      cx.notify();
      return;
    }
    if (action === "exit") {
      this.dispose();
      cx.notify();
    }
    if (action === "reload") this.load(cx);
    if (action === "browser") this.run(cx, "Opening browser…", () => this.launchBrowser());
    if (action === "send") {
      this.ask = "send";
      this.recipient = null;
      cx.notify();
    }
  }

  exportCopy(cx, downloads = false) {
    this.run(cx, "Preparing copy…", async () => {
      const folder = downloads
        ? `${home()}/Downloads`
        : await pickFolder({ prompt: "Save an annotated HTML copy in this folder" });
      if (!folder || !this.active) return;
      const result = await annotationTask(this.view, { op: "export", tag: this.tag, state: this.state, folder });
      if (this.active)
        notify({ title: "Annotated copy saved", body: clean(result.path, 240), level: "success", timeout: 6000 });
    });
  }

  send(cx) {
    const recipient = this.recipient;
    if (!recipient || this.ask !== "send") return;
    this.run(cx, "Sending review…", async () => {
      await annotationTask(
        this.view,
        { op: "send", tag: this.tag, state: this.state, address: recipient.address },
        recipient,
      );
      if (this.active) notify({ title: "Review sent to " + recipient.address, level: "success", timeout: 3500 });
    });
  }

  attachment(cx, op, path = null) {
    if (!this.state || this.busy || this.ask) return;
    const target = this.mark;
    if (target?.images.length >= 5) {
      this.error = "A note can have up to five screenshots.";
      cx.notify();
      return;
    }
    this.run(cx, op === "paste" ? "Reading screenshot…" : "Attaching picture…", async (task) => {
      const source =
        op === "attach" ? (path ?? (await pickFiles({ prompt: "Choose a screenshot", multiple: false }))?.[0]) : null;
      if (!this.active || (op === "attach" && !source)) return;
      const { image } = await annotationTask(this.view, { op, tag: this.tag, path: source, state: this.state });
      if (!this.active) return;
      if (!/^[a-f0-9]{64}\.png$/.test(image)) throw new Error("Could not read the screenshot.");
      if (target)
        this.commit(
          this.state.marks.map((m) => (m.id === target.id ? { ...m, images: [...m.images, image] } : m)),
          target.id,
          task,
        );
      else this.note(task, image);
    });
  }

  note(cx, image = null) {
    this.add(
      {
        id: id(),
        type: "note",
        page: this.page,
        surface: this.surface,
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        text: "",
        images: image ? [image] : [],
        resolved: false,
        size: this.size,
        colour: this.colour,
      },
      cx,
    );
  }

  commit(marks, selected, cx, group = null) {
    if (!this.active) return;
    if (!group || group !== this.group) {
      this.back.push(this.state);
      if (this.back.length > 60) this.back.shift();
    }
    this.group = group;
    this.forward = [];
    this.state = { ...this.state, marks };
    if (this.selected !== selected) this.select(selected, cx);
    else cx.notify();
  }
  undo(cx, redo = false) {
    const from = redo ? this.forward : this.back;
    if (!from.length || this.busy) return;
    (redo ? this.back : this.forward).push(this.state);
    this.group = null;
    this.drag = null;
    this.state = from.pop();
    this.select(this.mark?.id ?? null, cx);
  }
  add(mark, cx) {
    if (this.state.marks.length >= 200) {
      this.error = "The review already has 200 annotations.";
      cx.notify();
      return;
    }
    this.commit([...this.state.marks, mark], mark.id, cx);
    if (mark.type !== "pen" && mark.type !== "arrow") this.field.focus();
    else if (this.compact) this.rail = false;
  }
  replace(mark, cx) {
    this.commit(
      this.state.marks.map((m) => (m.id === mark.id ? mark : m)),
      mark.id,
      cx,
    );
  }
  patch(changes, cx, group = null) {
    if (!this.mark || this.busy) return;
    this.commit(
      this.state.marks.map((m) => (m.id === this.selected ? { ...m, ...changes } : m)),
      this.selected,
      cx,
      group,
    );
  }
  remove(cx) {
    if (this.mark && !this.busy)
      this.commit(
        this.state.marks.filter((m) => m.id !== this.selected),
        null,
        cx,
      );
  }
  duplicate(cx) {
    if (this.mark) this.add({ ...moveMark(this.mark, 0.025, 0.025), id: id(), resolved: false }, cx);
  }
  select(next, cx, jump = false) {
    this.selected = next;
    this.group = null;
    this.drag = null;
    const m = this.mark;
    this.setValue(m?.text || "");
    if (m) {
      if (!shown(m, this.filter)) this.filter = "all";
      this.colour = m.colour;
      this.size = m.size;
      if (m.style) this.style = { ...ink, ...m.style };
      if (jump) {
        this.revealId = m.id;
        if (this.page !== m.page) this.view.stepPage(m.page - this.page, cx);
      }
      this.rail = true;
      const at = this.visible.findIndex((item) => item.id === m.id);
      if (at >= 0) this.listScroll.scroll_to_item(at);
    } else this.field.blur();
    cx.notify();
  }
  done(cx) {
    this.select(null, cx);
    this.view.keys?.focus();
    if (this.compact) this.rail = false;
  }
  choose(tool, cx) {
    this.tool = tool;
    this.done(cx);
  }
  setColour(colour, cx) {
    this.colour = colour;
    this.patch({ colour }, cx);
    cx.notify();
  }
  setSize(value, cx) {
    this.size = clamp(value, 1, 12);
    this.patch({ size: this.size }, cx);
    cx.notify();
  }
  format(key, value, cx) {
    this.style = { ...this.style, [key]: value };
    if (this.mark?.type === "text") this.patch({ style: this.style }, cx);
    cx.notify();
  }
  scale(factor, cx, anchor = null) {
    const natural = (this.picture ?? this.view.shown)?.natural;
    if (this.busy || this.drag || !zoomPage(this, natural, factor, anchor)) return;
    cx.notify();
  }
  key(e, cx) {
    if (this.busy) return;
    const key = String(e.key).toLowerCase();
    const cmd = e.modifiers?.control || e.modifiers?.platform;
    if (this.ask) {
      if (key === "escape") {
        this.ask = null;
        cx.notify();
      } else return;
    } else if (key === "escape") {
      if (this.drag) {
        this.drag = null;
        cx.notify();
      } else if (this.selected) this.done(cx);
      else if (this.rail && this.compact) {
        this.rail = false;
        cx.notify();
      } else this.request("exit", cx);
    } else if (!this.state) return;
    else if (cmd && key === "s") this.save(cx);
    else if (cmd && key === "enter") this.done(cx);
    else if (this.typing) return;
    else if (cmd && key === "v") this.attachment(cx, "paste");
    else if (cmd && (key === "z" || key === "y")) this.undo(cx, key === "y" || e.modifiers.shift);
    else if (cmd || e.modifiers?.alt) return;
    else if (SHORTCUTS[key]) this.choose(SHORTCUTS[key], cx);
    else if (this.mark && (key === "backspace" || key === "delete")) this.remove(cx);
    else if (this.mark && ["left", "right", "up", "down"].includes(key)) {
      const amount = e.modifiers?.shift ? 10 : 1;
      const box = this.pan?.box;
      const dx = Number(key === "right") - Number(key === "left");
      const dy = Number(key === "down") - Number(key === "up");
      this.patch(
        moveMark(this.mark, (dx * amount) / (box?.w || this.width), (dy * amount) / (box?.h || this.height)),
        cx,
        "nudge",
      );
    } else if (key === "+" || key === "=") this.scale(1.25, cx);
    else if (key === "-") this.scale(0.8, cx);
    else if (key === "f") {
      this.zoom = "fit";
      cx.notify();
    } else return;
    cx.stop_propagation();
  }
}

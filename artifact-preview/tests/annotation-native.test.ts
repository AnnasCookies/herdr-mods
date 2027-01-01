import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Let the real native controller handle input with a private, synthetic GPUI context.
// An action that starts the optional browser is recorded separately from native file actions.
const src = join(import.meta.dir, "..", "mods", "artifact-preview");
const dir = mkdtempSync(join(tmpdir(), "review-native-"));
for (const name of ["annotation-model", "annotation-geometry", "geometry", "links", "config"]) {
  copyFileSync(join(src, name + ".js"), join(dir, name + ".js"));
}
writeFileSync(
  join(dir, "annotation-native.js"),
  readFileSync(join(src, "annotation-native.js"), "utf8")
    .replaceAll('from "herdr"', 'from "./stub.js"')
    .replaceAll('from "gpui-base"', 'from "./stub.js"')
    .replaceAll('from "./annotation-launch.js"', 'from "./stub.js"'),
);
writeFileSync(
  join(dir, "stub.js"),
  `
export const ScrollHandle={new:()=>({release(){},scroll_to_item(){}})};
export const TextareaState={new:()=>({
  val:"", hooks:{},on(k,f){this.hooks[k]=f}, value(){return this.val},set_value(t){this.val=t},
  set_soft_wrap(){},blur(){},focus(){},release(){},
})};
export const home=()=>"/fixture",notify=()=>{},dropSheet=async()=>{};
export const pickFolder=async()=>"/fixture",pickFiles=async()=>["/mock/image.png"];
export const annotationTask=async(view,request,recipient)=>{
  view.calls.push({request,recipient});
  if(!request)return;
  if(view.failure)throw Error(view.failure);
  if(request.op==="load")return {tag:"revision",state:{version:1,marks:[],edits:[],view:"picture"}};
  if(request.op==="save")return {tag:"saved"};
  if(request.op==="paste"||request.op==="attach")return {image:"b".repeat(64)+".png"};
  if(request.op==="export")return {path:"/fixture/review.html"};
  if(request.op==="send")return {sent:true};
  throw Error("Unexpected action");
};
`,
);
const { annotate } = await import(join(dir, "annotation-native.js"));
async function fixture() {
  const view: any = { bodyWidth: 560, bodyHeight: 400, width: 820, shown: { kind: "image" }, calls: [] };
  const jobs: Promise<void>[] = [];
  const cx: any = {
    notify() {},
    stop_propagation() {},
    spawn(fn: (cx: unknown) => Promise<void>) {
      jobs.push(fn(cx));
    },
  };
  const settle = async () => {
    while (jobs.length) await jobs.shift();
  };
  const actions = () => view.calls.map((c: any) => c.request?.op ?? "browser");
  annotate(view, cx);
  await settle();
  return { view, cx, n: view.annotations, actions, settle };
}
test("native annotation shares the inspected area with Preview without changing review data", async () => {
  const { view, cx, n, settle } = await fixture();
  n.dispose();
  view.htmlMode = "visual";
  view.shown = { kind: "html", image: "report.png", natural: { width: 1280, height: 8000 } };
  view.viewport = {
    zoom: 1,
    pan: { src: "report.png", x: 235, y: 4021, box: { w: 1280, h: 8000, maxX: 736, maxY: 7616 } },
  };
  annotate(view, cx);
  await settle();
  const review = view.annotations;
  expect(review.pan).toMatchObject({ src: "report.png", x: 235, y: 4021, page: 1, surface: "picture" });
  review.scale(1.25, cx, { x: 0.3, y: 0.55 });
  expect(review.zoom).toBe(1.25);
  expect(review.dirty).toBe(false);
  review.drag = { action: "create" };
  review.scale(1.25, cx);
  expect(review.zoom).toBe(1.25);
  review.drag = null;
  review.dispose();
  expect(view.viewport.zoom).toBe(1.25);
  expect(view.viewport.pan.y).toBeGreaterThan(4021);
  view.shown.image = "another.png";
  annotate(view, cx);
  await settle();
  expect(view.annotations.zoom).toBe("width");
  expect(view.annotations.pan).toBeUndefined();
});

test("Annotate starts inside Preview and only a deliberate handoff starts the browser", async () => {
  const { view, n, cx, actions, settle } = await fixture();
  expect(actions()).toEqual(["load"]);
  n.note(cx);
  n.field.set_value("Review the label");
  n.field.hooks.change({}, cx);
  n.request("exit", cx);
  expect(n.ask).toBe("exit");
  expect(view.annotations).toBe(n);
  n.request("browser", cx);
  expect(n.ask).toBe("browser");
  expect(actions()).toEqual(["load"]);
  n.save(cx, n.ask);
  await settle();
  expect(actions()).toEqual(["load", "save", "browser"]);
  expect(view.calls[1].request.state.marks[0].text).toBe("Review the label");
  expect(n.dirty).toBe(false);
  expect(n.browserOpen).toBe(true);
  n.request("exit", cx);
  expect(view.annotations).toBeNull();
});
test("a stale save keeps the draft and suppresses the browser handoff", async () => {
  const { view, n, cx, actions, settle } = await fixture();
  n.note(cx);
  view.failure = "Changed elsewhere";
  n.save(cx, "browser");
  await settle();
  expect(actions()).toEqual(["load", "save"]);
  expect(n.error).toBe("Changed elsewhere");
  expect(n.dirty).toBe(true);
  expect(n.state.marks.length).toBe(1);
  expect(n.busy).toBeNull();
});
test("only a paste action reads a screenshot and undo does not remove the note", async () => {
  const { n, cx, actions, settle } = await fixture();
  n.note(cx);
  n.field.set_value("A");
  n.field.hooks.change({}, cx);
  n.field.set_value("AB");
  n.field.hooks.change({}, cx);
  expect(actions()).toEqual(["load"]);
  n.field.hooks.paste_other({}, cx);
  await settle();
  expect(actions()).toEqual(["load", "paste"]);
  expect(n.mark.images).toHaveLength(1);
  n.undo(cx);
  expect(n.mark.images).toHaveLength(0);
  expect(n.mark.text).toBe("AB");
  n.undo(cx);
  expect(n.mark.text).toBe("");
  n.undo(cx, true);
  expect(n.mark.text).toBe("AB");
});
test("copy does not send or overwrite the saved review, and send requires a recipient and confirmation", async () => {
  const { n, cx, view, actions, settle } = await fixture();
  n.note(cx);
  n.exportCopy(cx, true);
  await settle();
  expect(n.dirty).toBe(true);
  expect(view.calls[1].request.folder).toBe("/fixture/Downloads");
  n.request("send", cx);
  n.send(cx);
  expect(actions()).toEqual(["load", "export"]);
  n.recipient = { address: "t5", createdMs: 100, status: "idle" };
  n.send(cx);
  await settle();
  expect(actions()).toEqual(["load", "export", "send"]);
  expect(view.calls[2].recipient.createdMs).toBe(100);
  expect(view.calls[2].request.address).toBe("t5");
});

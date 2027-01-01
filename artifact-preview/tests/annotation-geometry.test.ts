import { expect, test } from "bun:test";
// @ts-expect-error TS7016: Herdr ships the mod as plain JavaScript.
import * as geometry from "../mods/artifact-preview/annotation-geometry.js";
// @ts-expect-error TS7016: Herdr ships the mod as plain JavaScript.
import { validateState } from "../mods/artifact-preview/annotation-model.js";

const { pageBox, pagePoint, pagePan, panTo, wheelZoom, zoomPage, badgePosition, beginGesture, advanceGesture, finishGesture } = geometry;
type Point = { x: number; y: number };
const natural = { width: 1000, height: 500 };
const box = pageBox(natural, 1016, 516, "actual");
const start = { x: 0.8, y: 0.7 };
const end = { x: 0.3, y: 0.1 };
const style = { fontSize: "18px", fontFamily: "Georgia", fontStyle: "italic", fontWeight: "700" };
const controls = (tool: string, marks: object[] = [], selected: string | null = null) => ({
  tool,
  size: 3,
  style,
  colour: "#6954dc",
  state: { marks },
  selected,
});

function draw(tool: string, points: Point[], square = false) {
  const drag = beginGesture(controls(tool), 2, "picture", box, points[0]);
  for (const p of points.slice(1)) advanceGesture(drag, p, square);
  const m = finishGesture(drag);
  if (m) validateState({ version: 1, view: "picture", marks: [m], edits: [] }, 2);
  return m;
}

test("fit, width and zoom preserve aspect ratio and centre the page in the available space", () => {
  expect(pageBox(natural, 416, 416, "fit")).toMatchObject({ left: 8, top: 108, w: 400, h: 200 });
  expect(pageBox(natural, 416, 116, "width")).toMatchObject({ left: 8, top: 8, w: 400, h: 200, maxY: 100 });
  expect(pageBox(natural, 416, 416, 2)).toMatchObject({ w: 2000, h: 1000, maxX: 1600, maxY: 600 });
  expect(pageBox(null, 416, 416, 1)).toBeNull();
  expect(pageBox({ width: Infinity, height: 16 }, 416, 416, 1)).toBeNull();
  expect(pageBox({ width: 10, height: 0 }, 416, 416, 1)).toBeNull();
});

test("app zoom cancels in event coordinates, margins reject a press and release clips to the edge", () => {
  const hit = (zoom: number, x: number, y: number, held = false) =>
    pagePoint(
      { local_position: { x: x * zoom, y: y * zoom }, bounds: { width: 400 * zoom, height: 200 * zoom } },
      held,
    );
  for (const z of [1, 1.25, 2]) expect(hit(z, 200, 50)).toEqual({ x: 0.5, y: 0.25 });
  expect(hit(2, -1, 30)).toBeNull();
  expect(hit(2, -1, 260, true)).toEqual({ x: 0, y: 1 });
  expect(pagePoint({ position: { x: 1, y: 2 } })).toBeNull();
});

test("Ctrl-wheel and pinch keep a scrolled point under the cursor across app scales", () => {
  const page = { width: 1280, height: 8000 };
  for (const dpi of [1, 1.5, 2]) {
    const old = pageBox(page, 640, 480, 1);
    const view = { width: 640, height: 480, zoom: 1, pan: { box: old, x: 246, y: 4121, src: "page.png" } };
    const anchor = pagePoint({ local_position: { x: 114 * dpi, y: 260 * dpi }, bounds: { width: 640 * dpi, height: 480 * dpi } });
    const before = { x: (114 - old.left + view.pan.x) / old.w, y: (260 - old.top + view.pan.y) / old.h };
    const up = wheelZoom({ modifiers: { control: true }, delta_lines: { y: 3 } });
    expect(up).toBeCloseTo(1.15);
    expect(zoomPage(view, page, up, anchor)).toBe(true);
    expect(view.pan.src).toBe("page.png");
    expect(view.pan.box.left + view.pan.box.w * before.x - view.pan.x).toBeCloseTo(114);
    expect(view.pan.box.top + view.pan.box.h * before.y - view.pan.y).toBeCloseTo(260);
    const down = wheelZoom({ modifiers: { platform: true }, delta: { y: -60 } });
    zoomPage(view, page, down, anchor);
    expect(view.zoom).toBeCloseTo(1);
    expect(view.pan.x).toBeCloseTo(246);
    expect(view.pan.y).toBeCloseTo(4121);
    zoomPage(view, page, 1.08, anchor);
    expect(view.zoom).toBeCloseTo(1.08);
  }
});

test("wheel without Ctrl scrolls, zoom stays bounded and a newly sized report starts at the top", () => {
  expect(wheelZoom({ delta: { y: 55 } })).toBeNull();
  expect(wheelZoom({ delta: { y: 55 }, modifiers: { shift: true } })).toBeNull();
  const page = { width: 1280, height: 8000 };
  const old = pageBox(page, 320, 340, "width");
  const view = { width: 720, height: 390, zoom: "width" as string | number, pan: { x: 0, y: 0, box: old } };
  expect(pagePan(pageBox(page, view.width, view.height, "width"), view.pan).y).toBe(0);
  for (const bad of [0, NaN, -1, Infinity]) expect(zoomPage(view, page, bad)).toBe(false);
  zoomPage(view, page, 5000);
  expect(view.zoom).toBe(6);
  expect(zoomPage(view, page, 1.2)).toBe(false);
  zoomPage(view, page, 0.00001);
  expect(view.zoom).toBe(0.025);
  expect(view.pan.x).toBe(0);
  expect(view.pan.y).toBe(0);
});

test("a tap makes one pin, a reverse drag makes a highlight, Shift constrains in page pixels", () => {
  const pin = draw("pin", [start, { x: 0.801, y: 0.704 }]);
  expect(pin).toMatchObject({ ...start, type: "pin", page: 2, surface: "picture", w: 0, h: 0, images: [] });
  expect(draw("box", [start]).type).toBe("pin");
  const area = draw("pin", [start, end]);
  expect(area).toMatchObject({ ...end, type: "box", w: 0.5, h: 0.6 });
  const square = draw("box", [start, end], true);
  expect(square.w * box.w).toBeCloseTo(square.h * box.h);
  expect(square.x + square.w).toBeCloseTo(start.x);
});

test("arrows preserve direction and freehand strokes keep a bounded path even on a long drag", () => {
  expect(draw("arrow", [start])).toBeNull();
  expect(draw("pen", [start])).toBeNull();
  const arrow = draw("arrow", [start, end]);
  expect(arrow.points).toEqual([start, end]);
  expect(badgePosition(arrow, box)).toEqual({ x: 800, y: 350 });
  const zigzag = Array.from({ length: 1600 }, (_, i) => ({ x: i / 1600, y: i % 2 }));
  const pen = draw("pen", zigzag);
  expect(pen.points).toHaveLength(1500);
  expect(pen.x + pen.w).toBeCloseTo(pen.points.at(-1).x);
  expect(pen.h).toBe(1);
});

test("text and number stay on the page even when the person clicks near the far edge", () => {
  const corner = { x: 0.999, y: 0.999 };
  const m = draw("text", [corner]);
  expect(m.x + m.w).toBeCloseTo(1);
  expect(m.y + m.h).toBeCloseTo(1);
  expect(m.style).toEqual(style);
  expect(badgePosition(draw("pin", [corner]), box)).toEqual({ x: 987, y: 487 });
});

test("a press on an earlier page, another surface or a file note cannot intercept a mark", () => {
  const pin = draw("pin", [start]);
  const n = controls("pin", [pin, { ...pin, type: "note", page: 1 }]);
  expect(beginGesture(n, 1, "picture", box, start).action).toBe("create");
  expect(beginGesture(n, 2, "document", box, start).action).toBe("create");
  const press = beginGesture(n, 2, "picture", box, start);
  expect(press.original.id).toBe(pin.id);
  expect(finishGesture(press)).toBeNull();
});

test("moving and resizing are previews until release and leave the saved original untouched", () => {
  const area = draw("box", [start, end]);
  const n = controls("select", [area], area.id);
  const resize = beginGesture(n, 2, "picture", box, start);
  expect(resize.action).toBe("resize");
  advanceGesture(resize, { x: 0, y: 0 });
  expect(finishGesture(resize)).toMatchObject({ w: 16 / box.w, h: 16 / box.h });
  expect(n.state.marks[0]).toMatchObject({ ...end, w: 0.5, h: 0.6 });
  const arrow = draw("arrow", [start, end]);
  const pick = controls("select", [arrow]);
  expect(beginGesture(pick, 2, "picture", box, { x: 0.31, y: 0.68 })).toBeNull();
  const move = beginGesture(pick, 2, "picture", box, { x: 0.55, y: 0.4 });
  expect(move.action).toBe("move");
  advanceGesture(move, { x: 1, y: 1 });
  const moved = finishGesture(move);
  expect(moved.points[0]).toEqual({ x: 1, y: 1 });
  expect(arrow.points[0]).toEqual(start);
});

test("reveal can reach the end of a report and resizing preserves the visible centre", () => {
  const page = { width: 1000, height: 8000 };
  const old = pageBox(page, 516, 416, "width");
  const newer = pageBox(page, 1016, 416, "width");
  const last = pagePan(old, null, { x: 0.1, y: 0.999 });
  expect(last).toEqual({ x: 0, y: 3600 });
  expect(panTo(old, 123, -12)).toEqual({ x: 0, y: 0 });
  expect(pagePan(newer, { box: old, x: 0, y: 1000 })).toEqual({ x: 0, y: 2200 });
  expect(pagePan(newer, null)).toEqual({ x: 0, y: 0 });
});

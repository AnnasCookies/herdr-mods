import { expect, test } from "bun:test";
import layout from "../examples/panels.json";
import manifest from "../mods/sheet-tabs-resources/mod.json";
import { VIEWS, availableViews, fitViews, stepView, syncStep, worstMark } from "../mods/sheet-tabs-resources/panel.js";

function find(node: any, id: string): any {
  return node.id === id ? node : node.children?.map((child: any) => find(child, id)).find(Boolean);
}

test("the machine list and the background timer use their dedicated layout slots", () => {
  expect(find(layout, "spaces").content).toEqual({ mod: "sheet-tabs-resources", props: { part: "spaces" } });
  expect(find(layout, "agents").content.mod).toBe("sheet-side");
  const timer = find(layout, "usage-timer");
  expect(timer.size.px).toBe(0);
  expect(timer.content).toEqual(find(layout, "usage").content);
});

test("every view has a block and a palette command", () => {
  const body = find(layout, "panel-body");
  expect(find(layout, "panel").hidden).toBe(true);
  expect(body.children.map((item: any) => item.id)).toEqual(VIEWS.map((v: any) => v.id));
  for (const view of VIEWS) {
    expect(find(body, view.id).content.mod).toBe(view.mod ?? view.id);
    expect(manifest.palette.some(item => item.command === "sheet-tabs-resources.panel-" + view.id)).toBe(true);
  }
  expect(availableViews(body, find, []).map((item: any) => item.id)).toEqual(["resources", "preview", "agents-tree", "usage", "recovery"]);
});

test("the menu still reaches all views at narrow widths", () => {
  expect([1000, 360, 170].map(room => fitViews(room, VIEWS).tier)).toEqual(["labels", "icons", "menu"]);
  expect(stepView(["resources", "preview"], "preview", 1)).toBe("resources");
  expect(worstMark({ usage: "working", recovery: "blocked" }, ["usage", "recovery"])).toBe("blocked");
});

test("restoring a space waits for the requested view", () => {
  const state = { mode: "space", space: "b", shown: "usage", stored: "preview", enabled: ["usage", "preview"] };
  const change = syncStep({ space: "a" }, state);
  expect(change.show).toBe("preview");
  expect(syncStep(change.memory, state).save).toBeUndefined();
});

test("Compact header keeps the two drag areas aligned with the tabs at both sizes", () => {
  const top = find(layout, "sidebar-top");
  const tabs = find(layout, "tabs");
  expect(top.content).toEqual({ mod: "sheet-tabs-resources", props: { part: "top" } });
  expect(tabs.content.mod).toBe("sheet-tabs-resources");
  expect(top.window_drag && tabs.window_drag).toBe(true);
  const option = layout.options.compact_header;
  expect(option).toMatchObject({ kind: "switch", default: true });
  for (const [patch, inset] of [[option.set.on, 3], [option.set.off, 11]] as const) {
    expect(patch["sidebar-top"].size.px).toBe(35 + inset);
    expect(patch.tabs.size.px).toBe(35 + inset);
  }
});

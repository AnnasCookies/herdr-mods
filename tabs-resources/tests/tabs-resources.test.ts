import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import layout from "../examples/compact-resources.json";
import manifest from "../mods/tabs-resources/mod.json";

test("installing the compact bar leaves the current layout alone", () => {
  expect(manifest.place).toBe("none");
  expect(layout.children[0].content.mod).toBe("tabs-resources");
  const panel = layout.children[1].children.find(item => item.id === "panel");
  expect(panel.hidden).toBe(true);
  const body = panel.children[0];
  expect(body.id).toBe("panel-body");
  expect(body.children.map(item => item.content.mod)).toEqual(["files", "changes", "resource-tree"]);
  expect(body.children.find(item => item.id === "resources").content.mod).toBe("resource-tree");
  expect(body.active).toBe("resources");
});

test("the bar exposes Resources and restores it when switching spaces", () => {
  const js = readFileSync(join(import.meta.dir, "..", "mods", "tabs-resources", "main.js"), "utf8");
  expect(js).toContain('panelButton("resources"');
  expect(js).toContain('[...enabled, "resources"]');
  expect(js).toContain('stack: "panel-body", child: id');
});

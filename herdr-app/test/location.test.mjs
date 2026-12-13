// Where the panel looks (layout.js location): the repo of the shown space,
// kept across a tab change only inside the same space.
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { location } = await import("../mods/gitview/layout.js");

const A = { id: "spA", active: true, folder: "/work/a", tabs: [{ id: "t1" }, { id: "t2" }] };
const B = { id: "spB", active: false, folder: "/work/b", tabs: [{ id: "t3" }] };
const keep = { cwd: "/work/a/sub", on: null, space: "spA", tab: "t1" };
// The shown space is `active`; its focused pane is `pane` in `tab`.
const show = (active, tab, pane, panes) => {
  const spaces = [A, B].map((s) => ({ ...s, active: s.id === active }));
  reset({ spaces, panes, focused: { space: active, tab, pane: pane?.pane ?? null, terminal: pane?.terminal ?? null }, layout: null });
};
const viewer = (tab) => ({ pane: `pv-${tab}`, tab, mod: "gitview-diff" });
const term = (tab, cwd) => ({ pane: `pt-${tab}`, tab, terminal: `term-${tab}`, cwd });

test("same space, another tab whose pane is a mod: the repo stays, the tab is the new one", () => {
  const v = viewer("t2");
  show("spA", "t2", v, [v]);
  assert.deepEqual(location(keep), { ...keep, tab: "t2", space: "spA" });
});

test("another space whose focused pane is a mod: the new space's folder, not the old repo", () => {
  const v = viewer("t3");
  show("spB", "t3", v, [v]);
  assert.deepEqual(location(keep), { cwd: "/work/b", on: null, space: "spB", tab: "t3" });
});

test("another space whose focused pane is a terminal: that pane's folder", () => {
  const t = term("t3", "/work/b/pkg");
  show("spB", "t3", t, [t]);
  assert.deepEqual(location(keep), { cwd: "/work/b/pkg", on: null, space: "spB", tab: "t3" });
});

test("another space with nothing focused: the space's folder", () => {
  show("spB", "t3", null, []);
  assert.deepEqual(location(keep), { cwd: "/work/b", on: null, space: "spB", tab: "t3" });
});

test("the same tab with a mod pane focused keeps the place (a dialog or a viewer over it)", () => {
  const v = viewer("t1");
  show("spA", "t1", v, [v]);
  assert.equal(location(keep), keep);
});

test("with nothing kept, a mod pane gives the space's folder", () => {
  const v = viewer("t2");
  show("spA", "t2", v, [v]);
  assert.deepEqual(location(null), { cwd: "/work/a", on: null, space: "spA", tab: "t2" });
});

test("another space, a mod pane beside a terminal in the same tab: that terminal's folder", () => {
  const v = viewer("t3");
  const t = term("t3", "/repos/b");
  show("spB", "t3", v, [t, v]);
  assert.deepEqual(location(keep), { cwd: "/repos/b", on: null, space: "spB", tab: "t3" });
});

test("another space, a mod pane alone in its tab: the place that space showed last, not the space's folder", () => {
  const C = "spB";
  const t = term("t3", "/repos/last");
  show(C, "t3", t, [t]);
  assert.equal(location(null).cwd, "/repos/last"); // a terminal of spB was shown: remembered
  const v = { pane: "pv-t9", tab: "t9", mod: "review" };
  show(C, "t9", v, [v]);
  assert.deepEqual(location(keep), { cwd: "/repos/last", on: null, space: "spB", tab: "t9" });
});

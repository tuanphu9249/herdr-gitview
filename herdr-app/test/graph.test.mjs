// The commit graph's lanes (graph.js): where each commit sits, which lines
// run through its row, how it clips to a narrow column, how refs become pills.
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { layoutGraph, clipRow, refPills } = await import("../mods/gitview/graph.js");

const c = (sha, ...parents) => ({ sha, parents });
// A row as [lane, top "from→to"s, bottom "from→to"s, through lanes].
const shape = (r) => [r.lane, r.top.map((s) => `${s.from}>${s.to}`), r.bottom.map((s) => `${s.from}>${s.to}`), r.through.map((l) => l.lane)];

test("a linear history is one lane, each row joined to the next", () => {
  const g = layoutGraph([c("a", "b"), c("b", "c"), c("c")]);
  assert.deepEqual(g.rows.map(shape), [
    [0, [], ["0>0"], []],
    [0, ["0>0"], ["0>0"], []],
    [0, ["0>0"], [], []],
  ]);
  assert.equal(g.lanes, 1);
  assert.deepEqual(g.open, []);
  // The line keeps its colour all the way down.
  assert.equal(new Set(g.rows.map((r) => r.color)).size, 1);
});

test("a branch and its merge: two lanes while the branch lives, one after", () => {
  // merge(main1, feat1); main1 → base; feat1 → base
  const g = layoutGraph([c("merge", "main1", "feat1"), c("main1", "base"), c("feat1", "base"), c("base")]);
  assert.deepEqual(g.rows.map(shape), [
    [0, [], ["0>0", "0>1"], []], // the merge: one line on, one into a new lane
    [0, ["0>0"], ["0>0"], [1]], // main1, the feature's lane runs by
    [1, ["1>1"], ["1>0"], [0]], // feat1 bends into base's lane: its own is free
    [0, ["0>0"], [], []], // base
  ]);
  assert.equal(g.lanes, 2);
  assert.deepEqual(g.open, []);
  // The merged-in line has a colour of its own; the one bending in keeps it.
  assert.notEqual(g.rows[0].bottom[0].color, g.rows[0].bottom[1].color);
  assert.equal(g.rows[2].bottom[0].color, g.rows[2].color);
});

test("two open branches take two lanes, and a freed lane is used again", () => {
  // x and y are branch tips with no common ancestor in the list.
  const g = layoutGraph([c("x", "p"), c("y", "q"), c("p"), c("z", "r"), c("q"), c("r")]);
  assert.deepEqual(g.rows.map(shape), [
    [0, [], ["0>0"], []],
    [1, [], ["1>1"], [0]], // y: the next free lane
    [0, ["0>0"], [], [1]], // p ends lane 0
    [0, [], ["0>0"], [1]], // z takes lane 0 again
    [1, ["1>1"], [], [0]],
    [0, ["0>0"], [], []],
  ]);
  assert.equal(g.lanes, 2);
  assert.deepEqual(g.open, []);
});

test("an octopus merge gives every parent a lane, and they join at their ancestor", () => {
  const g = layoutGraph([c("o", "a", "b", "c"), c("a", "r"), c("b", "r"), c("c", "r"), c("r")]);
  assert.deepEqual(g.rows.map(shape), [
    [0, [], ["0>0", "0>1", "0>2"], []],
    [0, ["0>0"], ["0>0"], [1, 2]],
    [1, ["1>1"], ["1>0"], [0, 2]], // b's line bends into the lane r waits in
    [2, ["2>2"], ["2>0"], [0]],
    [0, ["0>0"], [], []],
  ]);
  assert.equal(g.lanes, 3);
  assert.equal(new Set(g.rows[0].bottom.map((s) => s.color)).size, 3);
});

test("a parent outside the list leaves its line open to the bottom", () => {
  const g = layoutGraph([c("a", "gone1"), c("b", "gone2"), c("m", "gone3", "gone4")]);
  assert.equal(g.rows.length, 3);
  assert.deepEqual(g.open.map((l) => l.lane).sort(), [0, 1, 2, 3, 4].slice(0, g.open.length));
  assert.equal(g.open.length, 4);
  // The last row's lines go on: they are in its bottom half.
  assert.equal(g.rows[2].bottom.length, 2);
  // A list that ends at the root leaves nothing open.
  assert.deepEqual(layoutGraph([c("a", "b"), c("b")]).open, []);
});

test("a sibling's parent is joined, not given a second lane", () => {
  // a and b both have parent p; b is a branch tip next to a.
  const g = layoutGraph([c("a", "p"), c("b", "p"), c("p")]);
  assert.deepEqual(g.rows.map(shape), [
    [0, [], ["0>0"], []],
    [1, [], ["1>0"], [0]], // b: its line bends into p's lane at once
    [0, ["0>0"], [], []],
  ]);
});

test("no commits, no rows; a commit without a parents list is a root", () => {
  assert.deepEqual(layoutGraph([]), { rows: [], lanes: 0, open: [] });
  assert.equal(layoutGraph([{ sha: "a" }]).rows[0].bottom.length, 0);
});

test("a row clips to the lanes that fit and counts what it hides", () => {
  const g = layoutGraph([c("o", "a", "b", "c", "d"), c("a", "r")]);
  const row = g.rows[0]; // lane 0, lines to 0, 1, 2, 3
  const clipped = clipRow(row, 2);
  assert.equal(clipped.lane, 0);
  assert.equal(clipped.hidden, 2); // lanes 2 and 3
  assert.deepEqual(clipped.bottom.map((s) => `${s.from}>${s.to}`), ["0>0", "0>1", "0>1", "0>1"]);
  assert.equal(clipped.width, 2);
  // A node past the edge sits in the last column.
  const far = clipRow({ lane: 5, color: 1, width: 6, top: [{ from: 5, to: 5, color: 1 }], bottom: [], through: [{ lane: 0, color: 0 }, { lane: 7, color: 2 }] }, 3);
  assert.equal(far.lane, 2);
  assert.equal(far.hidden, 2); // lanes 5 and 7
  assert.deepEqual(far.through.map((l) => l.lane), [0]);
  assert.deepEqual(far.top.map((s) => `${s.from}>${s.to}`), ["2>2"]);
  // Nothing past the edge: the row as it was, hidden 0.
  assert.equal(clipRow(g.rows[1], 6).hidden, 0);
  // A line that only runs through, past the edge, goes.
  assert.deepEqual(far.through.map((l) => l.lane), [0]);
});

test("a long branch history keeps its lane count, and a clip never grows it", () => {
  // Ten branch tips side by side, then one commit that all lead into.
  const tips = Array.from({ length: 10 }, (_, i) => c(`t${i}`, "base"));
  const g = layoutGraph([...tips, c("base")]);
  // Every tip's line bends into base's lane at once: one lane is enough.
  assert.equal(g.lanes, 2);
  const wide = layoutGraph(Array.from({ length: 10 }, (_, i) => c(`t${i}`, `p${i}`)));
  assert.equal(wide.lanes, 10);
  assert.ok(wide.rows.every((r) => clipRow(r, 6).width <= 6));
  assert.equal(clipRow(wide.rows[9], 6).hidden, 4); // lanes 6, 7, 8, 9
});

test("refs become pills: HEAD's branch first, remotes last, the rest cut", () => {
  const decor = [
    { kind: "remote", name: "origin/main" },
    { kind: "tag", name: "v1" },
    { kind: "branch", name: "feat" },
    { kind: "branch", name: "main", current: true },
    { kind: "other", name: "refs/stash" },
  ];
  const { pills, more } = refPills(decor, 3);
  assert.deepEqual(pills.map((p) => [p.text, p.kind, p.current]), [["main", "branch", true], ["feat", "branch", false], ["v1", "tag", false]]);
  assert.equal(more, 1); // origin/main; the stash is not a pill
  assert.deepEqual(refPills([{ kind: "head", name: "HEAD" }, { kind: "branch", name: "x" }]).pills.map((p) => p.text), ["HEAD", "x"]);
  assert.deepEqual(refPills(undefined), { pills: [], more: 0 });
});

// The diff pane's wrap, search and column border (main.js, with the app's
// modules stubbed): what the pane measures, what its keys and mouse do, and
// that a draw hands the rows what they need. The arithmetic itself is in
// wrap.test.mjs, search.test.mjs and split.test.mjs.
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

const noop = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : noop()), apply: () => noop() });
const cx = new Proxy({}, { get: (t, k) => (k === "spawn" ? () => {} : noop()) });
globalThis.window = { paint_path: () => noop() };

const { default: GitDiff, KEYS } = await import("../mods/gitview-diff/main.js");
const { cardOf, chipsOf } = await import("../mods/gitview-diff/keymap.js");
const { markSpans } = await import("../mods/gitview-diff/search.js");
const { CELL, cellsIn, wrapRow } = await import("../mods/gitview-diff/wrap.js");
const { columnWidths } = await import("../mods/gitview-diff/split.js");
const { ROW, rowSize } = await import("../mods/gitview-diff/diffview.js");

const FILE = "src/a.rs";
const WORK = { root: "/r", on: null, path: FILE, kind: "modified", letter: "M", section: "changes", cached: false, scope: "uncommitted", rev: "x", add: 1, del: 1 };
const LONG = "word ".repeat(60).trim(); // 299 characters
const ctxRow = (o, n, text) => ({ k: "ctx", o, n, m: ` ${text}`, s: [["    1 ", "@gutter", null], [text, null, null]] });
const delRow = (o, text) => ({ k: "del", o, n: null, m: `-${text}`, bg: "@del", s: [["−", "@gutter", null], [text, null, null]] });
const addRow = (n, text) => ({ k: "add", o: null, n, m: `+${text}`, bg: "@ins", s: [["+", "@gutter", null], [text, null, null]] });
const ROWS = [ctxRow(1, 1, "alpha"), ctxRow(2, 2, LONG), delRow(3, "beta old"), addRow(3, "beta Beta new"), ctxRow(4, 4, "omega"), { k: "fold", s: [["··· 3 lines", "@fold_fg", null]] }];

// `kept`: what other panes left in the shared store before this one opened.
const FILLER = Array.from({ length: 40 }, (_, i) => ctxRow(10 + i, 10 + i, `filler ${i}`));

function pane({ width = 600, side = false, kept = {} } = {}) {
  reset({ spaces: [{ id: "s1", tabs: [{ id: "tb1" }] }], props: { tab: "tb1", space: "s1" } });
  Object.assign(world.shared, kept);
  const p = new GitDiff();
  p.init({}, cx);
  p.view = WORK;
  p.diffView = WORK;
  p.diff = { rows: ROWS };
  p.width = width;
  p.side = side;
  p.said = [];
  p.flash = { set: (m) => p.said.push(m), clear() {}, text: null };
  p.focusHere = () => {};
  p.publishCursor = () => {};
  p.scroll.height = 300;
  return p;
}
const press = (p, key, shift = false) => p.key({ key, modifiers: shift ? { shift: true } : {} }, cx);
// The sizes the scroller was given (draw measures the rows with the wrap's plan).
const measure = (p) => {
  p.draw(cx);
  return p.scroll.sizes;
};

// ---- wrap ---------------------------------------------------------------------------

test("the plan: cells per line from the pane's width; side by side, from each column's; off: none", () => {
  const p = pane({ width: 600 });
  assert.deepEqual(p.wrapPlan(), { inline: cellsIn(600) });
  const w = pane({ width: 1200, side: true });
  const [l, r] = columnWidths(1200, 0.5);
  assert.deepEqual(w.wrapPlan(), { left: cellsIn(l), right: cellsIn(r) });
  w.split = 0.25;
  assert.deepEqual(w.wrapPlan(), { left: cellsIn(300), right: cellsIn(900) });
  w.wrap = false;
  assert.equal(w.wrapPlan(), null);
});

test("a draw gives the scroller each row's real height: a long row is taller, a fold stays one line", () => {
  const p = pane({ width: 600 });
  const sizes = measure(p);
  const lines = Math.ceil(LONG.length / (cellsIn(600) - 6)); // (the gutter is 6 cells)
  assert.equal(sizes.length, ROWS.length);
  assert.equal(sizes[0], ROW);
  assert.equal(sizes[1], ROW * lines);
  assert.ok(lines >= 3);
  assert.equal(sizes[5], ROW);
  p.wrap = false;
  p.draw(cx);
  assert.deepEqual(p.scroll.sizes, ROWS.map(() => ROW));
});

test("the row's height follows the width: a wider pane measures again", () => {
  const p = pane({ width: 600 });
  const narrow = measure(p)[1];
  p.width = 1500;
  assert.ok(measure(p)[1] < narrow);
  p.width = 80; // too narrow to wrap at all: the row is one line again
  assert.equal(measure(p)[1], ROW);
});

test("a column that wraps gives the pair the taller side's height", () => {
  const p = pane({ width: 1200, side: true });
  const sizes = measure(p);
  const long = p.display.findIndex((d) => d.index === 1);
  assert.ok(sizes[long] > ROW);
  // The deleted and the added line are short: one line.
  assert.equal(sizes[p.display.findIndex((d) => d.pair && d.li === 2)], ROW);
  // A drag of the border to the left narrows the old column: its text wraps more.
  const before = sizes[long];
  p.setSplit(0.25, false);
  assert.ok(measure(p)[long] >= before);
  assert.equal(rowSize(p.display[long], null), ROW);
});

test("z toggles the wrap, says so, keeps the choice for the next pane; the cursor row stays where it is on the screen", () => {
  const p = pane({ width: 600 });
  p.diff = { rows: [...ROWS, ...FILLER] }; // (a view that has room to scroll)
  measure(p);
  p.cursor = 4;
  p.scroll.top = p.scroll.offsets[2];
  const offset = p.rowOffset(4);
  assert.equal(press(p, "z"), true);
  assert.equal(p.wrap, false);
  assert.equal(world.shared["gitview.diffWrap"], false);
  assert.deepEqual(p.pendingAnchor, { row: 4, offset });
  assert.match(p.said.at(-1), /cut at the edge/);
  p.draw(cx);
  assert.equal(p.rowOffset(4), offset);
  press(p, "z");
  assert.equal(p.wrap, true);
  assert.equal(world.shared["gitview.diffWrap"], true);
  // A new pane starts as the person left it; with nothing kept the wrap is on.
  assert.equal(pane().wrap, true);
  assert.equal(pane({ kept: { "gitview.diffWrap": false } }).wrap, false);
});

test("z and the sideways scroll: cut lines scroll sideways inline; wrapped, h/l do nothing and the offset goes back to 0", () => {
  const p = pane({ width: 600 });
  p.scroll.vw = 600; // (on_size_change doesn't run here)
  p.draw(cx);
  // Wrapped (the default): no sideways scroll, h/l do nothing.
  assert.equal(p.sidewaysOn(), false);
  assert.equal(p.scroll.horizontal, false);
  press(p, "l");
  assert.equal(p.scroll.left, 0);
  // z cuts the lines: the long row's tail is reachable with l, h comes back.
  press(p, "z");
  p.draw(cx);
  assert.equal(p.sidewaysOn(), true);
  assert.equal(p.scroll.horizontal, true);
  assert.ok(p.scroll.range() > p.scroll.vw, "the long row is wider than the pane");
  press(p, "l");
  press(p, "l");
  assert.equal(p.scroll.left, 8 * p.col);
  press(p, "h");
  assert.equal(p.scroll.left, 4 * p.col);
  // z again: wrapped, the offset is 0 and the keys do nothing.
  press(p, "z");
  assert.equal(p.wrap, true);
  assert.equal(p.scroll.left, 0);
  assert.equal(p.scroll.horizontal, false);
  p.draw(cx);
  press(p, "l");
  assert.equal(p.scroll.left, 0);
  // The keys card lists h/l only while they act.
  const listed = (v) => cardOf([{ title: "Diff pane", table: KEYS }], v)[0].keys.some((k) => k.caps.includes("h"));
  assert.equal(listed(p), false);
  press(p, "z");
  assert.equal(listed(p), true);
  // Side by side (upstream has no sideways scroll there): off, even with the lines cut.
  const w = pane({ width: 1200, side: true, kept: { "gitview.diffWrap": false } });
  w.scroll.vw = 1200;
  w.draw(cx);
  assert.equal(w.sidewaysOn(), false);
  press(w, "l");
  assert.equal(w.scroll.left, 0);
});

test("a change of the pane's width keeps the cursor row on the screen", () => {
  const p = pane({ width: 600 });
  p.diff = { rows: [...ROWS, ...FILLER] };
  measure(p);
  p.cursor = 4;
  p.scroll.top = p.scroll.offsets[3];
  const offset = p.rowOffset(4);
  p.keepCursorOnScreen(); // what on_size_change does before it takes the new width
  p.width = 900;
  p.draw(cx);
  assert.equal(p.rowOffset(4), offset);
});

test("pagedown moves by the rows that fit: fewer when the rows are wrapped", () => {
  const p = pane({ width: 600 });
  p.diff = { rows: Array.from({ length: 40 }, (_, i) => ctxRow(i + 1, i + 1, i % 2 ? LONG : "short")) };
  p.scroll.height = 360;
  p.wrap = false;
  measure(p);
  const plain = p.page(1);
  p.wrap = true;
  p.dispKey = null;
  measure(p);
  assert.ok(p.page(1) < plain);
  assert.ok(p.page(1) >= 1);
});

test("z in Preview or Blame says that it works in Diff", () => {
  const p = pane();
  p.inBlame = () => true;
  p.notDiff = () => true;
  press(p, "z");
  assert.equal(p.wrap, true);
  assert.match(p.said.at(-1), /works in Diff/);
});

// ---- the border -----------------------------------------------------------------------

test("< and > move the border a step (they arrive as shift with , and .), = makes it half and half", () => {
  const p = pane({ width: 1200, side: true });
  assert.equal(p.split, 0.5);
  press(p, ",", true);
  assert.equal(p.split, 0.45);
  assert.equal(world.shared["gitview.diffSplit"], 0.45);
  press(p, ".", true);
  press(p, ".", true);
  assert.equal(p.split, 0.55);
  for (let i = 0; i < 20; i++) press(p, ".", true);
  assert.equal(p.split, 0.75); // neither column goes under a quarter
  press(p, "=");
  assert.equal(p.split, 0.5);
  assert.equal(world.shared["gitview.diffSplit"], 0.5);
});

test("the border keys in a pane with one column say what they need", () => {
  const p = pane({ width: 600, side: true });
  press(p, ".", true);
  assert.match(p.said.at(-1), /pane \d+ px wide/);
  const q = pane({ width: 1200, side: false });
  press(q, "=");
  assert.match(q.said.at(-1), /side by side/);
  assert.equal(world.shared["gitview.diffSplit"], undefined);
});

test("a stored border is read clamped; a bad value is half", () => {
  const split = (v) => pane({ kept: { "gitview.diffSplit": v } }).split;
  assert.equal(split(0.9), 0.75);
  assert.equal(split("x"), 0.5);
  assert.equal(split(0.3), 0.3);
  assert.equal(pane().split, 0.5);
});

test("a drag follows the pointer, writes the share once at the release, and ends when a move says no button is held", () => {
  const p = pane({ width: 1000, side: true });
  p.splitDown({ position: { x: 500 }, click_count: 1 }, cx);
  assert.ok(p.splitDrag);
  p.splitMove({ position: { x: 600 }, pressed_button: "left" }, cx);
  assert.equal(p.split, 0.6);
  assert.equal(world.shared["gitview.diffSplit"], undefined); // not yet: a write renders every mod
  p.splitMove({ position: { x: 2000 }, pressed_button: "left" }, cx);
  assert.equal(p.split, 0.75);
  p.splitEnd(cx);
  assert.equal(p.splitDrag, null);
  assert.equal(world.shared["gitview.diffSplit"], 0.75);
  p.splitMove({ position: { x: 100 }, pressed_button: "left" }, cx); // no drag: ignored
  assert.equal(p.split, 0.75);
  p.splitDown({ position: { x: 500 }, click_count: 1 }, cx);
  p.splitMove({ position: { x: 400 } }, cx); // the release happened outside the window
  assert.equal(p.splitDrag, null);
});

test("a double click on the border makes the columns equal", () => {
  const p = pane({ width: 1000, side: true });
  p.setSplit(0.35, true);
  p.splitDown({ position: { x: 350 }, click_count: 2 }, cx);
  assert.equal(p.split, 0.5);
  assert.equal(p.splitDrag, null);
  assert.equal(world.shared["gitview.diffSplit"], 0.5);
});

test("another pane's border or wrap reaches this pane (sync) without disturbing a drag", () => {
  const p = pane({ width: 1000, side: true });
  p.splitDown({ position: { x: 500 }, click_count: 1 }, cx);
  p.splitMove({ position: { x: 560 }, pressed_button: "left" }, cx);
  world.shared["gitview.diffSplit"] = 0.3;
  p.sync(cx);
  assert.equal(p.split, 0.56);
  p.splitEnd(cx);
  assert.equal(p.split, 0.56);
});

test("a draw hands the rows the two columns' widths side by side, none inline", () => {
  const p = pane({ width: 1000, side: true });
  p.split = 0.4;
  assert.deepEqual(p.columns(), { left: 400, right: 600 });
  assert.equal(pane({ width: 1000, side: false }).columns(), null);
  assert.equal(pane({ width: 600, side: true }).columns(), null);
  assert.ok(CELL > 7 && CELL < 8);
});

// ---- search ---------------------------------------------------------------------------

test("/ opens the bar; typing marks every match, goes to the first at or after the cursor, and counts", () => {
  const p = pane({ width: 600 });
  measure(p);
  p.cursor = 2;
  assert.equal(press(p, "/"), true);
  assert.equal(p.searchOpen, true);
  p.setQuery("word", cx);
  assert.equal(p.found.list.length, 60);
  // Row 1 is the only row with the word, and it is before the cursor: the search goes round to it.
  assert.equal(p.cursor, 1);
});

test("the first match is at or after the cursor row, else the search goes round to the top", () => {
  const p = pane({ width: 600 });
  measure(p);
  p.cursor = 3;
  p.setQuery("new", cx);
  assert.equal(p.cursor, 3);
  p.cursor = 4;
  p.setQuery("beta", cx);
  assert.equal(p.cursor, 2); // none at or after row 4: the first one
  p.cursor = 3;
  p.setQuery("alpha", cx);
  assert.equal(p.cursor, 0);
});

test("smart case and plain text: lower case matches any case, an upper-case letter is exact, a pattern is text", () => {
  const p = pane();
  p.setQuery("beta", cx);
  assert.equal(p.found.list.length, 3); // "beta old", and "beta" and "Beta" of the other row
  p.setQuery("Beta", cx);
  assert.equal(p.found.list.length, 1);
  p.setQuery("b.t", cx);
  assert.equal(p.found.list.length, 0);
  assert.equal(p.cur, null);
});

test("n and N step through the matches and say when they go round the end", () => {
  const p = pane({ width: 600 });
  measure(p);
  p.cursor = 0;
  p.setQuery("beta", cx);
  p.keepSearch(cx);
  assert.equal(p.cursor, 2);
  press(p, "n"); // the second match, the first of row 3
  assert.equal(p.cursor, 3);
  assert.equal(p.cur.from, 0);
  press(p, "n"); // the third, on the same row
  assert.equal(p.cursor, 3);
  assert.equal(p.cur.from, 5);
  assert.equal(p.said.length, 0);
  press(p, "n");
  assert.equal(p.cursor, 2);
  assert.match(p.said.at(-1), /back at the first/);
  press(p, "N", true);
  assert.equal(p.cursor, 3);
  assert.match(p.said.at(-1), /at the last one/);
  press(p, "N", true);
  assert.equal(p.cur.from, 0);
});

test("n with no search says how to start one; a search with no match says so", () => {
  const p = pane();
  press(p, "n");
  assert.match(p.said.at(-1), /\/ starts one/);
  p.query = "zzz";
  p.found = { list: [], byRow: new Map(), folds: 0 };
  press(p, "n");
  assert.equal(p.said.at(-1), "no match");
});

test("side by side a match in either column counts, and the cursor goes to its display row", () => {
  const p = pane({ width: 1200, side: true });
  measure(p);
  p.cursor = 0;
  p.setQuery("beta old", cx); // the old column only
  assert.equal(p.cursor, 2);
  p.cursor = 0;
  p.setQuery("new", cx); // the new column only
  assert.equal(p.found.list.length, 1);
  assert.equal(p.cursor, 2); // the display row of the pair, whose engine row names it
  assert.equal(p.matchOrder().list.length, 1);
});

test("the match on a continuation line of a wrapped row is found and its row is the cursor", () => {
  const p = pane({ width: 600 });
  p.diff = { rows: [ROWS[0], ctxRow(2, 2, `${"x ".repeat(100)}needle`), ROWS[4]] };
  measure(p);
  p.cursor = 0;
  p.setQuery("needle", cx);
  assert.equal(p.cursor, 1);
  assert.ok(p.scroll.sizes[1] > ROW);
  // The mark is on the last line of the wrapped row, not on the first.
  const lines = wrapRow(markSpans(p.diff.rows[1].s, p.found.byRow.get(1), p.cur), p.wrapPlan().inline);
  const marked = (l) => l.some((s) => s[2] === "@find_cur");
  assert.equal(marked(lines.at(-1)), true);
  assert.equal(marked(lines[0]), false);
  assert.equal(lines.map((l) => l.map((s) => s[0]).join("")).join("").includes("needle"), true);
});

test("a search kept: enter gives the keys back, esc clears the search before the selection", () => {
  const p = pane();
  p.anchor = 0;
  p.cursor = 2;
  p.setQuery("beta", cx);
  p.searching = true;
  assert.equal(press(p, "a"), false); // the field types
  p.keepSearch(cx);
  assert.equal(p.searching, false);
  assert.equal(p.query, "beta");
  assert.equal(press(p, "escape"), true);
  assert.equal(p.query, "");
  assert.equal(p.searchOpen, false);
  assert.equal(p.found, null);
  assert.notEqual(p.anchor, null); // the selection stays for the next esc
  press(p, "escape");
  assert.equal(p.anchor, null);
});

test("esc in the field clears the search; enter on an empty field is no search", () => {
  const p = pane();
  p.openSearch(cx);
  p.searching = true;
  p.setQuery("alpha", cx);
  assert.equal(press(p, "escape"), true);
  assert.equal(p.query, "");
  assert.equal(p.searching, false);
  p.openSearch(cx);
  p.keepSearch(cx);
  assert.equal(p.searchOpen, false);
});

test("a fold is not searched; the count line says so; a reload searches again on the new rows", () => {
  const p = pane({ width: 600 });
  p.setQuery("lines", cx); // only the fold's own text has it
  assert.equal(p.found.list.length, 0);
  assert.equal(p.found.folds, 1);
  p.diff = { rows: [...ROWS.slice(0, 5), ctxRow(9, 9, "three lines")] };
  p.refind();
  assert.equal(p.found.list.length, 1);
  assert.equal(p.found.folds, 0);
  assert.equal(p.cur.row, 5);
});

test("the search is made when the query or the diff changes, not on a draw", () => {
  const p = pane({ width: 600 });
  p.setQuery("alpha", cx);
  const found = p.found;
  const order = p.matchOrder();
  p.draw(cx);
  p.draw(cx);
  assert.equal(p.found, found);
  assert.equal(p.matchOrder(), order);
  p.setQuery("alpha", cx); // the same query: nothing to do
  assert.equal(p.found, found);
  p.refind();
  assert.notEqual(p.found, found);
});

test("a draw marks the matches: the rows' context has them, and only for a diff", () => {
  const p = pane({ width: 600 });
  p.setQuery("alpha", cx);
  p.draw(cx); // (does not throw with the marks)
  assert.ok(p.found.byRow.has(0));
});

test("the search keys are in the footer and the keys card; they do not clash with another key", () => {
  const p = pane({ width: 1200, side: true });
  p.setQuery("alpha", cx);
  const caps = (list) => list.flatMap((e) => e.caps);
  const table = KEYS;
  const chips = caps(chipsOf([table], p));
  for (const k of ["/", "n", "N", "z", "<", ">", "="]) assert.ok(chips.includes(k), `${k} is a footer key cap`);
  const card = cardOf([{ title: "Diff pane", table }], p)[0].keys.flatMap((e) => e.caps);
  for (const k of ["/", "n", "N", "z", "<", ">", "="]) assert.ok(card.includes(k), `${k} is on the keys card`);
  // One entry for each key name.
  const names = table.flatMap((e) => Object.keys(e.on));
  for (const k of ["/", "n", "N", "z", "<", ">", "="]) assert.equal(names.filter((n) => n === k).length, 1, `${k} is bound once`);
  // Without a search, n and N have no cap; inline, the border keys have none.
  const q = pane({ width: 600 });
  const bare = caps(cardOf([{ title: "t", table }], q)[0].keys);
  assert.ok(!bare.includes("n") && !bare.includes("<") && !bare.includes("="));
});

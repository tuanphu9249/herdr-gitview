// The diff pane's side-by-side rows (sidebyside.js), and what the notes and
// the cursor do with them (diffview.js).
import "./stub.mjs";
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const { pairRows, rowsOf, indexOf, newSide, oldColumn, MIN_WIDTH } = await import("../mods/gitview-diff/sidebyside.js");
const { displayRows, noteRange, noteRangeOf } = await import("../mods/gitview-diff/diffview.js");
const { diffArgs } = await import("../mods/gitview/model.js");
const { keyName } = await import("../mods/gitview/modkit.js");
const { diffSide, setDiffSide, diffWs, setDiffWs, hideViewed, setHideViewed, viewedMarks, viewedSeq, setViewedMarks } = await import("../mods/gitview/shared.js");

// Rows as the engine sends them: k, o (old number), n (new number), the spans.
const ctx = (o, n, text = `c${n}`) => ({ k: "ctx", o, n, m: ` ${text}`, bg: null, s: [[`    ${n} `, "@gutter", null], [text, "#fff", null]] });
const del = (o, text = `d${o}`) => ({ k: "del", o, n: null, m: `-${text}`, bg: "@del", s: [["▌", "red", "@del"], [`   ${o} `, "@gutter", null], [text, "#fff", "@del"]] });
const add = (n, text = `a${n}`) => ({ k: "add", o: null, n, m: `+${text}`, bg: "@ins", s: [["▌", "green", "@ins"], [`   ${n} `, "@gutter", null], [text, "#fff", "@ins"]] });
const fold = () => ({ k: "fold", o: null, n: null, m: "", bg: "@fold", s: [["  ▸ ⋯ 2 unchanged lines", "@fold_fg", null]] });
// What a display row holds: the row's text on each side ("." for none).
const shape = (items) => items.map((it) => (it.pair ? `${it.pair.left ? it.pair.left.m.trim() : "."}|${it.pair.right ? it.pair.right.m.trim() : "."}` : "fold"));

test("context is on both sides; a run of removed and added rows goes side by side, row by row", () => {
  const rows = [ctx(1, 1), del(2), del(3), add(2), add(3), ctx(4, 4)];
  assert.deepEqual(shape(pairRows(rows)), ["c1|c1", "-d2|+a2", "-d3|+a3", "c4|c4"]);
});

test("more removed than added: the rest has nothing opposite (and the other way)", () => {
  assert.deepEqual(shape(pairRows([del(1), del(2), del(3), add(1)])), ["-d1|+a1", "-d2|.", "-d3|."]);
  assert.deepEqual(shape(pairRows([del(1), add(1), add(2), add(3)])), ["-d1|+a1", ".|+a2", ".|+a3"]);
  assert.deepEqual(shape(pairRows([add(1), add(2)])), [".|+a1", ".|+a2"]);
  assert.deepEqual(shape(pairRows([del(1), del(2)])), ["-d1|.", "-d2|."]);
});

test("a run in which added rows come before removed ones pairs the same way", () => {
  assert.deepEqual(shape(pairRows([add(1), add(2), del(1)])), ["-d1|+a1", ".|+a2"]);
});

test("a fold is one row across both columns; runs on each side of it pair on their own", () => {
  const rows = [del(1), add(1), fold(), add(9), ctx(10, 10)];
  const items = pairRows(rows);
  assert.deepEqual(shape(items), ["-d1|+a1", "fold", ".|+a9", "c10|c10"]);
  assert.equal(items[1].row, rows[2]);
  assert.equal(items[1].index, 2);
  assert.deepEqual(pairRows([]), []);
});

test("every display row has an index that grows down the list, so a selection is a range of them", () => {
  const rows = [ctx(1, 1), del(2), del(3), del(4), add(2), ctx(5, 5), add(6), add(7), del(6), fold(), ctx(20, 20)];
  const items = pairRows(rows);
  const idx = items.map((it) => it.index);
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
  assert.equal(new Set(idx).size, idx.length);
  // Every engine row is on one display row at least.
  const seen = new Set(items.flatMap((it) => (it.pair ? [it.li, it.ri] : [it.index])).filter((i) => i !== null));
  assert.deepEqual([...seen].sort((x, y) => x - y), rows.map((_, i) => i));
});

test("the engine rows of a selection, in the engine's order: what a note is about", () => {
  const rows = [ctx(1, 1), del(2), del(3), add(2), add(3), add(4), ctx(5, 6)];
  const items = pairRows(rows);
  // Display rows 1..2 (removed 2 | added 2, removed 3 | added 3).
  const [a, b] = [items[1].index, items[2].index];
  assert.deepEqual(rowsOf(items, a, b), [1, 2, 3, 4]);
  const note = noteRangeOf({ rows }, rowsOf(items, a, b));
  assert.deepEqual([note.start, note.end], [2, 3]);
  assert.equal(note.snippet, "-d2\n-d3\n+a2\n+a3\n");
  // The inline way over the same range gives the same numbers.
  assert.deepEqual(noteRange({ rows }, 1, 4).start, 2);
  // A fold alone is no code to note.
  assert.equal(noteRangeOf({ rows: [fold()] }, [0]), null);
});

test("an engine row is found on its display row, and the new side's row of one", () => {
  const rows = [ctx(1, 1), del(2), del(3), add(2)];
  const items = pairRows(rows);
  assert.equal(indexOf(items, 2), 2); // the removed row 3 has nothing opposite: its own row
  assert.equal(indexOf(items, 3), 1); // the added row 2 is beside the removed row 2
  assert.equal(indexOf(items, 99), null);
  assert.equal(newSide(items, items[1].index), 3); // the cursor on "removed 2 | added 2" means the added row
  assert.equal(newSide(items, items[2].index), null); // nothing on the new side
});

test("the old column's context numbers are the old file's; other rows keep theirs", () => {
  const c = ctx(3, 7);
  assert.deepEqual(oldColumn(c)[0], ["    3 ", "@gutter", null]);
  assert.deepEqual(oldColumn(c)[1], c.s[1]);
  const wide = { ...ctx(12, 120), s: [["  120 ", "@gutter", null], ["x", null, null]] };
  assert.equal(oldColumn(wide)[0][0], "   12 ");
  assert.equal(oldColumn(wide)[0][0].length, wide.s[0][0].length);
  const d = del(2);
  assert.equal(oldColumn(d), d.s);
  const a = add(5);
  assert.equal(oldColumn(a), a.s);
  assert.equal(MIN_WIDTH, 900);
});

// ---- notes and the composer under the rows ----------------------------------------------

const shapeDisplay = (out) => out.map((x) => (x.note ? `note:${x.note.text}` : x.composer ? "composer" : x.row?.k === "fold" ? `fold:${x.index}` : `row:${x.index}`));

test("side by side a note card follows the display row whose new side has its line; the composer the row the selection ends on", () => {
  const rows = [ctx(1, 1), del(2), add(2), add(3), ctx(3, 4)];
  const diff = { rows };
  const pairs = pairRows(rows);
  const notes = [{ end: 3, text: "on 3" }, { end: 0, text: "file" }];
  assert.deepEqual(shapeDisplay(displayRows(diff, notes, null, pairs)), ["note:file", "row:0", "row:1", "row:3", "note:on 3", "row:4"]);
  // The composer under the display row it was asked for (its index).
  assert.deepEqual(shapeDisplay(displayRows(diff, [], 1, pairs)), ["row:0", "row:1", "composer", "row:3", "row:4"]);
  // A removed row with nothing opposite has no new line: no card there.
  const lone = pairRows([ctx(1, 1), del(2), del(3), add(2)]);
  assert.deepEqual(shapeDisplay(displayRows({ rows: [ctx(1, 1), del(2), del(3), add(2)] }, [{ end: 2, text: "x" }], null, lone)), ["row:0", "row:1", "note:x", "row:2"]);
  // Inline stays as it was.
  assert.deepEqual(shapeDisplay(displayRows(diff, notes, 1)), ["note:file", "row:0", "row:1", "composer", "row:2", "row:3", "note:on 3", "row:4"]);
});

// ---- the toggles ----------------------------------------------------------------------

test("the diff asks the engine to ignore whitespace only when it is on", () => {
  const view = { root: "/r", on: null, path: "a.rs", kind: "modified" };
  assert.equal(diffArgs(view, { dark: true, unfold: false }).includes("--ignore-all-space"), false);
  assert.equal(diffArgs(view, { dark: true, unfold: false, ignoreSpace: true }).includes("--ignore-all-space"), true);
  // With --unless, the same flag: the same rows to compare against.
  const a = diffArgs(view, { dark: true, unfold: false, ignoreSpace: true, unless: "h" });
  assert.deepEqual(a.slice(a.indexOf("--ignore-all-space")), ["--ignore-all-space", "--unless", "h"]);
});

test("| is shift and the key the backslash is on; w, e, E and / are their own", () => {
  assert.equal(keyName({ key: "\\", modifiers: { shift: true } }), "|");
  assert.equal(keyName({ key: "|", modifiers: {} }), "|");
  assert.equal(keyName({ key: "\\", modifiers: {} }), "\\");
  assert.equal(keyName({ key: "e", modifiers: { shift: true } }), "E");
  assert.equal(keyName({ key: "/", modifiers: {} }), "/");
  assert.equal(keyName({ key: "/", modifiers: { shift: true } }), "?");
});

test("side by side, whitespace and the hidden viewed files are kept in shared state; marks bump a counter", () => {
  reset();
  assert.deepEqual([diffSide(), diffWs(), hideViewed()], [false, false, false]);
  setDiffSide(true);
  setDiffWs(true);
  setHideViewed(true);
  assert.deepEqual([diffSide(), diffWs(), hideViewed()], [true, true, true]);
  assert.equal(world.shared["gitview.diffSide"], true);
  assert.deepEqual([viewedMarks(), viewedSeq()], [[], 0]);
  setViewedMarks([["k", "s"]]);
  assert.deepEqual([viewedMarks(), viewedSeq()], [[["k", "s"]], 1]);
  setViewedMarks([]);
  assert.equal(viewedSeq(), 2);
});

// ---- the real engine ---------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const BIN = ["../../target/release/herdr-gitview", "../../target/debug/herdr-gitview"].map((p) => join(here, p)).find(existsSync);

test("rows from the real engine pair up as the diff reads, and hiding whitespace leaves the re-indented line out", { skip: !BIN && "no built herdr-gitview" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "gv-sbs-"));
  const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "head\nfn one()\n  two\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nend\n");
  git("add", ".");
  git("commit", "-q", "-m", "a");
  writeFileSync(join(dir, "a.txt"), "head\nfn one(x)\n    two\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\nend\nmore\n");
  const run = (extra = []) => JSON.parse(execFileSync(BIN, ["json", "diff", "--repo", dir, "--path", "a.txt", "--kind", "modified", ...extra], { encoding: "utf8", env: { ...process.env, GITVIEW_CONFIG_DIR: join(dir, ".git/none") } }));
  const plain = run();
  const p = pairRows(plain.rows);
  assert.ok(p.some((it) => it.pair && it.pair.left?.k === "del" && it.pair.right?.k === "add"), "a removed row beside an added one");
  assert.ok(p.some((it) => it.row?.k === "fold"), "the folded run across both");
  // Whitespace hidden: "  two" → "    two" is no change; `one(x)` still is.
  const ws = run(["--ignore-all-space"]);
  assert.equal(ws.ignore_all_space, true);
  assert.deepEqual(ws.rows.filter((r) => r.k === "del" || r.k === "add").map((r) => r.m), ["-fn one()", "+fn one(x)", "+more"]);
  assert.equal(plain.rows.filter((r) => r.k === "del").length, 2);
});

// ---- the pane's cursor over the display rows -------------------------------------------

// The pane's own methods on a bare object: just what they read.
async function pane(rows, { width = 1000, side = true } = {}) {
  const { default: Pane } = await import("../mods/gitview-diff/main.js");
  const flashed = [];
  const p = Object.assign(Object.create(Pane.prototype), {
    diff: { rows }, cursor: 0, anchor: null, width, side, scroll: { height: 360, offsets: [0], top: 0 }, display: [],
    flash: { set: (m) => flashed.push(m) }, composer: { set_value() {}, focus() {} }, pendingNote: null,
    place: { tab: () => null }, view: { path: "a.rs", section: "changes", cached: false }, cursorKick: () => {}, focusHere() {}, inPreview: () => false,
  });
  p.flashed = flashed;
  return p;
}
// Two removed, one added (a pair and a lone removed row), around context.
const ROWS = () => [ctx(1, 1), del(2), del(3), add(2), ctx(4, 3), fold(), ctx(9, 8)];

test("side by side shows only on a pane 900 px wide or more", async () => {
  assert.equal((await pane(ROWS(), { width: 1000 })).sbs(), true);
  assert.equal((await pane(ROWS(), { width: 899 })).sbs(), false);
  assert.equal((await pane(ROWS(), { width: 1000, side: false })).sbs(), false);
});

test("j and k step over display rows: the removed row and the added one beside it are one stop", async () => {
  const p = await pane(ROWS());
  const stops = [];
  for (let i = 0; i < 6; i++) {
    stops.push(p.cursor);
    p.line(1);
  }
  assert.deepEqual(stops, [0, 1, 2, 4, 5, 6]); // 0 ctx, 1 (del 2 | add 2), 2 (del 3 | .), 4 ctx, 5 fold, 6 ctx; then the end
  p.line(-1);
  assert.equal(p.cursor, 5);
  p.line(-Infinity);
  assert.equal(p.cursor, 0);
  p.line(Infinity);
  assert.equal(p.cursor, 6);
  // Inline, one engine row at a time, as before.
  const inline = await pane(ROWS(), { side: false });
  inline.line(3);
  assert.equal(inline.cursor, 3);
});

test("the line under the cursor is the new side's: enter and a note mean the added line", async () => {
  const p = await pane(ROWS());
  p.cursor = 1; // removed 2 | added 2 (the added row is engine row 3 → its new line 2)
  assert.equal(p.lineAt(1), 2);
  // The lone removed row has no new line: the next one there is (as inline).
  assert.equal(p.lineAt(2), 2);
  assert.deepEqual(p.lineKey(1), { n: 2 });
});

test("leaving two columns puts the cursor on the new side's row; entering snaps it onto a display row", async () => {
  const p = await pane(ROWS());
  const noted = p.cursor = 1;
  p.side = false;
  p.layoutChanged(true, null);
  assert.equal(p.cursor, 3); // the added row beside the removed one
  p.side = true;
  p.layoutChanged(false, null);
  assert.equal(p.cursor, 1); // back on its display row
  assert.equal(noted, 1);
  // A selection anchor moves with it.
  p.anchor = 2;
  p.side = false;
  p.layoutChanged(true, null);
  assert.equal(p.anchor, 2);
  // Nothing changes when the layout is the same.
  p.layoutChanged(false, null);
  assert.equal(p.cursor, 3);
});

test("a note written on selected display rows is about their rows on both sides, with the new side's numbers", async () => {
  const p = await pane(ROWS());
  p.cursor = 2;
  p.anchor = 1;
  p.annotate();
  assert.deepEqual([p.pendingNote.start, p.pendingNote.end], [2, 3]);
  assert.equal(p.pendingNote.snippet, "-d2\n-d3\n+a2\n");
  assert.equal(p.pendingNote.after, 2); // the composer goes under the last selected display row
});

test("a pane that's too narrow says so once, in words", async () => {
  const p = await pane(ROWS(), { width: 600 });
  p.sayNarrow();
  p.sayNarrow();
  assert.equal(p.flashed.length, 1);
  assert.match(p.flashed[0], /900 px/);
  assert.match(p.flashed[0], /inline/);
});

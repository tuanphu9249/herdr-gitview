// Search in the diff (search.js): what matches, where, in which order, and how the
// matches are marked. Plain rows as the engine sends them, no app.
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { MAX_MATCHES, contentText, countLine, exact, findIn, firstFrom, inOrder, markSpans, stepFrom } = await import("../mods/gitview-diff/search.js");
const { pairRows, placeMap } = await import("../mods/gitview-diff/sidebyside.js");

const ctx = (o, n, text) => ({ k: "ctx", o, n, m: ` ${text}`, bg: null, s: [[`    ${n} `, "@gutter", null], [text, "#fff", null]] });
const del = (o, text) => ({ k: "del", o, n: null, m: `-${text}`, bg: "@del", s: [["▌", "red", "@del"], [`   ${o} `, "@gutter", null], [text, "#fff", "@del"]] });
const add = (n, text) => ({ k: "add", o: null, n, m: `+${text}`, bg: "@ins", s: [["▌", "green", "@ins"], [`   ${n} `, "@gutter", null], [text, "#fff", "@ins"]] });
const fold = () => ({ k: "fold", o: null, n: null, m: "", bg: "@fold", s: [["  ▸ ⋯ 2 unchanged lines", "@fold_fg", null]] });

test("the text searched is the row's content, not its line number or its sign", () => {
  const rows = [ctx(1, 1234, "alpha"), add(5678, "beta")];
  assert.equal(contentText(rows[0].s), "alpha");
  assert.equal(contentText(rows[1].s), "beta");
  assert.equal(findIn(rows, "1234").list.length, 0);
  assert.equal(findIn(rows, "5678").list.length, 0);
  assert.equal(findIn(rows, "▌").list.length, 0);
  assert.equal(findIn(rows, "alpha").list.length, 1);
});

test("smart case: all lower case matches any case; an upper-case letter makes it exact", () => {
  const rows = [ctx(1, 1, "Foo foo FOO")];
  assert.deepEqual(findIn(rows, "foo").list.map((m) => m.from), [0, 4, 8]);
  assert.deepEqual(findIn(rows, "Foo").list.map((m) => m.from), [0]);
  assert.deepEqual(findIn(rows, "FOO").list.map((m) => m.from), [8]);
  assert.equal(exact("foo"), false);
  assert.equal(exact("fOo"), true);
  assert.equal(exact("a b"), false);
  assert.equal(exact("1"), false);
});

test("the query is plain text, not a pattern", () => {
  const rows = [ctx(1, 1, "a.c abc a+c (x) [y] ^$ \\d")];
  assert.equal(findIn(rows, "a.c").list.length, 1);
  assert.equal(findIn(rows, "a+c").list.length, 1);
  assert.equal(findIn(rows, "(x)").list.length, 1);
  assert.equal(findIn(rows, "[y]").list.length, 1);
  assert.equal(findIn(rows, "^$").list.length, 1);
  assert.equal(findIn(rows, "\\d").list.length, 1);
  assert.equal(findIn(rows, ".*").list.length, 0);
});

test("matches do not overlap; each says its row and offsets; an empty query finds nothing", () => {
  const rows = [ctx(1, 1, "aaaa"), ctx(2, 2, "none"), ctx(3, 3, "xaa")];
  const f = findIn(rows, "aa");
  assert.deepEqual(f.list, [{ row: 0, from: 0, to: 2 }, { row: 0, from: 2, to: 4 }, { row: 2, from: 1, to: 3 }]);
  assert.deepEqual([...f.byRow.keys()], [0, 2]);
  assert.equal(f.byRow.get(0).length, 2);
  assert.equal(findIn(rows, "").list.length, 0);
});

test("a match over a letter that grows in lower case keeps its offsets", () => {
  const rows = [ctx(1, 1, "İx İx")];
  const f = findIn(rows, "x");
  assert.deepEqual(f.list.map((m) => rows[0].s[1][0].slice(m.from, m.to)), ["x", "x"]);
});

test("a fold is not searched; the result says the diff has folds", () => {
  const rows = [ctx(1, 1, "unchanged"), fold(), add(9, "unchanged lines")];
  const f = findIn(rows, "unchanged");
  assert.deepEqual(f.list.map((m) => m.row), [0, 2]);
  assert.equal(f.folds, 1);
  assert.equal(findIn([ctx(1, 1, "x")], "x").folds, 0);
});

test("the count line: where the match is, how many, and the folds' note", () => {
  assert.equal(countLine({ query: "foo", total: 17, at: 2, folds: false }), "3 of 17");
  assert.equal(countLine({ query: "foo", total: 17, at: 2, folds: true }), "3 of 17 · not in folded lines");
  assert.equal(countLine({ query: "foo", total: 0, at: 0, folds: true }), "no match · not in folded lines");
  assert.equal(countLine({ query: "foo", total: 0, at: 0, folds: false }), "no match");
  assert.equal(countLine({ query: "foo", total: 5000, at: 0, capped: true, folds: false }), "1 of 5000+");
  assert.equal(countLine({ query: "", total: 0, at: 0, folds: true }), "");
});

test("a query that matches everywhere stops at MAX_MATCHES and says so", () => {
  const rows = Array.from({ length: MAX_MATCHES + 10 }, (_, i) => ctx(i, i, "e"));
  const f = findIn(rows, "e");
  assert.equal(f.list.length, MAX_MATCHES);
  assert.equal(f.capped, true);
  assert.equal(findIn(rows.slice(0, 10), "e").capped, false);
});

test("a 20,000 row diff is searched in a blink", () => {
  const rows = Array.from({ length: 20000 }, (_, i) => ctx(i, i, `const value${i} = compute(${i}); // Some Words here`));
  const t0 = performance.now();
  const f = findIn(rows, "words");
  const ms = performance.now() - t0;
  assert.equal(f.list.length, MAX_MATCHES);
  assert.ok(ms < 500, `${ms} ms`);
  const t1 = performance.now();
  findIn(rows, "zzzz");
  assert.ok(performance.now() - t1 < 500);
});

test("marks: each matched piece gets the find background, the current one its own; the gutter is untouched", () => {
  const row = add(7, "foo bar foo");
  const f = findIn([row], "foo");
  const out = markSpans(row.s, f.byRow.get(0), f.list[1]);
  assert.deepEqual(out.slice(0, 2), row.s.slice(0, 2));
  assert.deepEqual(out.slice(2), [["foo", "#fff", "@find"], [" bar ", "#fff", "@ins"], ["foo", "#fff", "@find_cur"]]);
  // No match: the very same spans.
  assert.equal(markSpans(row.s, undefined, null), row.s);
  assert.equal(markSpans(row.s, [], null), row.s);
});

test("marks: a match across two spans marks both pieces; the text is unchanged", () => {
  const spans = [["    1 ", "@gutter", null], ["const fo", "#1", null], ["o = 1", "#2", "@ins_emph"]];
  const f = findIn([{ k: "ctx", s: spans }], "foo");
  const out = markSpans(spans, f.byRow.get(0), null);
  assert.deepEqual(out.slice(1), [["const ", "#1", null], ["fo", "#1", "@find"], ["o", "#2", "@find"], [" = 1", "#2", "@ins_emph"]]);
  assert.equal(contentText(out), contentText(spans));
});

// ---- order and stepping ------------------------------------------------------------

test("inline, the matches are in the engine's order; side by side, in the order of the display rows", () => {
  // Engine order: d0 d1 a2 a3. Side by side, d0 and a2 are on one display row, d1 and a3 on the next.
  const rows = [del(1, "hit"), del(2, "hit"), add(1, "hit"), add(2, "hit")];
  const f = findIn(rows, "hit");
  assert.deepEqual(inOrder(f.list, (r) => r).map((m) => m.row), [0, 1, 2, 3]);
  const place = ((at) => (r) => at.get(r))(placeMap(pairRows(rows)));
  assert.deepEqual(inOrder(f.list, place).map((m) => m.row), [0, 2, 1, 3]);
  assert.deepEqual([0, 1, 2, 3].map(place), [0, 1, 0, 1]);
});

test("placeMap: a context row is on its own display row; a fold too", () => {
  const rows = [ctx(1, 1, "a"), del(2, "b"), add(2, "c"), fold(), ctx(9, 9, "d")];
  const at = placeMap(pairRows(rows));
  assert.deepEqual([0, 1, 2, 3, 4].map((r) => at.get(r)), [0, 1, 1, 3, 4]);
});

test("the first match at or after a display row; none after it", () => {
  const list = [{ row: 1 }, { row: 4 }, { row: 4 }, { row: 9 }];
  const same = (r) => r;
  assert.equal(firstFrom(list, same, 0), 0);
  assert.equal(firstFrom(list, same, 4), 1);
  assert.equal(firstFrom(list, same, 5), 3);
  assert.equal(firstFrom(list, same, 10), -1);
  assert.equal(firstFrom([], same, 0), -1);
});

test("n and N: the next and the previous match, round the ends with a flag; from where the cursor is", () => {
  const list = [{ row: 1 }, { row: 4 }, { row: 9 }];
  const same = (r) => r;
  // On a match: its neighbour.
  assert.deepEqual(stepFrom(list, same, 1, list[0], 1), { index: 1, wrapped: false });
  assert.deepEqual(stepFrom(list, same, 4, list[1], -1), { index: 0, wrapped: false });
  // Past the ends: round.
  assert.deepEqual(stepFrom(list, same, 9, list[2], 1), { index: 0, wrapped: true });
  assert.deepEqual(stepFrom(list, same, 1, list[0], -1), { index: 2, wrapped: true });
  // The cursor moved off the current match (j, k, a click): the next one after the cursor, the previous one before it.
  assert.deepEqual(stepFrom(list, same, 6, list[0], 1), { index: 2, wrapped: false });
  assert.deepEqual(stepFrom(list, same, 6, list[0], -1), { index: 1, wrapped: false });
  assert.deepEqual(stepFrom(list, same, 12, list[0], 1), { index: 0, wrapped: true });
  assert.deepEqual(stepFrom(list, same, 0, null, -1), { index: 2, wrapped: true });
  // One match: n stays on it and says it went round.
  assert.deepEqual(stepFrom([list[0]], same, 1, list[0], 1), { index: 0, wrapped: true });
  assert.deepEqual(stepFrom([], same, 0, null, 1), { index: -1, wrapped: false });
});

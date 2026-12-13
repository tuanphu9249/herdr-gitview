// Long lines in the diff pane (wrap.js): how many lines a row takes in a column,
// where it breaks, and that no text is lost at any width. Plain rows, no app.
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { CELL, MAX_LINES, MIN_CONTENT, PAD, cellWidth, cellsIn, lineCount, markText, pageRows, textCells, wrapRow } = await import("../mods/gitview-diff/wrap.js");

const GUTTER = "    1 "; // 6 cells, as the engine writes it
const row = (text, fg = "#fff") => [[GUTTER, "@gutter", null], [text, fg, null]];
// What a line shows after its gutter or its blank.
const shown = (line, indent = 6) => line.map((s) => s[0]).join("").slice(indent);

test("cellsIn: the cells of a column, with room kept at its edge; 0 when the width is unknown", () => {
  assert.equal(cellsIn(0), 0);
  assert.equal(cellsIn(PAD), 0);
  assert.equal(cellsIn(Number.NaN), 0);
  assert.equal(cellsIn(undefined), 0);
  assert.equal(cellsIn(1000), Math.floor((1000 - PAD) / CELL));
  // One cell is the monospace advance (0.6 em of the 12 px text) with a little in reserve.
  assert.ok(CELL > 7.2 && CELL < 7.6);
});

test("cell widths: one for a letter, two for a wide character, none for a mark, four for a tab", () => {
  assert.equal(cellWidth("a".codePointAt(0)), 1);
  assert.equal(cellWidth("é".codePointAt(0)), 1);
  assert.equal(cellWidth("日".codePointAt(0)), 2);
  assert.equal(cellWidth("😀".codePointAt(0)), 2);
  assert.equal(cellWidth(0x301), 0);
  assert.equal(cellWidth(9), 4);
  assert.equal(textCells("ab日"), 4);
  assert.equal(textCells("é"), 1);
  assert.equal(textCells("\tx"), 5);
  assert.equal(textCells(""), 0);
});

test("a short row is one line; a row exactly as long as the column is one; one more is two", () => {
  const cols = 60; // 6 for the gutter, 54 for the text
  assert.equal(lineCount(row("short"), cols), 1);
  assert.equal(lineCount(row("x".repeat(54)), cols), 1);
  assert.equal(lineCount(row("x".repeat(55)), cols), 2);
  assert.equal(lineCount(row("x".repeat(108)), cols), 2);
  assert.equal(lineCount(row("x".repeat(109)), cols), 3);
  assert.equal(lineCount(row(""), cols), 1);
});

test("a row of three lines: the gutter is on the first line only, the others start with a blank as wide", () => {
  const spans = row("a".repeat(54) + "b".repeat(54) + "c".repeat(10));
  const lines = wrapRow(spans, 60);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0][0], [GUTTER, "@gutter", null]);
  for (const l of lines.slice(1)) assert.deepEqual(l[0], [" ".repeat(6), null, null]);
  assert.equal(shown(lines[0]), "a".repeat(54));
  assert.equal(shown(lines[1].map((s) => (s[1] ? s : [s[0].replace(/ /g, " "), null, null]))), "b".repeat(54));
  assert.equal(shown(lines[2]), "c".repeat(10));
});

test("a row that fits, or a column that is not known, is the row's own spans", () => {
  const spans = row("x".repeat(20));
  assert.deepEqual(wrapRow(spans, 60), [spans]);
  assert.equal(wrapRow(spans, 60)[0], spans);
  const long = row("x".repeat(500));
  assert.equal(wrapRow(long, 0)[0], long); // zero width
  assert.equal(lineCount(long, 0), 1);
  assert.equal(lineCount(long, -5), 1);
  // Too narrow to hold anything useful (gutter and four cells): not wrapped.
  assert.equal(lineCount(long, 6 + MIN_CONTENT - 1), 1);
  assert.equal(lineCount(long, 6 + MIN_CONTENT) > 1, true);
});

test("the colours of a span stay on its pieces; a wide character is not split between lines", () => {
  const spans = [[GUTTER, "@gutter", null], ["abc", "#111", "@ins_emph"], ["日本語日本語日本語", "#222", null]];
  const lines = wrapRow(spans, 6 + 7); // 7 cells of text per line
  // "abc" (3 cells) and two wide characters (4); then three wide characters (6) per line: a fourth would be 8.
  assert.deepEqual(lines[0].slice(1), [["abc", "#111", "@ins_emph"], ["日本", "#222", null]]);
  assert.deepEqual(lines.slice(1).map((l) => l.slice(1)), [[["語日本", "#222", null]], [["語日本", "#222", null]], [["語", "#222", null]]]);
  for (const l of lines) assert.ok(l.slice(1).reduce((n, s) => n + textCells(s[0]), 0) <= 7);
});

test("no text is lost at any width: every character is on some line, in order", () => {
  const text = "const résumé = \"日本語 text\" + 'x'.repeat(7); // 😀 end".repeat(3);
  const spans = [[GUTTER, "@gutter", null], [text.slice(0, 40), "#1", null], [text.slice(40, 90), "#2", "@ins"], [text.slice(90), "#3", null]];
  for (let cols = 6 + MIN_CONTENT; cols <= 200; cols++) {
    const lines = wrapRow(spans, cols);
    assert.equal(lines.length, lineCount(spans, cols), `count at ${cols}`);
    // Each line is its gutter or blank, then its text.
    const cut = lines.length > MAX_LINES;
    const body = (cut ? lines.slice(0, -1) : lines).map((l) => l.slice(1));
    const kept = body.map((l) => l.map((s) => s[0]).join("")).join("");
    if (!cut) assert.equal(kept, text, `text at ${cols}`);
    else {
      // A cut row: what it shows is the start of the text, and the mark counts the rest.
      assert.ok(text.startsWith(kept), `prefix at ${cols}`);
      // (In a column too narrow for a number the mark is a bare "…".)
      const left = /(\d+) more/.exec(lines.at(-1).at(-1)[0])?.[1];
      if (left) assert.equal([...kept].length + Number(left), [...text].length, `left at ${cols}`);
      else assert.equal(lines.at(-1).at(-1)[0], "…");
    }
    for (const l of body) assert.ok(l.reduce((n, s) => n + textCells(s[0]), 0) <= cols - 6, `line width at ${cols}`);
  }
});

test("a row with no gutter wraps from its left edge", () => {
  const lines = wrapRow([["x".repeat(25), "#fff", null]], 10);
  assert.deepEqual(lines.map((l) => l.map((s) => s[0]).join("")), ["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
});

test("a changed row's gutter is its bar and its number: both stay on the first line, the blank is as wide as both", () => {
  const spans = [["▌", "green", "@ins"], ["   12 ", "@gutter", null], ["y".repeat(30), "#fff", "@ins"]];
  const lines = wrapRow(spans, 7 + 10);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[0].slice(0, 2), spans.slice(0, 2));
  assert.equal(lines[1][0][0], " ".repeat(7));
});

test("one line of 100,000 characters is cut: MAX_LINES lines and one that says how many are left", () => {
  const spans = row("m".repeat(100000));
  const cols = 100; // 94 cells of text
  const lines = wrapRow(spans, cols);
  assert.equal(lines.length, MAX_LINES + 1);
  assert.equal(lineCount(spans, cols), MAX_LINES + 1);
  const shownChars = MAX_LINES * 94;
  const last = lines.at(-1);
  assert.equal(last.at(-1)[0], `… (${100000 - shownChars} more characters)`);
  assert.equal(last.at(-1)[1], "@fold_fg");
  assert.equal(last[0][0], " ".repeat(6));
  // A row of exactly MAX_LINES lines is not cut.
  assert.equal(lineCount(row("x".repeat(94 * MAX_LINES)), cols), MAX_LINES);
  assert.equal(lineCount(row("x".repeat(94 * MAX_LINES + 1)), cols), MAX_LINES + 1);
  assert.equal(wrapRow(row("x".repeat(94 * MAX_LINES + 1)), cols).at(-1).at(-1)[0], "… (1 more characters)");
});

test("the count of what is left counts characters, across spans and over a wide one", () => {
  const spans = [[GUTTER, "@gutter", null], ["a".repeat(200), "#1", null], ["日".repeat(100), "#2", null], ["z".repeat(50), "#3", null]];
  const lines = wrapRow(spans, 6 + 14); // 14 cells per line: 20 lines hold 280 of the 450
  assert.equal(lines.length, MAX_LINES + 1);
  const left = Number(/\((\d+) more/.exec(lines.at(-1).at(-1)[0])[1]);
  const kept = lines.slice(0, -1).map((l) => l.slice(1).map((s) => s[0]).join("")).join("");
  assert.equal([...kept].length + left, 200 + 100 + 50);
});

test("the mark is shortened for a column too narrow for it", () => {
  assert.equal(markText(12, 40), "… (12 more characters)");
  assert.equal(markText(12, 15), "… (12 more)");
  assert.equal(markText(12, 5), "…");
  const lines = wrapRow(row("w".repeat(5000)), 6 + 8);
  assert.equal(lines.at(-1).at(-1)[0].length <= 8, true);
});

test("a 20,000 row diff is measured quickly", () => {
  const rows = Array.from({ length: 20000 }, (_, i) => row(`const value${i} = compute(${i}) + ${"x".repeat(i % 150)};`));
  const t0 = performance.now();
  let lines = 0;
  for (const r of rows) lines += lineCount(r, 100);
  const ms = performance.now() - t0;
  assert.ok(lines > 20000);
  assert.ok(ms < 1000, `${ms} ms`);
  // Measured again at another width: the rows' shapes are kept.
  for (const r of rows) lineCount(r, 80);
});

test("a page is the rows that fit: wrapped rows are taller, so fewer; at least one", () => {
  const sizes = [18, 18, 36, 18, 54, 18, 18, 18, 18, 18];
  const all = () => true;
  assert.equal(pageRows(sizes, all, 0, 1, 90), 3); // 18 + 36 + 18 = 72; the 54 row would make 126
  assert.equal(pageRows(sizes, all, 9, -1, 90), 4); // 18*4 = 72; the 54 row would make 126
  assert.equal(pageRows(sizes, all, 0, 1, 10), 1); // nothing fits, still one
  assert.equal(pageRows(sizes, all, 9, 1, 90), 1); // at the end
  // A note card between rows takes its height but is not a row.
  assert.equal(pageRows([18, 18, 80, 18, 18, 18], (i) => i !== 2, 0, 1, 130), 2); // 18 + 80 + 18 = 116, then 134
});

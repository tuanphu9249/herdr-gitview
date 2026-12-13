// Notes in Blame and in a Markdown Preview (this fork): the anchors (notes.js),
// where a note shows in each mode, and the pane's `a` in both, in plain
// gitview and in a review (with the app's modules stubbed; the look is for
// the live check).
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

const noop = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : noop()), apply: () => noop() });
const cx = new Proxy({}, { get: (t, k) => (k === "spawn" ? () => {} : noop()) });
globalThis.window = { paint_path: () => noop() };

const N = await import("../mods/gitview-diff/notes.js");
const { default: GitDiff } = await import("../mods/gitview-diff/main.js");
const { displayRows } = await import("../mods/gitview-diff/diffview.js");
const { blameRows } = await import("../mods/gitview-diff/blame.js");
const { previewBody, notesStrip } = await import("../mods/gitview-diff/preview.js");
const mode = await import("../mods/gitview/reviewmode.js");
const store = await import("../mods/gitview/reviewstore.js");
const { notesOf, notesKey } = await import("../mods/gitview/shared.js");
const { sendNotes } = await import("../mods/gitview/actions.js");

const blame = (...lines) => blameRows({ lines: lines.map((s) => ({ c: 0, s: [[s, null, null]] })) });
const FILE = "src/a.rs";

// ---- the anchor of lines ---------------------------------------------------------------------------

test("a note on blame lines is an ordinary note: the file's line numbers, side new, the lines with a space as their sign", () => {
  const rows = blame("one", "two", "three", "four");
  const n = N.blameNote(FILE, rows, 1, 2);
  assert.deepEqual(n.anchor, { file: FILE, side: "new", line: 2, endLine: 3, code: " two\n three" });
  assert.deepEqual([n.start, n.end, n.snippet], [2, 3, " two\n three\n"]);
  // One line: no endLine.
  assert.deepEqual(N.blameNote(FILE, rows, 3, 3).anchor, { file: FILE, side: "new", line: 4, code: " four" });
  assert.equal(N.blameNote(FILE, rows, 5, 5), null);
  assert.equal(N.blameNote("../x", rows, 0, 0), null); // a path local-review would refuse
});

test("a note on many lines keeps 20 lines and 2,000 characters of code, and the real last line", () => {
  const rows = blame(...Array.from({ length: 30 }, (_, i) => `l${i + 1}`));
  const n = N.blameNote(FILE, rows, 0, 29);
  assert.equal(n.anchor.code.split("\n").length, 20);
  assert.deepEqual([n.anchor.line, n.anchor.endLine], [1, 30]);
  const wide = blame("x".repeat(1500), "y".repeat(1500));
  assert.ok(N.blameNote(FILE, wide, 0, 1).anchor.code.length <= 2000);
});

test("why Blame takes no note: plain gitview only on the working tree's text, a review on any version", () => {
  assert.equal(N.blameWhy({ review: false, rev: null }), null);
  assert.match(N.blameWhy({ review: false, rev: "abc" }), /committed version/);
  assert.match(N.blameWhy({ review: false, rev: null, before: true }), /earlier version/);
  assert.equal(N.blameWhy({ review: true, rev: "abc", before: true }), null);
  assert.match(N.blameWhy({ review: true, ready: false }), /still loading/);
});

// ---- where a note shows in Blame ---------------------------------------------------------------------

const plainNote = (o) => ({ id: "n1", file: FILE, section: "changes", cached: false, start: 2, end: 3, text: "why", snippet: "", ...o });

test("Blame shows the working tree's plain notes under their last line; a whole-file note first; not the staged side's, not another file's, not on another version", () => {
  const rows = blame("a", "b", "c", "d");
  const plain = [plainNote({}), plainNote({ id: "w", start: 0, end: 0 }), plainNote({ id: "s", cached: true }), plainNote({ id: "o", file: "other.rs" }), plainNote({ id: "gone", start: 8, end: 9 })];
  const shown = N.blameNotes({ file: FILE, rows, plain, worktree: true });
  assert.deepEqual(shown.map((n) => [n.id, n.at]), [["n1", 2], ["w", -1]]);
  assert.deepEqual(N.blameNotes({ file: FILE, rows, plain, worktree: false }), []);
  const display = N.blameDisplay(rows, shown, 1);
  assert.deepEqual(display.map((d) => (d.row ? `r${d.index}` : d.note ? d.note.id : "composer")), ["w", "r0", "r1", "composer", "r2", "n1", "r3"]);
});

test("a note written in Diff shows in Blame by its code, wherever the lines moved; removed lines and the old side stay out", () => {
  const rows = blame("a", "b", "c", "d", "e");
  const own = (id, anchor) => ({ id, type: "comment", body: id, anchor: { file: FILE, ...anchor }, createdAt: 0 });
  const comments = [
    own("c_00000001", { side: "new", line: 9, endLine: 10, code: "+c\n+d" }), // the lines moved: found by their text
    own("c_00000002", { side: "new", line: 2, endLine: 4, code: "+b\n-gone\n c" }), // a removed line between: it has no place in the text
    own("c_00000003", { side: "old", line: 1, code: "-a" }), // the old side
    own("c_00000004", { side: "new", line: 1, code: "+nowhere" }),
  ];
  const shown = N.blameNotes({ file: FILE, rows, comments });
  assert.deepEqual(shown.map((n) => [n.id, n.at, n.start, n.end]), [["c_00000001", 3, 3, 4], ["c_00000002", 2, 2, 3]]);
});

test("a note written in Blame shows in Diff where its lines are in the diff: a plain one by its line numbers, a review's by its text", () => {
  const rows = [
    { k: "ctx", o: 1, n: 1, m: " a", s: [["a"]] },
    { k: "del", o: 2, n: null, m: "-b", s: [["b"]] },
    { k: "add", o: null, n: 2, m: "+B", s: [["B"]] },
    { k: "ctx", o: 3, n: 3, m: " c", s: [["c"]] },
  ];
  const plain = displayRows({ rows }, [{ id: "p", text: "t", start: 2, end: 3, side: "new" }]);
  assert.deepEqual(plain.map((d) => (d.note ? "note" : d.row.m)), [" a", "-b", "+B", " c", "note"]);
  const note = N.blameNote(FILE, blame("a", "B", "c"), 1, 2); // code " B\n c": the signs are not the diff's
  const comment = { id: "c_00000009", type: "comment", body: "x", anchor: note.anchor };
  const placed = mode.placeNotes([comment], FILE, rows);
  assert.deepEqual(placed.map((n) => [n.start, n.end, n.at]), [[2, 3, 3]]);
});

test("a review's judging of a diff leaves a note of a file's text alone: its scope is no diff", () => {
  const note = N.blameNote(FILE, blame("a", "b"), 0, 1);
  const comment = { id: "c_0000000a", type: "comment", body: "x", anchor: note.anchor };
  // The diff has a removed line between the two: not found there, still not outdated.
  const rows = [{ k: "ctx", n: 1, o: 1, m: " a" }, { k: "del", o: 2, n: null, m: "-z" }, { k: "ctx", n: 2, o: 3, m: " b" }];
  const r = mode.evaluate([comment], { [comment.id]: N.NOTE_SCOPE }, FILE, "changes", rows);
  assert.equal(r.comments[0].outdated, undefined);
});

// ---- the Markdown selection ------------------------------------------------------------------------------

const MD = "# Title\n\nFirst paragraph with some words.\nIt goes on here.\n\n- item one\n- item two\n";

test("the selection's offsets become lines; the code is the source lines it touches, with a space as the sign", () => {
  const from = MD.indexOf("some words");
  const to = MD.indexOf("It goes") + 2;
  const n = N.selectionNote("README.md", MD, { start: from, end: to });
  assert.deepEqual(n.anchor, { file: "README.md", side: "new", line: 3, endLine: 4, code: " First paragraph with some words.\n It goes on here." });
  assert.equal(n.quote, "some words.\nIt");
  assert.deepEqual([n.start, n.end, n.from, n.to], [3, 4, from, to]);
  assert.equal(n.snippet, `${n.anchor.code}\n`);
  // Words in one line: one line.
  const one = N.selectionNote("README.md", MD, { start: MD.indexOf("Title"), end: MD.indexOf("Title") + 5 });
  assert.deepEqual(one.anchor, { file: "README.md", side: "new", line: 1, code: " # Title" });
});

test("white space round the selection does not count; a selection that ends at a line break does not reach the next line", () => {
  const start = MD.indexOf("First");
  const n = N.selectionNote("a.md", MD, { start: start - 1, end: MD.indexOf("It goes") });
  assert.deepEqual([n.start, n.end, n.quote], [3, 3, "First paragraph with some words."]);
  assert.equal(N.selectionNote("a.md", MD, { start: 7, end: 9 }), null); // only blank lines
  assert.equal(N.selectionNote("a.md", MD, { start: 5, end: 5 }), null);
  assert.equal(N.selectionNote("a.md", MD, { start: -1, end: "x" }), null);
  assert.equal(N.selectionNote("a.md", MD, undefined), null);
  // Offsets past the text are cut to it.
  assert.equal(N.selectionNote("a.md", MD, { start: MD.indexOf("item two"), end: 9999 }).end, 7);
});

test("windows line endings give the same lines, without the \\r in the code", () => {
  const text = "one\r\ntwo words\r\nthree\r\n";
  const n = N.selectionNote("a.md", text, { start: text.indexOf("two"), end: text.indexOf("three") + 3 });
  assert.deepEqual([n.start, n.end, n.anchor.code], [2, 3, " two words\n three"]);
});

test("a long selection: the quote is 500 characters at most, the code 20 lines and 2,000 characters; the lines are all counted", () => {
  const text = Array.from({ length: 40 }, (_, i) => `line number ${i + 1} ${"w".repeat(30)}`).join("\n");
  const n = N.selectionNote("a.md", text, { start: 0, end: text.length });
  assert.equal(n.quote.length <= 500, true);
  assert.equal(n.anchor.code.split("\n").length, 20);
  assert.deepEqual([n.start, n.end], [1, 40]);
  const wide = `${"x".repeat(1900)}\n${"y".repeat(1900)}`;
  assert.ok(N.selectionNote("a.md", wide, { start: 0, end: wide.length }).anchor.code.length <= 2000);
});

test("no selection: plain gitview gets the whole-file note, a review the file from line 1 to its last", () => {
  assert.deepEqual(N.fileNote("a.md", MD, { review: false }), { anchor: null, start: 0, end: 0, snippet: "", quote: "", whole: true });
  const r = N.fileNote("a.md", MD, { review: true });
  assert.deepEqual([r.anchor.file, r.anchor.side, r.anchor.line, r.anchor.endLine], ["a.md", "new", 1, 7]); // the last line break starts no line
  assert.equal(r.anchor.code.split("\n").length, 7);
  assert.equal(N.fileNote("a.md", "", { review: true }).anchor.line, 1);
});

test("why a Preview takes no note: not Markdown, a deleted file, a version that is not the working tree's (plain)", () => {
  const md = { kind: "markdown", deleted: false, side: "worktree" };
  assert.equal(N.previewWhy({ review: false, ...md }), null);
  assert.match(N.previewWhy({ review: false, ...md, kind: "image" }), /Markdown only/);
  assert.match(N.previewWhy({ review: false, ...md, kind: "html" }), /Markdown only/);
  assert.match(N.previewWhy({ review: true, ...md, deleted: true }), /deleted/);
  assert.match(N.previewWhy({ review: false, ...md, side: "index" }), /working tree/);
  assert.match(N.previewWhy({ review: false, ...md, side: "commit:abc" }), /working tree/);
  assert.equal(N.previewWhy({ review: true, ...md, side: "commit:abc" }), null);
  assert.match(N.previewWhy({ review: true, ...md, ready: false }), /still loading/);
});

// ---- where a note shows in the Preview ----------------------------------------------------------------

test("the Preview marks a plain note's words when it can find them, else its lines; a whole-file note has no mark", () => {
  const from = MD.indexOf("some words");
  const words = { id: "q", file: "a.md", cached: false, start: 3, end: 3, text: "x", quote: "some words" };
  const lines = { id: "l", file: "a.md", cached: false, start: 6, end: 7, text: "y" };
  const whole = { id: "w", file: "a.md", cached: false, start: 0, end: 0, text: "z" };
  const lost = { id: "m", file: "a.md", cached: false, start: 3, end: 3, text: "t", quote: "not in the text" };
  const out = N.previewNotes({ file: "a.md", text: MD, plain: [lines, words, whole, lost, { ...words, id: "s", cached: true }, { ...words, id: "o", file: "b.md" }], worktree: true });
  const line3 = [MD.indexOf("First"), MD.indexOf("First") + "First paragraph with some words.".length];
  assert.deepEqual(out.map((n) => [n.id, n.from, n.to]), [
    ["w", null, null],
    ["m", ...line3], // its words are not in the text: the line is marked
    ["q", from, from + 10],
    ["l", MD.indexOf("- item one"), MD.indexOf("- item two") + "- item two".length],
  ]);
  assert.deepEqual(N.previewNotes({ file: "a.md", text: MD, plain: [words], worktree: false }), []);
});

test("a review's comment is found in the Preview by its code (a note from Diff too); a note of the whole file has no mark", () => {
  const sel = N.selectionNote("a.md", MD, { start: MD.indexOf("It goes"), end: MD.indexOf("It goes") + 7 });
  const whole = N.fileNote("a.md", MD, { review: true });
  const comments = [
    { id: "c_00000001", type: "comment", body: "on x", anchor: sel.anchor },
    { id: "c_00000002", type: "comment", body: "all", anchor: whole.anchor },
    { id: "c_00000003", type: "comment", body: "old", anchor: { file: "a.md", side: "old", line: 1, code: "-# Title" } },
  ];
  const out = N.previewNotes({ file: "a.md", text: MD, comments });
  assert.deepEqual(out.map((n) => [n.id, n.start, n.end, n.review]), [["c_00000002", 1, 7, true], ["c_00000001", 4, 4, true]]);
  assert.equal(out[0].from, null);
  assert.equal(out[1].from, MD.indexOf("It goes"));
});

test("the mark's colour is the theme's yellow, stronger when picked; a theme without one falls back", () => {
  const t = { ansi3: "#ccaa00", foreground: "#ffffff" };
  assert.equal(N.markColour(t, true), "#ccaa0052");
  assert.equal(N.markColour(t, true, true), "#ccaa008c");
  assert.equal(N.markColour(t, false), "#ccaa0073");
  assert.equal(N.markColour({ foreground: "#ffffff" }, true), "#ffffff33");
});

test("the Preview and its strip build with marks, a selection handler, a composer and notes", () => {
  const t = { foreground: "#ccc", dim: "#666", accent: "#4af", muted: "#999", border: "#333", raised: "#222", hover: "#111" };
  const p = { kind: "markdown", text: MD, deleted: false };
  assert.ok(previewBody(p, { t, uiFont: "Geist", narrow: false, marks: [{ start: 2, end: 5, color: "#ff000040" }], onSelect() {}, top: {}, strip: {} }));
  assert.ok(previewBody({ ...p, kind: "html" }, { t, uiFont: "Geist", marks: [{ start: 2, end: 5, color: "x" }] }));
  assert.ok(notesStrip([{ id: "a", text: "one\ntwo", start: 3, end: 3, quote: "some words" }, { id: "b", text: "x", start: 0, end: 0 }], { t, uiFont: "Geist", selected: "a", onPick() {}, onDelete() {} }));
});

test("a note on selected words names them at the head of its text: one line, 200 characters", () => {
  assert.equal(mode.withQuote("fix this", "some  words\nhere"), "on “some words here”: fix this");
  assert.equal(mode.withQuote("fix this", ""), "fix this");
  assert.equal(mode.withQuote("fix this", undefined), "fix this");
  assert.ok(mode.withQuote("t", "x".repeat(900)).length < 230);
});

test("sending notes: a note on selected words reaches the agent with its words at the head, the other notes as they were", async () => {
  reset();
  world.config = JSON.stringify({ bin: "/bin/herdr-gitview" });
  const sent = [];
  world.exec = async (_bin, argv) => {
    const at = argv.indexOf("notes");
    if (at < 0) return { code: 0, stdout: "{}", stderr: "" }; // the config's reads
    sent.push(JSON.parse(argv[at + 2]));
    return { code: 0, stdout: JSON.stringify({ message: "m" }), stderr: "" };
  };
  world.shared["gitview.notes"] = {
    ":/r": [
      { id: "a", file: "a.md", section: "changes", cached: false, start: 3, end: 3, text: "clearer?", snippet: " words\n", quote: "some  words" },
      { id: "b", file: "b.rs", section: "changes", cached: false, start: 1, end: 1, text: "plain", snippet: "+x\n" },
    ],
  };
  assert.equal(await sendNotes(":/r", "s1"), true);
  assert.deepEqual(sent[0].map((n) => n.text), ["on “some words”: clearer?", "plain"]);
  assert.equal(sent[0].every((n) => !("quote" in n) && !("id" in n) && !("section" in n)), true);
});

// ---- the pane ------------------------------------------------------------------------------------------------------

const ID = "r_0123456789ab";
const TAB = "tb2";
const PLAN = { cwd: "/r", mode: "uncommitted", target: null, head: "a".repeat(40) };
const VIEW = { root: "/r", on: null, path: FILE, kind: "modified", letter: "M", section: "changes", scope: "unstaged", rev: "x", add: 1, del: 0 };

function pane({ review = false, view = VIEW } = {}) {
  reset({ spaces: [{ id: "s1", tabs: [{ id: TAB }, { id: "tb1" }] }], props: { tab: TAB, space: "s1", ...(review ? { review: { id: ID } } : {}) } });
  if (review) store.setReview(TAB, { ...store.newReview({ id: ID, returnTab: "tb1", plan: PLAN }), phase: "ready", title: "t", session: "s" });
  const p = new GitDiff();
  p.init({}, cx);
  p.view = view;
  p.flashed = [];
  p.flash = { set: (m) => p.flashed.push(m), clear() {}, text: null };
  p.focusHere = () => {};
  return p;
}

function inBlame(p, lines = ["one", "two", "three", "four"], spec = null) {
  p.blameMode = true;
  p.blameAt = spec;
  p.blame = { key: p.blameKeyNow(), rows: blame(...lines), commits: [], file: FILE };
  return p;
}

function inPreview(p, { text = MD, side = "worktree", kind = "markdown", deleted = false, path = "README.md" } = {}) {
  p.view = { ...p.view, path };
  p.blameMode = false;
  p.preview = { kind, text, side, deleted, view: p.view };
  return p;
}

test("Blame, plain gitview: v and a note the selected lines; enter saves a note of the repo on the working tree's side, with the lines as its snippet", () => {
  const p = inBlame(pane());
  assert.equal(p.ready(), true);
  p.bcursor = 1;
  p.selectKey(); // v
  p.bcursor = 2;
  assert.deepEqual(p.blameSelection(), [1, 2]);
  p.annotate();
  assert.deepEqual(p.pendingNote, { mode: "blame", file: FILE, section: "changes", cached: false, start: 2, end: 3, snippet: " two\n three\n", quote: "", after: 2 });
  p.saveNote(" why? ", cx);
  const saved = notesOf(notesKey(null, "/r"));
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].file, saved[0].start, saved[0].end, saved[0].text, saved[0].cached, saved[0].snippet], [FILE, 2, 3, "why?", false, " two\n three\n"]);
  assert.equal("quote" in saved[0], false);
  assert.equal(p.pendingNote, null);
  assert.equal(p.banchor, null);
  // It shows in Blame under its last line (a card).
  const shown = p.blameNotesNow();
  assert.deepEqual(shown.map((n) => [n.id === saved[0].id, n.at, n.review]), [[true, 2, false]]);
});

test("Blame without a selection notes the cursor's line", () => {
  const p = inBlame(pane());
  p.bcursor = 3;
  p.annotate();
  assert.deepEqual([p.pendingNote.start, p.pendingNote.end, p.pendingNote.snippet], [4, 4, " four\n"]);
});

test("Blame, plain gitview: no note on a commit's version, the Committed view or an earlier version; the line says why", () => {
  const p = inBlame(pane({ view: { ...VIEW, section: "commit", commit: "c".repeat(40) } }));
  p.annotate();
  assert.equal(p.pendingNote ?? null, null);
  assert.match(p.flashed.at(-1), /committed version/);
  const q = inBlame(pane(), undefined, { rev: "p1", path: FILE });
  q.annotate();
  assert.match(q.flashed.at(-1), /earlier version/);
  assert.equal(q.pendingNote ?? null, null);
  const d = inBlame(pane({ view: { ...VIEW, kind: "deleted" } }));
  d.annotate();
  assert.match(d.flashed.at(-1), /committed version/); // a deleted file is blamed as HEAD has it
});

test("Blame in a review: a note on any version, a comment with the lines as code, in the scope of a file's text", () => {
  const p = inBlame(pane({ review: true, view: { ...VIEW, section: "committed", to: "head" } }), undefined, { rev: "p1", path: FILE });
  p.bcursor = 0;
  p.banchor = 1;
  p.annotate();
  assert.deepEqual(p.pendingNote.anchor, { file: FILE, side: "new", line: 1, endLine: 2, code: " one\n two" });
  p.saveNote("check", cx);
  const rec = store.reviewIn(TAB);
  assert.deepEqual([rec.comments.length, rec.comments[0].body, rec.comments[0].anchor.code], [1, "check", " one\n two"]);
  assert.equal(rec.scopes[rec.comments[0].id], "file");
  assert.equal(world.shared["gitview.notes"], undefined);
  // Shown in Blame under its last line; the card's button deletes it (the pane's handler).
  const [n] = p.blameNotesNow();
  assert.deepEqual([n.at, n.review], [1, true]);
  p.deleteNote(n, cx);
  assert.equal(store.reviewIn(TAB).comments.length, 0);
});

test("Blame in a review that is still loading: the line says so", () => {
  const p = inBlame(pane({ review: true }));
  store.patchReview(TAB, { phase: "loading" });
  p.annotate();
  assert.match(p.flashed.at(-1), /still loading/);
  assert.equal(p.pendingNote ?? null, null);
});

test("esc in Blame clears the lines first and goes back after; a click is no selection, a drag is", () => {
  const p = inBlame(pane());
  p.openBlamedCommit = () => {};
  p.blameTrail = [{ at: null, cursor: 0 }];
  p.blameAt = { rev: "p1", path: FILE };
  p.loadBlame = () => {};
  p.blameDown(0, { click_count: 1, modifiers: {} }, cx);
  p.blameOver(2, cx);
  p.up(cx);
  assert.deepEqual(p.blameSelection(), [0, 2]);
  p.escape(cx);
  assert.equal(p.banchor, null);
  assert.equal(p.blameTrail.length, 1);
  p.blameDown(1, { click_count: 1, modifiers: {} }, cx);
  p.up(cx);
  assert.equal(p.banchor, null); // a click
  assert.equal(p.bcursor, 1);
  // Shift-click extends from the anchor.
  p.banchor = 1;
  p.blameDown(3, { click_count: 1, modifiers: { shift: true } }, cx);
  p.up(cx);
  assert.deepEqual(p.blameSelection(), [1, 3]);
});

test("a Diff note and a Blame note do not meet: the composer shows only in the body it was opened in", () => {
  const p = inBlame(pane());
  p.annotate();
  assert.ok(p.pendingNoteFor("blame"));
  assert.equal(p.pendingNoteFor("diff"), null);
  assert.equal(p.pendingNoteFor("preview"), null);
  p.pendingNote = { file: FILE, start: 1, end: 1, after: 0 }; // as Diff writes it: no mode
  assert.ok(p.pendingNoteFor("diff"));
  assert.equal(p.pendingNoteFor("blame"), null);
});

test("Preview, plain gitview: the selected words become a note with real lines, the source lines as snippet and the words as quote", () => {
  const p = inPreview(pane());
  assert.equal(p.markdownPreview(), true);
  const at = MD.indexOf("some words");
  p.pvSelect({ range: { start: at, end: at + 10 }, text: "some words" }, cx);
  p.annotate();
  assert.deepEqual(p.pendingNote, { mode: "preview", file: "README.md", section: "changes", cached: false, start: 3, end: 3, snippet: " First paragraph with some words.\n", quote: "some words" });
  assert.deepEqual(p.flashed, []);
  p.saveNote("clearer?", cx);
  const [saved] = notesOf(notesKey(null, "/r"));
  assert.deepEqual([saved.file, saved.start, saved.end, saved.quote, saved.text], ["README.md", 3, 3, "some words", "clearer?"]);
  assert.equal(p.pvSel, null);
  // Listed and marked in the Preview, and shown by its line in Diff.
  const [n] = p.previewNotesNow();
  assert.deepEqual([n.from, n.to, n.quote], [at, at + 10, "some words"]);
  assert.equal(displayRows({ rows: [{ k: "ctx", n: 3, o: 3, m: " x", s: [] }] }, [saved]).filter((d) => d.note).length, 1);
});

test("Preview with no selection: the whole-file note, and the line says so", () => {
  const p = inPreview(pane());
  p.annotate();
  assert.deepEqual([p.pendingNote.start, p.pendingNote.end, p.pendingNote.quote], [0, 0, ""]);
  assert.match(p.flashed.at(-1), /whole file/);
  // A selection of white space only is no selection.
  const q = inPreview(pane());
  q.pvSelect({ range: { start: 7, end: 9 }, text: "" }, cx);
  q.annotate();
  assert.match(q.flashed.at(-1), /no words in that selection/);
  assert.equal(q.pendingNote.end, 0);
});

test("Preview: a selection that clears (a click on a button) is kept until a new one, esc or a saved note", () => {
  const p = inPreview(pane());
  p.pvSelect({ range: { start: 2, end: 7 }, text: "Title" }, cx);
  p.pvSelect(null, cx);
  p.pvSelect({ text: "no range (HTML)" }, cx);
  assert.deepEqual(p.pvSel.range, { start: 2, end: 7 });
  p.escape(cx);
  assert.equal(p.pvSel, null);
});

test("Preview: images, HTML, a deleted file and a staged or committed version take no note, with the reason", () => {
  for (const [opts, why] of [[{ kind: "image", path: "a.png" }, /Markdown only/], [{ kind: "html", path: "a.html" }, /Markdown only/], [{ deleted: true }, /deleted/], [{ side: "index" }, /working tree/], [{ side: "commit:abc" }, /working tree/]]) {
    const p = inPreview(pane(), opts);
    p.annotate();
    assert.match(p.flashed.at(-1), why);
    assert.equal(p.pendingNote ?? null, null);
  }
});

test("Preview in a review: the comment carries the lines and the code; the words go at the head of its text (local-review keeps no quote)", () => {
  const p = inPreview(pane({ review: true }), { side: "commit:abc" });
  const at = MD.indexOf("some words");
  p.pvSelect({ range: { start: at, end: at + 10 }, text: "some words" }, cx);
  p.annotate();
  assert.deepEqual(p.pendingNote.anchor, { file: "README.md", side: "new", line: 3, code: " First paragraph with some words." });
  p.saveNote("clearer?", cx);
  const [c] = store.reviewIn(TAB).comments;
  assert.equal(c.body, "on “some words”: clearer?");
  assert.equal("quote" in c.anchor, false);
  assert.equal(store.reviewIn(TAB).scopes[c.id], "file");
  // Listed in the Preview, marked by its line (the quote is not kept).
  const [n] = p.previewNotesNow();
  assert.deepEqual([n.id, n.review, n.from], [c.id, true, MD.indexOf("First")]);
});

test("the Note button of the header shows only while Markdown words are selected", () => {
  const p = inPreview(pane());
  assert.equal(p.markdownPreview() && p.ready() && Boolean(p.pvSel), false);
  p.pvSelect({ range: { start: 2, end: 7 }, text: "Title" }, cx);
  assert.equal(p.markdownPreview() && p.ready() && Boolean(p.pvSel), true);
});

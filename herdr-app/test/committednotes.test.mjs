// Notes on committed changes (this fork): a commit's diff and the Committed
// section take a note outside a review; the note keeps the commit (or the
// range), shows again on that commit and file only, reaches the agent with
// its commit named, and the notes list opens the commit at its lines.
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

const noop = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : noop()), apply: () => noop() });
const cx = new Proxy({}, { get: (t, k) => (k === "spawn" ? () => {} : noop()) });
globalThis.window = { paint_path: () => noop() };

const { default: GitDiff } = await import("../mods/gitview-diff/main.js");
const { default: GitList } = await import("../mods/gitview/main.js");
const { noteIsOn, noteScope, noteTag } = await import("../mods/gitview/model.js");
const { displayRows, noteSideOf } = await import("../mods/gitview-diff/diffview.js");
const { blameNotes, blameWhy, previewNotes, previewWhy } = await import("../mods/gitview-diff/notes.js");
const { withWhere } = await import("../mods/gitview/reviewmode.js");
const { sendNotes } = await import("../mods/gitview/actions.js");
const { jumpToNote, noteRow } = await import("../mods/gitview/notesview.js");
const { FileList } = await import("../mods/gitview/filelist.js");
const { Loads } = await import("../mods/gitview/modkit.js");
const { notesKey, notesOf, viewIn } = await import("../mods/gitview/shared.js");

const FILE = "src/a.rs";
const C1 = "c".repeat(40);
const C2 = "d".repeat(40);
const MB = "a".repeat(40);
const HEAD = "b".repeat(40);
const ctxRow = (o, n, text = `c${n}`) => ({ k: "ctx", o, n, m: ` ${text}`, s: [[text, null, null]] });
const delRow = (o, text = `d${o}`) => ({ k: "del", o, n: null, m: `-${text}`, bg: "@del", s: [[text, null, null]] });
const addRow = (n, text = `a${n}`) => ({ k: "add", o: null, n, m: `+${text}`, bg: "@ins", s: [[text, null, null]] });
const ROWS = [ctxRow(1, 1), delRow(2), delRow(3), addRow(2), ctxRow(4, 3)];

const WORK = { root: "/r", on: null, path: FILE, kind: "modified", letter: "M", section: "changes", cached: false, scope: "uncommitted", rev: "x", add: 1, del: 2 };
const STAGED = { ...WORK, section: "staged", cached: true, scope: "staged" };
const COMMIT = { ...WORK, section: "commit", commit: C1, short: C1.slice(0, 7), scope: `commit ${C1.slice(0, 7)}` };
const COMMITTED = { ...WORK, section: "committed", base: { label: "main", merge_base: MB }, to: "head", head: HEAD, scope: "committed vs main" };
const BRANCH = { ...WORK, section: "branch", base: { label: "main", merge_base: MB }, scope: "vs main" };
const KEY = notesKey(null, "/r");

function pane(view) {
  reset({ spaces: [{ id: "s1", tabs: [{ id: "tb1" }] }], props: { tab: "tb1", space: "s1" } });
  const p = new GitDiff();
  p.init({}, cx);
  p.view = view;
  p.diffView = view;
  p.diff = { rows: ROWS };
  p.flashed = [];
  p.flash = { set: (m) => p.flashed.push(m), clear() {}, text: null };
  p.focusHere = () => {};
  return p;
}

// ---- where a note is written, and where it shows ---------------------------------------

test("a view's note scope: staged or unstaged side, a commit, the Committed range; the Branch view takes none", () => {
  assert.deepEqual(noteScope(WORK), { cached: false });
  assert.deepEqual(noteScope(STAGED), { cached: true });
  assert.deepEqual(noteScope(COMMIT), { cached: false, commit: C1 });
  assert.deepEqual(noteScope(COMMITTED), { cached: false, range: { label: "main", mb: MB, head: HEAD } });
  assert.equal(noteScope(BRANCH), null);
  assert.equal(noteScope(null), null);
});

test("an id that is not a sha takes no note (it would reach an argument when the note is opened)", () => {
  assert.equal(noteScope({ ...COMMIT, commit: "--output=/x" }), null);
  assert.equal(noteScope({ ...COMMITTED, head: "HEAD; rm" }), null);
  assert.equal(noteScope({ ...COMMITTED, base: { label: "main" } }), null);
});

test("a note shows on its own commit, range or side, and on no other diff of the file", () => {
  const onCommit = { id: "1", file: FILE, cached: false, commit: C1 };
  const onRange = { id: "2", file: FILE, cached: false, range: { label: "main", mb: MB, head: HEAD } };
  const onWork = { id: "3", file: FILE, cached: false };
  const onIndex = { id: "4", file: FILE, cached: true };
  const shows = (n) => [WORK, STAGED, COMMIT, { ...COMMIT, commit: C2 }, COMMITTED, { ...COMMITTED, head: C2 }, BRANCH].map((v) => noteIsOn(n, v));
  assert.deepEqual(shows(onCommit), [false, false, true, false, false, false, false]);
  assert.deepEqual(shows(onRange), [false, false, false, false, true, false, false]);
  assert.deepEqual(shows(onWork), [true, false, false, false, false, false, false]);
  assert.deepEqual(shows(onIndex), [false, true, false, false, false, false, false]);
});

test("the notes list tags a committed note with its short sha or its base, a working-tree note with nothing", () => {
  assert.equal(noteTag({ commit: C1 }), C1.slice(0, 7));
  assert.equal(noteTag({ range: { label: "main", mb: MB, head: HEAD } }), "vs main");
  assert.equal(noteTag({ cached: false }), "");
});

// ---- writing --------------------------------------------------------------------------------

test("a note on a commit's diff keeps the commit, the file, the lines and the side; it shows on that commit's diff only", () => {
  const p = pane(COMMIT);
  p.cursor = 3;
  p.annotate();
  assert.deepEqual(p.flashed, []);
  assert.deepEqual(p.pendingNote, { file: FILE, section: "commit", cached: false, commit: C1, side: "new", start: 2, end: 2, snippet: "+a2\n", after: 3 });
  p.saveNote(" why? ", cx);
  const [n] = notesOf(KEY);
  assert.deepEqual([n.file, n.commit, n.side, n.start, n.end, n.text, n.cached, "range" in n], [FILE, C1, "new", 2, 2, "why?", false, false]);
  assert.equal(noteIsOn(n, COMMIT), true);
  // Not on the working tree's diff of the same file, nor on another commit.
  assert.equal(noteIsOn(n, WORK) || noteIsOn(n, STAGED) || noteIsOn(n, { ...COMMIT, commit: C2 }), false);
});

test("the pane draws the note under its row on its commit, and not on the working tree's diff", () => {
  const p = pane(COMMIT);
  p.cursor = 3;
  p.annotate();
  p.saveNote("here", cx);
  const shape = (view) => {
    p.view = view;
    p.diffView = view;
    p.bodyNow = () => ({ old: false, kind: "diff" });
    p.dispKey = null;
    p.draw(cx);
    return p.display.filter((d) => d.note).length;
  };
  assert.equal(shape(COMMIT), 1);
  assert.equal(shape(WORK), 0);
});

test("a note on the Committed section keeps the base's merge-base and the HEAD of the list", () => {
  const p = pane(COMMITTED);
  p.cursor = 4;
  p.annotate();
  p.saveNote("range note", cx);
  const [n] = notesOf(KEY);
  assert.deepEqual(n.range, { label: "main", mb: MB, head: HEAD });
  assert.equal("commit" in n, false);
  assert.equal(noteIsOn(n, COMMITTED), true);
  assert.equal(noteIsOn(n, { ...COMMITTED, head: C2 }), false); // HEAD moved: the lines may have too
  assert.equal(noteIsOn(n, WORK), false);
});

test("the Branch view still takes no note, and says why", () => {
  const p = pane(BRANCH);
  p.annotate();
  assert.equal(p.pendingNote ?? null, null);
  assert.match(p.flashed.at(-1), /Branch view/);
});

test("staged and unstaged notes are written as before: no commit, no range, no side", () => {
  const p = pane(STAGED);
  p.cursor = 3;
  p.annotate();
  assert.deepEqual(p.pendingNote, { file: FILE, section: "staged", cached: true, start: 2, end: 2, snippet: "+a2\n", after: 3 });
  p.saveNote("x", cx);
  assert.deepEqual(Object.keys(notesOf(KEY)[0]).sort(), ["cached", "end", "file", "id", "section", "snippet", "start", "text"]);
});

test("a note on removed lines of a commit is of the old side, and its card follows the removed row", () => {
  const p = pane(COMMIT);
  p.cursor = 1;
  p.anchor = 2;
  p.annotate();
  assert.deepEqual([p.pendingNote.side, p.pendingNote.start, p.pendingNote.end], ["old", 2, 3]);
  assert.equal(noteSideOf({ rows: ROWS }, [1, 2]), "old");
  assert.equal(noteSideOf({ rows: ROWS }, [2, 3]), "new"); // removed and added together
  const shape = (out) => out.map((x) => (x.note ? `note:${x.note.text}` : `row:${x.index}`));
  const old = { text: "old", end: 3, side: "old" };
  const sameNumber = { text: "new", end: 3, side: "new" };
  assert.deepEqual(shape(displayRows({ rows: ROWS }, [old, sameNumber], null)), ["row:0", "row:1", "row:2", "note:old", "row:3", "row:4", "note:new"]);
});

test("the notes of a commit show in neither Blame nor the Preview of the working tree's text", () => {
  const plain = [{ id: "1", file: FILE, start: 1, end: 1, text: "c", cached: false, commit: C1 }, { id: "2", file: FILE, start: 1, end: 1, text: "r", cached: false, range: { label: "m", mb: MB, head: HEAD } }, { id: "3", file: FILE, start: 1, end: 1, text: "w", cached: false }];
  const rows = [{ n: 1, s: [["x", null, null]] }];
  assert.deepEqual(blameNotes({ file: FILE, rows, plain, worktree: true }).map((n) => n.text), ["w"]);
  assert.deepEqual(previewNotes({ file: FILE, text: "x\n", plain, worktree: true }).map((n) => n.text), ["w"]);
});

test("Blame and the Preview of a committed version still take no note, and point to the diff", () => {
  assert.match(blameWhy({ review: false, rev: C1 }), /committed version.*diff/);
  assert.match(previewWhy({ review: false, kind: "markdown", side: `commit:${C1}` }), /committed version.*diff/);
});

// ---- sending --------------------------------------------------------------------------------

test("what the agent reads names the commit or the range, and the old side; a working-tree note stays as it was", () => {
  assert.equal(withWhere("t", { commit: C1 }), `in commit ${C1.slice(0, 7)}: t`);
  assert.equal(withWhere("t", { commit: C1, side: "old" }), `in commit ${C1.slice(0, 7)}, removed lines: t`);
  assert.equal(withWhere("t", { range: { label: "main", mb: MB, head: HEAD } }), `in the committed changes against main (${MB.slice(0, 7)}..${HEAD.slice(0, 7)}): t`);
  assert.equal(withWhere("t", {}), "t");
  assert.ok(!withWhere("t", { range: { label: `ma\nin${"x".repeat(200)}`, mb: MB, head: HEAD } }).includes("\n"));
});

test("sending notes: committed notes carry their commit in the text, and no id, section or commit field reaches the engine", async () => {
  reset();
  world.config = JSON.stringify({ bin: "/bin/herdr-gitview" });
  const sent = [];
  world.exec = async (_bin, argv) => {
    const at = argv.indexOf("notes");
    if (at < 0) return { code: 0, stdout: "{}", stderr: "" };
    sent.push(JSON.parse(argv[at + 2]));
    return { code: 0, stdout: JSON.stringify({ message: "m" }), stderr: "" };
  };
  world.shared["gitview.notes"] = {
    [KEY]: [
      { id: "a", file: FILE, section: "commit", cached: false, commit: C1, side: "new", start: 2, end: 2, text: "on a commit", snippet: "+a2\n" },
      { id: "b", file: FILE, section: "committed", cached: false, range: { label: "main", mb: MB, head: HEAD }, side: "new", start: 4, end: 5, text: "on a range", snippet: " c\n" },
      { id: "c", file: FILE, section: "changes", cached: false, start: 1, end: 1, text: "plain", snippet: "+x\n" },
    ],
  };
  assert.equal(await sendNotes(KEY, "s1"), true);
  assert.deepEqual(sent[0].map((n) => n.text), [
    `in commit ${C1.slice(0, 7)}: on a commit`,
    `in the committed changes against main (${MB.slice(0, 7)}..${HEAD.slice(0, 7)}): on a range`,
    "plain",
  ]);
  assert.deepEqual(sent[0].map((n) => [n.file, n.start, n.end]), [[FILE, 2, 2], [FILE, 4, 5], [FILE, 1, 1]]);
  for (const n of sent[0]) for (const k of ["id", "section", "commit", "range", "side"]) assert.equal(k in n, false);
});

// ---- the notes list --------------------------------------------------------------------------

const t = new Proxy({}, { get: () => "#000000" });
const rowCtx = { t, selected: -1, hover: null, focused: false, onHover() {}, onClick() {}, onDelete() {} };

test("the notes list draws a committed note's row", () => {
  noteRow({ id: "a", file: FILE, start: 2, end: 2, text: "x", commit: C1 }, 0, rowCtx);
  noteRow({ id: "b", file: FILE, start: 2, end: 3, text: "x", range: { label: "main", mb: MB, head: HEAD } }, 0, rowCtx);
});

// A bare list in a repo: `exec` answers the engine's log and commit-files.
function list() {
  reset({ spaces: [{ id: "s1", tabs: [{ id: "tb1" }] }], props: { tab: "tb1", space: "s1" } });
  world.config = JSON.stringify({ bin: "/bin/herdr-gitview" });
  world.exec = async (_bin, argv) => {
    const at = argv.indexOf("json");
    const op = argv[at + 1];
    const arg = (name) => argv[argv.indexOf(name) + 1];
    if (op === "log") return { code: 0, stdout: JSON.stringify({ commits: arg("--rev") === C1 ? [{ sha: C1, short: C1.slice(0, 7), subject: "s" }] : [] }), stderr: "" };
    if (op === "commit-files") return { code: 0, stdout: JSON.stringify({ files: [{ path: "first.rs", kind: "modified", letter: "M", add: 1, del: 0, rev: "r1" }, { path: FILE, kind: "modified", letter: "M", add: 1, del: 2, rev: "r2" }] }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const sections = [{ id: "committed", title: "Committed", cached: false, files: [{ path: FILE, kind: "modified", letter: "M", add: 1, del: 0, rev: HEAD }] }];
  const work = new FileList({ branch: "feat", head: HEAD, base: { label: "main", merge_base: MB }, sections }, { root: "/r", on: null, base: { label: "main", merge_base: MB } }, new Set(), { query: "", hide: false, marks: new Map() });
  work.rebuild(false);
  const flashed = [];
  const v = Object.assign(Object.create(GitList.prototype), {
    mode: "notes", work, loads: new Loads(() => {}), flash: { set: (m) => flashed.push(m), clear() {} }, scroll: { top: 0, reveal() {}, measure() {} },
    tops: {}, noteSel: 0, commitFrom: null, commitFiles: null, ctx: { tab: "tb1" }, tr: { line() {} }, handedOff: () => false,
    leaveEditor: () => true, reveal() {}, place: { tab: () => "tb1", opensDiffPane: false }, viewId: "since",
  });
  return { v, flashed };
}
const settle = () => new Promise((r) => setTimeout(r, 20));
const runCx = () => {
  const c = { notify() {}, spawn: (f) => void f(c), sleep: async () => {}, timer: { every() {} } };
  return c;
};

test("selecting a note on a commit opens that commit's files with the note's file shown at its lines; esc goes back to the notes", async () => {
  const { v, flashed } = list();
  jumpToNote(v, { id: "a", file: FILE, start: 2, end: 3, text: "x", commit: C1 }, runCx());
  await settle();
  assert.deepEqual(flashed, []);
  assert.equal(v.mode, "commit");
  assert.equal(v.commitFiles.where.commit, C1);
  assert.equal(v.commitFrom, "notes");
  const shown = viewIn("tb1");
  assert.deepEqual([shown.path, shown.commit, shown.line], [FILE, C1, 3]);
});

test("a note on a commit that is gone says so, and a note with a bad id asks nothing", async () => {
  const { v, flashed } = list();
  jumpToNote(v, { id: "a", file: FILE, start: 1, end: 1, text: "x", commit: C2 }, runCx());
  await settle();
  assert.match(flashed.at(-1), /not in this repo any more/);
  assert.equal(v.mode, "notes");
  const asked = [];
  const exec = world.exec;
  world.exec = (...a) => (asked.push(a[1]), exec(...a));
  jumpToNote(v, { id: "b", file: FILE, start: 1, end: 1, text: "x", commit: "--output=/x" }, runCx());
  await settle();
  assert.match(flashed.at(-1), /not a valid id/);
  assert.equal(asked.length, 0);
});

test("selecting a note on the Committed section shows its file there, only while the base and HEAD are the same", async () => {
  const { v, flashed } = list();
  const note = { id: "r", file: FILE, start: 4, end: 5, text: "x", range: { label: "main", mb: MB, head: HEAD } };
  let shown = null;
  v.setMode = (mode, _cx, how) => { shown = [mode, how.row.file.path, how.line]; };
  jumpToNote(v, note, runCx());
  assert.deepEqual(shown, ["files", FILE, 5]);
  shown = null;
  jumpToNote(v, { ...note, range: { ...note.range, head: C2 } }, runCx());
  assert.equal(shown, null);
  assert.match(flashed.at(-1), /base or HEAD has moved/);
  jumpToNote(v, { ...note, file: "gone.rs" }, runCx());
  assert.match(flashed.at(-1), /not in the committed files/);
});

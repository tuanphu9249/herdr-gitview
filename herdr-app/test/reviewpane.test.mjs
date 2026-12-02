// Review mode in the two views (this fork), with the app's modules stubbed: the
// pane writes its notes as the review's comments, the list shows the review
// bar, the form and the notes in groups, and the keys S and X belong to a
// review only. (The look is the app's: that is for the live check.)
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

const noop = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : noop()), apply: () => noop() });
// A context whose tasks never run: init() starts them, the test drives the rest.
const cx = new Proxy({}, { get: (t, k) => (k === "spawn" ? () => {} : noop()) });
globalThis.window = { paint_path: () => noop() };

const { default: GitDiff } = await import("../mods/gitview-diff/main.js");
const { default: GitList } = await import("../mods/gitview/main.js");
const store = await import("../mods/gitview/reviewstore.js");
const { askIn } = await import("../mods/gitview/shared.js");
const { handleKey, chipsFor } = await import("../mods/gitview/keys.js");
const { FileList } = await import("../mods/gitview/filelist.js");

const ID = "r_0123456789ab";
const TAB = "tb2";
const PLAN = { cwd: "/r", mode: "uncommitted", target: null, head: "a".repeat(40) };
const ctxRow = (o, n, text = `c${n}`) => ({ k: "ctx", o, n, m: ` ${text}`, s: [[text, null, null]] });
const delRow = (o, text = `d${o}`) => ({ k: "del", o, n: null, m: `-${text}`, bg: "@del", s: [[text, null, null]] });
const addRow = (n, text = `a${n}`) => ({ k: "add", o: null, n, m: `+${text}`, bg: "@ins", s: [[text, null, null]] });
const VIEW = { root: "/r", on: null, path: "src/a.rs", kind: "modified", letter: "M", section: "staged", cached: true, scope: "staged", rev: "x", add: 2, del: 1 };

function world2(over = {}) {
  reset({ spaces: [{ id: "s1", tabs: [{ id: TAB }, { id: "tb1" }] }], ...over });
  store.setReview(TAB, { ...store.newReview({ id: ID, returnTab: "tb1", plan: PLAN }), phase: "ready", title: "My diff", session: "dotfiles" });
}

function pane(rows = [ctxRow(1, 1), delRow(2), delRow(3), addRow(2), ctxRow(4, 3)]) {
  world2({ props: { tab: TAB, space: "s1", review: { id: ID } } });
  const p = new GitDiff();
  p.init({}, cx);
  p.view = VIEW;
  p.diffView = VIEW;
  p.diff = { rows };
  p.flashed = [];
  p.flash = { set: (m) => p.flashed.push(m), clear() {}, text: null };
  return p;
}

test("in a review's tab the pane belongs to the tab its props name, and has no ×", () => {
  const p = pane();
  assert.equal(p.tab(), TAB);
  assert.equal(p.place.closeButton, false);
});

test("a note on removed rows only is about the old side; on anything else, the new side, with the signs in its code", () => {
  const p = pane();
  p.cursor = 2;
  p.anchor = 1;
  p.annotate();
  assert.deepEqual(p.pendingNote.anchor, { file: "src/a.rs", side: "old", line: 2, endLine: 3, code: "-d2\n-d3" });
  assert.equal(p.pendingNote.review, true);
  assert.equal(p.pendingNote.scope, "staged");
  p.pendingNote = null;
  p.cursor = 4;
  p.anchor = 3;
  p.annotate();
  assert.deepEqual(p.pendingNote.anchor, { file: "src/a.rs", side: "new", line: 2, endLine: 3, code: "+a2\n c3" });
});

test("a note can be written on a commit's diff and on the committed comparison too", () => {
  const p = pane();
  for (const view of [{ ...VIEW, section: "commit", commit: "c".repeat(40), cached: false }, { ...VIEW, section: "committed", cached: false, to: "head" }]) {
    p.view = view;
    p.pendingNote = null;
    p.cursor = 3;
    p.anchor = null;
    p.annotate();
    assert.equal(p.pendingNote?.anchor.side, "new");
  }
  assert.deepEqual(p.flashed, []);
});

test("the saved note is the review's comment, with the scope it was written in; the list will save it", () => {
  const p = pane();
  p.cursor = 3;
  p.anchor = null;
  p.annotate();
  p.saveNote("  why this? ", cx);
  const rec = store.reviewIn(TAB);
  assert.equal(rec.comments.length, 1);
  assert.deepEqual([rec.comments[0].body, rec.comments[0].type, rec.comments[0].anchor.code], ["why this?", "comment", "+a2"]);
  assert.equal(rec.scopes[rec.comments[0].id], "staged");
  assert.ok(rec.rev > rec.savedRev);
  assert.equal(world.shared["gitview.notes"], undefined); // not the repo's own notes
  assert.equal(p.pendingNote, null);
});

test("while the review loads, a note can't be written (its comments are not here yet)", () => {
  const p = pane();
  store.patchReview(TAB, { phase: "loading" });
  p.cursor = 3;
  p.annotate();
  assert.ok(!p.pendingNote);
  assert.match(p.flashed[0], /still loading/);
});

test("outside a review, a commit's diff takes a plain note; the Branch view takes none", () => {
  reset({ props: { tab: "t1" }, spaces: [{ id: "s", tabs: [{ id: "t1" }] }] });
  const p = new GitDiff();
  p.init({}, cx);
  p.view = { ...VIEW, commit: "c".repeat(40) };
  p.diff = { rows: [addRow(1)] };
  p.flash = { set: (m) => (p.said = m), clear() {} };
  p.annotate();
  assert.equal(p.said, undefined);
  assert.equal(p.pendingNote.commit, "c".repeat(40)); // a note of the repo, on that commit (committednotes.test.mjs)
  p.pendingNote = null;
  p.view = { ...VIEW, section: "branch", base: { label: "main", merge_base: "a".repeat(40) } };
  p.annotate();
  assert.match(p.said, /Branch view/);
  assert.equal(p.pendingNote, null);
});

test("a diff that is loaded moves its notes and marks the lost ones; the rows are the diff's own", () => {
  const p = pane();
  const own = (code, line) => store.addComment(TAB, { body: "n", anchor: { file: "src/a.rs", side: "new", line, code } }, "staged");
  const kept = own("+a2", 2);
  const lost = own("+gone", 9);
  p.reviewLook(VIEW, { rows: [ctxRow(1, 1), ctxRow(2, 2), addRow(3, "a2")] });
  const rec = store.reviewIn(TAB);
  assert.equal(rec.comments.find((c) => c.id === kept.id).anchor.line, 3);
  assert.equal(rec.comments.find((c) => c.id === lost.id).outdated, true);
  // Whitespace hidden or a cut diff: the rows are not the file's, nothing is judged.
  const rev = rec.rev;
  p.ws = true;
  p.reviewLook(VIEW, { rows: [] });
  p.ws = false;
  p.reviewLook(VIEW, { rows: [], truncated: true });
  assert.equal(store.reviewIn(TAB).rev, rev);
});

test("the pane draws a review's notes (found in the diff by their code) without error, side by side too", () => {
  const p = pane();
  store.addComment(TAB, { body: "removed side", anchor: { file: "src/a.rs", side: "old", line: 2, endLine: 3, code: "-d2\n-d3" } }, "staged");
  store.addComment(TAB, { body: "lost", anchor: { file: "src/a.rs", side: "new", line: 8, code: "+nope" } }, "staged");
  p.draw(cx);
  assert.equal(p.placed.length, 1);
  assert.equal(p.placed[0].side, "old");
  p.side = true;
  p.width = 1000;
  p.draw(cx);
  assert.equal(p.display.filter((d) => d.note).length, 1);
});

test("S and X ask the tab's list, only in a review; p says why it is off", () => {
  const p = pane();
  p.view = VIEW;
  p.key({ key: "S", modifiers: { shift: true } }, cx);
  assert.equal(askIn(TAB)?.op, "review-submit");
  p.key({ key: "X", modifiers: { shift: true } }, cx);
  assert.equal(askIn(TAB)?.op, "review-dismiss");
  p.flashed.length = 0;
  p.key({ key: "p", modifiers: {} }, cx);
  assert.match(p.flashed[0], /Submit \(S\)/);
  // Not a review: S does nothing here.
  store.patchReview(TAB, { phase: "held" });
  world.shared["gitview.ask"] = {};
  p.key({ key: "S", modifiers: { shift: true } }, cx);
  assert.equal(askIn(TAB), null);
});

// ---- the list ----------------------------------------------------------------------------

function list(plan = PLAN, { phase = "ready" } = {}) {
  const given = { cwd: plan.cwd, on: null, space: "s1", tab: TAB, review: { id: ID, returnTab: "tb1", mode: plan.mode, target: plan.target, head: plan.head } };
  reset({ props: given, spaces: [{ id: "s1", tabs: [{ id: TAB }, { id: "tb1" }] }] });
  const v = new GitList();
  v.init({}, cx);
  if (phase !== "ready") store.patchReview(TAB, { phase });
  else store.patchReview(TAB, { phase: "ready", title: "My diff", session: "dotfiles" });
  v.width = 400;
  v.flashed = [];
  v.flash = { set: (m) => v.flashed.push(m), clear() {}, text: null, at: 0 };
  const f = (path) => ({ path, kind: "modified", letter: "M", add: 1, del: 0, rev: `rev-${path}` });
  v.work = new FileList({ branch: "feat", scope: "worktree", sections: [{ id: "staged", title: "Staged", cached: true, files: [f("a.rs")] }] }, { root: "/r", on: null, base: null }, new Set(), v.lens);
  v.work.rebuild(false);
  return v;
}

test("each mode of an item sets the list's view the way local-review compared it", () => {
  const sha = "d".repeat(40);
  let v = list({ ...PLAN, mode: "staged" });
  assert.equal(v.viewId, "uncommitted");
  assert.equal(v.chosen, true);
  assert.deepEqual([...v.folds.uncommitted].sort(), ["changes", "conflicts", "untracked"]);
  v = list({ ...PLAN, mode: "uncommitted" });
  assert.deepEqual([v.viewId, [...v.folds.uncommitted]], ["uncommitted", []]);
  v = list({ ...PLAN, mode: "last-commit", head: sha });
  assert.deepEqual(v.reviewCommit, { sha });
  v = list({ ...PLAN, mode: "branch", target: "main" });
  assert.equal(v.viewId, "committed");
  assert.equal(v.reviewPlan.base.target, "main"); // its base resolves before the first status
});

test("the review's record exists from the start, in loading, with the id and the tab to go back to", () => {
  const v = list(PLAN, { phase: "loading" });
  const rec = store.reviewIn(TAB);
  assert.deepEqual([rec.id, rec.returnTab, rec.phase], [ID, "tb1", "loading"]);
  assert.equal(v.reviewing(), true);
  assert.ok(v.review);
});

test("a tab without a valid review id is plain gitview", () => {
  reset({ props: { cwd: "/r", on: null, space: "s1", tab: TAB, review: { id: "nope", mode: "staged" } }, spaces: [{ id: "s1", tabs: [{ id: TAB }] }] });
  const v = new GitList();
  v.init({}, cx);
  assert.equal(v.review, null);
  assert.equal(v.reviewing(), false);
});

test("the list draws the review bar, the Submit form and the notes in groups", () => {
  const v = list();
  v.draw(cx);
  const add = (body, anchor, scope = "staged") => store.addComment(TAB, { body, anchor }, scope);
  add("one", { file: "src/a.rs", side: "new", line: 2, code: "+x" });
  add("two", { file: "src/b.rs", side: "old", line: 4, code: "-y" });
  const lost = add("three", { file: "src/c.rs", side: "new", line: 1, code: "+z" });
  store.editComments(TAB, (comments, scopes) => ({ comments: comments.map((c) => (c.id === lost.id ? { ...c, outdated: true } : c)), scopes }));
  store.editComments(TAB, (comments, scopes) => ({ comments: [...comments, { id: "c_00000009", type: "general", body: "overall", createdAt: 1 }], scopes }));
  v.draw(cx);
  v.reviewSubmit(cx);
  assert.deepEqual(v.reviewForm, { verdict: "changes", sending: false });
  v.draw(cx);
  v.mode = "notes";
  v.draw(cx);
  assert.deepEqual(v.notes().map((n) => n.kind), ["general", "note", "note", "outdated"]);
  assert.deepEqual(v.noteItems().map((i) => i.header ?? i.note.kind), ["General", "general", "Notes", "note", "note", "Outdated", "outdated"]);
  // The bar's pill, the header's pill and the notes view count the same notes.
  assert.equal(store.reviewIn(TAB).comments.length, 4);
});

test("Submit opens the form: approve when there are no notes, changes when there are", () => {
  const v = list();
  v.reviewSubmit(cx);
  assert.equal(v.reviewForm.verdict, "approve");
  v.closeReviewForm(cx);
  assert.equal(v.reviewForm, null);
  store.addComment(TAB, { body: "x", anchor: { file: "a", side: "new", line: 1, code: "+a" } }, "staged");
  v.reviewSubmit(cx);
  assert.equal(v.reviewForm.verdict, "changes");
  v.pickVerdict("approve");
  assert.equal(v.reviewForm.verdict, "approve");
});

test("S and X are the list's keys in a review only; the form's keys come first while it is open", () => {
  const v = list();
  const press = (key) => handleKey(v, { key, modifiers: { shift: key.length === 1 && key !== key.toLowerCase() } }, cx);
  assert.equal(press("S"), true);
  assert.ok(v.reviewForm);
  assert.equal(press("2"), true);
  assert.equal(v.reviewForm.verdict, "changes");
  assert.equal(press("escape"), true);
  assert.equal(v.reviewForm, null);
  const caps = chipsFor(v).map((c) => c.caps[0]);
  assert.ok(caps.includes("S"));
  assert.ok(!caps.includes("p"));
  store.patchReview(TAB, { phase: "held", message: "This review is open in another tab." });
  assert.equal(press("S"), false); // left to the app
  assert.equal(press("X"), false);
  assert.ok(chipsFor(v).map((c) => c.caps[0]).includes("p"));
});

test("with the lease held elsewhere the list is plain gitview: its notes are the repo's own, and the bar says why", () => {
  const v = list(PLAN, { phase: "held" });
  store.patchReview(TAB, { message: "This review is open in another tab. Close it there, or switch to that tab." });
  assert.equal(v.reviewing(), false);
  v.draw(cx);
  assert.deepEqual(v.notes(), []);
  v.send(cx); // as before: no notes, no review line
  assert.ok(!v.flashed.some((m) => /Submit/.test(m)));
});

test("p in a review says the notes go with Submit", () => {
  const v = list();
  v.send(cx);
  assert.match(v.flashed[0], /Submit \(S\)/);
});

test("deleting a note of the notes view removes the review's comment", () => {
  const v = list();
  const { id } = store.addComment(TAB, { body: "x", anchor: { file: "a.rs", side: "new", line: 1, code: "+a" } }, "staged");
  v.dropNote({ id });
  assert.deepEqual(store.reviewIn(TAB).comments, []);
});

test("the pane's S and X reach the list as asks; the list answers them", () => {
  const v = list();
  // The pane's ask (shared.js ask): the list's followAsk opens the form.
  world.shared["gitview.ask"] = { [TAB]: { seq: 1, op: "review-submit", view: null, at: Date.now() } };
  v.seen = { asks: {} };
  v.followAsk(cx);
  assert.ok(v.reviewForm);
  assert.equal(world.shared["gitview.answer"][TAB].seq, 1);
});

test("a note of the notes view goes to its file in the list; a general one says it is about the review", () => {
  const v = list();
  v.setMode = (mode, _cx, how) => (v.went = { mode, how });
  v.jumpToReviewNote({ kind: "note", file: "a.rs", side: "new", start: 2, end: 3 }, cx);
  assert.equal(v.went.mode, "files");
  assert.equal(v.went.how.line, 3);
  assert.equal(v.went.how.row.file.path, "a.rs");
  v.jumpToReviewNote({ kind: "note", file: "a.rs", side: "old", start: 2, end: 3 }, cx);
  assert.equal(v.went.how.line, null); // the old side's lines are not the new file's
  v.jumpToReviewNote({ kind: "note", file: "zz.rs", side: "new", start: 1, end: 1 }, cx);
  assert.match(v.flashed.at(-1), /not in this comparison/);
  v.jumpToReviewNote({ kind: "general" }, cx);
  assert.match(v.flashed.at(-1), /whole review/);
});

// ---- the launcher ----------------------------------------------------------------------------

const { default: Launcher } = await import("../mods/gitview-review/main.js");

// A context that runs the launcher's task now; `sleep` is where the "app" makes its panes appear.
function launch(props, { onSleep = () => {}, exec = null } = {}) {
  reset({ props, spaces: [{ id: "s1", tabs: [{ id: TAB }, { id: "tb1" }] }], panes: [{ pane: "p1", tab: TAB, mod: "gitview-review" }], focused: { tab: TAB } });
  world.exec = exec;
  world.config = JSON.stringify({ bin: "/bin/herdr-gitview", herdr_app: "/bin/herdr-app", hc: "/bin/hc" });
  const tasks = [];
  const cx2 = { spawn: (f) => tasks.push(f(cx2)), sleep: async () => onSleep(), notify() {} };
  const l = new Launcher();
  l.init({}, cx2);
  return { l, done: () => Promise.all(tasks) };
}

test("a tab opened without a valid review id says so, and does nothing", async () => {
  const { l, done } = launch({ id: "../x" });
  await done();
  assert.match(l.line, /without a review/);
  assert.deepEqual(world.runs, []);
});

test("when local-review can't run the launcher says so in one line and splits nothing", async () => {
  const { l, done } = launch({ id: ID }, { exec: async () => { throw new Error("spawn ENOENT"); } });
  await done();
  assert.match(l.line, /Cannot run local-review/);
  assert.equal(l.failed, true);
  assert.deepEqual(world.runs, []);
});

test("an item that is not a diff review is one line, not a layout", async () => {
  const text = { ok: true, hash: "h", item: { id: ID, kind: "annotate", title: "plan", state: "open", comments: [], docs: [] } };
  const { l, done } = launch({ id: ID }, { exec: async () => ({ code: 0, stdout: JSON.stringify(text), stderr: "" }) });
  await done();
  assert.match(l.line, /not a diff review/);
  assert.deepEqual(world.runs, []);
});

test("an open diff review becomes the diff pane and the list; the launcher closes itself last", async () => {
  const item = { ok: true, hash: "h", item: { id: ID, kind: "review", title: "My diff", state: "open", session: { harness: "claude", name: "dotfiles" }, review: PLAN, comments: [] } };
  const calls = [];
  const exec = async (command, args) => {
    calls.push([command, args]);
    if (command.endsWith("local-review")) return { code: 0, stdout: JSON.stringify(item), stderr: "" };
    return { code: 0, stdout: JSON.stringify({ pane: "p3" }), stderr: "" };
  };
  // The app makes each pane a moment after it is asked for.
  const onSleep = () => {
    if (world.runs.some((r) => r[0] === "pane.split") && !world.panes.some((p) => p.mod === "gitview-diff")) world.panes.push({ pane: "p2", tab: TAB, mod: "gitview-diff" });
    if (calls.some(([, a]) => a.includes("sidebar")) && !world.panes.some((p) => p.mod === "gitview")) world.panes.push({ pane: "p3", tab: TAB, mod: "gitview" });
  };
  const { l, done } = launch({ id: ID, returnTab: "tb1" }, { exec, onSleep });
  await done();
  assert.equal(l.failed, false);
  // The diff pane is split off the launcher's own pane, with the review's props.
  assert.deepEqual(world.runs[0], ["pane.split", { pane: "p1", direction: "right", mod: "gitview-diff", props: { tab: TAB, space: "s1", review: { id: ID } } }]);
  // The list at the right edge of the tab, in review mode, in the item's folder.
  const side = calls.find(([, a]) => a.includes("sidebar"))[1];
  assert.equal(side[side.indexOf("--tab") + 1], TAB);
  assert.equal(side[side.indexOf("--mod") + 1], "gitview");
  assert.deepEqual(JSON.parse(side[side.indexOf("--props") + 1]), { cwd: "/r", on: null, space: "s1", tab: TAB, review: { id: ID, returnTab: "tb1", mode: "uncommitted", target: null, head: PLAN.head } });
  // This pane goes last.
  assert.deepEqual(world.runs.at(-1), ["pane.close", { pane: "p1" }]);
  // The tab is a review's from the start.
  assert.equal(store.reviewIn(TAB)?.id, ID);
});

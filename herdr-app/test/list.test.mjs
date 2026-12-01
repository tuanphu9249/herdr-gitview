// The list's own methods for the reading features (main.js), on a bare
// object that has just what they read: the marks and where they're kept, the
// hidden viewed files, the filter, and which view a repo opens in.
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { default: GitList } = await import("../mods/gitview/main.js");
const { FileList } = await import("../mods/gitview/filelist.js");
const { MARKS_MAX } = await import("../mods/gitview/viewed.js");
const { setViewedMarks, viewedMarks, viewedSeq } = await import("../mods/gitview/shared.js");

const f = (path) => ({ path, kind: "modified", letter: "M", add: 1, del: 0, rev: `rev-${path}` });
const WHERE = { root: "/r", on: null, base: null };

function list(paths = ["a.rs", "b.rs", "c.rs"]) {
  reset();
  const lens = { query: "", hide: false, marks: new Map() };
  const work = new FileList({ branch: "feat", sections: [{ id: "changes", title: "Changes", files: paths.map(f) }] }, WHERE, new Set(), lens);
  work.rebuild(false);
  work.select(work.rows.find((r) => r.kind === "file"));
  const notified = [];
  const flashed = [];
  const v = Object.assign(Object.create(GitList.prototype), {
    mode: "files", work, lens, marksSeq: 0, scroll: { top: 0, reveal() {} }, flash: { set: (m) => flashed.push(m), clear() {} },
    filterInput: { set_value() {}, focus() {} }, handle: { focus() {} }, filterOpen: false, chosen: false, autoViews: new Map(),
    place: { context: (c) => ({ cwd: "/r/sub", on: null, ...c }) }, ctx: {},
  });
  v.list = () => work;
  return { v, work, lens, notified, flashed, cx: { notify: () => notified.push(1) } };
}

test("e marks the selected file viewed in the shared store, and again unmarks it", () => {
  const { v, work, cx } = list();
  v.toggleViewed(cx);
  assert.equal(viewedMarks().length, 1);
  assert.equal(viewedSeq(), 1);
  assert.deepEqual(work.progress(), { done: 1, total: 3 });
  assert.equal(work.isViewed(work.row().section, work.row().file), true);
  v.toggleViewed(cx);
  assert.deepEqual(viewedMarks(), []);
  assert.deepEqual(work.progress(), { done: 0, total: 3 });
});

test("a mark on a folder or nothing says so and writes nothing", () => {
  const { v, work, cx, flashed } = list();
  work.select(null);
  v.toggleViewed(cx);
  assert.deepEqual(viewedMarks(), []);
  assert.match(flashed[0], /select a file/);
});

test("the store never holds more than the newest marks", () => {
  const { v, work, cx } = list();
  setViewedMarks(Array.from({ length: MARKS_MAX }, (_, i) => [`old${i}`, "s"]));
  v.toggleViewed(cx);
  assert.equal(viewedMarks().length, MARKS_MAX);
  assert.equal(viewedMarks()[0][0], "old1"); // the oldest went
  assert.equal(viewedMarks().at(-1)[1], work.row().file.rev);
});

test("a mark another copy of the list wrote shows here on the next look", () => {
  const { v, work, lens } = list();
  v.marksSeq = viewedSeq();
  assert.equal(v.syncMarks(), false);
  const key = work.markKeyOf(work.row().section, work.row().file);
  setViewedMarks([[key, work.row().file.rev]]); // the other copy's write
  assert.equal(v.syncMarks(), true);
  assert.equal(lens.marks.get(key), work.row().file.rev);
  v.relens();
  assert.deepEqual(work.progress(), { done: 1, total: 3 });
  assert.equal(v.syncMarks(), false);
});

test("E hides the viewed files and keeps the choice; the selection moves off a hidden row", () => {
  const { v, work, lens, cx } = list();
  v.toggleViewed(cx); // a.rs viewed, and selected
  v.toggleHide(cx);
  assert.equal(lens.hide, true);
  assert.equal(world.shared["gitview.hideViewed"], true);
  assert.deepEqual(work.rows.filter((r) => r.kind === "file").map((r) => r.file.path), ["b.rs", "c.rs"]);
  assert.equal(work.row().file.path, "b.rs");
  v.toggleHide(cx);
  assert.equal(world.shared["gitview.hideViewed"], false);
  assert.equal(work.rows.filter((r) => r.kind === "file").length, 3);
});

test("the filter narrows as it is typed and esc clears it; the same query again does nothing", () => {
  const { v, work, lens, cx } = list(["src/a.rs", "src/b.rs", "docs/c.md"]);
  v.setQuery("SRC rs", cx);
  assert.deepEqual(work.rows.filter((r) => r.kind === "file").map((r) => r.file.path), ["src/a.rs", "src/b.rs"]);
  assert.equal(work.files(), 2);
  v.setQuery("SRC rs", cx);
  v.filterOpen = true;
  v.clearFilter(cx);
  assert.equal(lens.query, "");
  assert.equal(v.filterOpen, false);
  assert.equal(work.files(), 3);
});

test("a repo with no base other than itself opens in the Uncommitted view for a minute; a picked view stays", () => {
  const { v } = list();
  v.adoptView();
  assert.equal(v.viewId, "since");
  v.autoViews.set(":/r/sub", { view: "uncommitted", at: Date.now() });
  v.adoptView();
  assert.equal(v.viewId, "uncommitted");
  v.autoViews.set(":/r/sub", { view: "uncommitted", at: Date.now() - 61000 });
  v.adoptView();
  assert.equal(v.viewId, "since"); // looked at again
  v.chosen = true;
  v.viewId = "branch";
  v.adoptView();
  assert.equal(v.viewId, "branch");
});

// ---- untracked folder entries: stage whole, never discard ----

function withFolder() {
  const { v, work, flashed, cx } = list(["a.rs"]);
  work.status = { sections: [{ id: "changes", title: "Changes", cached: false, files: [f("a.rs"), { path: "big/", kind: "untracked", letter: "U", add: null, del: null, rev: "r" }] }] };
  work.rebuild(false);
  const acts = [];
  Object.assign(v, { viewId: "uncommitted", act: (...a) => acts.push(a), tr: { line() {} } });
  return { v, work, flashed, cx, acts };
}

test("x on an untracked folder entry says it is not done from here and asks nothing", () => {
  const { v, work, flashed, cx, acts } = withFolder();
  work.select(work.find("big/"));
  v.rowAction("discard", null, cx);
  assert.match(flashed.at(-1), /discarding a whole untracked folder is not done from here/);
  assert.equal(world.shared["gitview.discards"], undefined);
  assert.deepEqual(acts, []);
});

test("s on an untracked folder entry stages it whole: one git add of the folder", () => {
  const { v, work, cx, acts } = withFolder();
  work.select(work.find("big/"));
  v.rowAction("stage", null, cx);
  assert.deepEqual(acts[0][0], ["stage", "--section", "changes", "--", "big/"]);
});

test("a discard of the whole section leaves the untracked folder entries out and says so", () => {
  const { v, work, cx, acts } = withFolder();
  v.rowAction("discard", work.rows.find((r) => r.kind === "header"), cx);
  const asked = Object.values(world.shared["gitview.discards"])[0];
  assert.deepEqual(asked.payload.paths, ["a.rs"]);
  assert.deepEqual(acts, []);
});

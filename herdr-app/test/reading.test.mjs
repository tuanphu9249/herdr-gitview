// The reading features of the file list: the filter (filter.js), the viewed
// marks (viewed.js) and how the list applies them (filelist.js lens).
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { queryWords, matchesWords, narrow, narrowFiles } = await import("../mods/gitview/filter.js");
const { markKey, stampOf, marksMap, isMarked, withMarks, progress, MARKS_MAX } = await import("../mods/gitview/viewed.js");
const { FileList, NO_LENS } = await import("../mods/gitview/filelist.js");

const f = (path, rev = `rev-${path}`) => ({ path, kind: "modified", letter: "M", add: 1, del: 1, rev });
const section = (id, ...paths) => ({ id, title: id.toUpperCase(), cached: id === "staged", files: paths.map((p) => f(p)) });
const paths = (st) => st.sections.map((s) => [s.id, s.files.map((x) => x.path)]);

// ---- the filter ----------------------------------------------------------------------

test("a path matches when it holds every typed word, in any order, in any case", () => {
  const w = queryWords("  SRC   main ");
  assert.deepEqual(w, ["src", "main"]);
  assert.equal(matchesWords("src/app/Main.rs", w), true);
  assert.equal(matchesWords("main/src.txt", w), true); // any order
  assert.equal(matchesWords("src/lib.rs", w), false); // a word missing
  assert.equal(matchesWords("anything", queryWords("")), true); // no words: everything
  assert.equal(matchesWords("a.rs", queryWords(null)), true);
});

test("narrowing keeps matching files, drops a section left empty, and is the same object with nothing to do", () => {
  const st = { sections: [section("staged", "a.rs", "src/b.rs"), section("changes", "c.md", "src/d.rs")] };
  assert.equal(narrow(st, { query: "" }), st);
  assert.deepEqual(paths(narrow(st, { query: "SRC" })), [["staged", ["src/b.rs"]], ["changes", ["src/d.rs"]]]);
  assert.deepEqual(paths(narrow(st, { query: ".md" })), [["changes", ["c.md"]]]);
  assert.deepEqual(narrow(st, { query: "nothing like it" }).sections, []);
  // `skip`: the files a caller hides (the viewed ones).
  assert.deepEqual(paths(narrow(st, { skip: (s, file) => s.id === "staged" && file.path === "a.rs" })), [["staged", ["src/b.rs"]], ["changes", ["c.md", "src/d.rs"]]]);
  assert.deepEqual(narrowFiles([f("a.rs"), f("b/c.rs")], "B/C").map((x) => x.path), ["b/c.rs"]);
});

// ---- the marks -------------------------------------------------------------------------

test("a mark is of one repo, machine, branch, base, section and path", () => {
  const where = { root: "/r", on: null, base: { label: "main" } };
  const k = markKey(where, "feat", "staged", "a.rs");
  assert.notEqual(k, markKey({ ...where, root: "/other" }, "feat", "staged", "a.rs"));
  assert.notEqual(k, markKey({ ...where, on: "box" }, "feat", "staged", "a.rs"));
  assert.notEqual(k, markKey(where, "other", "staged", "a.rs"));
  assert.notEqual(k, markKey({ ...where, base: { label: "dev" } }, "feat", "staged", "a.rs"));
  assert.notEqual(k, markKey({ ...where, base: null }, "feat", "staged", "a.rs"));
  assert.notEqual(k, markKey(where, "feat", "changes", "a.rs"));
  assert.notEqual(k, markKey(where, "feat", "staged", "b.rs"));
  assert.equal(k, markKey({ ...where }, "feat", "staged", "a.rs"));
  // A detached HEAD (no branch) is a key too.
  assert.equal(typeof markKey({ root: "/r" }, null, "changes", "a"), "string");
});

test("a mark is gone when the file's stamp moves; a file with no stamp can't be marked", () => {
  const map = marksMap([["k", "rev1"]]);
  assert.equal(isMarked(map, "k", "rev1"), true);
  assert.equal(isMarked(map, "k", "rev2"), false);
  assert.equal(isMarked(map, "other", "rev1"), false);
  assert.equal(isMarked(map, "k", null), false);
  assert.deepEqual(withMarks([], [{ key: "k", stamp: null, on: true }]), []);
  assert.equal(stampOf({ rev: "r", stamp: "s" }), "s"); // a committed row: the stamp, not HEAD's sha
  assert.equal(stampOf({ rev: "r" }), "r");
  assert.equal(stampOf({}), null);
});

test("marking replaces the old mark of the key (the newest last); unmarking removes it", () => {
  let marks = withMarks([], [{ key: "a", stamp: "1", on: true }, { key: "b", stamp: "1", on: true }]);
  assert.deepEqual(marks, [["a", "1"], ["b", "1"]]);
  marks = withMarks(marks, [{ key: "a", stamp: "2", on: true }]);
  assert.deepEqual(marks, [["b", "1"], ["a", "2"]]);
  marks = withMarks(marks, [{ key: "b", stamp: "1", on: false }]);
  assert.deepEqual(marks, [["a", "2"]]);
});

test("the store keeps the newest 2000 marks and no more", () => {
  assert.equal(MARKS_MAX, 2000);
  let marks = [];
  for (let i = 0; i < MARKS_MAX + 50; i++) marks = withMarks(marks, [{ key: `k${i}`, stamp: "s", on: true }]);
  assert.equal(marks.length, MARKS_MAX);
  assert.equal(marks[0][0], "k50"); // the oldest went
  assert.equal(marks.at(-1)[0], `k${MARKS_MAX + 49}`);
  // A batch bigger than the cap too.
  const big = withMarks([], Array.from({ length: MARKS_MAX + 10 }, (_, i) => ({ key: `b${i}`, stamp: "s", on: true })));
  assert.equal(big.length, MARKS_MAX);
  assert.equal(big.at(-1)[0], `b${MARKS_MAX + 9}`);
});

test("the progress counts the files viewed of the files given", () => {
  const sections = [section("staged", "a", "b"), section("changes", "a", "c")];
  assert.deepEqual(progress(sections, (s, file) => file.path === "a"), { done: 2, total: 4 });
  assert.deepEqual(progress([], () => true), { done: 0, total: 0 });
  assert.deepEqual(progress(undefined, () => true), { done: 0, total: 0 });
});

// ---- the list with a lens --------------------------------------------------------------

const WHERE = { root: "/r", on: null, base: { label: "main", merge_base: "m" } };
const lens = (over = {}) => ({ query: "", hide: false, marks: new Map(), ...over });
const list = (st, l = lens(), tree = false) => {
  const fl = new FileList({ branch: "feat", ...st }, WHERE, new Set(), l);
  fl.rebuild(tree);
  return fl;
};
const keys = (fl) => fl.rows.filter((r) => r.kind === "file").map((r) => r.key);
const markOf = (fl, id, path, stamp) => [markKey(WHERE, "feat", id, path), stamp];

test("the filter narrows the rows in flat mode, in tree mode, and the counts follow", () => {
  const st = { sections: [section("staged", "src/a.rs"), section("changes", "src/b.rs", "docs/c.md")] };
  const l = lens();
  const flat = list(st, l);
  assert.equal(flat.files(), 3);
  l.query = "SRC";
  flat.relens();
  assert.deepEqual(keys(flat), ["staged:src/a.rs", "changes:src/b.rs"]);
  assert.equal(flat.files(), 2);
  assert.deepEqual(flat.totals(), { add: 2, del: 2 });
  // Tree mode: only the folders that hold a match.
  const tree = list(st, lens({ query: "docs" }), true);
  assert.deepEqual(tree.rows.filter((r) => r.kind === "dir").map((r) => r.path), ["docs/"]);
  assert.deepEqual(keys(tree), ["changes:docs/c.md"]);
  // Cleared: all of them again.
  l.query = "";
  flat.relens();
  assert.equal(keys(flat).length, 3);
});

test("a file with a mark of its stamp is viewed; a new stamp takes the mark; the viewed ones can be hidden", () => {
  const st = { sections: [section("changes", "a.rs", "b.rs", "c.rs")] };
  const l = lens();
  const fl = list(st, l);
  l.marks = marksMap([markOf(fl, "changes", "a.rs", "rev-a.rs"), markOf(fl, "changes", "b.rs", "old-stamp")]);
  fl.relens();
  assert.deepEqual(fl.rows.filter((r) => r.kind === "file").map((r) => fl.isViewed(r.section, r.file)), [true, false, false]);
  assert.deepEqual(fl.progress(), { done: 1, total: 3 });
  // Hidden: the rows go, the count of files and the progress stay.
  l.hide = true;
  fl.relens();
  assert.deepEqual(keys(fl), ["changes:b.rs", "changes:c.rs"]);
  assert.equal(fl.files(), 3);
  assert.deepEqual(fl.progress(), { done: 1, total: 3 });
  // The file changed again (a new rev in the next status): its mark is gone and it shows.
  fl.update({ branch: "feat", sections: [{ ...st.sections[0], files: [f("a.rs", "rev-2"), f("b.rs"), f("c.rs")] }] }, WHERE);
  assert.deepEqual(keys(fl), ["changes:a.rs", "changes:b.rs", "changes:c.rs"]);
});

test("a mark is of its section: staging the file shows it as not viewed in Staged", () => {
  const st = { sections: [section("staged", "a.rs"), section("changes", "a.rs")] };
  const fl = list(st);
  const l = fl.lens;
  l.marks = marksMap([markOf(fl, "changes", "a.rs", "rev-a.rs")]);
  assert.equal(fl.isViewed(fl.find("in:changes:a.rs").section, fl.find("in:changes:a.rs").file), true);
  assert.equal(fl.isViewed(fl.find("in:staged:a.rs").section, fl.find("in:staged:a.rs").file), false);
});

test("a row's mark change is for its own key and stamp (the Committed rows go by their `stamp`)", () => {
  const st = { sections: [{ id: "committed", title: "COMMITTED", files: [{ ...f("a.rs", "HEADSHA"), stamp: "content-1" }] }] };
  const fl = list(st);
  const row = fl.find("a.rs");
  assert.deepEqual(fl.markFor(row, true), { key: markKey(WHERE, "feat", "committed", "a.rs"), stamp: "content-1", on: true });
  fl.lens.marks = marksMap([[markKey(WHERE, "feat", "committed", "a.rs"), "content-1"]]);
  assert.equal(fl.isViewed(row.section, row.file), true);
});

test("when the selected row goes (filtered out, or viewed and hidden) the selection moves to the nearest file; the file stays a file of the list", () => {
  const st = { sections: [section("changes", "a.rs", "b.rs", "c.rs")] };
  const l = lens();
  const fl = list(st, l);
  fl.select(fl.find("b.rs"));
  l.query = "c.rs";
  fl.relens();
  assert.equal(fl.row().key, "changes:c.rs");
  // The hidden file is still found, for the diff pane that shows it.
  assert.equal(fl.entry("b.rs", "changes").file.path, "b.rs");
  assert.equal(fl.entry("b.rs", "staged"), null);
  assert.equal(fl.find("b.rs"), null);
  // Nothing matches: no rows, nothing selected.
  l.query = "zzz";
  fl.relens();
  assert.equal(fl.rows.length, 0);
  assert.equal(fl.row(), null);
});

test("with the viewed files hidden, J/K step over the files that show", () => {
  const st = { sections: [section("changes", "a.rs", "b.rs", "c.rs")] };
  const l = lens();
  const fl = list(st, l);
  l.marks = marksMap([markOf(fl, "changes", "b.rs", "rev-b.rs")]);
  l.hide = true;
  fl.relens();
  assert.equal(fl.stepFile({ path: "a.rs", section: "changes" }, 1).key, "changes:c.rs");
});

test("the default lens narrows nothing", () => {
  const st = { sections: [section("changes", "a.rs")] };
  const fl = new FileList(st, WHERE);
  fl.rebuild(false);
  assert.equal(fl.lens, NO_LENS);
  assert.deepEqual(keys(fl), ["changes:a.rs"]);
  assert.equal(fl.isViewed(st.sections[0], st.sections[0].files[0]), false);
});

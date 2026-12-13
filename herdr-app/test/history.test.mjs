// The history's pages and graph (history.js), one file's history (filelog.js)
// and the list's key tables for them (modes.js).
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { logArgs, appended, Commits, History, commitRow, fileNote, PAGE } = await import("../mods/gitview/history.js");
const { FileLog, historyPath, commitView, openFileLog, FILE_PAGE } = await import("../mods/gitview/filelog.js");
const { MODES } = await import("../mods/gitview/modes.js");
const { diffArgs } = await import("../mods/gitview/model.js");

const commits = (...shas) => shas.map((sha) => ({ sha, short: sha.slice(0, 3), subject: sha, parents: [] }));

test("a page is asked of the engine with its skip, scope, base, file and machine", () => {
  const where = { root: "/r", on: null };
  assert.deepEqual(logArgs(where, { limit: 500 }), ["log", "--repo", "/r", "--root", "--limit", "500"]);
  assert.deepEqual(logArgs({ root: "/r", on: "box" }, { limit: 200, skip: 400, all: true, since: "abc", path: "a b.rs", rev: "def" }), [
    "log", "--repo", "/r", "--root", "--limit", "200", "--skip", "400", "--all", "--merge-base", "abc", "--rev", "def", "--path", "a b.rs", "--on", "box",
  ]);
  assert.equal(PAGE, 500);
  assert.equal(FILE_PAGE, 200);
});

test("a page asked again after a ref moved adds only the commits not shown", () => {
  assert.deepEqual(appended(commits("a", "b"), commits("b", "c")).map((c) => c.sha), ["a", "b", "c"]);
});

test("pages add up, the selection can stand on the load-more row, and a stale reply is dropped", async () => {
  const log = new Commits();
  const pages = { 0: { commits: commits("a", "b"), more: true }, 2: { commits: commits("c"), more: false } };
  await log.page(async (skip) => pages[skip], { more: false });
  assert.deepEqual(log.commits.map((c) => c.sha), ["a", "b"]);
  assert.equal(log.more, true);
  log.move(5); // to the last row: the load-more one
  assert.equal(log.selected, 2);
  assert.equal(log.onMore(), true);
  assert.equal(log.current(), null);
  await log.page(async (skip) => pages[skip], { more: true });
  assert.deepEqual(log.commits.map((c) => c.sha), ["a", "b", "c"]);
  assert.equal(log.more, false);
  assert.equal(log.selected, 2); // still on a commit: the row went
  assert.equal(log.onMore(), false);
  log.move(5);
  assert.equal(log.selected, 2);
  log.move(-9);
  assert.equal(log.selected, 0);

  // Two asks: the older reply comes last and is ignored.
  const fresh = new Commits();
  let release;
  const slow = fresh.page(() => new Promise((r) => { release = () => r({ commits: commits("old"), more: false }); }), { more: false });
  await fresh.page(async () => ({ commits: commits("new"), more: false }), { more: false });
  release();
  await slow;
  assert.deepEqual(fresh.commits.map((c) => c.sha), ["new"]);
  assert.equal(fresh.loading, false);
});

test("the graph is made once for the commits shown, and again when they change", () => {
  const h = new History(false);
  h.commits = [{ sha: "a", parents: ["b"] }, { sha: "b", parents: [] }];
  const first = h.graph();
  assert.equal(h.graph(), first);
  h.commits = [...h.commits, { sha: "c", parents: [] }];
  assert.equal(h.graph().rows.length, 3);
  // The scope and the filter are two switches, each starting at the top.
  h.selected = 2;
  h.toggleAll();
  assert.deepEqual([h.all, h.selected], [true, 0]);
  h.selected = 1;
  h.toggleFilter();
  assert.deepEqual([h.filter, h.selected], [true, 0]);
  assert.equal(new History(true, true).all, true);
});

test("a file is asked for under the name its history knows", () => {
  const row = (file, section = "changes") => ({ kind: "file", file, section: { id: section } });
  assert.equal(historyPath(row({ path: "a.rs", kind: "modified" })), "a.rs");
  // Renamed in the index, not committed: HEAD knows the old name only.
  assert.equal(historyPath(row({ path: "b.rs", orig: "a.rs", kind: "renamed" }, "staged")), "a.rs");
  // Renamed by a commit of the branch: HEAD knows the new one.
  assert.equal(historyPath(row({ path: "b.rs", orig: "a.rs", kind: "renamed" }, "committed")), "b.rs");
  assert.equal(historyPath(null), null);
});

test("a commit of a file's history shows the file as that commit named it", () => {
  const where = { root: "/r", on: "box" };
  const rename = { sha: "abc123", short: "abc", subject: "move it", path: "new name.rs", orig: "old.rs", letter: "R" };
  const v = commitView(rename, where);
  assert.deepEqual([v.path, v.orig, v.kind, v.letter, v.commit, v.scope, v.section, v.base], ["new name.rs", "old.rs", "renamed", "R", "abc123", "commit abc", "commit", null]);
  // What the diff is asked: that commit's change, the name then and before.
  assert.deepEqual(diffArgs(v, { dark: true, unfold: false }), [
    "diff", "--repo", "/r", "--root", "--path", "new name.rs", "--kind", "renamed", "--theme", "dark", "--orig", "old.rs", "--commit", "abc123", "--on", "box",
  ]);
  const old = commitView({ sha: "def456", short: "def", subject: "start", path: "old.rs", orig: null, letter: "A" }, where);
  assert.deepEqual([old.path, old.orig, old.kind], ["old.rs", null, "added"]);
  assert.equal(commitView({ sha: "x", short: "x", path: "p", letter: "D" }, where).kind, "deleted");
  assert.equal(commitView({ sha: "x", short: "x", path: "p" }, where).kind, "modified");
  // Two commits of one file are two views; the same commit again is the same.
  assert.notEqual(v.commit, old.commit);
});

test("what a commit did to the file reads under its row", () => {
  assert.equal(fileNote({ letter: "A" }), "added");
  assert.equal(fileNote({ letter: "D" }), "deleted");
  assert.equal(fileNote({ letter: "R", orig: "old.rs" }), "renamed from old.rs");
  assert.equal(fileNote({ letter: "M" }), null);
});

test("H opens the file's history from a file row, and says what to do on another row", () => {
  const modes = [];
  const flashes = [];
  const where = { root: "/r", on: null };
  const list = (row, where) => ({ row: () => row, where });
  const v = (row, extra = {}) => ({ mode: "files", list: () => list(row, extra.where ?? where), work: {}, flash: { set: (m) => flashes.push(m) }, setMode: (m, cx, how) => modes.push([m, how]) });
  openFileLog(v({ kind: "file", file: { path: "src/a.rs", kind: "modified" }, section: { id: "changes" } }), {});
  assert.equal(modes[0][0], "filelog");
  const log = modes[0][1].log;
  assert.deepEqual([log.path, log.from, log.rev], ["src/a.rs", "files", null]);
  // In a commit's files: from that commit, and back to the commit's files.
  openFileLog({ ...v({ kind: "file", file: { path: "b.rs" }, section: { id: "commit" } }, { where: { ...where, commit: "abc" } }), mode: "commit" }, {});
  assert.deepEqual([modes[1][1].log.from, modes[1][1].log.rev], ["commit", "abc"]);
  openFileLog(v({ kind: "dir", path: "src/" }), {});
  assert.equal(modes.length, 2);
  assert.deepEqual(flashes, ["select a file to see its history"]);
  assert.ok(new FileLog({ path: "p" }) instanceof Commits);
});

test("a commit row builds with its graph and without", () => {
  const t = { foreground: "#ccc", dim: "#666", accent: "#4af", raised: "#222", selected: "#333", hover: "#282828", muted: "#999", accent_foreground: "#000", background: "#111", ansi4: "#00f" };
  const c = { sha: "a", short: "aaa", subject: "s", author: "x", when: "now", parents: ["b", "c"], decor: [{ kind: "branch", name: "main", current: true }, { kind: "remote", name: "origin/main" }] };
  const row = { lane: 0, color: 0, width: 2, top: [], bottom: [{ from: 0, to: 0, color: 0 }, { from: 0, to: 1, color: 1 }], through: [] };
  assert.ok(commitRow(c, 0, { t, selected: 0, focused: true, onClick() {}, graph: { row, lanes: 2, cap: 6 } }));
  assert.ok(commitRow({ ...c, letter: "R", orig: "o" }, 1, { t, selected: 0, focused: false, onClick() {}, file: true }));
});

test("every key table binds a key once, and the new keys are where they should be", () => {
  for (const [name, mode] of Object.entries(MODES)) {
    const keys = mode.keys.flatMap((e) => Object.keys(e.on));
    assert.equal(new Set(keys).size, keys.length, `${name}: a key twice in ${keys}`);
  }
  const has = (mode, k) => mode.keys.some((e) => k in e.on);
  assert.ok(has(MODES.files, "H") && has(MODES.commit, "H"));
  assert.ok(has(MODES.log, "a") && has(MODES.log, "w") && has(MODES.log, "m"));
  assert.ok(["escape", "q", "enter", "space", "m"].every((k) => has(MODES.filelog, k)));
  // The footer's and the card's labels resolve for a history with nothing loaded.
  const v = { history: new History(false), fileLog: new FileLog({ path: "p" }), list: () => null };
  for (const mode of [MODES.log, MODES.filelog]) for (const e of mode.keys) assert.equal(typeof (typeof e.label === "function" ? e.label(v) : e.label), "string");
});

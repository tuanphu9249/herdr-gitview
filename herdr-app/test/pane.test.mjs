// The two views draw in every mode they have, with the app's modules stubbed:
// a typo or a missing import in a draw path shows here, not as a blank pane.
// (The look is the app's: that is for the live check.)
import { reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

const noop = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : noop()), apply: () => noop() });
// A context whose tasks never run: init() starts them, the test drives the rest.
const cx = new Proxy({}, { get: (t, k) => (k === "spawn" ? () => {} : noop()) });
globalThis.window = { paint_path: () => noop() };

const { default: GitDiff } = await import("../mods/gitview-diff/main.js");
const { default: GitList } = await import("../mods/gitview/main.js");
const { FileLog } = await import("../mods/gitview/filelog.js");

test("the diff pane draws in Diff, Blame (loaded, refused, failed, loading) and Preview", () => {
  reset({ props: { tab: "t1" }, spaces: [{ id: "s", tabs: [{ id: "t1" }] }] });
  const p = new GitDiff();
  p.init({}, cx);
  const view = { root: "/r", on: null, path: "src/a.rs", kind: "modified", letter: "M", section: "changes", scope: "uncommitted", rev: "x", add: 1, del: 1 };
  p.view = view;
  p.diffView = view;
  p.diff = { rows: [{ k: "ctx", o: 1, n: 1, m: " a", s: [["a", null, null]] }] };
  p.draw(cx);
  p.cycleMode(cx);
  assert.equal(p.curMode(), "blame");
  const commits = [{ short: "abc1234", author: "A", time: 1, subject: "s" }];
  p.blame = { key: p.blameKeyNow(), where: "w", rows: [{ i: 0, c: 0, n: 1, first: true, band: 0, s: [["fn", "#f00"]] }], commits, data: {} };
  p.draw(cx);
  p.blameAt = { rev: "abcdef123", path: "src/a.rs" }; // a blame from before: its tag
  p.draw(cx);
  p.blameAt = null;
  for (const state of [{ refused: "binary" }, { error: "boom" }, null]) {
    p.blame = state && { key: p.blameKeyNow(), ...state };
    p.draw(cx);
  }
  p.view = { ...view, path: "README.md" };
  p.blameMode = false;
  p.draw(cx);
  assert.equal(p.curMode(), "preview");
});

test("the list draws its history with the graph, a file's history, and the load-more row", () => {
  const draw = (props) => {
    reset({ props, spaces: [{ id: "s", tabs: [{ id: "t1" }] }] });
    const v = new GitList();
    v.init({}, cx);
    v.width = 600;
    v.work = { where: { root: "/r", on: null }, status: { branch: "main" }, row: () => null };
    const commits = [
      { sha: "a", short: "aaa", subject: "merge", author: "x", when: "now", parents: ["b", "c"], decor: [{ kind: "branch", name: "main", current: true }] },
      { sha: "b", short: "bbb", subject: "main1", author: "x", when: "now", parents: ["d"], decor: [] },
      { sha: "c", short: "ccc", subject: "feat1", author: "x", when: "now", parents: ["d"], decor: [{ kind: "tag", name: "v1" }] },
      { sha: "d", short: "ddd", subject: "root", author: "x", when: "now", parents: [], decor: [] },
    ];
    v.history.commits = commits;
    v.history.more = true;
    v.mode = "log";
    v.draw(cx);
    v.history.selected = 4; // the load-more row
    v.draw(cx);
    v.history.toggleAll();
    v.draw(cx);
    v.fileLog = new FileLog({ path: "a/b.rs" });
    v.fileLog.commits = commits.map((c, i) => ({ ...c, path: "a/b.rs", orig: i === 2 ? "old.rs" : null, letter: i === 2 ? "R" : "M" }));
    v.mode = "filelog";
    v.draw(cx);
    v.fileLog.commits = [];
    v.draw(cx);
    return v;
  };
  // The panel draws fewer lanes than gitview's own tab, and never more than
  // a part of its width.
  assert.equal(draw(null).graphCap(), 6);
  assert.equal(draw({ cwd: "/r", on: null, space: "s", tab: "t1", own: true }).graphCap(), 14);
  const narrow = draw(null);
  narrow.width = 120;
  assert.equal(narrow.graphCap(), 4);
});

test("an untracked folder has no diff, no blame, and no discard: the pane draws one line", () => {
  reset({ props: { tab: "t1" }, spaces: [{ id: "s", tabs: [{ id: "t1" }] }] });
  const p = new GitDiff();
  p.init({}, cx);
  const view = { root: "/r", on: null, path: "big/", kind: "untracked", letter: "U", section: "changes", scope: "untracked folder", rev: "x", add: null, del: null };
  p.view = view;
  p.diffView = view;
  p.diff = { rows: [], folder: true };
  p.draw(cx);
  assert.equal(p.curMode(), "diff");
  assert.deepEqual(p.modes(), ["diff"]); // no Blame
  p.act("discard", cx);
  assert.match(p.flash.text, /not done from here/);
});

test("the narrow-pane line for side by side is said once in an app run, and only when the key asks for it", async () => {
  reset({ props: { tab: "t1" }, spaces: [{ id: "s", tabs: [{ id: "t1" }] }] });
  const a = new GitDiff();
  a.init({}, cx);
  a.sayNarrow();
  assert.match(a.flash.text, /side by side needs a pane/);
  const b = new GitDiff();
  b.init({}, cx);
  b.sayNarrow();
  assert.equal(b.flash.text, null); // another copy, the same run: not said again
  // A pane that opens or is resized never says it: only toggleSide calls sayNarrow.
  const src = (await import("node:fs")).readFileSync(new URL("../mods/gitview-diff/main.js", import.meta.url), "utf8");
  assert.equal(src.match(/this\.sayNarrow\(\)/g).length, 1);
});

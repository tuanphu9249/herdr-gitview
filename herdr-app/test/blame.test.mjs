// The diff pane's Blame mode (blame.js): what is blamed for each kind of view,
// the rows and their bands, the gutter's and the info line's text.
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { blameSpec, beforeSpec, blameArgs, blameKey, blameRows, ageOf, dateOf, gutterOf, infoOf } = await import("../mods/gitview-diff/blame.js");
const { renderBlameRow, blameInfo } = await import("../mods/gitview-diff/blameview.js");

const view = (o = {}) => ({ root: "/r", on: null, path: "src/a.rs", orig: null, kind: "modified", section: "changes", commit: null, rev: "r1", ...o });

test("what is blamed: the working tree, a commit's version, HEAD for the Committed view and a deleted file", () => {
  assert.deepEqual(blameSpec(view()), { rev: null, path: "src/a.rs" });
  assert.deepEqual(blameSpec(view({ section: "staged" })), { rev: null, path: "src/a.rs" });
  assert.deepEqual(blameSpec(view({ section: "untracked", kind: "untracked" })), { rev: null, path: "src/a.rs" });
  // From a commit in History or a file's history: that commit's version, under its name there.
  assert.deepEqual(blameSpec(view({ section: "commit", commit: "abc123", path: "new name.rs", orig: "old.rs" })), { rev: "abc123", path: "new name.rs" });
  // The Committed view: the HEAD its list was built from.
  assert.deepEqual(blameSpec(view({ section: "committed", head: "def456" })), { rev: "def456", path: "src/a.rs" });
  assert.deepEqual(blameSpec(view({ section: "committed" })), { rev: "HEAD", path: "src/a.rs" });
  // A deleted file has nothing in the working tree: HEAD's.
  assert.deepEqual(blameSpec(view({ kind: "deleted" })), { rev: "HEAD", path: "src/a.rs" });
  // Nothing to blame: no file, an image.
  assert.equal(blameSpec(null), null);
  assert.equal(blameSpec(view({ path: "logo.PNG" })), null);
  // Markdown has a preview but is text: it can be blamed.
  assert.deepEqual(blameSpec(view({ path: "README.md" })), { rev: null, path: "README.md" });
});

test("blame before this change goes to the commit the line's commit came from, under its name there", () => {
  assert.deepEqual(beforeSpec({ previous: { sha: "p1", path: "old.rs" } }), { rev: "p1", path: "old.rs" });
  assert.equal(beforeSpec({ previous: null, boundary: true }), null);
  assert.equal(beforeSpec(undefined), null);
});

test("the engine's arguments, and what makes one blame another", () => {
  const v = view({ on: "box" });
  assert.deepEqual(blameArgs(v, { rev: null, path: "src/a.rs" }, { dark: true }), ["blame", "--repo", "/r", "--root", "--path", "src/a.rs", "--theme", "dark", "--on", "box"]);
  assert.deepEqual(blameArgs(view(), { rev: "p1^", path: "x" }, { dark: false }).slice(4), ["--path", "x", "--theme", "light", "--rev", "p1^"]);
  const k = blameKey(view(), { rev: null, path: "src/a.rs" });
  assert.notEqual(k, blameKey(view({ rev: "r2" }), { rev: null, path: "src/a.rs" })); // the file changed
  assert.notEqual(k, blameKey(view(), { rev: "p1", path: "src/a.rs" })); // another revision
  assert.notEqual(k, blameKey(view({ on: "box" }), { rev: null, path: "src/a.rs" }));
  assert.equal(k, blameKey(view(), { rev: null, path: "src/a.rs" }));
});

test("lines of one commit are one run with one gutter text, and runs alternate their band", () => {
  const data = { lines: [{ c: 0, s: [["a"]] }, { c: 0, s: [["b"]] }, { c: 1, s: [["c"]] }, { c: 0, s: [["d"]] }, { c: 0, s: [["e"]] }] };
  const rows = blameRows(data);
  assert.deepEqual(rows.map((r) => [r.n, r.c, r.first, r.band]), [[1, 0, true, 0], [2, 0, false, 0], [3, 1, true, 1], [4, 0, true, 2], [5, 0, false, 2]]);
  assert.deepEqual(blameRows(null), []);
  assert.deepEqual(blameRows({ lines: [] }), []);
});

test("an age is the least text that says it", () => {
  const now = 1_000_000_000;
  const ago = (s) => ageOf(now - s, now);
  assert.deepEqual([ago(5), ago(59), ago(60), ago(3599), ago(3600), ago(86399), ago(86400), ago(29 * 86400), ago(30 * 86400), ago(364 * 86400), ago(365 * 86400), ago(800 * 86400)], ["now", "now", "1m", "59m", "1h", "23h", "1d", "29d", "1mo", "12mo", "1y", "2y"]);
  assert.equal(ageOf(now + 500, now), "now"); // a clock a little ahead
  assert.equal(dateOf(1_700_000_000), "2023-11-14");
});

test("the gutter says the commit once, or that the line is not committed; the info line says it in full", () => {
  const now = 1_700_000_000 + 3 * 86400;
  const c = { short: "abc1234", author: "Ann Lee", time: 1_700_000_000, subject: "Fix the thing" };
  assert.deepEqual(gutterOf(c, now), { sha: "abc1234", author: "Ann Lee", age: "3d" });
  assert.deepEqual(gutterOf({ uncommitted: true }, now), { note: "not committed" });
  assert.deepEqual(gutterOf(undefined, now), { note: "not committed" });
  assert.equal(infoOf(c, now), "abc1234 · Ann Lee · 2023-11-14 (3d ago) · Fix the thing");
  assert.equal(infoOf({ ...c, subject: "" }, now).endsWith("(no message)"), true);
  assert.equal(infoOf({ uncommitted: true }, now), "Not committed yet");
  assert.equal(infoOf(null, now), "");
});

test("the rows and the info line build", () => {
  const t = { foreground: "#cccccc", dim: "#666666", accent: "#4af", muted: "#999999", border: "#333333" };
  const commits = [{ short: "abc1234", author: "Ann", time: 1, subject: "s" }];
  const [first, second] = blameRows({ lines: [{ c: 0, s: [["fn", "#ff0000"]] }, { c: 0, s: [["x"]] }] });
  const ctx = { t, commits, cursor: 1, focused: true, now: 100, onDown() {}, onMove() {} };
  assert.ok(renderBlameRow(first, ctx));
  assert.ok(renderBlameRow(second, ctx));
  assert.ok(blameInfo(t, commits[0], 100, { uiFont: "Geist", before: "b: before" }));
});

// ---- the pane's modes and keys (main.js, as far as they need no app) ------------------

const { default: GitDiff } = await import("../mods/gitview-diff/main.js");

// A pane with the state its methods read, and its loads and messages recorded.
function pane(v, extra = {}) {
  const p = Object.create(GitDiff.prototype);
  const said = [];
  Object.assign(p, {
    view: v, blameMode: false, blame: null, blameAt: null, blameTrail: [], bcursor: 0, banchor: null, dark: true,
    preview: null, diff: { rows: [] }, flash: { set: (m) => said.push(m), clear() {} },
    loadBlame() { this.loaded = (this.loaded ?? 0) + 1; },
    loadPreview() {}, publishCursor() {},
    said, ...extra,
  });
  return p;
}

test("the pane offers Preview for a file that has one, Diff, and Blame for one that can be blamed", () => {
  reset();
  assert.deepEqual(pane(view()).modes(), ["diff", "blame"]);
  assert.deepEqual(pane(view({ path: "README.md" })).modes(), ["preview", "diff", "blame"]);
  assert.deepEqual(pane(view({ path: "logo.png" })).modes(), ["preview", "diff"]);
  assert.deepEqual(pane(null).modes(), []);
});

test("m goes through Diff, Blame and back; the choice is kept for the next pane", () => {
  reset();
  const p = pane(view());
  assert.equal(p.curMode(), "diff");
  p.cycleMode({});
  assert.equal(p.curMode(), "blame");
  assert.equal(p.inBlame(), true);
  assert.equal(world.shared["gitview.blame"], true);
  assert.equal(p.loaded, 1);
  assert.equal(p.notDiff(), true); // the diff's own keys say so
  p.cycleMode({});
  assert.equal(p.curMode(), "diff");
  assert.equal(world.shared["gitview.blame"], false);
  // A new pane starts as the person left it.
  world.shared["gitview.blame"] = true;
  assert.equal(pane(view(), { blameMode: Boolean(world.shared["gitview.blame"]) }).inBlame(), true);
});

test("a markdown file goes Preview, Diff, Blame; Preview is where it opens", () => {
  reset();
  const p = pane(view({ path: "README.md" }));
  assert.equal(p.curMode(), "preview");
  const seen = [];
  for (let i = 0; i < 3; i++) {
    p.cycleMode({});
    seen.push(p.curMode());
  }
  assert.deepEqual(seen, ["diff", "blame", "preview"]);
  // Blame is of the file's text: a markdown file in Blame is not Preview.
  p.cycleMode({});
  p.cycleMode({});
  assert.equal(p.inPreview(), false);
  assert.equal(p.inBlame(), true);
});

test("a file that can't be blamed stays in Diff whatever was chosen", () => {
  reset();
  const p = pane(view({ path: "logo.png" }), { blameMode: true });
  assert.equal(p.inBlame(), false);
  assert.equal(p.curMode(), "preview");
});

test("b blames before the line's commit and esc comes back; the first commit has no before", () => {
  reset();
  const commits = [
    { sha: "c1", short: "c1", boundary: true, previous: null },
    { sha: "c2", short: "c2", previous: { sha: "p2", path: "old.rs" } },
    { uncommitted: true, previous: { sha: "h1", path: "src/a.rs" } },
  ];
  const rows = [{ c: 0 }, { c: 1 }, { c: 2 }];
  const p = pane(view(), { blameMode: true, blame: { key: "k", rows, commits }, blameKeyNow: () => "k" });
  p.bcursor = 0;
  p.blameBefore({});
  assert.deepEqual(p.said, ["that line is from the first commit: nothing before it"]);
  assert.equal(p.blameTrail.length, 0);

  p.bcursor = 1;
  p.blameBefore({});
  assert.deepEqual(p.blameAt, { rev: "p2", path: "old.rs" });
  assert.deepEqual(p.blameTrail, [{ at: null, cursor: 1 }]);
  assert.equal(p.loaded, 1);
  // Further back from there, then all the way home.
  p.blameAt = { rev: "p2", path: "old.rs" };
  p.escape({});
  assert.equal(p.blameAt, null);
  assert.equal(p.bcursor, 1);
  assert.equal(p.loaded, 2);
  // With nothing to go back to, esc clears the selection.
  p.anchor = 3;
  p.escape({});
  assert.equal(p.anchor, null);
  // A selection of lines goes first; the way back stays for the next esc.
  p.blameTrail.push({ at: null, cursor: 1 });
  p.blameAt = { rev: "p2", path: "old.rs" };
  p.banchor = 2;
  p.escape({});
  assert.equal(p.banchor, null);
  assert.deepEqual(p.blameAt, { rev: "p2", path: "old.rs" });
  p.escape({});
  assert.equal(p.blameAt, null);

  // A line nobody committed: before it is HEAD's file.
  p.bcursor = 2;
  p.blameBefore({});
  assert.deepEqual(p.blameAt, { rev: "h1", path: "src/a.rs" });
});

test("enter on a line asks the list for its commit; a line not committed has none", () => {
  reset({ spaces: [{ id: "s", tabs: [{ id: "t1" }] }] });
  const asks = [];
  const commits = [{ sha: "c1", short: "c1abc", subject: "Fix it" }, { uncommitted: true }];
  const p = pane(view(), { blameMode: true, blame: { key: "k", rows: [{ c: 0 }, { c: 1 }], commits }, blameKeyNow: () => "k", tab: () => "t1", askList(...a) { asks.push(a.slice(1)); } });
  p.bcursor = 0;
  p.enterKey({});
  assert.equal(asks.length, 1);
  assert.equal(asks[0][0], "commit");
  assert.deepEqual(asks[0][4], { commit: { sha: "c1", short: "c1abc", subject: "Fix it" } });
  p.bcursor = 1;
  p.enterKey({});
  assert.equal(asks.length, 1);
  assert.deepEqual(p.said.at(-1), "not committed yet: no commit to open");
});

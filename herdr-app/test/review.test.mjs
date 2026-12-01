// Review mode (this fork): the pure logic (reviewmode.js: the comparison of an
// item, anchors from a selection, finding a note's rows again), the client to
// `local-review json` (reviewclient.js, with canned replies: no process
// starts), the review's record (reviewstore.js) and its session
// (reviewsession.js, with a fake client).
import "./stub.mjs";
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const mode = await import("../mods/gitview/reviewmode.js");
const { createReviewClient, commandPath } = await import("../mods/gitview/reviewclient.js");
const store = await import("../mods/gitview/reviewstore.js");
const { ReviewSession } = await import("../mods/gitview/reviewsession.js");
const { isOwnTab } = await import("../mods/gitview/shared.js");
const { ownPane, refusal, layoutProps } = await import("../mods/gitview-review/launch.js");
const { displayRows } = await import("../mods/gitview-diff/diffview.js");

// Rows as the engine sends them (see sidebyside.test.mjs).
const ctx = (o, n, text = `c${n}`) => ({ k: "ctx", o, n, m: ` ${text}`, s: [[text, null, null]] });
const del = (o, text = `d${o}`) => ({ k: "del", o, n: null, m: `-${text}`, s: [[text, null, null]] });
const add = (n, text = `a${n}`) => ({ k: "add", o: null, n, m: `+${text}`, s: [[text, null, null]] });
const fold = () => ({ k: "fold", o: null, n: null, m: "", s: [["  ▸ ⋯ 2 unchanged lines", null, null]] });

const PLAN = { cwd: "/r", mode: "uncommitted", target: null, head: "a".repeat(40) };

// ---- the comparison of an item -----------------------------------------------------------

test("each review mode is the view of the list that holds what local-review diffs", () => {
  const sha = "b".repeat(40);
  assert.deepEqual(mode.viewPlan({ ...PLAN, mode: "uncommitted" }), { view: "uncommitted", fold: [], commit: null, base: null });
  // Staged: the Uncommitted view with only its Staged section unfolded.
  assert.deepEqual(mode.viewPlan({ ...PLAN, mode: "staged" }).fold.sort(), ["changes", "conflicts", "untracked"]);
  assert.equal(mode.viewPlan({ ...PLAN, mode: "staged" }).view, "uncommitted");
  // Last commit: the files of the item's commit.
  assert.deepEqual(mode.viewPlan({ ...PLAN, mode: "last-commit", head: sha }).commit, { sha });
  // Branch: merge-base(target, HEAD) → HEAD, no working tree: the Committed view, not the Branch one.
  assert.deepEqual(mode.viewPlan({ ...PLAN, mode: "branch", target: "origin/main" }), { view: "committed", fold: [], commit: null, base: { target: "origin/main" } });
});

test("a branch target is looked for as a local branch, then a remote-tracking one, then as git's short name", () => {
  assert.deepEqual(mode.baseRefs("main"), ["refs/heads/main", "refs/remotes/main", "refs/main"]);
  assert.deepEqual(mode.baseRefs("origin/main"), ["refs/heads/origin/main", "refs/remotes/origin/main", "refs/origin/main"]);
});

test("the item's review object is checked: a folder, a mode, a target for a branch, a full HEAD sha", () => {
  assert.deepEqual(mode.readPlan({ cwd: "/r", mode: "staged", target: null, head: "c".repeat(40) }), { cwd: "/r", mode: "staged", target: null, head: "c".repeat(40) });
  assert.equal(mode.readPlan(null), null);
  assert.equal(mode.readPlan({ cwd: "r", mode: "staged" }), null); // not absolute
  assert.equal(mode.readPlan({ cwd: "/r", mode: "all" }), null); // an old name: local-review sends the new ones
  assert.equal(mode.readPlan({ cwd: "/r", mode: "branch", target: null }), null);
  assert.equal(mode.readPlan({ cwd: "/r", mode: "branch", target: "--upload-pack=x" }), null);
  assert.equal(mode.readPlan({ cwd: "/r\n", mode: "staged" }), null);
  assert.equal(mode.readPlan({ cwd: "/r", mode: "staged", head: "abc" }).head, null); // a short sha isn't one
});

test("the launcher's props: a review id of the right shape, a tab id that is safe in an argument", () => {
  assert.deepEqual(mode.launchProps({ id: "r_0123456789ab", returnTab: "tb2" }), { id: "r_0123456789ab", returnTab: "tb2" });
  assert.deepEqual(mode.launchProps({ id: "r_0123456789ab", returnTab: "-x" }), { id: "r_0123456789ab", returnTab: null });
  assert.equal(mode.launchProps({ id: "r_0123456789AB" }), null);
  assert.equal(mode.launchProps({ id: "../x" }), null);
  assert.equal(mode.launchProps(null), null);
});

test("close steps: the tab closes, and the tab it came from is selected while it is there", () => {
  const spaces = [{ tabs: [{ id: "tb1" }, { id: "tb2" }] }];
  assert.deepEqual(mode.closeSteps({ tab: "tb2", back: "tb1", spaces }), [["tab.close", { id: "tb2", confirmed: true }], ["tab.select", { id: "tb1" }]]);
  assert.deepEqual(mode.closeSteps({ tab: "tb2", back: "gone", spaces }), [["tab.close", { id: "tb2", confirmed: true }]]);
  assert.deepEqual(mode.closeSteps({ tab: "tb2", back: null, spaces }), [["tab.close", { id: "tb2", confirmed: true }]]);
});

// ---- comments ---------------------------------------------------------------------------------

test("a comment from `json get` is cleaned; what gitview cannot keep is dropped", () => {
  const good = { id: "c_0a1b2c3d", type: "comment", body: "x\u0007y\r\nz", anchor: { file: "src/a.rs", side: "old", line: 4, endLine: 6, code: "-a\n-b" }, outdated: true, severity: "major", createdAt: 5 };
  assert.deepEqual(mode.readComment(good), { id: "c_0a1b2c3d", type: "comment", body: "xy\nz", severity: "major", anchor: { file: "src/a.rs", side: "old", line: 4, endLine: 6, code: "-a\n-b" }, outdated: true, createdAt: 5 });
  assert.deepEqual(mode.readComment({ id: "c_0a1b2c3d", type: "general", body: "overall", createdAt: 1 }), { id: "c_0a1b2c3d", type: "general", body: "overall", createdAt: 1 });
  assert.equal(mode.readComment({ id: "c_0a1b2c3d", type: "label", body: "" }), null); // a text item's type
  assert.equal(mode.readComment({ id: "nope", type: "comment" }), null);
  assert.equal(mode.readComment({ id: "c_0a1b2c3d", type: "comment", body: "x", anchor: { file: "../x", side: "new", line: 1 } }), null);
  assert.equal(mode.readComment({ id: "c_0a1b2c3d", type: "comment", body: "x", anchor: { file: "/abs", side: "new", line: 1 } }), null);
  assert.equal(mode.readComment({ id: "c_0a1b2c3d", type: "comment", body: "x", anchor: { file: "a", side: "left", line: 1 } }), null);
  assert.deepEqual(mode.readComments("no"), []);
});

// ---- an anchor from a selection --------------------------------------------------------------

test("removed lines only: side old, old line numbers; anything else: side new, new numbers; code has the signs", () => {
  const removed = mode.anchorOf("a.rs", [del(7), del(8)]);
  assert.deepEqual(removed, { file: "a.rs", side: "old", line: 7, endLine: 8, code: "-d7\n-d8" });
  const added = mode.anchorOf("a.rs", [add(3), add(4), add(5)]);
  assert.deepEqual(added, { file: "a.rs", side: "new", line: 3, endLine: 5, code: "+a3\n+a4\n+a5" });
  const mixed = mode.anchorOf("a.rs", [ctx(1, 1), del(2), add(2)]);
  assert.deepEqual(mixed, { file: "a.rs", side: "new", line: 1, endLine: 2, code: " c1\n-d2\n+a2" });
  const one = mode.anchorOf("a.rs", [add(9)]);
  assert.equal(one.endLine, undefined);
  assert.equal(mode.anchorOf("a.rs", [fold()]), null);
  assert.equal(mode.anchorOf("../a.rs", [add(1)]), null);
});

test("a long selection's code stops at 20 rows and 2,000 characters", () => {
  const rows = Array.from({ length: 30 }, (_, i) => add(i + 1, "x".repeat(40)));
  const a = mode.anchorOf("a.rs", rows);
  assert.equal(a.code.split("\n").length, 20);
  assert.equal(a.endLine, 30); // the lines are the whole selection's
  const wide = mode.anchorOf("a.rs", [add(1, "y".repeat(3000)), add(2)]);
  assert.equal(wide.code.length, 2000);
});

// ---- finding the rows again ------------------------------------------------------------------

const note = (over = {}) => ({ id: "c_00000001", type: "comment", body: "n", createdAt: 1, anchor: { file: "a.rs", side: "new", line: 2, endLine: 3, code: "+x\n+y", ...over } });

test("a note's code is found where it was, or elsewhere in the file's diff, the nearest one first", () => {
  const rows = [ctx(1, 1), add(2, "x"), add(3, "y"), ctx(4, 4)];
  assert.deepEqual(mode.locate(note().anchor, rows), { first: 1, last: 2, line: 2, endLine: 3 });
  // The same rows later in the file: the note moves to them.
  const moved = [ctx(1, 1), ctx(2, 2), ctx(3, 3), ctx(4, 4), add(5, "x"), add(6, "y")];
  assert.deepEqual(mode.locate(note().anchor, moved), { first: 4, last: 5, line: 5, endLine: 6 });
  // Two places: the nearest to the note's own line wins.
  const twice = [add(2, "x"), add(3, "y"), ctx(4, 4), add(30, "x"), add(31, "y")];
  assert.equal(mode.locate({ ...note().anchor, line: 29 }, twice).line, 30);
  assert.equal(mode.locate({ ...note().anchor, line: 1 }, twice).line, 2);
});

test("the signs don't count: a line that was added and is unchanged now still holds", () => {
  const rows = [ctx(1, 1), ctx(2, 2, "x"), ctx(3, 3, "y")];
  assert.equal(mode.locate(note().anchor, rows)?.line, 2);
});

test("the rows of a removed-lines note are found by their old numbers", () => {
  const anchor = { file: "a.rs", side: "old", line: 5, endLine: 6, code: "-p\n-q" };
  const rows = [ctx(4, 4), del(5, "p"), del(6, "q"), add(5, "z")];
  assert.deepEqual(mode.locate(anchor, rows), { first: 1, last: 2, line: 5, endLine: 6 });
});

test("a code cut at the limit matches the start of its last line", () => {
  const long = "w".repeat(2500);
  const a = mode.anchorOf("a.rs", [add(1, long)]);
  assert.equal(mode.locate({ ...a, line: 1 }, [add(1, long)])?.line, 1);
});

test("nothing can be said about lines inside a fold", () => {
  const rows = [ctx(1, 1), fold(), ctx(20, 20)];
  assert.equal(mode.hiddenInFold({ side: "new", line: 5 }, rows), true);
  assert.equal(mode.hiddenInFold({ side: "new", line: 5, endLine: 25 }, rows), false);
  assert.equal(mode.hiddenInFold({ side: "new", line: 1 }, rows), false);
});

// ---- outdated and moved -----------------------------------------------------------------------

test("a note written in this scope moves with its code, and turns outdated when the code is gone", () => {
  const c = note();
  const moved = mode.evaluate([c], { [c.id]: "staged" }, "a.rs", "staged", [ctx(1, 1), add(8, "x"), add(9, "y")]);
  assert.deepEqual(moved.comments[0].anchor, { file: "a.rs", side: "new", line: 8, endLine: 9, code: "+x\n+y" });
  assert.equal(moved.comments[0].outdated, undefined);
  const gone = mode.evaluate([c], { [c.id]: "staged" }, "a.rs", "staged", [ctx(1, 1), add(8, "other")]);
  assert.equal(gone.comments[0].outdated, true);
  assert.equal(gone.comments[0].anchor.line, 2); // its last lines stay
  // The code is back: not outdated any more.
  const back = mode.evaluate(gone.comments, { [c.id]: "staged" }, "a.rs", "staged", [add(2, "x"), add(3, "y")]);
  assert.equal(back.comments[0].outdated, undefined);
});

test("nothing changes (the same objects) when the note is where it was", () => {
  const comments = [note()];
  const scopes = { c_00000001: "staged" };
  const r = mode.evaluate(comments, scopes, "a.rs", "staged", [add(2, "x"), add(3, "y")]);
  assert.equal(r.comments, comments);
  assert.equal(r.scopes, scopes);
});

test("a diff of another scope or another file leaves the note alone", () => {
  const comments = [note()];
  const scopes = { c_00000001: "staged" };
  assert.equal(mode.evaluate(comments, scopes, "a.rs", "changes", []).comments, comments);
  assert.equal(mode.evaluate(comments, scopes, "b.rs", "staged", []).comments, comments);
});

test("a note of no known scope takes the scope of the diff that holds it; not found proves nothing", () => {
  const comments = [note()];
  const unseen = mode.evaluate(comments, {}, "a.rs", "changes", [add(40, "other")]);
  assert.equal(unseen.comments, comments);
  assert.equal(unseen.scopes[comments[0].id], undefined);
  const found = mode.evaluate(comments, {}, "a.rs", "changes", [add(2, "x"), add(3, "y")]);
  assert.equal(found.scopes[comments[0].id], "changes");
});

test("lines inside a fold stay as they are (they can't be checked)", () => {
  const c = note({ line: 5, code: " c5" });
  const r = mode.evaluate([c], { [c.id]: "staged" }, "a.rs", "staged", [ctx(1, 1), fold(), ctx(20, 20)]);
  assert.equal(r.comments[0].outdated, undefined);
});

test("the pane draws the notes it finds in the diff; the rest is for the notes list", () => {
  const rows = [ctx(1, 1), add(2, "x"), add(3, "y")];
  const placed = mode.placeNotes([note(), note({ code: "+gone", line: 9 }), { ...note(), id: "c_00000002", type: "general", body: "all", anchor: undefined }], "a.rs", rows);
  assert.deepEqual(placed.map((n) => [n.id, n.start, n.end, n.at, n.side]), [["c_00000001", 2, 3, 2, "new"]]);
});

test("the notes list: general comments first, then the notes, then the outdated ones with their code", () => {
  const a = note();
  const b = { ...note(), id: "c_00000002", outdated: true };
  const g = { id: "c_00000003", type: "general", body: "overall", createdAt: 1 };
  const views = mode.noteViews([b, a, g]);
  assert.deepEqual(views.map((n) => [n.id, n.kind]), [["c_00000003", "general"], ["c_00000001", "note"], ["c_00000002", "outdated"]]);
  assert.equal(views[2].code, "+x\n+y");
});

test("display rows: a review's note follows the engine row its code was found in, inline and side by side", () => {
  const rows = [ctx(1, 1), del(2), add(2), ctx(3, 3)];
  const n = { id: "c_00000001", text: "hm", start: 2, end: 2, side: "old", at: 1, review: true };
  const inline = displayRows({ rows }, [n], -1, null);
  assert.deepEqual(inline.map((r) => (r.note ? "note" : r.index)), [0, 1, "note", 2, 3]);
  const pairs = [{ index: 0, pair: { left: rows[0], right: rows[0] }, li: 0, ri: 0 }, { index: 1, pair: { left: rows[1], right: rows[2] }, li: 1, ri: 2 }, { index: 3, pair: { left: rows[3], right: rows[3] }, li: 3, ri: 3 }];
  const side = displayRows({ rows }, [n], -1, pairs);
  assert.deepEqual(side.map((r) => (r.note ? "note" : r.index)), [0, 1, "note", 3]);
});

// ---- the client ---------------------------------------------------------------------------------

// A fake exec: `replies` are given in order; every call is recorded.
function fake(replies, files = {}) {
  const calls = [];
  const exec = async (command, args, options) => {
    calls.push({ command, args, options });
    const r = replies.shift();
    if (r instanceof Error) throw r;
    return typeof r === "string" ? { code: 0, stdout: r, stderr: "" } : r;
  };
  const write = async (path, text) => { files[path] = text; };
  return { calls, files, client: createReviewClient({ exec, write, home: "/home/u/", now: () => 7 }) };
}
const json = (o) => JSON.stringify(o);
const ITEM = { id: "r_0123456789ab", kind: "review", title: "My diff", state: "open", session: { harness: "claude", name: "dotfiles" }, review: PLAN, comments: [], verdict: null, summary: "" };

test("the command is called by its path in the home folder, with json and the op", async () => {
  const { client, calls } = fake([json({ ok: true, hash: "h1", item: ITEM })]);
  assert.equal(commandPath("/home/u/"), "/home/u/.local/bin/local-review");
  const r = await client.get("r_0123456789ab");
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0].args, ["json", "get", "r_0123456789ab"]);
  assert.equal(calls[0].command, "/home/u/.local/bin/local-review");
  assert.equal(r.item.plan.mode, "uncommitted");
  assert.equal(r.item.session.name, "dotfiles");
});

test("get with the last hash: an unchanged item is {same}; a closed one still comes with its item", async () => {
  const { client, calls } = fake([json({ ok: true, same: true, hash: "h1" }), json({ ok: false, code: "closed", error: "closed", item: { ...ITEM, state: "submitted" } })]);
  assert.deepEqual(await client.get("r_0123456789ab", "h1"), { ok: true, same: true, hash: "h1" });
  assert.deepEqual(calls[0].args.slice(-2), ["--unless", "h1"]);
  const closed = await client.get("r_0123456789ab");
  assert.equal(closed.ok, false);
  assert.equal(closed.code, "closed");
  assert.equal(closed.item.state, "submitted");
});

test("a missing command, a crash and a reply that is not JSON are one line each, never a throw", async () => {
  const missing = await fake([new Error("spawn ENOENT")]).client.get("r_0123456789ab");
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "exec");
  assert.match(missing.error, /Cannot run local-review/);
  const crash = await fake([{ code: 1, stdout: "", stderr: "at x\nTypeError: boom\n" }]).client.get("r_0123456789ab");
  assert.equal(crash.code, "crash");
  assert.equal(crash.error, "TypeError: boom");
  assert.equal((await fake(["not json"]).client.get("r_0123456789ab")).code, "parse");
});

test("an id that is not r_ and 12 hex digits never reaches the command", async () => {
  const { client, calls } = fake([]);
  for (const bad of ["../x", "r_xyz", "", "--help", null]) assert.equal((await client.get(bad)).code, "not_found");
  assert.equal((await client.lease("r_0123456789ab", "-x")).code, "no_tab");
  assert.equal(calls.length, 0);
});

test("the lease: ok, or held by another tab", async () => {
  const { client, calls } = fake([json({ ok: true }), json({ ok: false, code: "held", error: "held", tab: "tb9" }), json({ ok: true })]);
  assert.deepEqual(await client.lease("r_0123456789ab", "tb2"), { ok: true });
  const held = await client.lease("r_0123456789ab", "tb2");
  assert.equal(held.code, "held");
  assert.equal(held.tab, "tb9");
  await client.lease("r_0123456789ab", "tb2", true);
  assert.deepEqual(calls[2].args, ["json", "lease", "r_0123456789ab", "--tab", "tb2", "--release"]);
});

test("comments are written to a file in the folder `json tmpdir` names, and read back as stored", async () => {
  const files = {};
  const stored = { id: "c_0a1b2c3d", type: "comment", body: "n", anchor: { file: "a.rs", side: "new", line: 2, code: "+x" }, createdAt: 3 };
  const { client, calls } = fake([json({ ok: true, dir: "/state/tmp" }), json({ ok: true, hash: "h2", comments: [stored] })], files);
  const r = await client.comments("r_0123456789ab", [stored]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.comments, [{ ...stored }]);
  assert.deepEqual(calls[0].args, ["json", "tmpdir"]);
  const path = calls[1].args[4];
  assert.deepEqual(calls[1].args.slice(0, 4), ["json", "comments", "r_0123456789ab", "--in"]);
  assert.ok(path.startsWith("/state/tmp/gitview-r_0123456789ab-"));
  assert.deepEqual(JSON.parse(files[path]), { comments: [stored] });
});

test("a refused list comes back with the command's one line", async () => {
  const { client } = fake([json({ ok: true, dir: "/state/tmp" }), json({ ok: false, code: "invalid", error: "comment 1 is not valid" })]);
  const r = await client.comments("r_0123456789ab", []);
  assert.deepEqual([r.ok, r.code, r.error], [false, "invalid", "comment 1 is not valid"]);
});

test("submit: the verdict, the summary in a file; changes or approve only", async () => {
  const files = {};
  const { client, calls } = fake([json({ ok: true, dir: "/state/tmp" }), json({ ok: true, delivered: true, message: "Sent to dotfiles." })], files);
  const r = await client.submit("r_0123456789ab", "changes", "  fix the two\u0001 things ");
  assert.deepEqual([r.ok, r.delivered, r.message], [true, true, "Sent to dotfiles."]);
  assert.deepEqual(calls[1].args.slice(0, 5), ["json", "submit", "r_0123456789ab", "--verdict", "changes"]);
  assert.deepEqual(JSON.parse(files[calls[1].args[6]]), { summary: "fix the two\u0001 things" });
  assert.equal((await client.submit("r_0123456789ab", "maybe")).code, "invalid");
  const bare = fake([json({ ok: true, delivered: false, message: "" })]);
  assert.equal((await bare.client.submit("r_0123456789ab", "approve")).message, "Submitted.");
  assert.deepEqual(bare.calls[0].args, ["json", "submit", "r_0123456789ab", "--verdict", "approve"]);
});

test("dismiss", async () => {
  const { client, calls } = fake([json({ ok: true, message: "Dismissed." })]);
  assert.deepEqual(await client.dismiss("r_0123456789ab"), { ok: true, message: "Dismissed." });
  assert.deepEqual(calls[0].args, ["json", "dismiss", "r_0123456789ab"]);
});

// ---- the launcher -------------------------------------------------------------------------------

test("the launcher finds its own tab: the focused tab with its pane, else the only one", () => {
  const panes = [{ pane: "p1", tab: "tb1", mod: "gitview-review" }, { pane: "p2", tab: "tb2", mod: "gitview-review" }, { pane: "p3", tab: "tb2", mod: "gitview" }];
  assert.deepEqual(ownPane({ panes, focusedTab: "tb2" }), { tab: "tb2", pane: "p2" });
  assert.equal(ownPane({ panes, focusedTab: "tb9" }), null); // two review tabs, neither focused: asks again
  assert.deepEqual(ownPane({ panes: panes.slice(0, 1), focusedTab: "tb9" }), { tab: "tb1", pane: "p1" });
  assert.equal(ownPane({ panes: [], focusedTab: "tb1" }), null);
});

test("an item that is not an open diff review is one line", () => {
  const item = (over) => ({ ok: true, item: { id: "r_0123456789ab", kind: "review", state: "open", plan: PLAN, ...over } });
  assert.equal(refusal(item({}), "r_0123456789ab"), null);
  assert.match(refusal(item({ kind: "annotate", plan: null }), "r_0123456789ab"), /not a diff review/);
  assert.match(refusal(item({ state: "submitted" }), "r_0123456789ab"), /already closed/);
  assert.match(refusal({ ok: false, error: "Cannot run local-review: spawn ENOENT" }, "r_0123456789ab"), /Cannot run local-review/);
  assert.match(refusal(item({ id: "r_ffffffffffff" }), "r_0123456789ab"), /another review/);
});

test("the props of the two panes name the review's tab and the comparison", () => {
  const p = layoutProps({ id: "r_0123456789ab", returnTab: "tb1", plan: PLAN, space: "s1", tab: "tb2" });
  assert.deepEqual(p.list, { cwd: "/r", on: null, space: "s1", tab: "tb2", review: { id: "r_0123456789ab", returnTab: "tb1", mode: "uncommitted", target: null, head: PLAN.head } });
  assert.deepEqual(p.diff, { tab: "tb2", space: "s1", review: { id: "r_0123456789ab" } });
});

// ---- the record ---------------------------------------------------------------------------------

const TAB = "tb2";
function open(over = {}) {
  reset({ spaces: [{ id: "s1", tabs: [{ id: TAB }, { id: "tb1" }] }] });
  store.setReview(TAB, { ...store.newReview({ id: "r_0123456789ab", plan: PLAN }), phase: "ready", ...over });
}
const anchor = (over = {}) => ({ file: "a.rs", side: "new", line: 2, code: "+x", ...over });

test("a review's tab is an own tab (the Changes panel stays out), and only while its record is there", () => {
  open();
  assert.equal(isOwnTab(TAB), true);
  assert.equal(isOwnTab("tb1"), false);
});

test("review mode is on while the review loads and while it is ready; not when held, closed or failed", () => {
  open({ phase: "loading" });
  assert.equal(store.reviewOn(TAB), true);
  for (const phase of ["held", "closed", "error"]) {
    store.patchReview(TAB, { phase });
    assert.equal(store.reviewOn(TAB), false);
  }
  assert.equal(store.reviewOn("tb1"), false);
});

test("a note is added with its scope, and the record's rev moves so the list saves it", () => {
  open();
  const r = store.addComment(TAB, { body: "  check this ", anchor: anchor() }, "staged");
  assert.equal(r.ok, true);
  const rec = store.reviewIn(TAB);
  assert.equal(rec.rev, 1);
  assert.equal(rec.savedRev, 0);
  assert.equal(rec.comments[0].body, "check this");
  assert.match(rec.comments[0].id, /^c_[0-9a-f]{8}$/);
  assert.equal(rec.scopes[r.id], "staged");
  assert.equal(store.removeComment(TAB, r.id), true);
  assert.deepEqual([store.reviewIn(TAB).comments, store.reviewIn(TAB).scopes, store.reviewIn(TAB).rev], [[], {}, 2]);
  assert.equal(store.removeComment(TAB, "c_ffffffff"), false);
});

test("an empty note, a note over the limit and a 501st note are refused with a reason", () => {
  open();
  assert.equal(store.addComment(TAB, { body: "  ", anchor: anchor() }, "x").ok, false);
  assert.match(store.addComment(TAB, { body: "x".repeat(20001), anchor: anchor() }, "x").why, /20,000/);
  open({ comments: Array.from({ length: 500 }, (_, i) => ({ id: `c_${String(i).padStart(8, "0")}`, type: "general", body: "g", createdAt: 1 })) });
  assert.match(store.addComment(TAB, { body: "x", anchor: anchor() }, "x").why, /500/);
});

test("a diff loaded for a file moves its notes and marks the lost ones; no change is no write", () => {
  open();
  const { id } = store.addComment(TAB, { body: "n", anchor: anchor({ code: "+x" }) }, "staged");
  const rev = store.reviewIn(TAB).rev;
  assert.equal(store.evaluateFile(TAB, "a.rs", "staged", [add(2, "x")]), false);
  assert.equal(store.reviewIn(TAB).rev, rev);
  assert.equal(store.evaluateFile(TAB, "a.rs", "staged", [ctx(1, 1), add(6, "x")]), true);
  assert.equal(store.reviewIn(TAB).comments[0].anchor.line, 6);
  assert.equal(store.reviewIn(TAB).rev, rev + 1);
  store.evaluateFile(TAB, "a.rs", "staged", [add(6, "other")]);
  assert.equal(store.reviewIn(TAB).comments.find((c) => c.id === id).outdated, true);
});

// ---- the session ---------------------------------------------------------------------------------

// A fake client with canned lease, get, comments, submit, dismiss.
function session(over = {}) {
  const calls = [];
  const item = { ...ITEM, plan: PLAN, session: { harness: "claude", name: "dotfiles" }, comments: [] };
  const answers = {
    lease: { ok: true },
    get: { ok: true, hash: "h1", item },
    comments: (list) => ({ ok: true, hash: "h2", comments: list }),
    submit: { ok: true, delivered: true, message: "Sent." },
    dismiss: { ok: true, message: "Dismissed." },
    ...over,
  };
  const client = Object.fromEntries(["lease", "get", "comments", "submit", "dismiss"].map((op) => [op, async (...args) => {
    calls.push([op, ...args]);
    const a = answers[op];
    return typeof a === "function" ? a(...args.slice(1)) : a;
  }]));
  return { s: new ReviewSession({ client, tab: TAB, id: "r_0123456789ab", now: () => world.now ?? 0 }), calls, answers };
}
const fresh = () => { reset({ spaces: [{ id: "s1", tabs: [{ id: TAB }] }] }); store.setReview(TAB, store.newReview({ id: "r_0123456789ab", plan: PLAN })); };

test("start: the lease, then the item; the record says ready with the item's title and session", async () => {
  fresh();
  const { s, calls } = session({ get: { ok: true, hash: "h1", item: { ...ITEM, plan: PLAN, session: { harness: "claude", name: "dotfiles" }, comments: [{ id: "c_0a1b2c3d", type: "general", body: "hi", createdAt: 1 }] } } });
  await s.start();
  assert.deepEqual(calls.map((c) => c[0]), ["lease", "get"]);
  const rec = store.reviewIn(TAB);
  assert.deepEqual([rec.phase, rec.title, rec.session, rec.hash], ["ready", "My diff", "dotfiles", "h1"]);
  assert.equal(rec.comments.length, 1);
});

test("a first look whose exec never answers (the app dropped it) is given up after 3 s and tried again by the next tick", async () => {
  fresh();
  let first = true;
  const { s, calls } = session({ lease: () => (first ? (first = false, new Promise(() => {})) : { ok: true }) });
  world.now = 1000;
  s.start(); // never settles
  await Promise.resolve();
  world.now = 2000;
  s.tick(); // too early: still waiting behind the stuck job
  world.now = 10000;
  await s.tick();
  assert.equal(store.reviewIn(TAB).phase, "ready");
  assert.deepEqual(calls.map((c) => c[0]), ["lease", "lease", "get"]);
  world.now = 0;
});

test("a lease held elsewhere, a closed item, a text item and a missing command each end review mode with one line", async () => {
  for (const [over, phase, line] of [
    [{ lease: { ok: false, code: "held", error: "held" } }, "held", /open in another tab/],
    [{ get: { ok: false, code: "closed", error: "closed", item: { ...ITEM, plan: PLAN, state: "submitted", comments: [] } } }, "closed", /already closed/],
    [{ get: { ok: true, hash: "h", item: { ...ITEM, kind: "annotate", plan: null, comments: [] } } }, "error", /not a diff review/],
    [{ lease: { ok: false, code: "exec", error: "Cannot run local-review: spawn ENOENT" } }, "error", /Cannot run local-review/],
  ]) {
    fresh();
    const { s } = session(over);
    await s.start();
    const rec = store.reviewIn(TAB);
    assert.equal(rec.phase, phase);
    assert.match(rec.message, line);
    assert.equal(store.reviewOn(TAB), false);
  }
});

test("a comment is saved at once: the list as stored comes back, unless the person changed it meanwhile", async () => {
  fresh();
  const { s, calls } = session();
  await s.start();
  store.addComment(TAB, { body: "one", anchor: anchor() }, "staged");
  await s.save();
  let rec = store.reviewIn(TAB);
  assert.equal(rec.savedRev, rec.rev);
  assert.equal(calls.filter((c) => c[0] === "comments").length, 1);
  assert.equal(calls.at(-1)[2][0].body, "one");
  // Nothing to save: no call.
  await s.save();
  assert.equal(calls.filter((c) => c[0] === "comments").length, 1);
  // A change that comes while the call runs is saved by the next one.
  const slow = session({ comments: async (list) => { store.addComment(TAB, { body: "two", anchor: anchor({ line: 5 }) }, "staged"); return { ok: true, hash: "h3", comments: list }; } });
  fresh();
  await slow.s.start();
  store.addComment(TAB, { body: "one", anchor: anchor() }, "staged");
  await slow.s.save();
  rec = store.reviewIn(TAB);
  assert.equal(rec.savedRev, 1);
  assert.equal(rec.rev, 2);
  assert.equal(rec.comments.length, 2);
});

test("a save that fails keeps the notes, says why, and tries again after 3 s; a refused list is not tried again", async () => {
  fresh();
  const { s, calls, answers } = session();
  await s.start();
  store.addComment(TAB, { body: "one", anchor: anchor() }, "staged");
  answers.comments = { ok: false, code: "crash", error: "disk full" };
  await s.save();
  assert.match(store.reviewIn(TAB).saveError, /Not saved: disk full/);
  assert.equal(store.reviewIn(TAB).comments.length, 1);
  const n = calls.filter((c) => c[0] === "comments").length;
  await s.save(); // too soon
  assert.equal(calls.filter((c) => c[0] === "comments").length, n);
  world.now = 4000;
  answers.comments = (list) => ({ ok: true, hash: "h", comments: list });
  await s.save();
  assert.equal(store.reviewIn(TAB).savedRev, store.reviewIn(TAB).rev);
  assert.equal(store.reviewIn(TAB).saveError, "");
  world.now = 0;
  // Refused: once, then no more until the list changes.
  answers.comments = { ok: false, code: "invalid", error: "comment 1 is not valid" };
  store.addComment(TAB, { body: "two", anchor: anchor({ line: 4 }) }, "staged");
  await s.save();
  const m = calls.filter((c) => c[0] === "comments").length;
  world.now = 100000;
  await s.save();
  assert.equal(calls.filter((c) => c[0] === "comments").length, m);
  world.now = 0;
});

test("the lease tick reads the item again with its hash, and never replaces comments that are not saved yet", async () => {
  fresh();
  const { s, calls, answers } = session();
  await s.start();
  store.addComment(TAB, { body: "mine", anchor: anchor() }, "staged");
  answers.get = { ok: true, hash: "h9", item: { ...ITEM, plan: PLAN, comments: [], session: { harness: "claude", name: "dotfiles" } } };
  await s.tick();
  assert.deepEqual(calls.at(-1), ["get", "r_0123456789ab", "h1"]);
  assert.equal(store.reviewIn(TAB).comments.length, 1); // unsaved: kept
  await s.save();
  answers.get = { ok: true, hash: "h10", item: { ...ITEM, plan: PLAN, comments: [], session: { harness: "claude", name: "dotfiles" } } };
  await s.tick();
  assert.equal(store.reviewIn(TAB).comments.length, 0); // saved: the item's list is the truth
});

test("the lease taken away while the review shows ends review mode", async () => {
  fresh();
  const { s, answers } = session();
  await s.start();
  answers.lease = { ok: false, code: "held", error: "held" };
  await s.tick();
  assert.equal(store.reviewIn(TAB).phase, "held");
});

test("submit saves what is not saved first, then sends the verdict; a refusal says why and keeps the review", async () => {
  fresh();
  const { s, calls, answers } = session();
  await s.start();
  store.addComment(TAB, { body: "one", anchor: anchor() }, "staged");
  const r = await s.submit("changes", "please fix");
  assert.deepEqual([r.ok, r.message], [true, "Sent."]);
  assert.deepEqual(calls.filter((c) => ["comments", "submit"].includes(c[0])).map((c) => c[0]), ["comments", "submit"]);
  assert.deepEqual(calls.at(-1).slice(2), ["changes", "please fix"]);
  fresh();
  const two = session({ submit: { ok: false, code: "empty", error: "add a note or a summary first" } });
  await two.s.start();
  const refused = await two.s.submit("changes", "");
  assert.deepEqual([refused.ok, refused.error], [false, "add a note or a summary first"]);
  assert.equal(store.reviewOn(TAB), true);
  // A save that fails stops the submit.
  fresh();
  const three = session();
  await three.s.start();
  store.addComment(TAB, { body: "one", anchor: anchor() }, "staged");
  three.answers.comments = { ok: false, code: "crash", error: "disk full" };
  const stopped = await three.s.submit("approve", "");
  assert.equal(stopped.ok, false);
  assert.match(stopped.error, /disk full/);
  assert.equal(three.calls.some((c) => c[0] === "submit"), false);
});

test("dismiss goes through the client; release gives the lease back once", async () => {
  fresh();
  const { s, calls } = session();
  await s.start();
  assert.deepEqual(await s.dismiss(), { ok: true, message: "Dismissed." });
  fresh();
  const other = session();
  await other.s.start();
  await other.s.release();
  await other.s.release();
  assert.equal(other.calls.filter((c) => c[0] === "lease" && c[3] === true).length, 1);
  void calls;
});

// ---- the cost of placing notes (G-6) and the text that is shown (G-8) ----------------------------

test("500 notes of 20 identical lines on a 5,000-row diff are placed in well under a second (G-6)", () => {
  const rows = Array.from({ length: 5000 }, (_, i) => ctx(i + 1, i + 1, "}"));
  const code = Array.from({ length: 20 }, () => " }").join("\n");
  const comments = Array.from({ length: 500 }, (_, i) => ({ id: `c_${i.toString(16).padStart(8, "0")}`, type: "comment", body: "x", anchor: { file: "a.js", side: "new", line: 1 + i * 9, code }, createdAt: 1 }));
  const t0 = performance.now();
  const placed = mode.placeNotes(comments, "a.js", rows);
  mode.evaluate(comments, {}, "a.js", "changes", rows);
  const ms = performance.now() - t0;
  assert.equal(placed.length, 500);
  // Each note is at the rows nearest to its own line (the same answer as a scan of every position).
  assert.equal(placed[0].start, 1);
  assert.equal(placed[100].start, 901);
  // The audit measured 800 ms each before the fix; the bound is loose (a slow machine, a parallel run).
  assert.ok(ms < 400, `placing and evaluating took ${ms.toFixed(0)} ms`);
});

test("a diff's rows are looked at again when they change (the index is per rows array)", () => {
  const a = { file: "a.js", side: "new", line: 1, code: " x" };
  const rows = [ctx(1, 1, "x")];
  assert.equal(mode.locate(a, rows).first, 0);
  assert.equal(mode.locate(a, [ctx(1, 1, "y")]), null);
  rows.push(ctx(2, 2, "z"));
  assert.equal(mode.locate({ ...a, code: " z" }, rows).first, 1);
});

test("cleanText removes bidi controls and zero-width characters, in a line and in several (G-8)", () => {
  const spoof = "a\u202eb\u202ac\u2066d\u2069e\u200bf\u200cg\u200dh\u200ei\u200fj\u2060k\ufeffl";
  assert.equal(mode.cleanText(spoof, 100), "abcdefghijkl");
  assert.equal(mode.cleanText(spoof, 100, { multiline: true }), "abcdefghijkl");
  assert.equal(mode.cleanText("one\ntwo\tx\u202e", 100, { multiline: true }), "one\ntwo\tx");
  assert.equal(mode.cleanText("a\u2028b\u2029c", 100), "a b c");
  // Comments from outside are cleaned by the same function.
  const c = mode.readComment({ id: "c_00000001", type: "general", body: "ok\u202egnp.exe" });
  assert.equal(c.body, "okgnp.exe");
  assert.equal(mode.withQuote("t", "q\u200b\u202ew"), "on “qw”: t");
});

// One status for each place change (main.js refresh, notice): in a repo with
// no base other than itself the Since view falls back to the Uncommitted one,
// and the list must not load that view's status a second time because the
// view changed under the key.
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { default: GitList } = await import("../mods/gitview/main.js");
const { Loads } = await import("../mods/gitview/modkit.js");

const SPACE = { id: "spA", active: true, folder: "/work/a", tabs: [{ id: "t1" }] };
const LAYOUT = { id: "root", children: [{ id: "panel", children: [{ id: "changes", content: { mod: "gitview" } }] }] };
const HEAD = "b".repeat(40);
const status = (scope) => ({
  root: "/work/a", branch: "main", head: HEAD, scope, base: scope === "branch" ? { label: "main", merge_base: HEAD } : null,
  sections: [{ id: scope === "branch" ? "branch" : "changes", title: "", cached: false, files: [] }], editor: ["nvim"], ignored_dirs: [], ignore_submodules: false,
});
const settle = () => new Promise((r) => setTimeout(r, 30));
const { listPlacement } = await import("../mods/gitview/placement.js");

// A bare list in the panel's place, with the engine answering from `status`.
// `during(scope)` runs inside the engine's answer, as a timer's notice would.
function panelList(during) {
  reset({ spaces: [SPACE], layout: LAYOUT, focused: { space: "spA", tab: "t1", pane: "p1", terminal: "term1", cwd: "/work/a" }, panes: [{ pane: "p1", tab: "t1", terminal: "term1", cwd: "/work/a" }] });
  world.config = JSON.stringify({ bin: "/bin/gv" });
  const calls = [];
  world.exec = async (_cmd, args) => {
    const op = args.slice(args.indexOf("json") + 1);
    if (op[0] !== "status") return { code: 0, stdout: "{}", stderr: "" }; // the editor lookup after a status
    const scope = op[op.indexOf("--scope") + 1];
    calls.push(`${op[0]} ${scope}`);
    during?.(scope);
    return { code: 0, stdout: JSON.stringify(status(scope)), stderr: "" };
  };
  const v = Object.assign(Object.create(GitList.prototype), {
    mode: "files", viewId: "since", chosen: false, autoViews: new Map(), roots: new Map(), lists: new Map(), noSubmodules: new Set(),
    folds: {}, lens: { query: "", hide: false, marks: new Map() }, loads: new Loads(() => {}), cycle: null,
    flash: { set() {}, clear() {} }, scroll: { top: 0, reveal() {} }, seen: { asks: {} },
    tr: { line() {} }, watcher: { root: null }, ctx: undefined, place: listPlacement(),
  });
  return { v, calls };
}

const cx = () => {
  const c = { notify() {}, spawn: (f) => void f(c), sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))), timer: { every() {} } };
  return c;
};

test("a repo with no base: the fallback view's status is loaded once, though notice() looks while it loads", async () => {
  const c = cx();
  let v;
  let calls;
  ({ v, calls } = panelList((scope) => { if (scope === "worktree") v.notice(c); }));
  v.refresh(c, { why: "" });
  await settle();
  assert.deepEqual(calls, ["status branch", "status worktree"]);
  assert.equal(v.viewId, "uncommitted");
});

test("after the load, notice() sees the same place and loads nothing again", async () => {
  const c = cx();
  const { v, calls } = panelList();
  v.refresh(c, { why: "" });
  await settle();
  const before = calls.length;
  v.notice(c);
  await settle();
  assert.equal(calls.length, before);
});

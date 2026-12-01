// The Since <base> view (since.js): its four sections from the engine's own
// answers, what each row opens, what acts on it, and the base rule for the
// default. The last test runs the built binary when there is one.
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const { sinceStatus, hasBase } = await import("../mods/gitview/since.js");
const { rangeOf, filesArgs } = await import("../mods/gitview/committed.js");
const { FileList } = await import("../mods/gitview/filelist.js");
const { entryOf, viewOf, diffArgs } = await import("../mods/gitview/model.js");
const { allowed, opsFor, engineSection } = await import("../mods/gitview/actions.js");

const MB = "a".repeat(40);
const HEAD = "b".repeat(40);
const f = (path, over = {}) => ({ path, orig: null, kind: "modified", letter: "M", add: 2, del: 1, rev: `rev-${path}`, ...over });
const branch = (files = []) => ({ root: "/r", branch: "feat", head: HEAD, scope: "branch", base: { label: "main", merge_base: MB }, sections: [{ id: "branch", title: "", files }] });
const work = (sections) => ({ root: "/r", branch: "feat", head: HEAD, scope: "worktree", sections, editor: ["nvim"], ignored_dirs: [], ignore_submodules: false });
const ids = (st) => st.sections.map((s) => s.id);

test("four sections in order: Committed, Staged, Changes, Untracked; empty ones aren't there", () => {
  const w = work([
    { id: "staged", title: "staged changes", cached: true, files: [f("s.rs")] },
    { id: "changes", title: "changes", cached: false, files: [f("c.rs"), f("n.txt", { kind: "untracked", letter: "U" })] },
  ]);
  const st = sinceStatus(w, branch([f("k.rs")]), [{ path: "k.rs", orig: null, kind: "modified", letter: "M", add: 3, del: 0 }]);
  assert.deepEqual(st.sections.map((s) => [s.id, s.title]), [["committed", "Committed"], ["staged", "Staged"], ["changes", "Changes"], ["untracked", "Untracked"]]);
  assert.deepEqual(st.sections.map((s) => s.files.map((x) => x.path)), [["k.rs"], ["s.rs"], ["c.rs"], ["n.txt"]]);
  assert.equal(st.scope, "since");
  assert.deepEqual(st.base, { label: "main", merge_base: MB });
  // Nothing committed, nothing untracked: those sections aren't drawn.
  const small = sinceStatus(work([{ id: "changes", title: "changes", cached: false, files: [f("c.rs")] }]), branch([f("c.rs")]), null);
  assert.deepEqual(ids(small), ["changes"]);
  assert.deepEqual(ids(sinceStatus(work([]), branch(), null)), []);
});

test("merge conflicts, when there are some, come first", () => {
  const w = work([
    { id: "conflicts", title: "merge conflicts", cached: false, files: [f("x.rs", { kind: "conflicted", letter: "!" })] },
    { id: "changes", title: "changes", cached: false, files: [f("c.rs")] },
  ]);
  assert.deepEqual(ids(sinceStatus(w, branch(), [{ path: "k.rs", kind: "added", letter: "A", add: 1, del: 0 }])), ["conflicts", "committed", "changes"]);
});

test("a file can be in more than one section, and each row opens the comparison of its own section", () => {
  const w = work([
    { id: "staged", title: "staged changes", cached: true, files: [f("a.rs")] },
    { id: "changes", title: "changes", cached: false, files: [f("a.rs"), f("u.txt", { kind: "untracked", letter: "U" })] },
  ]);
  const st = sinceStatus(w, branch([f("a.rs")]), [{ path: "a.rs", kind: "modified", letter: "M", add: 1, del: 0 }]);
  const fl = new FileList(st, { root: "/r", on: null, base: st.base });
  fl.rebuild(false);
  const view = (id) => fl.viewFor(fl.find(`in:${id}:${id === "untracked" ? "u.txt" : "a.rs"}`));
  const args = (v) => diffArgs(v, { dark: true, unfold: false }).join(" ");
  // Committed: the merge-base → HEAD, pinned to the HEAD the list was built from.
  const committed = view("committed");
  assert.match(args(committed), new RegExp(`--merge-base ${MB} --base main --to head --head ${HEAD}`));
  assert.equal(committed.scope, "committed vs main");
  // Staged: HEAD → the index.
  assert.match(args(view("staged")), /--cached/);
  assert.equal(view("staged").scope, "staged");
  // Changes: the index → the working tree: no base, no cached.
  assert.doesNotMatch(args(view("changes")), /--cached|--merge-base|--to/);
  assert.equal(view("changes").scope, "uncommitted");
  // Untracked: a new file against nothing.
  assert.match(args(view("untracked")), /--kind untracked/);
  assert.equal(view("untracked").scope, "untracked");
  assert.doesNotMatch(args(view("untracked")), /--cached|--merge-base/);
});

test("stage, unstage and discard act where they did in the Uncommitted view; Committed is read only", () => {
  assert.deepEqual(opsFor("committed"), []);
  assert.deepEqual(opsFor("staged"), ["unstage"]);
  assert.deepEqual(opsFor("changes"), ["stage", "discard"]);
  assert.deepEqual(opsFor("untracked"), ["stage", "discard"]);
  assert.equal(allowed("unstage", "untracked"), false);
  assert.equal(allowed("stage", "committed"), false);
  assert.equal(allowed("discard", "committed"), false);
  // The engine has no Untracked section: those files are its `changes`.
  assert.equal(engineSection("untracked"), "changes");
  for (const s of ["changes", "staged", "conflicts", "committed"]) assert.equal(engineSection(s), s);
});

test("the header counts the merge-base → working tree: the files once each, the lines of that diff", () => {
  const w = work([
    { id: "staged", title: "staged changes", cached: true, files: [f("a.rs", { add: 1, del: 0 })] },
    { id: "changes", title: "changes", cached: false, files: [f("a.rs", { add: 1, del: 0 })] },
  ]);
  const st = sinceStatus(w, branch([f("a.rs", { add: 9, del: 4 }), f("k.rs", { add: 3, del: 3 })]), [{ path: "k.rs", kind: "modified", letter: "M", add: 3, del: 3 }]);
  const fl = new FileList(st, { root: "/r", on: null, base: st.base });
  fl.rebuild(false);
  assert.equal(fl.files(), 2); // a.rs is in two sections and counts once
  assert.deepEqual(fl.totals(), { add: 12, del: 7 });
  // The filter narrows the header the same way.
  fl.lens = { query: "k.rs", hide: false, marks: new Map() };
  fl.relens();
  assert.equal(fl.files(), 1);
  assert.deepEqual(fl.totals(), { add: 3, del: 3 });
});

test("a committed row's viewed stamp is the branch status's rev of the file, else HEAD's sha", () => {
  const st = sinceStatus(work([]), branch([f("k.rs", { rev: "content-k" })]), [
    { path: "k.rs", kind: "modified", letter: "M", add: 1, del: 0 },
    { path: "gone.rs", kind: "deleted", letter: "D", add: 0, del: 1 },
  ]);
  const [k, gone] = st.sections[0].files;
  assert.deepEqual([k.rev, k.stamp], [HEAD, "content-k"]); // `rev` stays HEAD's sha: the diff pins to it
  assert.deepEqual([gone.rev, gone.stamp], [HEAD, HEAD]);
});

test("a base other than the branch itself makes Since the default; HEAD or the trunk's own name doesn't", () => {
  assert.equal(hasBase(branch()), true);
  assert.equal(hasBase({ ...branch(), base: { label: "origin/main", merge_base: MB }, branch: "main" }), true);
  assert.equal(hasBase({ ...branch(), base: { label: "HEAD", merge_base: HEAD } }), false);
  assert.equal(hasBase({ ...branch(), base: { label: "main", merge_base: HEAD }, branch: "main" }), false);
  // master with origin/master at the same commit: nothing is committed on top of the base.
  assert.equal(hasBase({ ...branch(), base: { label: "origin/master", merge_base: HEAD }, branch: "master" }), false);
  assert.equal(hasBase({ ...branch(), base: null }), false);
  assert.equal(hasBase(null), false);
});

// ---- the real engine -------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const BIN = ["../../target/release/herdr-gitview", "../../target/debug/herdr-gitview"].map((p) => join(here, p)).find(existsSync);

test("the four sections from the real engine, on a repo with a commit, a staged file, a change and a new file", { skip: !BIN && "no built herdr-gitview" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "gv-since-"));
  const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" }).trim();
  const w = (name, text) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); };
  git("init", "-q", "-b", "main");
  w("base.txt", "one\ntwo\n");
  w("both.txt", "1\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("switch", "-q", "-c", "feature");
  w("committed.txt", "c\n");
  w("both.txt", "1\n2\n");
  git("add", ".");
  git("commit", "-q", "-m", "work");
  w("staged.txt", "s\n");
  git("add", "staged.txt");
  w("base.txt", "one\nTWO\n"); // a change
  w("new.txt", "n\n"); // untracked
  w("both.txt", "1\n2\n3\n"); // a change to a file the commit changed too
  const run = (args) => JSON.parse(execFileSync(BIN, ["json", ...args], { encoding: "utf8", env: { ...process.env, GITVIEW_CONFIG_DIR: join(dir, ".git/none") } }));
  const b = run(["status", "--repo", dir, "--scope", "branch"]);
  assert.equal(hasBase(b), true);
  const files = run(filesArgs(b, rangeOf(b), null)).files;
  const st = sinceStatus(run(["status", "--repo", b.root, "--root", "--scope", "worktree"]), b, files);
  assert.deepEqual(st.sections.map((s) => [s.id, s.files.map((x) => x.path).sort()]), [
    ["committed", ["both.txt", "committed.txt"]],
    ["staged", ["staged.txt"]],
    ["changes", ["base.txt", "both.txt"]],
    ["untracked", ["new.txt"]],
  ]);
  // The header's totals: merge-base → working tree, the files once each.
  const numstat = git("diff", "--numstat", b.base.merge_base).split("\n").filter(Boolean).map((l) => l.split("\t"));
  const fl = new FileList(st, { root: st.root, on: null, base: st.base });
  fl.rebuild(false);
  assert.equal(fl.files(), numstat.length + 1); // + the untracked file, which `git diff <mb>` leaves out
  // Each committed file's stamp is its branch-status rev (the worktree content moves it, a commit that leaves the file alone doesn't).
  const stamp = (id, p) => st.sections.find((s) => s.id === id).files.find((x) => x.path === p).stamp;
  assert.equal(stamp("committed", "both.txt"), b.sections[0].files.find((x) => x.path === "both.txt").rev);
  // Every row's own comparison from the real engine: the committed one has the commit's line only, the change the working tree's.
  const rows = (id, p) => {
    const row = fl.find(`in:${id}:${p}`);
    const v = fl.viewFor(row);
    return run(diffArgs(v, { dark: true, unfold: false })).rows.filter((r) => r.k !== "ctx" && r.k !== "fold").map((r) => r.m);
  };
  assert.deepEqual(rows("committed", "both.txt"), ["+2"]);
  assert.deepEqual(rows("changes", "both.txt"), ["+3"]);
  assert.deepEqual(rows("staged", "staged.txt"), ["+s"]);
  assert.deepEqual(rows("untracked", "new.txt"), ["+n"]);
});

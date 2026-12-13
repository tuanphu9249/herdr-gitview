// The trace (telemetry.js): what it writes, how often, and what it leaves out.
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, rm } from "node:fs/promises";
const { Tracer, shortArgs, tracedCommand, traceDir } = await import("../mods/gitview/telemetry.js");
const { ask } = await import("../mods/gitview/shared.js");
const { confirmAsk, confirmDiscard } = await import("../mods/gitview/actions.js");

const lines = async () => {
  const out = [];
  for (const f of await readdir(traceDir()).catch(() => [])) out.push(...(await readFile(`${traceDir()}/${f}`, "utf8")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  return out;
};
const fresh = async () => {
  reset({ panes: [{ pane: "p1", tab: "t1", mod: "gitview-diff" }, { pane: "p2", tab: "t2", mod: null, terminal: "t9" }] });
  await rm(traceDir(), { recursive: true, force: true });
};

test("lines wait for the flush, and a flush writes them once, in order", async () => {
  await fresh();
  const tr = new Tracer("list", () => ({ tab: "t1", space: "s1" }));
  tr.line("input", { key: "j" });
  tr.line("exec", { op: "status", ms: 12 });
  assert.deepEqual(await lines(), []);
  await tr.flush();
  await tr.flush(); // nothing new: nothing written
  const got = await lines();
  assert.deepEqual(got.map((l) => [l.kind, l.mod, l.tab, l.space, l.copy]), [["input", "list", "t1", "s1", tr.copy], ["exec", "list", "t1", "s1", tr.copy]]);
});

test("off (shared gitview.trace false): nothing", async () => {
  await fresh();
  world.shared["gitview.trace"] = false;
  const tr = new Tracer("list", () => ({}));
  tr.line("input", { key: "j" });
  tr.warn("a warning");
  await tr.flush();
  assert.deepEqual(await lines(), []);
});

test("a warn flushes at once with a snapshot, at most one snapshot per 10 s", async () => {
  await fresh();
  const tr = new Tracer("pane", () => ({ tab: "t1" }), () => ({ mode: "diff" }));
  tr.warn("first");
  tr.warn("second");
  await tr.flush();
  const got = await lines();
  assert.deepEqual(got.map((l) => l.kind), ["warn", "snapshot", "warn"]);
  const snap = got[1];
  assert.deepEqual(snap.panes.map((p) => p.pane), ["p1"]); // the tab's panes only
  assert.deepEqual(snap.state, { mode: "diff" });
});

// Round 12: no file contents, commit messages or note bodies.
test("snapshots carry sizes and counts, never note text; commit messages are cut from args", async () => {
  await fresh();
  world.shared["gitview.notes"] = { ":/repo": [{ id: 1, text: "SECRET NOTE BODY", path: "a.rs" }] };
  world.shared["gitview.views"] = { t1: { path: "a.rs", section: "changes" } };
  const tr = new Tracer("list", () => ({ tab: "t1" }));
  await tr.mark(42);
  const [mark] = await lines();
  assert.equal(mark.kind, "mark");
  assert.equal(mark.id, 42);
  assert.deepEqual(mark.shared.mine.notes, { ":/repo": 1 });
  assert.deepEqual(mark.shared.mine.views, { path: "a.rs", section: "changes" });
  assert.ok(!JSON.stringify(mark).includes("SECRET"));
  assert.equal(shortArgs(["commit", "--repo", "/r", "--", "my secret message"]), "commit --repo /r -- …");
  assert.equal(shortArgs(["stage", "--section", "changes", "--", "a.rs"]), "stage --section changes -- a.rs");
});

// Round 23: the programmatic commit/note commands carry text (a message, a
// note body). Only commands with plain arguments keep them in the trace.
test("tracedCommand: text and unknown commands keep only their name; paths, keys and targets stay", () => {
  assert.equal(tracedCommand("commit:fix: a secret\n\nbody"), "commit:…");
  assert.equal(tracedCommand("note:correct horse battery staple"), "note:…");
  assert.equal(tracedCommand("rename:a new command's text"), "rename:…"); // unknown: dropped by default
  assert.equal(tracedCommand("commit"), "commit"); // no argument
  assert.equal(tracedCommand("file:src/a.rs"), "file:src/a.rs");
  assert.equal(tracedCommand("button:stage:section:1"), "button:stage:section:1");
});

test("renders: one summary per 10 s with count and max, a line for a render over 16 ms", async () => {
  await fresh();
  const tr = new Tracer("list", () => ({}));
  for (let i = 0; i < 5; i++) tr.render(() => 1);
  tr.render(() => { const end = Date.now() + 20; while (Date.now() < end); });
  tr.summary(); // under 10 s: not yet
  tr.summary(true);
  await tr.flush();
  const got = await lines();
  assert.equal(got.filter((l) => l.slow).length, 1);
  const sum = got.find((l) => l.n);
  assert.equal(sum.n, 6);
  assert.ok(sum.max >= 16);
});

// G-1 and G-2 of the audit: a review title and a commit subject were traced. Run both cases, then read every byte
// that would be written.
test("no review title and no commit subject reaches the trace: ids, paths and keys only (G-1, G-2)", async () => {
  await fresh();
  const tr = new Tracer("list", () => ({ tab: "t1" }));
  // G-1: the dismiss ask of a review (its detail holds the title).
  confirmAsk("gitview", { title: "Dismiss this review?", detail: "SECRET-TITLE migration plan: it closes and nothing goes to the agent.", verb: "dismiss", traced: "r_0123456789ab" }, { tab: "t1", id: "r_0123456789ab" });
  // The discard ask still names its paths.
  confirmDiscard("gitview", "src/a.rs", { paths: ["src/a.rs"] });
  // G-2: Blame's enter asks the list for a commit (the ask holds its subject); a warn then takes a snapshot.
  ask("t1", "commit", { path: "a.rs" }, { commit: { sha: "abc", short: "abc", subject: "SECRET-SUBJECT payroll fix" } });
  world.shared["gitview.answer"] = { t1: { seq: 1, msg: "SECRET-MSG" } };
  tr.warn("gitview: something slow");
  await tr.flush();
  const text = JSON.stringify(await lines());
  assert.ok(!/SECRET/.test(text), text);
  assert.match(text, /r_0123456789ab/); // the id is traced
  assert.match(text, /src\/a\.rs/); // the discard's path is traced
  const snap = (await lines()).find((l) => l.kind === "snapshot");
  assert.deepEqual(snap.shared.mine.ask, { seq: 1, op: "commit", at: snap.shared.mine.ask.at, path: "a.rs" });
  assert.deepEqual(snap.shared.mine.answer, { seq: 1, msgLength: 10 });
});

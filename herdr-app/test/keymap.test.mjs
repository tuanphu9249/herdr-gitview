// The keys the footer and the card offer (keymap.js), from the list's
// tables (modes.js).
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { chipsOf, cardOf } = await import("../mods/gitview/keymap.js");
const { MODES } = await import("../mods/gitview/modes.js");

const caps = (entries) => entries.flatMap((e) => e.caps);
const { viewById } = await import("../mods/gitview/views.js");
// The list's `v`: the view it shows is an entry of views.js.
const view = (id, lens = { query: "" }) => ({ viewDef: () => viewById(id), handedOff: () => false, list: () => null, lens });

// Round 10 (U5): in "vs base" the row refuses s/u/x and there's no commit
// box, yet the footer and the card offered them.
test("vs base, the footer and the card don't offer s, u, x or c", () => {
  const v = view("branch");
  for (const k of ["s", "u", "x", "c"]) {
    assert.equal(caps(chipsOf([MODES.files.keys], v)).includes(k), false, k);
    assert.equal(caps(cardOf([{ title: "", table: MODES.files.keys }], v)[0].keys).includes(k), false, k);
  }
});

test("the Committed view is read only too: no s, u, x or c", () => {
  const v = view("committed");
  for (const k of ["s", "u", "x", "c"]) assert.equal(caps(chipsOf([MODES.files.keys], v)).includes(k), false, k);
});

test("in the working tree they're there, most useful first", () => {
  const chips = caps(chipsOf([MODES.files.keys], view("uncommitted")));
  assert.deepEqual(chips.slice(0, 2), ["s", "u"]);
  assert.ok(["x", "c"].every((k) => chips.includes(k)));
});

test("the base key (b) is offered in the views against a base only; w names the four views", () => {
  assert.equal(caps(cardOf([{ title: "", table: MODES.files.keys }], view("branch"))[0].keys).includes("b"), true);
  assert.equal(caps(cardOf([{ title: "", table: MODES.files.keys }], view("committed"))[0].keys).includes("b"), true);
  assert.equal(caps(cardOf([{ title: "", table: MODES.files.keys }], view("uncommitted"))[0].keys).includes("b"), false);
  const w = cardOf([{ title: "", table: MODES.files.keys }], view("branch"))[0].keys.find((k) => k.caps.includes("w"));
  assert.equal(w.label, "since / uncommitted / branch / committed");
});

// ---- the reading keys --------------------------------------------------------------

const { PASS, actionFor } = await import("../mods/gitview/keymap.js");
const { handleKey } = await import("../mods/gitview/keys.js");
const capsOf = (v) => caps(cardOf([{ title: "", table: MODES.files.keys }], v)[0].keys);

test("Since is a work view: the card has s, u, x and c; the base key is there too", () => {
  const v = view("since");
  for (const k of ["s", "u", "x", "c", "b"]) assert.equal(capsOf(v).includes(k), true, k);
});

test("the card and the footer name the new keys: e viewed, / filter, E hide viewed", () => {
  const v = view("branch");
  for (const k of ["e", "/", "E"]) assert.equal(capsOf(v).includes(k), true, k);
  const chips = caps(chipsOf([MODES.files.keys], v));
  assert.equal(chips.includes("e"), true);
  assert.equal(chips.includes("/"), true);
  assert.equal(chips.includes("E"), true);
  // The filter's esc is on the card only while there is a filter.
  assert.equal(capsOf(v).includes("escape"), false);
  assert.equal(capsOf(view("branch", { query: "src" })).includes("escape"), true);
});

test("e marks a file viewed (it is not Enter's second name any more); enter still opens the editor", () => {
  const calls = [];
  const v = { toggleViewed: () => calls.push("viewed"), enter: () => calls.push("enter") };
  actionFor([MODES.files.keys], "e")(v, null);
  actionFor([MODES.files.keys], "enter")(v, null);
  assert.deepEqual(calls, ["viewed", "enter"]);
});

test("esc clears a filter; with none it is left to the app", () => {
  const calls = [];
  const esc = actionFor([MODES.files.keys], "escape");
  const clear = () => { calls.push("clear"); };
  assert.notEqual(esc({ lens: { query: "a" }, filterOpen: false, clearFilter: clear }, null), PASS);
  assert.notEqual(esc({ lens: { query: "" }, filterOpen: true, clearFilter: clear }, null), PASS);
  assert.equal(esc({ lens: { query: "" }, filterOpen: false, clearFilter: clear }, null), PASS);
  assert.deepEqual(calls, ["clear", "clear"]);
  // handleKey: a PASS is "not mine" (the app gets the key), a run is.
  const v = { mode: "files", lens: { query: "" }, filterOpen: false };
  assert.equal(handleKey(v, { key: "escape", modifiers: {} }, null), false);
  assert.equal(handleKey({ ...v, lens: { query: "x" }, clearFilter() {} }, { key: "escape", modifiers: {} }, null), true);
});

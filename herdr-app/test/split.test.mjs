// The side-by-side border (split.js): the share, its limits, the step keys and the drag.
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { HALF, MAX_SHARE, MIN_SHARE, STEP, clampShare, columnWidths, dragShare, splitKey, stepShare } = await import("../mods/gitview-diff/split.js");

test("a share is kept between a quarter and three quarters; anything else is half", () => {
  assert.equal(clampShare(0.4), 0.4);
  assert.equal(clampShare(0.1), MIN_SHARE);
  assert.equal(clampShare(0.99), MAX_SHARE);
  assert.equal(clampShare(0), MIN_SHARE);
  for (const bad of [null, undefined, "0.4", Number.NaN, Infinity, {}]) assert.equal(clampShare(bad), HALF, String(bad));
  assert.equal(MIN_SHARE, 0.25);
  assert.equal(MAX_SHARE, 0.75);
});

test("< and > move the border one step, on whole steps, and stop at the limits", () => {
  assert.equal(stepShare(0.5, 1), 0.55);
  assert.equal(stepShare(0.5, -1), 0.45);
  assert.equal(stepShare(0.55, -1), 0.5);
  // A share from a drag lands on the grid.
  assert.equal(stepShare(0.512, 1), 0.55);
  assert.equal(stepShare(0.74, 1), MAX_SHARE);
  assert.equal(stepShare(MAX_SHARE, 1), MAX_SHARE);
  assert.equal(stepShare(MIN_SHARE, -1), MIN_SHARE);
  let share = 0.5;
  for (let i = 0; i < 20; i++) share = stepShare(share, 1);
  assert.equal(share, MAX_SHARE);
  assert.equal(STEP, 0.05);
});

test("a drag moves the border by the pointer's distance over the pane's width", () => {
  assert.equal(dragShare(0.5, 100, 1000), 0.6);
  assert.equal(dragShare(0.5, -100, 1000), 0.4);
  assert.equal(dragShare(0.5, 0, 1000), 0.5);
  // Past a limit it stops there.
  assert.equal(dragShare(0.5, -900, 1000), MIN_SHARE);
  assert.equal(dragShare(0.5, 900, 1000), MAX_SHARE);
  // No width, or a pointer that is not a number: it stays.
  assert.equal(dragShare(0.4, 50, 0), 0.4);
  assert.equal(dragShare(0.4, Number.NaN, 1000), 0.4);
});

test("the columns' widths add up to the pane's, whatever the share", () => {
  assert.deepEqual(columnWidths(1000, 0.5), [500, 500]);
  assert.deepEqual(columnWidths(1000, 0.3), [300, 700]);
  assert.deepEqual(columnWidths(901, 0.5), [451, 450]);
  assert.deepEqual(columnWidths(1000, 0.01), [250, 750]); // neither column under a quarter
  assert.deepEqual(columnWidths(1000, 0.99), [750, 250]);
  assert.deepEqual(columnWidths(1000, undefined), [500, 500]);
  assert.deepEqual(columnWidths(0, 0.5), [0, 0]);
  for (const w of [900, 913, 1337]) for (const s of [0.25, 0.333, 0.5, 0.75]) assert.equal(columnWidths(w, s).reduce((a, b) => a + b), w);
});

test("< and > arrive as shift with , and . : the pane names them", () => {
  assert.equal(splitKey({ key: ",", modifiers: { shift: true } }), "<");
  assert.equal(splitKey({ key: ".", modifiers: { shift: true } }), ">");
  assert.equal(splitKey({ key: ",", modifiers: {} }), null);
  assert.equal(splitKey({ key: "<", modifiers: {} }), null);
  assert.equal(splitKey({ key: ",", modifiers: { shift: true, platform: true } }), null);
  assert.equal(splitKey({ key: ",", modifiers: { shift: true, control: true } }), null);
  assert.equal(splitKey({ key: "a", modifiers: { shift: true } }), null);
  assert.equal(splitKey({ key: "." }), null);
});

// Notes on text that is not a diff row (this fork): the lines of Blame, and
// the words selected in a Markdown file's Preview. Pure functions, no herdr
// module (the pane draws and saves; main.js).
//
// Such a note is an ordinary note: file, side `new`, the file's line numbers
// and `code` (the lines it touches, each with a leading space as its sign:
// they are not diff rows). So Diff shows it when its lines are in the diff,
// and a note written in Diff shows in Blame and Preview at its lines.
// Written in plain gitview it is a note of "gitview.notes" (`cached` false:
// the working tree's text, `snippet` for `code`, `quote` for the words);
// written in a review it is a comment (`code`; local-review keeps no
// `quote`, so the words go at the head of the body: reviewmode.js withQuote).

import { MAX_CODE_LINES, anchorOf, cleanText, placeNotes } from "./reviewmode.js";

// Where a review's note on a file's text was written: not a diff, so no diff
// judges it (reviewmode.js evaluate looks at the notes of the scope it loads
// only): a diff that shows the lines in a different order must not turn the
// note outdated.
export const NOTE_SCOPE = "file";
export const MAX_QUOTE = 500;

const textOf = (row) => row.s.map(([text]) => text).join("");

// ---- the anchor of lines ---------------------------------------------------------------

// The anchor of consecutive lines `lines` ([{n, text}], the first 20 count for
// `code`) that end at line `last`: the review's anchor shape, as anchorOf
// makes it for diff rows (same limits). Null for no lines.
export function linesAnchor(file, lines, last) {
  const rows = lines.slice(0, MAX_CODE_LINES).map(({ n, text }) => ({ k: "ctx", n, m: ` ${text}` }));
  const anchor = anchorOf(file, rows);
  if (!anchor) return null;
  return last > anchor.line ? { ...anchor, endLine: last } : anchor;
}

// What a note written on `anchor` holds in both kinds: {anchor, start, end, snippet}.
const noteOf = (anchor, extra = {}) =>
  anchor && { anchor, start: anchor.line, end: anchor.endLine ?? anchor.line, snippet: `${anchor.code}\n`, ...extra };

// ---- Blame ---------------------------------------------------------------------------------

// The note for blame rows a..b (indexes, a <= b; blame.js blameRows), or null.
export function blameNote(file, rows, a, b) {
  const picked = rows.slice(a, b + 1);
  if (!picked.length) return null;
  return noteOf(linesAnchor(file, picked.map((r) => ({ n: r.n, text: textOf(r) })), picked.at(-1).n));
}

// Why Blame takes no note now (one line), or null. `rev`: the blamed
// version's commit (null: the working tree's file); `before`: "blame before
// this change" was asked. A review takes a note on any version; in plain
// gitview Blame takes notes on the working tree's text only (a note on a
// committed change is written in the diff of that commit).
export function blameWhy({ review, ready = true, rev = null, before = false }) {
  if (review) return ready ? null : "the review is still loading: write the note in a moment";
  if (before) return "no notes here: this blame is of an earlier version; Blame takes notes on the working tree's text only";
  if (rev) return "no notes here: this blame is of a committed version; Blame takes notes on the working tree's text only (m switches to the diff, which takes notes on a commit)";
  return null;
}

// The blame's rows as diff rows (unchanged lines, new side): what the
// review's finding of a note's lines works on. Made once per blame.
const asRows = new WeakMap();
export function blameAsRows(rows) {
  let out = asRows.get(rows);
  if (!out) asRows.set(rows, (out = rows.map((r) => ({ k: "ctx", n: r.n, m: ` ${textOf(r)}` }))));
  return out;
}

// A review comment as the new side's text has it: only comments on the new
// side, and without the removed lines of a mixed selection (the text has no
// such lines).
function newSideOf(comments) {
  const out = [];
  for (const c of comments ?? []) {
    if (c.type !== "comment" || c.anchor.side !== "new") continue;
    if (typeof c.anchor.code !== "string") { out.push(c); continue; }
    const code = c.anchor.code.split("\n").filter((l) => !l.startsWith("-")).join("\n");
    if (code) out.push({ ...c, anchor: { ...c.anchor, code } });
  }
  return out;
}

// The notes of `file` Blame shows, each as the pane's note {id, text, start,
// end, side, outdated, at: the row it follows (-1: the whole file, first),
// review}. `comments`: the review's (found again by their code, any version);
// else `plain` (the notes of the repo, those on the working tree's text, only
// when `worktree`: the blame is of it).
export function blameNotes({ file, rows, plain = [], comments = null, worktree = false }) {
  if (comments) return placeNotes(newSideOf(comments), file, blameAsRows(rows));
  if (!worktree) return [];
  const out = [];
  for (const n of plain) {
    if (n.file !== file || n.cached || n.commit || n.range) continue;
    if (n.end > rows.length) continue; // its lines are gone (the file got shorter)
    out.push({ id: n.id, text: n.text, start: n.start, end: n.end, side: "new", outdated: false, at: n.end === 0 ? -1 : n.end - 1, review: false, quote: n.quote ?? "" });
  }
  return out;
}

// The rows of Blame with the notes' cards under their lines and the composer
// under row `composerAfter`: {row, index} | {note} | {composer: true}.
export function blameDisplay(rows, notes, composerAfter = -1) {
  const by = new Map();
  for (const note of notes) {
    if (note.at < 0) continue;
    by.set(note.at, [...(by.get(note.at) ?? []), note]);
  }
  const out = notes.filter((n) => n.at < 0).map((note) => ({ note }));
  rows.forEach((row, index) => {
    out.push({ row, index });
    for (const note of by.get(index) ?? []) out.push({ note });
    if (index === composerAfter) out.push({ composer: true });
  });
  return out;
}

// ---- Markdown Preview ---------------------------------------------------------------------------

// The offset where each line of `text` starts.
export function lineStarts(text) {
  const out = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) out.push(i + 1);
  return out;
}

// The 0-based line that holds `offset`.
function lineIndex(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// The lines of `text`: a final line break does not start another one.
function lineCount(text, starts) {
  return Math.max(1, text.endsWith("\n") ? starts.length - 1 : starts.length);
}

// Line k (0-based) without its line break.
function lineText(text, starts, k) {
  const end = k + 1 < starts.length ? starts[k + 1] - 1 : text.length;
  return text.slice(starts[k], end > starts[k] && text[end - 1] === "\r" ? end - 1 : end);
}

// The source range [from, to) from the start of line `start` to the end of
// line `end` (1-based, both in the text), where a note on lines is marked.
export function lineSpan(text, starts, start, end) {
  const a = Math.min(Math.max(start, 1), starts.length) - 1;
  const b = Math.min(Math.max(end, start), starts.length) - 1;
  return [starts[a], starts[b] + lineText(text, starts, b).length];
}

// The note for a selection of the Preview: `range` is the selection's offsets
// into `text`, the Markdown source (the app's on_selection_change). The
// white space around the words is not counted. `line` and `endLine` are
// worked out from the offsets, `code` is the source lines they touch, `quote`
// the words as the source has them. Null for no words or a bad range.
export function selectionNote(file, text, range) {
  if (typeof text !== "string" || !Number.isInteger(range?.start) || !Number.isInteger(range?.end)) return null;
  let from = Math.max(0, Math.min(range.start, range.end));
  let to = Math.min(text.length, Math.max(range.start, range.end));
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  if (to <= from) return null;
  const starts = lineStarts(text);
  const first = lineIndex(starts, from);
  const last = lineIndex(starts, to - 1);
  const lines = [];
  for (let k = first; k <= last && lines.length < MAX_CODE_LINES; k++) lines.push({ n: k + 1, text: lineText(text, starts, k) });
  return noteOf(linesAnchor(file, lines, last + 1), { quote: cleanText(text.slice(from, to), MAX_QUOTE, { multiline: true }), from, to });
}

// The note on a whole file, for a Preview with no selection. Plain gitview
// has the whole-file note ({start: 0, end: 0}); a review's comment needs
// real lines: the whole file, line 1 to its last, with the first lines as code.
export function fileNote(file, text, { review }) {
  if (!review) return { anchor: null, start: 0, end: 0, snippet: "", quote: "", whole: true };
  const starts = lineStarts(text);
  const lines = [];
  for (let k = 0; k < lineCount(text, starts) && k < MAX_CODE_LINES; k++) lines.push({ n: k + 1, text: lineText(text, starts, k) });
  return noteOf(linesAnchor(file, lines, lineCount(text, starts)), { quote: "", whole: true });
}

// Why the Preview takes no note, or null. `p`: {kind, deleted, side}.
export function previewWhy({ review, ready = true, kind, deleted = false, side = "worktree" }) {
  if (kind !== "markdown") return "notes on a preview work for Markdown only (m switches to the diff)";
  if (deleted) return "this file is deleted: its preview takes no notes";
  if (review) return ready ? null : "the review is still loading: write the note in a moment";
  if (side !== "worktree") return "no notes here: this preview is of a staged or committed version; Preview takes notes on the working tree's text only (m switches to the diff)";
  return null;
}

// The Markdown rows of `text` as diff rows (what a review's finding of lines works on). The last text is kept.
let lastRows = null;
function textRows(text) {
  if (lastRows?.text !== text) {
    const starts = lineStarts(text);
    lastRows = { text, rows: starts.map((_s, k) => ({ k: "ctx", n: k + 1, m: ` ${lineText(text, starts, k)}` })) };
  }
  return lastRows.rows;
}

// The notes of `file` the Preview of `text` lists, each {id, text, start, end,
// from, to (the source range to mark, null for a whole-file note), quote,
// review}, in the order of the text. Plain notes only on the working tree's
// text (`worktree`); a review's comments are found again by their code.
export function previewNotes({ file, text, plain = [], comments = null, worktree = false }) {
  const starts = lineStarts(text);
  const count = lineCount(text, starts);
  const out = [];
  const span = (n) => {
    if (n.start <= 1 && n.end >= count) return [null, null]; // the whole file
    const [from, to] = lineSpan(text, starts, n.start, n.end);
    const at = n.quote ? text.indexOf(n.quote, from) : -1;
    return at >= 0 && at + n.quote.length <= to ? [at, at + n.quote.length] : [from, to];
  };
  if (comments) {
    for (const n of placeNotes(newSideOf(comments), file, textRows(text))) {
      const [from, to] = span({ start: n.start, end: n.end });
      out.push({ id: n.id, text: n.text, start: n.start, end: n.end, from, to, quote: "", review: true });
    }
  } else if (worktree) {
    for (const n of plain) {
      if (n.file !== file || n.cached || n.commit || n.range || n.end > count) continue;
      const [from, to] = n.end === 0 ? [null, null] : span(n);
      out.push({ id: n.id, text: n.text, start: n.start, end: n.end, from, to, quote: n.quote ?? "", review: false });
    }
  }
  return out.sort((a, b) => (a.from ?? -1) - (b.from ?? -1));
}

// ---- colours -----------------------------------------------------------------------------------------

const HEX = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;
const byte = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

// The mark of a note in the Preview: the theme's yellow behind the words, more
// when the note is the one picked in the strip.
export function markColour(t, dark, selected = false) {
  const base = [t.ansi3, t.ansi11, t.accent].find((c) => HEX.test(c ?? ""));
  if (!base) return `${String(t.foreground).slice(0, 7)}33`;
  const alpha = dark ? (selected ? 0.55 : 0.32) : selected ? 0.7 : 0.45;
  return `#${HEX.exec(base)[1]}${byte(alpha * 255)}`;
}

// Search in the shown diff, as data: which rows hold the typed text, and where.
// No elements and no app modules (the tests run it on plain rows). The pane
// searches when the query or the diff changes, never on a draw, and draws the
// marks from `byRow`.
//
// The query is plain text, not a pattern. Smart case: all lower case matches
// any case; one upper-case letter makes it exact. The text searched is the
// row's content (its spans after the gutter), not the line number or the sign.
// A fold is not searched: its lines are not in the rows.

import { shapeOf } from "./wrap.js";

// The most matches kept. A query of one letter in a big diff has more than a
// person can step through; the count says "N+" then.
export const MAX_MATCHES = 5000;

// The row's content (the spans after the gutter) as one string.
export function contentText(spans) {
  const { head } = shapeOf(spans);
  let text = "";
  for (let i = head; i < spans.length; i++) text += spans[i][0];
  return text;
}

// Lower case that keeps every character's length (a few letters grow when
// lower-cased, and the offsets of a match must stay the text's).
function lower(text) {
  if (!/[^\x00-\x7f]/.test(text)) return text.toLowerCase();
  let out = "";
  for (const ch of text) {
    const l = ch.toLowerCase();
    out += l.length === ch.length ? l : ch;
  }
  return out;
}

// An upper-case letter in the query makes the match exact.
export const exact = (query) => query !== query.toLowerCase();

// -> {query, list: [{row, from, to}], byRow: Map(row → [match]), folds, capped}
// `row` is the engine row's index; `from`, `to` are offsets in contentText.
// `folds`: the diff has folded lines (not searched).
export function findIn(rows, query) {
  const found = { query, list: [], byRow: new Map(), folds: 0, capped: false };
  const sensitive = exact(query);
  const needle = sensitive ? query : lower(query);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.k === "fold") {
      found.folds++;
      continue;
    }
    if (!needle || !row.s) continue;
    const text = contentText(row.s);
    const hay = sensitive ? text : lower(text);
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      if (found.list.length >= MAX_MATCHES) {
        found.capped = true;
        return found;
      }
      const m = { row: i, from: at, to: at + needle.length };
      found.list.push(m);
      const own = found.byRow.get(i);
      if (own) own.push(m);
      else found.byRow.set(i, [m]);
    }
  }
  return found;
}

// The matches in the order a reader meets them: by the display row they are
// on (`place(row)`: the cursor's index for that row in the layout shown), then
// by row, then by position. Inline the engine's order already is that order.
export function inOrder(list, place) {
  const keyed = list.map((m, i) => ({ m, i, p: place(m.row) }));
  keyed.sort((a, b) => a.p - b.p || a.m.row - b.m.row || a.i - b.i);
  return keyed.map((k) => k.m);
}

// The index in `ordered` of the first match on display row `from` or after it
// (`place` as in inOrder); -1 when none is.
export function firstFrom(ordered, place, from) {
  return ordered.findIndex((m) => place(m.row) >= from);
}

// Where `n` (dir 1) or `N` (dir -1) goes from the cursor's display row: the
// index in `ordered`, and whether it went round the end. From the current match
// (when the cursor is still on its row) it is the neighbour; else the first
// match after the cursor row (before it, going back).
export function stepFrom(ordered, place, cursor, current, dir) {
  const n = ordered.length;
  if (!n) return { index: -1, wrapped: false };
  const at = current ? ordered.indexOf(current) : -1;
  let next;
  if (at >= 0 && place(current.row) === cursor) next = at + dir;
  else if (dir > 0) next = ordered.findIndex((m) => place(m.row) > cursor);
  else next = ordered.findLastIndex((m) => place(m.row) < cursor);
  if (next >= 0 && next < n) return { index: next, wrapped: false };
  // (findIndex says -1 for "none after": that is the end too.)
  return { index: dir > 0 ? 0 : n - 1, wrapped: true };
}

// A row's spans with the matches marked: each matched piece gets the
// background "@find" (the current match: "@find_cur"). Spans without a match
// are the same objects. The gutter is left alone.
export function markSpans(spans, matches, current) {
  if (!matches?.length) return spans;
  const { head } = shapeOf(spans);
  const out = spans.slice(0, head);
  let offset = 0;
  for (let i = head; i < spans.length; i++) {
    const [text, fg, bg] = spans[i];
    const end = offset + text.length;
    let at = 0;
    for (const m of matches) {
      if (m.to <= offset || m.from >= end) continue;
      const a = Math.max(m.from, offset) - offset;
      const b = Math.min(m.to, end) - offset;
      if (a > at) out.push([text.slice(at, a), fg, bg]);
      out.push([text.slice(a, b), fg, m === current ? "@find_cur" : "@find"]);
      at = b;
    }
    if (at === 0) out.push(spans[i]);
    else if (at < text.length) out.push([text.slice(at), fg, bg]);
    offset = end;
  }
  return out;
}

// The line under the field: where the current match is, how many there are,
// and (when the diff has folds) that those lines were not searched.
export function countLine({ query, total, at, capped, folds }) {
  if (!query) return "";
  const base = total ? `${at + 1} of ${total}${capped ? "+" : ""}` : "no match";
  return folds ? `${base} · not in folded lines` : base;
}

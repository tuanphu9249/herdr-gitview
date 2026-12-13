// The diff pane's side-by-side layout, as data: the engine's rows (`k`: ctx,
// add, del, fold; `o`, `n`: the old and new line numbers; `s`: the spans) as
// rows with an old column and a new one. No drawing here (diffview.js draws).
//
// A context row is on both sides. A run of changes (the removed rows and the
// added rows between two context rows or folds) goes side by side, row by
// row: the first removed with the first added, the second with the second;
// the longer side's rest has nothing opposite. A fold stays one row across
// both. Each display row has an `index`, the engine row the cursor stands on
// when it is on that row: the earlier of its two (the engine sends a run's
// removed rows before its added ones). Those indexes grow down the list, so a
// selection from one display row to another is a range of them, and the
// cursor steps over them.

// -> [{index, row}]           a fold (the engine's row), across both columns
//    [{index, pair, li, ri}]  pair: {left, right} (an engine row, or null);
//                             li, ri: their engine indexes (or null)
export function pairRows(rows) {
  const out = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    if (row.k === "fold") {
      out.push({ index: i, row });
      i++;
    } else if (row.k === "ctx") {
      out.push({ index: i, pair: { left: row, right: row }, li: i, ri: i });
      i++;
    } else {
      const dels = [];
      const adds = [];
      while (i < rows.length && (rows[i].k === "del" || rows[i].k === "add")) (rows[i].k === "del" ? dels : adds).push(i++);
      for (let j = 0; j < Math.max(dels.length, adds.length); j++) {
        const li = dels[j] ?? null;
        const ri = adds[j] ?? null;
        out.push({ index: Math.min(li ?? Infinity, ri ?? Infinity), pair: { left: li === null ? null : rows[li], right: ri === null ? null : rows[ri] }, li, ri });
      }
    }
  }
  return out;
}

// The engine rows a range of display rows stands for (their `index` from `a`
// to `b`), in the engine's order: what a note on that selection is about.
export function rowsOf(items, a, b) {
  const rows = [];
  for (const it of items) if (it.index >= a && it.index <= b) for (const r of [it.li, it.ri]) if (r !== null && r !== undefined && !rows.includes(r)) rows.push(r);
  return rows.sort((x, y) => x - y);
}

// The display row an engine row is on: its `index`, or null.
export function indexOf(items, engineRow) {
  return items.find((it) => it.index === engineRow || it.li === engineRow || it.ri === engineRow)?.index ?? null;
}

// The new side's row of a display row, when it has one (an engine index).
export const newSide = (items, index) => items.find((it) => it.index === index)?.ri ?? null;

// A context row's spans for the old column: the engine numbers a context row
// by its new line, so the gutter (the span coloured `@gutter`, five digits
// and a space) is written again with the old number. Other rows keep theirs
// (a removed row has its old number, an added row its new one). Made once
// per row: the same array each time, so what is worked out from it (the
// wrapped lines, wrap.js) is kept.
const olds = new WeakMap();
export function oldColumn(row) {
  if (row.k !== "ctx" || row.o === null || row.o === undefined) return row.s;
  let made = olds.get(row);
  if (!made || made.src !== row.s) {
    let done = false;
    const spans = row.s.map((span) => {
      if (done || span[1] !== "@gutter") return span;
      done = true;
      return [`${String(row.o).padStart(span[0].length - 1)} `, span[1], span[2]];
    });
    made = { src: row.s, spans };
    olds.set(row, made);
  }
  return made.spans;
}

// Each engine row's display row (its `index`), for a search that finds engine
// rows: a context row is on one display row, a removed and an added row beside
// each other on the same one.
export function placeMap(items) {
  const at = new Map();
  for (const it of items) for (const r of it.pair ? [it.li, it.ri] : [it.index]) if (r !== null && r !== undefined) at.set(r, it.index);
  return at;
}

// The narrowest pane (px) that has two columns; narrower ones stay inline.
export const MIN_WIDTH = 900;

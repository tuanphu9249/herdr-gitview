// The commit graph, drawn: each row's cell is its lanes' lines and the
// commit's node, next to the commit. The lanes come from graph.js.
//
// A straight line is a thin box. A line that bends (a branch leaving or
// joining, a merge) is a stroked path: the app paints a path in percent of the
// box it is in, so the box's size is what the percent are made of, and a path
// for one shape is made once and reused (they are immutable).

import { div, PathBuilder } from "gpui-kit";
import { clipRow } from "./graph.js";

export const LANE_W = 12; // px per lane
const NODE = 8; // px: the node's diameter
const LINE = 2; // px: a line's width
const MARK_W = 20; // px: room for the "+N" of lanes past the cap

// A lane's colour (a number from graph.js) in the theme's ANSI colours: blue,
// green, magenta, yellow, cyan, red, then their bright ones.
const PALETTE = ["ansi4", "ansi2", "ansi5", "ansi3", "ansi6", "ansi1", "ansi12", "ansi10", "ansi13", "ansi11", "ansi14", "ansi9"];
export const laneColor = (t, id) => t[PALETTE[id % PALETTE.length]] ?? t.accent;

// How many lanes fit: `lanes` the most any row has, `cap` the most the place
// draws (the panel's narrow column, the tab's wider one).
export const drawnLanes = (lanes, cap) => Math.max(1, Math.min(lanes, cap));

// The cell's width: the lanes drawn, and room for "+N" when some are not.
export const cellWidth = (lanes, cap) => drawnLanes(lanes, cap) * LANE_W + (lanes > cap ? MARK_W : 0);

const x = (lane) => LANE_W * lane + LANE_W / 2;
const pct = (n, of) => `${((n / of) * 100).toFixed(3)}%`;

// One bending line: from lane `a` at y0 to lane `b` at y1 (px in a cell W x H),
// as a stroked S-curve, vertical where it starts and ends.
const paths = new Map();
let warned = false;
function curve(a, b, y0, y1, w, h, color) {
  try {
    const key = `${w}|${h}|${a}|${b}|${y0}|${y1}`;
    let path = paths.get(key);
    if (!path) {
      const mid = (y0 + y1) / 2;
      path = PathBuilder.stroke(LINE)
        .move_to(pct(x(a), w), pct(y0, h))
        .cubic_bezier_to(pct(x(b), w), pct(y1, h), pct(x(a), w), pct(mid, h), pct(x(b), w), pct(mid, h))
        .build();
      if (paths.size > 400) paths.clear();
      paths.set(key, path);
    }
    return window.paint_path(path, color).absolute().top(0).left(0).size_full();
  } catch (e) {
    // The lines stay (boxes) and the node; only the bends are lost.
    if (!warned) console.warn(`gitview: can't draw the graph's bends: ${e?.message ?? e}`);
    warned = true;
    return null;
  }
}

// A straight line in lane `lane`, from y0 to y1.
const straight = (lane, y0, y1, color) =>
  div().absolute().left(x(lane) - LINE / 2).top(y0).w(LINE).h(y1 - y0).bg(color);

// A row's cell. `row`: graph.js's row; `h`: the row's height; `cap`/`lanes`: as
// cellWidth; `merge`: the commit has more than one parent (its node is a ring).
export function graphCell(t, row, { h, lanes, cap, merge }) {
  const w = cellWidth(lanes, cap);
  const drawn = drawnLanes(lanes, cap);
  const r = clipRow(row, drawn);
  const mid = h / 2;
  const color = (id) => laneColor(t, id);
  const lines = [];
  for (const l of r.through) lines.push(straight(l.lane, 0, h, color(l.color)));
  for (const s of r.top) lines.push(s.from === s.to ? straight(s.to, 0, mid, color(s.color)) : curve(s.from, s.to, 0, mid, w, h, color(s.color)));
  for (const s of r.bottom) lines.push(s.from === s.to ? straight(s.from, mid, h, color(s.color)) : curve(s.from, s.to, mid, h, w, h, color(s.color)));
  const node = div()
    .absolute()
    .left(x(r.lane) - NODE / 2)
    .top(mid - NODE / 2)
    .size(NODE)
    .rounded_full()
    .when(merge, (e) => e.border_2().border_color(color(r.color)).bg(t.background))
    .when(!merge, (e) => e.bg(color(r.color)));
  return div()
    .relative()
    .flex_none()
    .w(w)
    .h(h)
    .overflow_hidden()
    .children(lines.filter(Boolean))
    .child(node)
    .when(r.hidden > 0, (e) => e.child(div().absolute().right(0).top(mid - 7).h(14).px(2).bg(t.background).text_size(9).text_color(t.dim).child(`+${r.hidden}`)));
}

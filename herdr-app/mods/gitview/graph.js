// The commit graph's lanes, as data: which lane each commit sits in and which
// lines run through its row. No drawing here (graphview.js draws).
//
// The commits come in git's order for a graph (`log --date-order`: no parent
// before its child). A lane waits for one commit, the next one down that its
// line leads to; no two lanes wait for the same one. A row of commit C:
// - the lane waiting for C holds C's node;
// - C's first parent goes on in C's lane, unless a lane already waits for
//   it (a sibling's): then C's line bends into that lane, and C's lane is
//   free again (a branch that was cut from the same commit joins here);
// - each further parent (a merge) gets a lane: the one already waiting for
//   it, else a new one, and C's line bends into it;
// - every other waiting lane runs straight through.
// A commit with no child in the list (a branch tip) takes the first free
// lane; a root commit frees its lane.
//
// A parent that is not in the list (the page ends) leaves its lane open: the
// line runs to the bottom of the last row.

// `commits`: [{sha, parents: [sha]}].
// -> {rows, lanes, open}
//   rows[i]: {lane, color, width, top, bottom, through}
//     top      [{from, to, color}]: from lane `from` at the row's top edge to
//              lane `to` (the node's) at its middle: lines coming in
//     bottom   [{from, to, color}]: from the node's lane at the middle to lane
//              `to` at the bottom edge: lines going on
//     through  [{lane, color}]: a line from the top edge to the bottom edge
//     width    lanes the row uses (the highest lane + 1)
//   lanes: the most lanes any row uses
//   open: [{lane, color}] lines that still lead to a commit outside the list
// A colour is a number: the lane's line keeps it as long as it goes on.
export function layoutGraph(commits) {
  const lanes = []; // {sha, color} | null per lane
  let next = 0; // the next new colour
  const free = () => {
    const at = lanes.indexOf(null);
    return at >= 0 ? at : lanes.length;
  };
  const rows = [];
  for (const c of commits) {
    const hit = lanes.findIndex((l) => l?.sha === c.sha);
    const lane = hit >= 0 ? hit : free();
    const color = hit >= 0 ? lanes[hit].color : next++;
    const top = hit >= 0 ? [{ from: hit, to: hit, color }] : [];
    const through = lanes.flatMap((l, i) => (l && i !== hit ? [{ lane: i, color: l.color }] : []));
    if (hit >= 0) lanes[hit] = null;
    const bottom = [];
    (c.parents ?? []).forEach((p, k) => {
      const waiting = lanes.findIndex((l) => l?.sha === p);
      if (waiting >= 0) {
        // The branch's own line joins its sibling's; a merge takes the colour
        // of the line it joins.
        bottom.push({ from: lane, to: waiting, color: k === 0 ? color : lanes[waiting].color });
      } else if (k === 0) {
        lanes[lane] = { sha: p, color };
        bottom.push({ from: lane, to: lane, color });
      } else {
        const at = free();
        lanes[at] = { sha: p, color: next++ };
        bottom.push({ from: lane, to: at, color: lanes[at].color });
      }
    });
    while (lanes.length && lanes.at(-1) === null) lanes.pop();
    const width = 1 + Math.max(lane, ...top.map((s) => s.from), ...bottom.map((s) => s.to), ...through.map((l) => l.lane));
    rows.push({ lane, color, width, top, bottom, through });
  }
  return {
    rows,
    lanes: rows.reduce((n, r) => Math.max(n, r.width), 0),
    open: lanes.flatMap((l, i) => (l ? [{ lane: i, color: l.color }] : [])),
  };
}

// The row as it draws in `cap` lanes: a lane past the last takes the last
// one's place (so does the node, with its lines), a line that only runs
// through past it goes, and `hidden` counts the lanes the row has past it
// (the "+N" mark).
export function clipRow(row, cap) {
  const at = (i) => Math.min(i, cap - 1);
  const bend = (s) => ({ ...s, from: at(s.from), to: at(s.to) });
  const used = [row.lane, ...row.top.flatMap((s) => [s.from, s.to]), ...row.bottom.flatMap((s) => [s.from, s.to]), ...row.through.map((l) => l.lane)];
  return {
    ...row,
    lane: at(row.lane),
    width: Math.min(row.width, cap),
    top: row.top.map(bend),
    bottom: row.bottom.map(bend),
    through: row.through.filter((l) => l.lane < cap),
    hidden: new Set(used.filter((i) => i >= cap)).size,
  };
}

// The refs of a commit as pills, in the order they draw: the branch HEAD is on
// (or a detached HEAD) first, then the other branches, tags, remote-tracking
// branches. `decor`: the engine's [{kind, name, current?}]. `max` pills at
// most; `more` counts the others.
//   -> {pills: [{text, kind, current}], more}
// `kind` is "head", "branch", "tag" or "remote"; anything else (a stash) is
// left out: it is no name the person works with.
const ORDER = { head: 0, branch: 1, tag: 2, remote: 3 };
export function refPills(decor, max = 3) {
  const pills = (decor ?? [])
    .filter((d) => d.kind in ORDER)
    .map((d) => ({ text: d.name, kind: d.kind, current: Boolean(d.current) }))
    .sort((a, b) => Number(b.current) - Number(a.current) || ORDER[a.kind] - ORDER[b.kind]);
  return { pills: pills.slice(0, max), more: Math.max(0, pills.length - max) };
}

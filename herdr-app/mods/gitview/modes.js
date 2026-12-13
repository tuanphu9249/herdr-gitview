// The list's views, one entry each: its title, which file list it acts
// on, what entering it does, its header, body, the commit row under it and
// its key table (keymap.js: the keys, the footer's keycaps and the keys
// card). The view looks its mode up here instead of asking "which
// mode?" everywhere; only the list's setMode() changes the mode, and it
// runs the entry's `enter(v, cx, how)`.
//   files: the changed files · commit: one commit's files (from history)
//   log: the history (with its graph) · filelog: one file's history
//   notes: the review notes

import { div } from "gpui-kit";
import { commitBox, filesHeader, subHeader } from "./chrome.js";
import { renderRow, rowSize } from "./listview.js";
import { COMMIT_ROW, MORE_ROW, PAGE, commitRow, loadLog, logEnter, logMove, moreRow, openCommit, openLog, toggleLogAll, toggleLogFilter } from "./history.js";
import { FILE_PAGE, fileLogMove, loadFileLog, openFileLog, pickCommit } from "./filelog.js";
import { treeMode } from "./shared.js";
import { PASS } from "./keymap.js";
import { emptyText, toggleLabel } from "./views.js";
import { viewControls } from "./viewbar.js";
import { listBar } from "./listbar.js";
import { editorLabel } from "./nvim.js";

// Enter's label: the editor it starts there (nvim, vim, open, …).
// On the row handed to herdr-nvim it brings the diff back.
const enterLabel = (v) => (v.handedOff(v.list()?.row()) ? "diff" : editorLabel(v.list()?.where.root, v.list()?.where.on));
import { deleteNote, itemSize, jumpToNote, noteMove, noteRow, reviewItem } from "./notesview.js";

const down = (v, cx) => v.move(1, cx);
const up = (v, cx) => v.move(-1, cx);
const back = (to) => (v, cx) => v.setMode(to, cx);
// From a commit's files: to where the commit was picked (the history, a file's
// history, the changed files).
const backFromCommit = (v, cx) => v.setMode(v.commitFrom ?? "log", cx);
// s/u/x and the commit box: the views that act on the working tree
// (views.js `actsOnWork`), not the ones against a base.
const worktree = (v) => v.viewDef().actsOnWork;
// The selected row is a file (`H`: its history).
const onFile = (v) => v.list()?.row()?.kind === "file";
// 6 px above and below the rows, like the stock panel.
const padded = (sizes) => [6, ...sizes, 6];
// Takes the growing space as the rows do, so the commit box and the footer
// stay at the bottom with no files, while loading or on an error.
const empty = (t, text) => div().flex_1().min_h(0).px(16).py(12).text_color(t.dim).child(text);

// What an empty list says: there are no changes, or the filter or the hidden
// viewed files left none.
function emptyWhy(v, list) {
  if (list !== v.work) return "No changes";
  if (list.files() === 0 && v.lens.query) return `No file matches “${v.lens.query}”`;
  if (v.lens.hide && list.progress().total > 0) return "Every file is viewed. E shows them again.";
  return emptyText(v.viewDef(), list.status.base?.label);
}

// A list of file rows (the changed files or a commit's).
function filesBody(v, t, focused, list) {
  const rows = list?.rows ?? [];
  // (No loading text for a load that ends in a moment: the spinner's delay.)
  if (!rows.length) return empty(t, v.error ?? (list ? emptyWhy(v, list) : v.loads.busy() ? (v.loads.shown() ? "Loading changes…" : "") : "No folder"));
  v.scroll.measureFor(rows, () => padded(rows.map(rowSize)));
  const ctx = {
    t, selected: list.row()?.key, hover: v.hover, focused, tree: list.tree, inNvim: (row) => v.handedOff(row),
    // Viewed marks are the changed files' (not a commit's from the history).
    viewed: list === v.work ? (row) => list.isViewed(row.section, row.file) : null,
    onViewed: (row, cx) => { v.focusHere(cx); v.setMarks([list.markFor(row, !list.isViewed(row.section, row.file))], cx); },
    onClick: (row, e, cx) => v.clickRow(row, e, cx),
    onHover: (row, h, cx) => v.hoverRow(row.key, h, cx),
    onAction: (op, row, cx) => { v.focusHere(cx); v.rowAction(op, row, cx); cx.notify(); },
  };
  return v.scroll.view(t, (i) => (i === 0 || i > rows.length ? div().h(6) : renderRow(rows[i - 1], ctx)));
}

export const MODES = {
  files: {
    title: "Changes",
    list: (v) => v.work,
    // s/u/x, the commit row and following the repo act on it.
    actsOnWork: true,
    // `row`: show that one (a note's file, `line`: the note); else the diff
    // pane goes back from a commit's file to the list's.
    enter: (v, cx, { row, line } = {}) => (row ? v.select(row, cx, { line }) : v.reshowWork(cx)),
    header: (v, t, notes) => filesHeader(t, {
      status: v.work?.status,
      files: v.work?.files() ?? 0,
      ...v.work?.totals(),
      // In a review the bar above the files holds the count.
      notes: v.reviewing() ? 0 : notes.length,
      loading: v.loads.shown(),
      wide: v.width >= 340,
      control: viewControls(v, t),
      filter: v.lens.query,
      onClearFilter: (cx) => { v.clearFilter(cx); cx.notify(); },
      tree: treeMode(),
      onNotes: (cx) => { v.setMode("notes", cx); cx.notify(); },
      onTree: (cx) => v.toggleTree(cx),
      onLog: (cx) => { openLog(v, cx); cx.notify(); },
    }),
    // The viewed count, the filter and the switch that hides viewed files.
    bar: (v, t) => {
      const p = v.work?.progress() ?? { done: 0, total: 0 };
      if (!v.work || (!p.total && !v.filterOpen && !v.lens.query && !v.lens.hide)) return null;
      return listBar(t, {
        ...p, hiding: v.lens.hide, query: v.lens.query, open: v.filterOpen || Boolean(v.lens.query), input: v.filterInput, narrow: v.width < 340,
        onHide: (cx) => { v.focusHere(cx); v.toggleHide(cx); },
        onOpen: (cx) => { v.openFilter(cx); },
        onClear: (cx) => { v.clearFilter(cx); cx.notify(); },
      });
    },
    body: (v, t, focused) => filesBody(v, t, focused, v.work),
    under: (v, t) => (v.viewDef().actsOnWork && v.work
      ? commitBox(t, v.commitInput, v.typing && !v.summaryTyping, v.work.status.sections.some((s) => s.id === "staged"), v.commitRunning(), (cx) => v.commit(cx), v.width < 320)
      : null),
    keys: [
      { caps: ["j", "k"], label: "move", on: { j: down, down, k: up, up } },
      { caps: ["s"], label: "stage", rank: 1, when: worktree, on: { s: (v, cx) => v.rowAction("stage", null, cx) } },
      { caps: ["u"], label: "unstage", rank: 2, when: worktree, on: { u: (v, cx) => v.rowAction("unstage", null, cx) } },
      { caps: ["enter"], label: enterLabel, rank: 3, on: { enter: (v, cx) => v.enter(cx) } },
      { caps: ["e"], label: "viewed", rank: 3.5, on: { e: (v, cx) => v.toggleViewed(cx) } },
      { caps: ["space"], label: "diff", on: { space: (v, cx) => v.openDiff(cx) } },
      { caps: ["x"], label: "discard", rank: 4, when: worktree, on: { x: (v, cx) => v.rowAction("discard", null, cx) } },
      { caps: ["c"], label: "commit", rank: 5, when: worktree, on: { c: (v) => worktree(v) && v.commitInput.focus() } },
      { caps: ["l"], label: "history", rank: 6, on: { l: (v, cx) => openLog(v, cx) } },
      { caps: ["H"], label: "file history", rank: 6.2, when: onFile, on: { H: (v, cx) => openFileLog(v, cx) } },
      { caps: ["t"], label: "tree", rank: 7, on: { t: (v, cx) => v.toggleTree(cx) } },
      { caps: ["n"], label: "notes", rank: 8, on: { n: back("notes") } },
      { caps: ["/"], label: "filter the files", rank: 6.5, on: { "/": (v, cx) => v.openFilter(cx) } },
      { caps: ["E"], label: "hide / show viewed files", rank: 7.5, on: { E: (v, cx) => v.toggleHide(cx) } },
      { caps: ["escape"], label: "clear the filter", when: (v) => Boolean(v.lens.query), on: { escape: (v, cx) => (v.lens.query || v.filterOpen ? v.clearFilter(cx) : PASS) } },
      { caps: ["w"], label: toggleLabel(), on: { w: (v, cx) => v.toggleView(cx) } },
      { caps: ["b"], label: "base", when: (v) => v.viewDef().usesBase, on: { b: (v, cx) => v.viewDef().usesBase && v.setMenu("base", cx) } },
      { caps: ["h", "right"], label: "fold / unfold a folder", on: { h: (v, cx) => v.fold(true, cx), left: (v, cx) => v.fold(true, cx), right: (v, cx) => v.fold(false, cx) } },
      { caps: ["g", "G"], label: "first / last", on: { g: (v, cx) => v.edge(false, cx), G: (v, cx) => v.edge(true, cx) } },
    ],
  },
  commit: {
    title: "A commit's files",
    list: (v) => v.commitFiles,
    // `list`: the commit's files; the first one shows, or `path` (a note's
    // file) at `line`, with its pane opened.
    enter: (v, cx, { list, path, line } = {}) => {
      // Back from the file's history: the list as it was, its file shown again.
      if (!list) {
        const row = v.commitFiles?.shownFile();
        if (row) v.select(row, cx, { open: false, browse: false });
        return;
      }
      v.commitFiles = list;
      v.scroll.top = 0;
      const noted = path ? list.findFile(path) : null;
      const first = noted ?? list.shownFile();
      if (first) v.select(first, cx, { open: Boolean(noted), line: noted ? line : null });
    },
    header: (v, t) => {
      const c = v.commitFiles;
      const n = c?.files() ?? 0;
      return subHeader(t, { title: c?.where.short ?? "", detail: c?.where.subject, ...c?.totals(), pill: `${n} file${n === 1 ? "" : "s"}`, onBack: (cx) => { v.setMode(v.commitFrom ?? "log", cx); cx.notify(); } });
    },
    body: (v, t, focused) => filesBody(v, t, focused, v.commitFiles),
    keys: [
      { caps: ["j", "k"], label: "move", on: { j: down, down, k: up, up } },
      { caps: ["enter"], label: enterLabel, rank: 1, on: { enter: (v, cx) => v.enter(cx), e: (v, cx) => v.enter(cx) } },
      { caps: ["space"], label: "diff", on: { space: (v, cx) => v.openDiff(cx) } },
      { caps: ["H"], label: "file history", rank: 1.5, when: onFile, on: { H: (v, cx) => openFileLog(v, cx) } },
      { caps: ["t"], label: "tree", rank: 2, on: { t: (v, cx) => v.toggleTree(cx) } },
      { caps: ["escape"], label: "back", rank: 3, on: { escape: backFromCommit, h: backFromCommit, left: backFromCommit } },
    ],
  },
  log: {
    title: "History",
    list: () => null,
    // `history`: a fresh one (`l`); loaded when it has no commits yet.
    enter: (v, cx, { history } = {}) => {
      if (history) v.history = history;
      if (!v.history.commits.length) loadLog(v, cx);
    },
    header: (v, t) => subHeader(t, {
      title: "History",
      detail: v.history.filter ? `since ${v.pick()?.label ?? v.work?.where.base?.label ?? "the base"}` : v.work?.status.branch ?? "",
      // `a`: every branch or this one's; `w`: only what the branch added.
      pills: [
        { text: v.history.all ? "all branches" : "this branch", id: "gitview-log-all", accent: v.history.all, onPress: (cx) => { toggleLogAll(v, cx); cx.notify(); } },
        { text: v.history.filter ? "branch only" : "whole history", id: "gitview-log-filter", onPress: (cx) => { toggleLogFilter(v, cx); cx.notify(); } },
      ],
      loading: v.loads.shown(),
      onBack: (cx) => { v.setMode("files", cx); cx.notify(); },
    }),
    body: (v, t, focused) => {
      const h = v.history;
      const commits = h.commits;
      // "Loading history…" only once it takes a while (the spinner's 250 ms).
      if (!commits.length) return empty(t, h.loading ? (v.loads.shown() ? "Loading history…" : "") : "No commits");
      const more = h.more;
      v.scroll.measure(padded([...commits.map(() => COMMIT_ROW), ...(more ? [MORE_ROW] : [])]));
      const g = h.graph();
      const cap = v.graphCap();
      const ctx = (i) => ({
        t, selected: h.selected, focused, graph: { row: g.rows[i], lanes: g.lanes, cap },
        onClick: (i, cx) => { v.focusHere(cx); h.selected = i; openCommit(v, commits[i], cx); cx.notify(); },
      });
      return v.scroll.view(t, (i) => {
        if (i === 0 || i > commits.length + (more ? 1 : 0)) return div().h(6);
        if (i > commits.length) return moreRow(t, { selected: h.selected === commits.length, focused, loading: h.loading, page: PAGE, onClick: (cx) => { v.focusHere(cx); h.selected = commits.length; loadLog(v, cx, { more: true }); cx.notify(); } });
        return commitRow(commits[i - 1], i - 1, ctx(i - 1));
      });
    },
    keys: [
      { caps: ["j", "k"], label: "move", on: { j: (v) => logMove(v, 1), down: (v) => logMove(v, 1), k: (v) => logMove(v, -1), up: (v) => logMove(v, -1) } },
      { caps: ["enter"], label: (v) => (v.history.onMore() ? "load more" : "files"), rank: 1, on: { enter: (v, cx) => logEnter(v, cx), right: (v, cx) => logEnter(v, cx) } },
      { caps: ["a"], label: "all branches / this one", rank: 2, on: { a: (v, cx) => toggleLogAll(v, cx) } },
      { caps: ["w"], label: "branch only / whole history", rank: 2.5, on: { w: (v, cx) => toggleLogFilter(v, cx) } },
      { caps: ["m"], label: `load ${PAGE} more`, rank: 2.7, when: (v) => v.history.more, on: { m: (v, cx) => loadLog(v, cx, { more: true }) } },
      { caps: ["escape"], label: "back", rank: 3, on: { escape: back("files"), h: back("files"), left: back("files"), l: back("files") } },
    ],
  },
  filelog: {
    title: "A file's history",
    list: () => null,
    // `log`: a fresh one (`H`); loaded when it has no commits yet.
    enter: (v, cx, { log } = {}) => {
      if (log) {
        v.fileLog = log;
        v.scroll.top = 0;
      }
      if (!v.fileLog.commits.length) loadFileLog(v, cx);
    },
    header: (v, t) => {
      const log = v.fileLog;
      const name = log.path.split("/").pop();
      const folder = log.path.includes("/") ? `${log.path.slice(0, log.path.lastIndexOf("/"))}/` : "";
      return subHeader(t, {
        title: name,
        detail: `history${folder ? ` · ${folder}` : ""}`,
        pill: `${log.commits.length}${log.more ? "+" : ""} commit${log.commits.length === 1 && !log.more ? "" : "s"}`,
        loading: v.loads.shown(),
        onBack: (cx) => { v.setMode(log.from, cx); cx.notify(); },
      });
    },
    body: (v, t, focused) => {
      const log = v.fileLog;
      const commits = log.commits;
      if (!commits.length) return empty(t, log.loading ? (v.loads.shown() ? "Loading history…" : "") : "No history: the file isn't committed yet.");
      const more = log.more;
      v.scroll.measure(padded([...commits.map(() => COMMIT_ROW), ...(more ? [MORE_ROW] : [])]));
      const pick = (i, cx) => { v.focusHere(cx); log.selected = i; pickCommit(v, cx); cx.notify(); };
      return v.scroll.view(t, (i) => {
        if (i === 0 || i > commits.length + (more ? 1 : 0)) return div().h(6);
        if (i > commits.length) return moreRow(t, { selected: log.selected === commits.length, focused, loading: log.loading, page: FILE_PAGE, onClick: (cx) => pick(commits.length, cx) });
        return commitRow(commits[i - 1], i - 1, { t, selected: log.selected, focused, file: true, onClick: pick });
      });
    },
    keys: [
      { caps: ["j", "k"], label: "move", on: { j: (v) => fileLogMove(v, 1), down: (v) => fileLogMove(v, 1), k: (v) => fileLogMove(v, -1), up: (v) => fileLogMove(v, -1) } },
      { caps: ["enter"], label: (v) => (v.fileLog.onMore() ? "load more" : "diff"), rank: 1, on: { enter: (v, cx) => pickCommit(v, cx), space: (v, cx) => pickCommit(v, cx) } },
      { caps: ["m"], label: `load ${FILE_PAGE} more`, rank: 2, when: (v) => v.fileLog.more, on: { m: (v, cx) => loadFileLog(v, cx, { more: true }) } },
      { caps: ["escape", "q"], label: "back", rank: 3, on: { escape: (v, cx) => v.setMode(v.fileLog.from, cx), q: (v, cx) => v.setMode(v.fileLog.from, cx), h: (v, cx) => v.setMode(v.fileLog.from, cx), left: (v, cx) => v.setMode(v.fileLog.from, cx) } },
    ],
  },
  notes: {
    title: "Notes",
    list: () => null,
    enter: (v) => { v.noteSel = Math.min(v.noteSel, Math.max(0, v.notes().length - 1)); },
    header: (v, t, notes) => subHeader(t, {
      title: "Notes",
      detail: v.work?.where.root?.split("/").pop(),
      pill: String(notes.length),
      onBack: (cx) => { v.setMode("files", cx); cx.notify(); },
      onSend: notes.length && !v.reviewing() ? (cx) => { v.send(cx); cx.notify(); } : null,
    }),
    body: (v, t, focused, notes) => {
      if (!notes.length) return empty(t, "No notes. In the diff: select lines (v or drag), then a.");
      v.noteSel = Math.min(v.noteSel, notes.length - 1);
      // A review's notes come in groups (General, Notes, Outdated: notesview.js).
      const items = v.noteItems();
      v.scroll.measure(padded(items.map(itemSize)));
      const ctx = {
        t, selected: v.noteSel, hover: v.hover, focused,
        onClick: (i, e, cx) => { v.focusHere(cx); v.noteSel = i; if (e.click_count >= 2) jumpToNote(v, notes[i], cx); cx.notify(); },
        onHover: (n, h, cx) => v.hoverRow(n.id, h, cx),
        onDelete: (n, cx) => { deleteNote(v, n); cx.notify(); },
      };
      const review = v.reviewing();
      return v.scroll.view(t, (i) => (i === 0 || i > items.length ? div().h(6) : review ? reviewItem(items[i - 1], ctx) : noteRow(items[i - 1].note, items[i - 1].i, ctx)));
    },
    keys: [
      { caps: ["j", "k"], label: "move", on: { j: (v) => noteMove(v, 1), down: (v) => noteMove(v, 1), k: (v) => noteMove(v, -1), up: (v) => noteMove(v, -1) } },
      { caps: ["enter"], label: "go to it", rank: 1, on: { enter: (v, cx) => jumpToNote(v, v.notes()[v.noteSel], cx) } },
      { caps: ["d"], label: "delete", rank: 2, on: { d: (v) => deleteNote(v, v.notes()[v.noteSel]), x: (v) => deleteNote(v, v.notes()[v.noteSel]) } },
      { caps: ["escape"], label: "back", rank: 4, on: { escape: back("files"), h: back("files"), left: back("files"), n: back("files") } },
    ],
  },
};

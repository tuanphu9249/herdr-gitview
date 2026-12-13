// One file's history (`H` on a file): the commits that touched it, newest
// first, following renames, 200 at a time. Picking a commit shows the file's
// diff in that commit in the diff pane; `esc` goes back to the list where it
// was. The engine says, for each commit, the file's name there (`json log
// --path`), and that name is what the diff is asked for.

import { gv } from "./engine.js";
import { Commits, logArgs } from "./history.js";
import { viewOf } from "./model.js";

export const FILE_PAGE = 200;

// The status kind of the engine's letter.
const KIND = { A: "added", M: "modified", D: "deleted", R: "renamed" };

export class FileLog extends Commits {
  // path: the file's name now (the repo's top level is its root); from: the
  // view `esc` goes back to ("files", "commit"); rev: where the history starts
  // (a commit, in the commit's file list; else HEAD).
  constructor({ path, from = "files", rev = null }) {
    super();
    this.path = path;
    this.from = from;
    this.rev = rev;
  }

  async load(where, { more = false } = {}) {
    await this.page(async (skip) => {
      const r = await gv(logArgs(where, { limit: FILE_PAGE, skip, path: this.path, rev: this.rev }));
      return { commits: r.commits ?? [], more: Boolean(r.more) };
    }, { more });
  }
}

// The name a file is asked for the history under: its own, but a file renamed
// in the index is not in HEAD under that name yet.
export function historyPath(row) {
  const file = row?.file;
  if (!file) return null;
  return file.kind === "renamed" && file.orig && (row.section.id === "staged" || row.section.id === "changes") ? file.orig : file.path;
}

// What the diff pane shows of the file in one commit of its history: the file
// as that commit named it (and, for a rename, what it was before), as that
// commit's change to it.
export function commitView(c, where) {
  const entry = {
    path: c.path,
    orig: c.orig ?? null,
    kind: KIND[c.letter] ?? "modified",
    letter: c.letter ?? "M",
    add: null,
    del: null,
    cached: false,
    section: "commit",
    rev: c.sha,
  };
  return viewOf(entry, { ...where, base: null, commit: c.sha, short: c.short, subject: c.subject });
}

// ---- what the list does in it (v: the list's view) ---------------------

// `H` on a file row.
export function openFileLog(v, cx) {
  const row = v.list()?.row();
  const path = historyPath(row);
  if (!path || !v.work) return v.flash.set("select a file to see its history");
  const list = v.list();
  // In a commit's file list the history starts at that commit.
  const rev = list.where.commit ?? null;
  v.setMode("filelog", cx, { log: new FileLog({ path, from: v.mode, rev }) });
}

export function loadFileLog(v, cx, { more = false } = {}) {
  const where = v.work?.where;
  const log = v.fileLog;
  if (where && log) v.loads.latest(cx, "filelog", () => log.load(where, { more }));
}

export function fileLogMove(v, delta) {
  v.fileLog.move(delta);
  v.reveal(v.fileLog.selected, { margin: 44 });
}

// enter, space or a click on a commit: the file's diff in it, in the pane. On
// the "load more" row: the next page.
export function pickCommit(v, cx) {
  const log = v.fileLog;
  if (log.onMore()) return loadFileLog(v, cx, { more: true });
  const c = log.current();
  if (c && v.work) v.showView(commitView(c, v.work.where), cx);
}

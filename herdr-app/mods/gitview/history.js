// The history view: its commits (from `json log`), the selection, the
// "branch only" filter, the graph beside them, and how a commit row draws: the
// subject over "sha · when · author", refs (branches, tags, HEAD) as pills,
// the lanes of the graph left of it. A page of 500 at a time ("load more").

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { gv, onArgs } from "./engine.js";
import { FileList } from "./filelist.js";
import { treeMode } from "./shared.js";
import { layoutGraph, refPills } from "./graph.js";
import { graphCell } from "./graphview.js";

export const COMMIT_ROW = 44;
export const MORE_ROW = 36;
export const PAGE = 500;

// `json log` arguments for one page. `where`: {root, on}; `skip`: the commits
// already shown; `all`: every branch, not only what HEAD reaches; `since`: a
// merge-base, leave out what it reaches; `path`: one file's history; `rev`: start
// at that commit.
export function logArgs(where, { limit, skip = 0, all = false, since = null, path = null, rev = null }) {
  const args = ["log", "--repo", where.root, "--root", "--limit", String(limit)];
  if (skip) args.push("--skip", String(skip));
  if (all) args.push("--all");
  if (since) args.push("--merge-base", since);
  if (rev) args.push("--rev", rev);
  if (path) args.push("--path", path);
  return [...args, ...onArgs(where.on)];
}

// The commits of a list of pages, each once, in order (a page asked again after
// a ref moved can repeat some).
export function appended(commits, page) {
  const have = new Set(commits.map((c) => c.sha));
  return [...commits, ...page.filter((c) => !have.has(c.sha))];
}

// The selection and the page of a list of commits, as the history and a file's
// history both keep them. `selected` may stand on the "load more" row
// (`commits.length`) while there is more.
export class Commits {
  constructor() {
    this.commits = [];
    this.selected = 0;
    this.loading = false;
    this.more = false; // a page past these
    this.gen = 0; // a newer ask makes an older reply stale
  }

  last() {
    return Math.max(0, this.commits.length - 1 + (this.more ? 1 : 0));
  }

  move(delta) {
    if (this.commits.length || this.more) this.selected = Math.min(this.last(), Math.max(0, this.selected + delta));
  }

  current() {
    return this.commits[this.selected] ?? null;
  }

  // The selection stands on the "load more" row.
  onMore() {
    return this.more && this.selected === this.commits.length;
  }

  // `fetch(skip)` -> {commits, more}: the next page, or the first one. A
  // reply that isn't the newest ask's is dropped.
  async page(fetch, { more }) {
    const gen = ++this.gen;
    this.loading = true;
    try {
      const r = await fetch(more ? this.commits.length : 0);
      if (gen !== this.gen) return;
      this.commits = more ? appended(this.commits, r.commits) : r.commits;
      this.more = r.more;
      this.selected = Math.min(this.selected, this.last());
    } finally {
      if (gen === this.gen) this.loading = false;
    }
  }
}

export class History extends Commits {
  // filter: only the branch's own commits (merge-base..HEAD); all: every
  // branch (`--all`), not only what HEAD reaches.
  constructor(filter, all = false) {
    super();
    this.filter = filter;
    this.all = all;
    this.graphOf = null; // the layout of `commits`, made once per list
  }

  // where: the working tree's {root, on, base}; `baseArgs()`: the base the
  // person picked, as status's arguments (none: the engine's own).
  async load(where, baseArgs = async () => [], { more = false } = {}) {
    let since = null;
    if (this.filter) {
      since = where.base?.merge_base;
      if (!since) since = (await gv(["status", "--repo", where.root, "--scope", "branch", ...(await baseArgs()), ...onArgs(where.on)])).base?.merge_base;
      if (!since) this.filter = false;
    }
    await this.page(async (skip) => {
      const r = await gv(logArgs(where, { limit: PAGE, skip, all: this.all, since }));
      return { commits: r.commits ?? [], more: Boolean(r.more) };
    }, { more });
  }

  toggleFilter() {
    this.filter = !this.filter;
    this.selected = 0;
  }

  toggleAll() {
    this.all = !this.all;
    this.selected = 0;
  }

  // The lanes of the commits loaded (graph.js), made again only when they
  // changed.
  graph() {
    if (this.graphOf?.commits !== this.commits || this.graphOf.length !== this.commits.length) {
      this.graphOf = { commits: this.commits, length: this.commits.length, layout: layoutGraph(this.commits) };
    }
    return this.graphOf.layout;
  }
}

// ---- what the list does in it (v: the list's view) ---------------------

export function openLog(v, cx) {
  v.setMode("log", cx, { history: new History(v.viewDef().usesBase, v.logAll) });
}

// `more`: the next page, added to the commits shown.
export function loadLog(v, cx, { more = false } = {}) {
  const where = v.work?.where;
  const history = v.history;
  if (where) v.loads.latest(cx, "log", () => history.load(where, () => v.pickedArgs(where), { more }));
}

export function toggleLogFilter(v, cx) {
  v.history.toggleFilter();
  loadLog(v, cx);
}

// `a`: every branch, or this one's history.
export function toggleLogAll(v, cx) {
  v.history.toggleAll();
  v.logAll = v.history.all;
  loadLog(v, cx);
}

export function logMove(v, delta) {
  v.history.move(delta);
  v.reveal(v.history.selected, { margin: COMMIT_ROW });
}

// enter on a row: the commit's files, or the next page.
export function logEnter(v, cx) {
  if (v.history.onMore()) loadLog(v, cx, { more: true });
  else openCommit(v, v.history.current(), cx);
}

// A commit's files, as a file list of their own; the first one's diff shows.
// `from`: the view `esc` goes back to (the history, a file's history, the
// changed files, the notes: where the commit was picked). `at`: {path, line}:
// that file shows, at that line (a note's), not the first one.
export function openCommit(v, c, cx, from = "log", at = null) {
  const where = v.work?.where;
  if (!c || !where) return;
  v.loads.run(cx, "commit-files", async (cx) => {
    const r = await gv(["commit-files", "--repo", where.root, "--root", "--sha", c.sha, ...onArgs(where.on)]);
    const list = new FileList({ sections: [{ id: "commit", title: "", cached: false, files: r.files ?? [] }] },
      { ...where, base: null, commit: c.sha, short: c.short, subject: c.subject });
    list.rebuild(treeMode());
    v.commitFrom = from;
    v.setMode("commit", cx, { list, ...at });
  });
}

// ---- drawing ----------------------------------------------------------------------

// A ref as a small pill: HEAD's branch in the accent colour, the others
// raised, a remote-tracking branch dimmer.
function refPill(t, p) {
  return div()
    .flex_none()
    .max_w(110)
    .truncate()
    .px(5)
    .rounded(5)
    .text_size(10.5)
    .when(p.current || p.kind === "head", (e) => e.bg(t.accent).text_color(t.accent_foreground))
    .when(!(p.current || p.kind === "head"), (e) => e.bg(t.raised).text_color(p.kind === "remote" ? t.dim : p.kind === "tag" ? t.muted : t.accent))
    .child(p.text);
}

// What a file's history says of the file in a commit besides the commit:
// "added", "deleted", "renamed from …".
export function fileNote(c) {
  if (c.letter === "A") return "added";
  if (c.letter === "D") return "deleted";
  if (c.orig) return `renamed from ${c.orig}`;
  return null;
}

// ctx: {t, selected (index), focused, onClick(i, cx), graph?: {row, lanes, cap}, file?}
// `graph`: this row's lanes (graph.js) and how many the place draws; `file`: a
// file's history (the note on what happened to the file).
export function commitRow(c, i, ctx) {
  const { t } = ctx;
  const on = i === ctx.selected;
  const { pills, more } = refPills(c.decor, ctx.graph ? 3 : 2);
  const note = ctx.file ? fileNote(c) : null;
  return h_flex()
    .id(`commit-${c.sha}`)
    .h(COMMIT_ROW)
    .flex_none()
    .mx(6)
    .pl(ctx.graph ? 4 : 10)
    .pr(10)
    .gap(6)
    .items_center()
    .rounded(7)
    .cursor_pointer()
    .when(on, (e) => e.bg(ctx.focused ? t.selected : t.hover))
    .when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => ctx.onClick(i, cx))
    .when(Boolean(ctx.graph), (e) => e.child(graphCell(t, ctx.graph.row, { h: COMMIT_ROW, lanes: ctx.graph.lanes, cap: ctx.graph.cap, merge: (c.parents?.length ?? 0) > 1 })))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .justify_center()
        .gap(2)
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .min_w(0)
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.subject || "(no message)"))
            .children(pills.map((p) => refPill(t, p)))
            .children(more ? [div().flex_none().text_size(10.5).text_color(t.dim).child(`+${more}`)] : []),
        )
        .child(
          h_flex()
            .gap(6)
            .min_w(0)
            .text_size(11)
            .text_color(t.dim)
            .child(div().flex_none().font_family("JetBrains Mono").child(c.short))
            .child(div().flex_none().child(c.when ?? ""))
            .child(div().min_w(0).truncate().child(c.author ?? ""))
            .children(note ? [div().flex_none().min_w(0).truncate().text_color(t.muted).child(note)] : []),
        ),
    );
}

// The row after the last commit while there is a next page.
export function moreRow(t, { selected, focused, loading, page, onClick }) {
  return h_flex()
    .id("gitview-log-more")
    .h(MORE_ROW)
    .flex_none()
    .mx(6)
    .px(10)
    .items_center()
    .rounded(7)
    .cursor_pointer()
    .text_size(12)
    .text_color(t.muted)
    .when(selected, (e) => e.bg(focused ? t.selected : t.hover))
    .when(!selected, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => onClick(cx))
    .child(loading ? "Loading…" : `Load ${page} more commits (m)`);
}

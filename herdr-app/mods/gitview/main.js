// gitview for the Herdr app: the file list. It takes the place of the stock
// Changes panel (the layout's `changes` slot; it follows the shown space),
// and is the right half of cmd-g's gitview tab (props {cwd, on, space, tab,
// own}); placement.js holds what differs. Clicking a file (or j/k onto it)
// shows its diff in the tab's diff pane (mod gitview-diff), full height
// left of the panel, opened on first use; Enter opens nvim. The two talk
// only through shared state (shared.js).
//
// Views (modes.js): the changed files (flat or as a tree, `t`), the history
// (`l`) and a commit's files, the notes (`n`). Herdr-gitview's engine does
// the git (`herdr-gitview json …`, `--on <machine>` for a remote space).
// Commands: `gitview.key:<key>`, `gitview.file:<path>`, `gitview.commit:<msg>`.
//
// The list can be narrowed (the lens, filelist.js): `/` types a filter over
// the files' paths, `E` hides the files marked viewed (`e` marks one).

import { View } from "gpui-kit";
import { v_flex, InputState, ScrollHandle, TextareaState } from "gpui-base";
import { checking, exec, focused, home, notify, panes, props, settings, shared, spaces, theme, writeTextFile } from "herdr";
import { Tracer, event, run } from "./telemetry.js";
import { endTerminal, gv, labelled, message, onArgs } from "./engine.js";
import { diffArgs, isDark, isFolderFile, isSha, sameFile, sameShown } from "./model.js";
import { allowed, confirmAsk, confirmDiscard, engineSection, sendNotes, takeConfirmed, takeDiscard } from "./actions.js";
import { answer, askIn, basePick, cursorIn, handoffIn, hideViewed, setBasePick, setHideViewed, setIgnoredDirs, setViewedMarks, handoffs, liveView, notesKey, notesOf, setHandoff, setTreeMode, setView, treeMode, viewedMarks, viewedSeq, viewIn } from "./shared.js";
import { diffPane, panelDiffPanes, panelState, herdrNvimPanes } from "./layout.js";
import { Flash, Loads, commandLoop, debounced, followStamp, stampMoved, watch } from "./modkit.js";
import { listPlacement } from "./placement.js";
import { staleWhy } from "./notice.js";
import { closeEditorOf, editorIn, editorState, liveEditor, quitEditor, setEditor } from "./editors.js";
import { FileList } from "./filelist.js";
import { marksMap, withMarks } from "./viewed.js";
import { hasBase, sinceStatus } from "./since.js";
import { History, openCommit } from "./history.js";
import { LANE_W } from "./graphview.js";
import { knowEditor, openNvim } from "./nvim.js";
import { Scroller } from "./scroller.js";
import { footer } from "./chrome.js";
import { chipsFor, handleKey, runCommand, showKeys } from "./keys.js";
import { MODES } from "./modes.js";
import { DEFAULT_VIEW, FALLBACK_VIEW, nextView, viewById } from "./views.js";
import { baseArgs, baseOptions, carries, loadLists, pickOf, resolveBase } from "./bases.js";
import { SHOWN_MAX, shownBases } from "./viewbar.js";
import { committedStatus, filesArgs, rangeOf } from "./committed.js";
import { REVIEW_ID, baseRefs, closeSteps, noteViews, readPlan, viewPlan } from "./reviewmode.js";
import { newReview, patchReview, removeComment, reviewIn, reviewOn, setReview } from "./reviewstore.js";
import { createReviewClient } from "./reviewclient.js";
import { LEASE_MS, ReviewSession } from "./reviewsession.js";
import { LOADING_MS, reviewBar, reviewForm } from "./reviewbar.js";
import { noteItems, removePlainNote } from "./notesview.js";

// exec gives up on a program after 30 s: a commit that took that long may
// still be running (a slow hook) or have finished.
const EXEC_LIMIT_MS = 29000;

// What discard says to an untracked folder entry (the engine lists one past
// 200 untracked files).
const FOLDER_DISCARD = "discarding a whole untracked folder is not done from here";

// How long a repo with no base other than itself stays in the fallback view
// before the default is tried again.
const AUTO_VIEW_MS = 60000;

// Refreshes start at least this far apart (Loads.latest `gap`) when asks keep
// coming; and this many lists (repo and view) are kept to draw at once.
const REFRESH_GAP_MS = 300;
const KEPT_LISTS = 8;

export default class GitList extends View {
  init(_props, cx) {
    this.tr = new Tracer("list", () => ({ tab: this.tab(), space: this.ctx?.space }), () => this.traceState());
    this.tr.start(cx);
    const given = props(); // props(): read here only (placement.js)
    this.place = listPlacement(given);
    this.cycle = this.place.cycle(); // the panel's show/hide (placement.js)
    this.handle = cx.focus_handle();
    this.scroll = new Scroller("gitview-list");
    // Enter commits, Shift-Enter starts a new line (as the composer); one
    // line high until the message has more (v1 wrote it in nvim).
    this.commitInput = TextareaState.new({ placeholder: "Commit message", rows: 1 });
    this.commitInput.set_auto_grow(1, 8);
    this.commitInput.on("change", (_e, cx) => cx.notify());
    this.commitInput.on("submit", (_e, cx) => this.commit(cx));
    this.commitInput.on("focus", (_e, cx) => {
      this.typing = true;
      // A click into the message: the app's focus comes here too, then the
      // message gets the keys again.
      if (!this.viaApp) this.focusList(cx, { then: "input" });
      cx.notify();
    });
    this.commitInput.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.width = 0;
    this.mode = "files";
    this.viewId = DEFAULT_VIEW; // views.js: which file list (since, uncommitted, branch, committed)
    // `chosen`: the person picked the view (the menu, `w`). Until then a repo
    // opens in the default view, or in the fallback when it has no base other
    // than itself (loadStatus, adoptView); `autoViews` remembers that, by
    // folder, for a minute (then the repo is looked at again).
    this.chosen = false;
    this.autoViews = new Map();
    // The filter and the hidden viewed files (filelist.js lens); the viewed
    // marks as the store last had them (viewed.js).
    this.lens = { query: "", hide: hideViewed(), marks: marksMap(viewedMarks()) };
    this.marksSeq = viewedSeq();
    this.filterInput = InputState.new({ placeholder: "Filter files" });
    this.filterOpen = false; // the filter's field shows (typing, or a filter kept)
    this.filtering = false; // ... and has the keys
    this.filterInput.on("change", (_e, cx) => this.setQuery(this.filterInput.value(), cx));
    this.filterInput.on("submit", (_e, cx) => { this.handle.focus(); cx.notify(); }); // keeps the filter, the keys go back to the list
    this.filterInput.on("focus", (_e, cx) => {
      this.filtering = true;
      if (!this.viaApp) this.focusList(cx, { then: "filter" }); // as the commit message: the app's focus comes too
      cx.notify();
    });
    this.filterInput.on("blur", (_e, cx) => { this.filtering = false; cx.notify(); });
    // A review's Submit form (reviewbar.js): its summary box and the form's
    // state ({verdict, sending}, null: shut).
    this.reviewForm = null;
    this.summaryInput = TextareaState.new({ placeholder: "Summary for the agent (optional)", rows: 3 });
    this.summaryInput.set_auto_grow(3, 8);
    this.summaryInput.on("change", (_e, cx) => cx.notify());
    this.summaryInput.on("submit", (_e, cx) => this.reviewSend(cx));
    // (`typing` keeps the keys in whichever box has them; the commit box's frame follows `typing` unless this is the one.)
    this.summaryInput.on("focus", (_e, cx) => {
      this.typing = true;
      this.summaryTyping = true;
      if (!this.viaApp) this.focusList(cx, { then: "summary" });
      cx.notify();
    });
    this.summaryInput.on("blur", (_e, cx) => { this.typing = false; this.summaryTyping = false; cx.notify(); });
    this.review = null; // ReviewSession, in a review's tab (startReview)
    this.reviewBase = null; // the review's own base for the Committed view: {ref, label}; the person's picks are not touched
    this.reviewPlan = null; // reviewmode.js viewPlan
    // The header's menus (viewbar.js): `menu` is the one open ("view", "base").
    // The base picker's search, its list's scroll, its highlighted row, and
    // the lists it shows (bases.js; loaded each time it opens).
    this.menu = null;
    this.baseInput = InputState.new({ placeholder: "Search branches, tags, commits" });
    this.baseInput.on("change", (_e, cx) => { this.baseAt = 0; cx.notify(); });
    this.baseInput.on("submit", (_e, cx) => this.confirmBase(cx));
    this.baseScroll = ScrollHandle.new();
    this.baseAt = 0;
    this.bases = { loading: false, error: null, refs: null, commits: [] };
    this.defaultBase = null; // {key, label}: the engine's own base, as last seen
    this.resolved = null; // {key, r}: the picked base as resolved last (bases.js resolveBase)
    this.folds = {}; // view id → Set of the sections folded in it (a click on a header)
    this.work = null; // FileList: the changed files
    this.lists = new Map(); // repo and view key → its last FileList (showKept)
    this.commitFiles = null; // FileList: a commit's files (history)
    this.history = new History(false);
    this.logAll = false; // the history shows every branch (`a`), kept for the next time
    this.fileLog = null; // FileLog: one file's history (filelog.js)
    this.commitFrom = null; // the view a commit's files go back to (history.js openCommit)
    this.noteSel = 0;
    this.seen = { asks: {} };
    this.roots = new Map(); // "<machine>:<folder>" → its repo's root
    this.tops = {}; // each view's scroll (setMode)
    this.noSubmodules = new Set(); // repos (keys) whose status needs --ignore-submodules
    this.flash = new Flash(cx);
    this.loads = new Loads((m) => this.flash.set(m));
    // A lost op (app bug #1) never gets to its finally or its refresh: no
    // commit stays running, its own batches aren't skipped, and the repo
    // is shown as it is.
    this.loads.onLost = (cx) => {
      this.committing = 0;
      this.ownOp = null;
      // The pane's ask it was doing: answered once the repo is shown.
      if (this.acting) this.toAnswer = { ...this.acting, after: Date.now() };
      this.acting = null;
      this.refresh(cx, { quiet: true, why: "revive" });
    };
    this.watcher = {};
    // What render notices (stale(): another repo, space or tab, a stamp,
    // the pane's ask, the panel's edges) is acted on from a task of this
    // copy's own, and from a light timer: a hidden or covered copy isn't
    // drawn, but its timers run.
    this.kick = debounced(cx, 0, (cx) => this.notice(cx));
    cx.timer.every(300, (cx) => {
      const r = this.reviveAt;
      if (r && Date.now() >= r.due) {
        this.reviveAt = null;
        this.loads.revive(cx, r.before);
        cx.notify();
      }
      this.reviewTick(cx);
      // Marks another copy of the list wrote (viewed.js, shared.js).
      if (this.syncMarks()) {
        this.relens();
        cx.notify();
      }
      if (!this.stale()) return;
      this.notice(cx);
      cx.notify();
    });
    if (given?.review && !checking() && this.startReview(given, cx)) {
      // the first status waits for the review's base (startReview)
    } else this.refresh(cx);
    // Polls, while it's on screen: a remote repo every 4 s while the person
    // works in gitview (the list or the tab's diff pane has the keys), else
    // every 10 s; a local one is the folder watch's, polled only after 30 s
    // without a status.
    cx.timer.every(4000, (cx) => {
      if (!this.ctx?.on || !this.place.shown()) return;
      const here = this.showsFocus() || (focused()?.pane ?? null) === (diffPane(this.tab())?.pane ?? undefined);
      if (here || Date.now() - (this.statusAt ?? 0) >= 10000) this.refresh(cx, { poll: true, why: "poll" });
    });
    cx.timer.every(10000, (cx) => { if (!this.ctx?.on && this.place.shown() && Date.now() - (this.statusAt ?? 0) > 30000) this.refresh(cx, { poll: true, why: "poll" }); });
    commandLoop(cx, { tr: this.tr, loads: this.loads, flash: this.flash, name: "gitview", before: (cx) => this.notice(cx), handle: (c, cx) => runCommand(this, c, cx) });
    if (this.place.takesKeyboard) this.focusList(cx);
  }

  // The keyboard and the app's focus, together (placement.js focusSelf).
  focusList(cx, { then = null } = {}) {
    this.viaApp = false;
    this.afterFocus = then;
    this.place.focusSelf(this, cx);
  }

  // The keys here: within the list when the app's focus is already on it
  // (the message box back to the rows), else through the app.
  focusHere(cx) {
    if (this.viaApp) this.handle.focus();
    else this.focusList(cx);
  }

  // Whether the list shows itself focused: it has the keys, and the app's
  // focus came with them (else the app's ring is on another pane).
  showsFocus() {
    const has = this.handle.is_focused() || this.typing || this.filtering;
    if (!has) this.viaApp = false;
    return has && Boolean(this.viaApp);
  }

  // The tab whose diff pane this list drives.
  tab() {
    return this.place.tab(this.ctx);
  }

  // The view (views.js) the list shows: its entry of VIEWS.
  viewDef() {
    return viewById(this.viewId);
  }

  // The engine's scope for it.
  get scope() {
    return this.viewDef().scope;
  }

  // The file list the shown view acts on (none in history and notes).
  list() {
    return MODES[this.mode].list(this);
  }

  // ---- data ---------------------------------------------------------------

  // Keyed by the repo, not the folder: two terminals in one repo's
  // folders (or /tmp and /private/tmp) are the same list. A folder not seen
  // yet keys by itself until its status says which repo it's in.
  context() {
    const loc = this.place.context(this.ctx);
    const repo = this.roots.get(`${loc.on ?? ""}:${loc.cwd}`) ?? loc.cwd;
    return { ...loc, key: JSON.stringify([repo, loc.on, this.viewId]) };
  }

  // Whether something notice() acts on changed (render and the timer ask;
  // no side effects): the facts for notice.js staleWhy.
  stale() {
    const tab = this.tab();
    const shown = this.place.shown();
    const rec = shown && this.place.closesForHerdrNvim ? handoffIn(tab) : null;
    const ctx = shown ? this.context() : null;
    const why = staleWhy({
      panesMoved: this.loads.panesMoved(),
      cycle: this.cycle && { was: this.cycle.shown, aside: this.cycle.asideStale() },
      shown,
      handoff: rec && { seen: rec.seen, nvim: this.handoffPanes(tab, rec).length > 0, nvimSeen: this.nvimSeen },
      stamp: shown && stampMoved(this.watcher),
      key: ctx?.key,
      wasKey: this.ctx?.key,
      tab: ctx?.tab,
      wasTab: this.ctx?.tab,
      ask: shown ? askIn(tab)?.seq ?? 0 : 0,
      askSeen: this.seen.asks[tab] ?? 0,
    });
    // Each new reason once in the trace (render asks this often).
    if (why !== this.lastWhy) {
      this.lastWhy = why;
      if (why) this.tr.line("state", { stale: why });
    }
    return why !== null;
  }

  // Acts on what stale() looks for (notice.js has the table). Before every
  // command, and from the kick task or the timer after stale().
  notice(cx) {
    this.loads.panesClosed(cx);
    this.cycle?.stepAside();
    this.onEdge(this.cycle?.look(), cx);
    if (!this.place.shown()) return;
    const ctx = this.context();
    const tabChanged = ctx.tab !== this.ctx?.tab;
    const stamped = Boolean(followStamp(this.watcher)); // another list's watch saw the repo change
    if (ctx.key !== this.ctx?.key || stamped) this.refresh(cx, { quiet: ctx.key === this.ctx?.key, why: ctx.key !== this.ctx?.key ? `place ${ctx.key}` : "stamp" });
    else if (tabChanged) this.ctx = { ...this.ctx, tab: ctx.tab, space: ctx.space };
    // Another tab: its pane's file, and whether that changed meanwhile (its
    // view is rewritten when its rev moved: the pane reloads it).
    if (tabChanged) {
      this.adoptPane();
      this.followSelection();
    }
    this.followAsk(cx);
    if (this.place.closesForHerdrNvim) this.followHandoff(cx); // it hands its diff to herdr-nvim
  }

  // The panel's edge (placement.js cycleEdge): a hide closes the unit in
  // the shown space's tabs (the diff panes first), a show opens the file.
  onEdge(edge, cx) {
    if (edge) event("list", { edge: edge === "shown" ? "shown" : { hidden: [...edge.hidden] } });
    if (edge === "shown") this.openOnShow(cx);
    else if (edge?.hidden) {
      for (const pane of panelDiffPanes()) if (edge.hidden.has(pane.tab)) run("pane.close", { pane: pane.pane });
      this.closeUnit(edge.hidden, cx);
    }
  }

  // The diff pane's ask (gitview.ask): s/u/x on its file, or J/K. Done
  // here, the one writer of the tab's view, then answered (gitview.answer)
  // once the view it leads to is written.
  followAsk(cx) {
    const tab = this.tab();
    const a = askIn(tab);
    if (!tab || !a || a.seq <= (this.seen.asks[tab] ?? 0)) return;
    this.seen.asks[tab] = a.seq;
    const v = a.view;
    // The pane's S and X in a review.
    if (a.op === "review-submit" || a.op === "review-dismiss") {
      if (this.reviewing()) (a.op === "review-submit" ? this.reviewSubmit(cx) : this.reviewDismiss(cx));
      return answer(tab, a.seq);
    }
    const list = this.list();
    if ((a.op === "next" || a.op === "prev") && list && v) {
      const row = list.stepFile(v, a.op === "next" ? 1 : -1);
      if (row) this.select(row, cx, { open: false });
      return answer(tab, a.seq, row ? null : a.op === "next" ? "last file" : "first file");
    }
    // The pane's Blame: open the commit of a line, as History does.
    if (a.op === "commit") {
      const from = ["files", "log", "filelog"].includes(this.mode) ? this.mode : this.commitFrom ?? "files";
      openCommit(this, a.commit, cx, from);
      return answer(tab, a.seq);
    }
    if (!["stage", "unstage", "discard"].includes(a.op) || !v || v.commit) return answer(tab, a.seq);
    if (a.op === "discard" && v.path.endsWith("/")) return answer(tab, a.seq, FOLDER_DISCARD);
    this.act([a.op, "--section", engineSection(v.section), "--", v.path], { root: v.root, on: v.on }, cx, { tab, seq: a.seq });
    if (a.op === "discard") this.confirmClosing(); // the pane's confirm
  }

  // ---- the handoff to herdr-nvim ----------------------------------------------
  //
  // Enter with herdr-nvim closes the diff pane and its nvim pane takes the
  // place (nvim.js records the handoff). When that pane goes (`:q`), the diff
  // comes back on the file, its cursor on the line, with the keyboard, as
  // the TUI's diff did when nvim inside it quit. What can go wrong, and what
  // happens then:
  // - nvim's pane isn't in the app's lists yet right after the open: wait
  //   until it's seen (10 s at most, then forget it);
  // - the panel hidden by the person: nvim's pane closes with the unit
  //   (closeUnit), the record stays, and shown again the diff comes back;
  // - closed by cmd-e or the Files button: the diff comes back when the
  //   panel shows on Changes again;
  // - the person left the tab: forgotten, so coming back doesn't restore;
  // - another diff opened meanwhile (the tab's view moved, or a diff pane is
  //   there): forgotten;
  // - the file left the list: forgotten, nothing shown;
  // - nvim's pane closing drops an exec in flight: Loads.afterClose;
  // - herdr-nvim's sync at the same moment: with the panel on Changes it
  //   leaves the panel as it is (its sync-rule.js), and this acts only on
  //   the next look.

  // The row Enter handed to herdr-nvim in this tab.
  handedOff(row) {
    const rec = handoffIn(this.tab());
    return Boolean(rec && row?.kind === "file" && this.list() && sameFile(rec, this.list().viewFor(row)));
  }

  followHandoff(cx) {
    const tab = this.tab();
    for (const t of Object.keys(handoffs())) if (t !== tab) setHandoff(t, null); // the person left that tab
    const rec = handoffIn(tab);
    if (!rec) return;
    // Another file shown meanwhile (not the same one written again: a :w
    // there moves its rev, and the view is rewritten): nothing comes back.
    // An editor gitview started holds the diff's place until it quits.
    if (!rec.editor && !this.restorable(tab, rec)) return setHandoff(tab, null);
    const nvim = this.handoffPanes(tab, rec).length > 0;
    this.nvimSeen = nvim;
    if (!rec.seen) {
      if (nvim) setHandoff(tab, { ...rec, seen: true });
      else if (Date.now() - rec.at > 10000) setHandoff(tab, null);
      return;
    }
    if (nvim) return;
    setHandoff(tab, null);
    if (diffPane(tab)) return;
    const list = this.list();
    // Another file selected while the editor held the diff's place: that
    // file's diff comes (v1: the preview showed the selection once nvim quit).
    if (!this.restorable(tab, rec)) {
      if (list?.row()?.kind === "file" && this.place.opensDiffPane) this.ensurePane(tab, cx);
      return;
    }
    const row = list && list.where.root === rec.root && (list.where.commit ?? null) === rec.commit ? list.findFile(rec.path, rec.section) : null;
    // Back on the diff, the keys on the list (v1: :q came back to the list).
    if (row) this.select(row, cx, { line: rec.line });
  }

  // The person hid the panel: the rest of gitview's unit closes with it, as
  // v1's toggle closed the editor with the view. The nvim gitview handed a
  // file to (herdr-nvim's daemon keeps its buffers, unsaved edits and
  // cursor; shown again, the diff of that file comes back, followHandoff);
  // an editor gitview started: a clean nvim quits, one with unsaved
  // changes asks first (Save, Discard, Cancel: the panel back), another
  // editor stays open and says so. A herdr-nvim pane the person opened
  // themselves (no handoff) stays.
  closeUnit(tabs, cx) {
    for (const tab of tabs) {
      const rec = handoffIn(tab);
      if (rec) {
        // Ours (gitview handed the file over): closed now, its diff shown
        // again when the panel is (followHandoff: nvim's pane is gone).
        setHandoff(tab, { ...rec, seen: true });
        if (!rec.editor) this.closeNvimOf(tab, cx); // gitview's editor: closeEditor below
      }
      const ed = liveEditor(tab);
      if (ed) this.closeEditor(tab, ed.name, cx);
    }
  }

  // herdr-nvim's panes in the tab: the ones the app lists, and its nvim's
  // terminals as herdr-core has them (ended: its pane goes; the daemon
  // stays).
  closeNvimOf(tab, cx) {
    const panes = herdrNvimPanes(tab);
    for (const p of panes) run("pane.close", { pane: p.pane });
    cx.spawn(async () => {
      const known = new Set(panes.map((p) => p.terminal).filter(Boolean));
      const local = tab.includes("/") ? null : tab;
      if (!local) return;
      // Ones the app doesn't list yet end through herdr-core (the app can be
      // a moment behind it, and then doesn't know the terminal to kill).
      for (const t of await labelled(`herdr-nvim.sidebar=${local}`)) if (!known.has(t)) await endTerminal(t);
    });
  }

  // Unsaved changes: Cancel shows the panel again.
  closeEditor(tab, name, cx) {
    const p = panelState();
    const back = p ? [...(p.stack ? [{ run: ["layout.select", { stack: p.stack, child: p.slot }] }] : []), { run: ["layout.show", { id: p.panel }] }] : [];
    cx.spawn(async () => {
      if ((await closeEditorOf(tab, { cancel: back })) === "unknown") notify({ title: "gitview", body: `${name} stays open: gitview can't ask it about unsaved changes`, level: "info" });
    });
  }

  // Browsing to another file while the nvim Enter opened is there (v1's
  // probe on a move; Enter stays the "edit this" path). Returns whether the
  // diff pane may open now; else it opens once nvim made way.
  // - handed to herdr-nvim: its pane closes (the daemon keeps the buffers,
  //   unsaved edits and cursor, so nothing to ask), the handoff goes (no
  //   :q restore of the old file), and the new file's diff takes the place;
  // - an nvim gitview started: a clean one quits and the diff takes its
  //   place; with unsaved changes it stays, no pane opens, and the next
  //   move asks again;
  // - another editor (it can't be asked) or a herdr-nvim pane the person
  //   opened (no handoff): left alone, as before (one diff pane at most:
  //   ensurePane).
  // What can go wrong: Enter's open still on its way (waited for, so its
  // handoff is there to clear), or its nvim's terminal not found yet
  // (waited for, then asked); nvim's pane not listed yet (closeNvimOf
  // also ends herdr-core's labelled terminals); two fast moves (one
  // leave at a time; the pane opens for the selection at the end); the
  // closing pane dropping the pane's open (it opens after nvim's pane went).
  leaveEditor(next, cx, { force = false } = {}) {
    const tab = this.tab();
    if (!tab) return true;
    const was = liveView(viewIn(tab));
    if (!force && was && sameFile(was, next)) return true;
    if (this.leaving) return false;
    const opening = this.loads.names().includes("nvim");
    const ed = liveEditor(tab);
    const held = handoffIn(tab);
    const askable = (ed) => Boolean(ed?.terminal && ed.kind === "nvim" && ed.sock);
    const starting = Boolean(ed && !ed.terminal && ed.kind === "nvim" && ed.sock); // its terminal not found yet
    // An editor in the diff's place that can't be asked about unsaved work
    // (vim, another terminal editor): it stays, and no diff opens beside
    // it; quitting it brings the selected file's diff (followHandoff).
    if (held?.editor && ed && !opening && !starting && !askable(ed)) {
      this.flash.set(`${ed.name} is open: quit it to see the diff`);
      return false;
    }
    if (!opening && !starting && !held && !askable(ed)) return true;
    this.leaving = true;
    cx.spawn(async (cx) => {
      try {
        for (let i = 0; opening && i < 100 && this.loads.names().includes("nvim"); i++) await cx.sleep(100);
        for (let i = 0; i < 40 && liveEditor(tab) && !liveEditor(tab).terminal; i++) await cx.sleep(100);
        const rec = handoffIn(tab);
        if (rec && !rec.editor) {
          setHandoff(tab, null);
          const nvim = herdrNvimPanes(tab)[0];
          const row = this.list()?.row();
          if (nvim && this.tab() === tab && row?.kind === "file" && this.place.opensDiffPane) {
            this.replaceWithDiff(tab, nvim.pane, () => this.closeNvimOf(tab, cx), cx);
          } else {
            this.closeNvimOf(tab, cx);
            for (let i = 0; i < 30 && herdrNvimPanes(tab).length; i++) await cx.sleep(100);
          }
          event("list", { leave: "herdr-nvim" });
        } else if (askable(liveEditor(tab))) {
          const ed = liveEditor(tab);
          const state = await editorState(ed);
          event("list", { leave: ed.name, state });
          if (state === "dirty") return notify({ title: "gitview", body: "editor has unsaved changes — stays open", level: "info" });
          if (state === "clean") {
            if (rec?.editor) setHandoff(tab, null);
            await quitEditor(ed, "qa");
            // In the diff's place: the diff takes it back in one turn.
            const p = panes().find((p) => p.tab === tab && p.terminal === ed.terminal);
            const row = this.list()?.row();
            if (p && this.tab() === tab && row?.kind === "file" && this.place.opensDiffPane) {
              this.replaceWithDiff(tab, p.pane, () => run("pane.close", { pane: p.pane }), cx);
            }
            // That nvim gone (not a new one Enter in the diff pane started
            // meanwhile: its record stays).
            const mine = () => editorIn(tab)?.terminal === ed.terminal;
            for (let i = 0; i < 30 && mine() && liveEditor(tab); i++) await cx.sleep(100);
            if (mine()) setEditor(tab, null);
          }
        }
        const row = this.list()?.row();
        if (this.tab() === tab && row?.kind === "file" && this.place.opensDiffPane) this.ensurePane(tab, cx);
      } catch (e) {
        this.flash.set(message(e));
      } finally {
        this.leaving = false;
        cx.notify();
      }
    });
    return false;
  }

  // What holds the file the handoff gave away: herdr-nvim's panes, or the
  // pane of the editor gitview started in the diff's place.
  handoffPanes(tab, rec) {
    if (!rec?.editor) return herdrNvimPanes(tab);
    const t = liveEditor(tab)?.terminal;
    return t ? panes().filter((p) => p.tab === tab && p.terminal === t) : [];
  }

  // The handoff can still bring its diff back: no other file shown since.
  restorable(tab, rec) {
    return (viewIn(tab)?.showing ?? 0) === rec.showing;
  }

  // A click or Enter on the handed-off row: the diff again in nvim's place.
  // nvim's pane closes; nvim keeps running (its daemon keeps the buffers,
  // unsaved edits and cursor), and Enter in the diff goes back to it.
  bringBack(row, cx) {
    const tab = this.tab();
    const rec = handoffIn(tab);
    // gitview's own editor: it quits when clean (else stays and says so),
    // and the diff takes its place (leaveEditor).
    if (rec?.editor) return void this.leaveEditor(this.list().viewFor(row), cx, { force: true });
    setHandoff(tab, null);
    for (const p of herdrNvimPanes(tab)) run("pane.close", { pane: p.pane });
    this.select(row, cx, { line: rec?.line ?? null, focusPane: true });
  }

  // The panel just showed (cmd-shift-g, the Changes button): a fresh status,
  // and no diff pane. A diff opens on a click on a file (or space), never
  // on its own; the list keeps its selection.
  openOnShow(cx) {
    // A status for this place under a second old is fresh enough.
    const same = this.loadedKey === this.context().key;
    if (!same || Date.now() - (this.statusAt ?? 0) > 1000) this.refresh(cx);
    else this.ctx = { ...this.ctx, ...this.context() };
    const tab = this.tab();
    // A file handed to nvim comes back on its own (followHandoff); a record
    // that can't any more goes.
    const rec = handoffIn(tab);
    if (rec && !this.restorable(tab, rec)) setHandoff(tab, null);
  }

  // `poll`: a timer's look; in the Branch view the base found last time is
  // passed back (finding it is a dozen git calls), with the HEAD it was
  // found at: the engine finds it again once HEAD moved. A base the person
  // picked is not the engine's to find: loadStatus gives it every time.
  // One status load at a time (Loads.latest); a newer ask runs after it, and
  // a reply that isn't the newest is dropped.
  // `quiet`: the same repo again (a watch batch, a stamp, a poll): no
  // spinner.
  refresh(cx, { poll = false, quiet = poll, why = "" } = {}) {
    event("list", { refresh: why });
    this.adoptView();
    this.ctx = this.context();
    if (!this.ctx.cwd) {
      this.work = null;
      this.error = "No folder";
      return;
    }
    this.showKept(cx);
    this.loads.latest(cx, "status", async (cx, current) => {
      const started = Date.now();
      this.statusAt = started;
      const ctx = this.ctx;
      const old = this.work;
      let status;
      // What the first calls answered: drawn at once, the rest fills in.
      const early = (part) => {
        if (current() && ctx.key === this.ctx.key) this.showStatus(ctx, part, cx, { started, final: false });
      };
      try {
        status = await this.loadStatus(ctx, old, poll, early);
      } catch (e) {
        if (current() && ctx.key === this.ctx.key) {
          const m = message(e);
          // The same repo as shown: a passing failure (a remote hiccup, a
          // timeout) keeps the list and says so in the footer.
          if (this.work && this.loadedKey === ctx.key && !/not (inside )?a git repository/.test(m)) this.flash.set(m);
          else {
            this.work = null;
            this.error = /not (inside )?a git repository/.test(m) ? "Not a git repository" : m;
          }
        }
        return;
      }
      if (!current() || ctx.key !== this.ctx.key) return;
      // The reply the list already shows: nothing to rebuild, nothing to draw.
      return this.showStatus(ctx, status, cx, { started, final: true });
    }, { quiet, gap: REFRESH_GAP_MS });
  }

  // The last lists shown, by repo and view: a repo the panel showed before
  // draws its last list at once, and the refresh fills in behind it.
  showKept(cx) {
    const key = this.ctx.key;
    const kept = this.lists.get(key);
    if (!kept || this.work === kept || this.loadedKey === key) return;
    this.work = kept;
    this.loadedKey = key;
    this.error = null;
    this.commitFiles = null;
    this.setMode("files", cx);
    this.followSelection();
  }

  // A status of this repo and view, whole or the part the first calls gave:
  // the list takes it, and what follows a status follows. False when the
  // reply is the one shown already (the load then asks for no redraw).
  showStatus(ctx, status, cx, { started, final }) {
    const old = this.work;
    this.roots.set(`${ctx.on ?? ""}:${ctx.cwd}`, status.root);
    if (status.ignore_submodules) this.noSubmodules.add(JSON.stringify([status.root, ctx.on ?? null, this.viewId]));
    // The key by repo from now on (the same list for this folder).
    ctx.key = this.ctx.key = JSON.stringify([status.root, ctx.on ?? null, this.viewId]);
    const where = { root: status.root, on: ctx.on ?? null, base: status.base ?? null };
    const same = old && old.where.root === where.root && old.where.on === where.on && old.status.scope === status.scope;
    const unchanged = Boolean(same && final && old.sig && old.sig === status.sig && this.loadedKey === ctx.key && !this.error);
    if (unchanged) {
      this.statusAt = started;
    } else {
      if (same) old.update(status, where);
      else {
        this.work = new FileList(status, where, (this.folds[this.viewId] ??= new Set()), this.lens);
        this.work.rebuild(treeMode());
        this.commitFiles = null;
        this.setMode("files", cx);
      }
      this.work.sig = final ? status.sig : null; // a part is never "the last reply"
      this.error = null;
      this.loadedKey = ctx.key;
      this.keep(ctx.key);
    }
    if (!ctx.on) setIgnoredDirs(status.root, status.ignored_dirs ?? []);
    if (!ctx.on) {
      watch(this.watcher, status.root, cx, (cx, paths) => {
        if (!this.place.shown()) return false; // followed once it shows
        if (!this.ownBatch(paths)) this.refresh(cx, { quiet: true, why: `watch ${JSON.stringify(paths).slice(0, 200)}` });
      });
    }
    else this.watcher.root = null; // a local repo's watch ends
    if (!unchanged) this.followSelection();
    // A review of the last commit: its files, not the working tree's.
    if (this.reviewCommit && this.mode === "files") {
      const commit = this.reviewCommit;
      this.reviewCommit = null;
      this.openReviewCommit(commit, cx);
    }
    // cmd-g's tab: its pane came with it, so its first file shows at once.
    else if (this.place.showsFirstFile && this.mode === "files" && !liveView(viewIn(this.tab()))) {
      const first = this.work.shownFile();
      if (first) this.select(first, cx, { open: false, browse: false });
    }
    // The pane's s/u/x: answered once the status after it is shown.
    if (final && this.toAnswer && started >= this.toAnswer.after) {
      answer(this.toAnswer.tab, this.toAnswer.seq);
      this.toAnswer = null;
    }
    if (final) knowEditor(where.root, where.on, cx);
    return unchanged ? false : undefined;
  }

  // The list is the last one of its repo and view.
  keep(key) {
    this.lists.delete(key);
    this.lists.set(key, this.work);
    for (const old of [...this.lists.keys()].slice(0, Math.max(0, this.lists.size - KEPT_LISTS))) this.lists.delete(old);
  }

  // One status of the shown view. In a view that is against a base, with a
  // base the person picked (bases.js; kept per repo in shared state), the
  // base comes from git, now: its merge-base with HEAD as it is at this
  // moment, passed with that HEAD. So a HEAD that moved (a commit, a pull, a
  // checkout) gives a new merge-base, and the engine never finds its own base
  // instead without saying so. It takes the three values only while `--head`
  // is still its HEAD, and says nothing when not: a status that doesn't carry
  // the base asked for is asked again. A pick that can't be resolved (the
  // branch is gone) is dropped, with a message, and the default shows.
  async loadStatus(ctx, old, poll) {
    if (this.viewDef().id === "since") {
      const status = await this.sinceStatus(ctx, old, poll);
      if (status) return status;
      // No base other than the branch itself, in a view nobody picked: the
      // Uncommitted view, here and on the next looks (adoptView).
    }
    const status = await this.baseStatus(ctx, old, poll);
    return this.viewDef().to ? this.committedStatus(status, ctx) : status;
  }

  // The Since view's list (since.js): the branch status (the base, HEAD and
  // the merge-base → working tree totals), the committed files and the
  // working tree's status, the last two together. Null when the view was
  // never picked and the repo has no base other than itself (no commits yet,
  // or on the trunk): `viewId` is then the fallback, and the caller loads that.
  async sinceStatus(ctx, old, poll) {
    let branch = null;
    try {
      branch = await this.baseStatus(ctx, old, poll);
    } catch (e) {
      if (this.chosen || /not (inside )?a git repository/.test(message(e))) throw e;
    }
    if (!branch || (!this.chosen && !hasBase(branch))) {
      this.viewId = FALLBACK_VIEW;
      this.autoViews.set(`${ctx.on ?? ""}:${ctx.cwd}`, { view: FALLBACK_VIEW, at: Date.now() });
      // The place is the same repo, now in the fallback view: its key follows,
      // or notice() takes the view for a new place and loads its status again
      // while this load is on its way to the same one.
      if (ctx === this.ctx) ctx.key = this.context().key;
      return null;
    }
    const range = rangeOf(branch);
    const sub = this.noSubmodules.has(ctx.key) ? ["--ignore-submodules"] : [];
    const [work, files] = await Promise.all([
      gv(["status", "--repo", branch.root, "--root", "--scope", "worktree", ...sub, ...onArgs(ctx.on)]),
      range ? gv(filesArgs(branch, range, ctx.on)) : null,
    ]);
    return sinceStatus(work, branch, files?.files);
  }

  // An undecided view (nobody picked one) is the repo's: the fallback where
  // loadStatus found no base, else the default.
  adoptView() {
    if (this.chosen) return;
    const loc = this.place.context(this.ctx);
    const auto = this.autoViews.get(`${loc.on ?? ""}:${loc.cwd}`);
    this.viewId = auto && Date.now() - auto.at < AUTO_VIEW_MS ? auto.view : DEFAULT_VIEW;
  }

  // The Committed view's list (committed.js): the files of merge-base →
  // HEAD from the engine's `commit-files`, none when HEAD is the merge-base.
  async committedStatus(status, ctx) {
    const range = rangeOf(status);
    const r = range ? await gv(filesArgs(status, range, ctx.on)) : null;
    return committedStatus(status, r?.files);
  }

  // The status of a view that is against a base, or of the working tree
  // (loadStatus).
  async baseStatus(ctx, old, poll) {
    const view = this.viewDef();
    const sameRepo = this.loadedKey === ctx.key;
    // A repo whose plain status failed on a submodule (the engine said
    // so): straight to the status that works.
    const sub = this.noSubmodules.has(ctx.key) ? ["--ignore-submodules"] : [];
    // A poll of a repo it knows: its root, not looked up again (--root).
    const root = poll && sameRepo ? old?.where.root : null;
    const repo = root ? ["--repo", root, "--root"] : ["--repo", ctx.cwd];
    const ask = (known) => gv(["status", ...repo, "--scope", view.scope, ...known, ...sub, ...onArgs(ctx.on)]);
    if (!view.usesBase) return ask([]);
    const folder = `${ctx.on ?? ""}:${ctx.cwd}`;
    let dropped = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const top = (sameRepo ? old?.where.root : null) ?? this.roots.get(folder) ?? null;
      const pick = this.pickNow(ctx.on, top);
      if (!pick) {
        // The engine's base: a poll hands back the one it found.
        const last = poll && sameRepo && !dropped ? old?.where.base : null;
        const known = last ? ["--base", last.label, "--merge-base", last.merge_base, ...(old.status.head ? ["--head", old.status.head] : [])] : [];
        const status = await ask(known);
        this.roots.set(folder, status.root);
        this.defaultBase = { key: notesKey(ctx.on, status.root), label: status.base?.label ?? null };
        // The repo wasn't known yet, and has a base picked: with it.
        if (!top && basePick(ctx.on, status.root)) continue;
        return status;
      }
      const r = await this.resolvePick(ctx.on, top ?? ctx.cwd, pick);
      if (!r.ok) {
        // The review's own base is dropped, never the person's pick.
        if (pick === this.reviewBase) this.reviewBase = null;
        else setBasePick(ctx.on, top, null);
        this.resolved = null;
        dropped = true;
        this.flash.set(`${pick.label}: ${r.why}; back to the default base`);
        continue;
      }
      const status = await ask(baseArgs(pick.label, r));
      if (!carries(status, r)) continue;
      return status;
    }
    throw new Error("HEAD keeps moving: the base is loaded again on the next change");
  }

  // A picked ref against HEAD now (bases.js resolveBase), in the repo's
  // root on its machine; the last result saves the merge-base's call while
  // neither HEAD nor the ref moved.
  async resolvePick(on, root, pick) {
    const key = `${notesKey(on, root)}:${pick.ref}`;
    const git = (args) => exec("git", args, { cwd: root, on: on ?? null, timeout: 15000 });
    const r = await resolveBase(git, pick.ref, this.resolved?.key === key ? this.resolved.r : null);
    this.resolved = r.ok ? { key, r } : null;
    return r;
  }

  // After a new status: when the file the pane shows went from where it
  // was (staged, unstaged, discarded, committed: here, from the pane or
  // anywhere), the pane shows where the list's selection went
  // (FileList.update: the same file in its new section, else the file now
  // where it was), else nothing. A list with nothing selected takes the
  // pane's file as its selection.
  followSelection() {
    const tab = this.tab();
    const work = this.work;
    if (!tab || !work || !MODES[this.mode].actsOnWork) return;
    const view = liveView(viewIn(tab));
    if (!view || view.commit || view.root !== work.where.root || view.on !== work.where.on) return;
    // (Its section folded: it is there all the same, and stays folded.)
    const there = work.findFile(view.path, view.section, { keepFolds: true });
    if (there) {
      if (!work.row()) work.select(there);
      // Its rev moved (an agent wrote to it, it was staged in part): the
      // pane reloads it, and its header follows the counts.
      const now = work.viewFor(there);
      if (!sameShown(now, view)) this.show(there);
      return;
    }
    // The filter or the hidden viewed files keep it out of the rows: it is
    // still a file of the list, and the pane keeps it (and follows its rev).
    const hidden = work.entry(view.path, view.section);
    if (hidden) {
      if (!sameShown(work.viewFor(hidden), view)) this.show(hidden);
      return;
    }
    const next = work.shownFile();
    if (next) this.show(next);
    else this.writeView(tab, null);
  }

  // Another tab shows: the list selects the file its pane shows.
  adoptPane() {
    const view = liveView(viewIn(this.tab()));
    const list = this.list();
    if (!view || !list || view.root !== list.where.root || (view.commit ?? null) !== (list.where.commit ?? null)) return;
    const row = list.findFile(view.path, view.section);
    if (row) {
      list.select(row);
      this.reveal(list.index(row), { margin: 28 });
    }
  }

  // ---- selecting ----------------------------------------------------------------

  // Select a row; a file shows in the diff pane (`open`: open the pane when
  // the tab has none: a click or j/k, not a refresh; `line`: a note's).
  // `focusPane`: the diff pane gets the keyboard (coming back from nvim).
  // `browse`: the person moved there (not a load picking the first file):
  // the nvim Enter opened makes way (leaveEditor), and the row handed to
  // herdr-nvim brings its diff back.
  select(row, cx, { open = true, line = null, focusPane = false, browse = true } = {}) {
    const list = this.list();
    if (!list || !row) return;
    if (browse && row.kind === "file") {
      if (this.handedOff(row)) return this.bringBack(row, cx);
      if (!this.leaveEditor(list.viewFor(row), cx)) open = false;
    }
    list.select(row);
    this.reveal(list.index(row), { margin: 28 });
    if (row.kind === "file") this.show(row, { open, cx, line, focusPane });
  }

  show(row, { open = false, cx, line = null, focusPane = false } = {}) {
    const tab = this.tab();
    if (!tab) return;
    const next = { ...this.list().viewFor(row, line), focus: focusPane };
    // The same file as shown, the same way (j on the last row, a click on
    // the selected one): nothing to write, nothing for the pane to reload.
    const was = liveView(viewIn(tab));
    const same = was && sameShown(was, next) && !line && !focusPane;
    if (!same) this.writeView(tab, next);
    if (open && cx && this.place.opensDiffPane) this.ensurePane(tab, cx, { focusPane });
  }

  // A view that is not a row of the list (a commit of a file's history): shown
  // as `show` shows a row, and the editor Enter opened makes way as when the
  // person browses to another file.
  showView(next, cx, { open = true } = {}) {
    const tab = this.tab();
    if (!tab) return;
    if (!this.leaveEditor(next, cx)) open = false;
    const was = liveView(viewIn(tab));
    if (!(was && sameShown(was, next))) this.writeView(tab, { ...next, focus: false });
    if (open && this.place.opensDiffPane) this.ensurePane(tab, cx);
  }

  // The one writer of the pane's view (S1), traced: the pane's follow is
  // checked from these lines and the pane's diff execs.
  writeView(tab, view) {
    const rec = setView(tab, view);
    this.tr.line("state", { view: rec.seq, path: view?.path ?? null, section: view?.section ?? null, commit: view?.commit ? view.commit.slice(0, 7) : null });
  }

  // The tab's diff pane, opened on first use: full height at the tab's
  // right edge (`json sidebar`), left of this panel.
  ensurePane(tab, cx, { focusPane = false } = {}) {
    // `opening`: a split on its way (bounded: a dropped exec never ends it).
    if (diffPane(tab) || (this.opening?.tab === tab && Date.now() - this.opening.at < 15000)) return;
    this.opening = { tab, at: Date.now() };
    cx.spawn(async (cx) => {
      try {
        const { pane } = await gv(["sidebar", "--tab", tab, "--mod", "gitview-diff", "--props", JSON.stringify({ tab })]);
        if (focusPane && pane) run("pane.focus", { pane }); // the pane takes the keys (its view says so)
        else this.focusList(cx); // the new pane took the app's focus; the list keeps it
      } catch (e) {
        this.flash.set(message(e));
      } finally {
        this.opening = null;
        cx.notify();
      }
    });
  }

  // The diff pane in nvim's place, in one turn: split off nvim's pane (the
  // new pane is in its column, full height), then close it, so the layout
  // changes once, with no moment where neither shows (the terminals
  // widening, then narrowing again) or both squeeze. Then the list keeps
  // the keys, as ensurePane does. A split that didn't take: ensurePane.
  replaceWithDiff(tab, pane, close, cx) {
    if (diffPane(tab)) return close();
    this.opening = { tab, at: Date.now() };
    run("pane.split", { direction: "right", pane, mod: "gitview-diff", props: { tab } });
    close();
    cx.spawn(async (cx) => {
      for (let i = 0; i < 40 && !diffPane(tab); i++) await cx.sleep(25);
      this.opening = null;
      if (diffPane(tab)) this.focusList(cx);
      else if (this.tab() === tab) this.ensurePane(tab, cx);
      cx.notify();
    });
  }

  selectPath(path, cx) {
    const row = this.work?.findFile(path);
    if (row) this.setMode("files", cx, { row });
    else this.flash.set(`${path} has no changes`);
  }

  // j/k, g/G: the selection moves; an open diff pane follows it, a closed
  // one stays closed (a click or space opens it).
  move(delta, cx) {
    this.select(this.list()?.step(delta), cx, { open: false });
  }

  edge(last, cx) {
    this.select(this.list()?.edge(last), cx, { open: false });
  }

  // Space: the selected file's diff, opening the pane.
  openDiff(cx) {
    const row = this.list()?.row();
    if (row?.kind === "file") this.select(row, cx);
  }

  // The lanes the history's graph draws: what the place allows (the panel's
  // narrow column, the tab's wider one), and no more than a part of the width.
  graphCap() {
    return Math.max(2, Math.min(this.place.graphLanes, Math.floor((this.width || 300) * 0.4 / LANE_W)));
  }

  // Keep list item i in view (the list starts with 6 px of padding).
  reveal(i, how) {
    if (i >= 0) this.scroll.reveal(i + 1, how);
  }

  toggleTree(cx) {
    const tree = !treeMode();
    setTreeMode(tree);
    for (const list of [this.work, this.commitFiles].filter(Boolean)) {
      list.collapsed = new Set();
      list.rebuild(tree);
      list.selectIntoFolder(); // a folder selected in tree mode: the first file under it
    }
    if (this.list()) this.reveal(this.list().selectedIndex(), { center: true });
    cx.notify();
  }

  // Fold (h, left) or unfold (right) the selected folder; on a file, fold
  // goes to its folder.
  fold(close, cx) {
    const list = this.list();
    const row = list?.row();
    if (!row) return;
    if (row.kind === "dir" && !(close && row.collapsed)) {
      if (close !== row.collapsed) list.toggleFold(row);
    } else if (close && list.tree) {
      this.select(list.parent(row), cx);
    }
  }

  // ---- actions --------------------------------------------------------------

  enter(cx) {
    const list = this.list();
    const row = list?.row();
    if (row?.kind === "dir") list.toggleFold(row);
    else if (row) this.edit(row, cx);
  }

  // nvim at the cursor the diff pane has on this file, else its first change.
  edit(row, cx) {
    if (this.handedOff(row)) return this.bringBack(row, cx);
    if (row.file.kind === "deleted") return this.flash.set(`${row.file.path} is deleted`);
    if (isFolderFile(row.file)) return this.flash.set(`${row.file.path} is an untracked folder: nothing to open`);
    const tab = this.tab();
    const list = this.list();
    const space = this.ctx?.space;
    this.loads.run(cx, "nvim", async (cx) => {
      // A move's leave and the diff pane it opens first (its nvim quitting
      // would take this file; the pane would open beside nvim).
      for (let i = 0; (this.leaving || this.opening) && i < 50; i++) await cx.sleep(100);
      const view = list.viewFor(row);
      const cursor = cursorIn(tab);
      let line = cursor && sameFile(cursor, view) ? cursor.line : null;
      if (!line) line = (await gv(diffArgs(view, { dark: isDark(theme().background), unfold: false })))?.first_change ?? 1;
      await openNvim({ root: list.where.root, on: list.where.on, path: row.file.path, line, tab, space, view, closeDiff: this.place.closesForHerdrNvim, cx });
    });
  }

  // + − ↺ on a row, a folder or a section (null: the selected row). A
  // folder or a section sends the files it lists, so a discard confirmed
  // later never takes a file that showed up meanwhile.
  rowAction(op, row, cx) {
    const list = this.work;
    row = row ?? list?.row();
    event("list", { rowAction: op, row: row?.key ?? null, mode: this.mode, scope: this.scope });
    if (!row || !MODES[this.mode].actsOnWork || !this.viewDef().actsOnWork) return;
    const section = engineSection(row.section.id);
    if (!allowed(op, row.section.id)) return this.flash.set(`can't ${op} in ${row.section.title}`);
    const listed = list.filesOf(row);
    if (!listed.length) return;
    if (op !== "discard") return this.act([op, "--section", section, "--", ...listed], list.where, cx);
    // An untracked folder entry is never discarded from here: the other
    // files of a header or a folder are.
    const paths = listed.filter((p) => !p.endsWith("/"));
    if (!paths.length) return this.flash.set(FOLDER_DISCARD);
    const left = paths.length < listed.length ? ` (untracked folders stay)` : "";
    const what = row.kind === "header" ? `All ${paths.length} changed files${left}` : row.kind === "dir" ? `All ${paths.length} changed files in ${row.path}${left}` : row.file.path;
    confirmDiscard("gitview", what, { where: list.where, paths, section });
  }

  discardConfirmed(command, cx) {
    const p = takeDiscard("gitview", command);
    if (!p) return;
    this.act(["discard", "--section", p.section, "--", ...p.paths], p.where, cx);
    this.confirmClosing();
  }

  // The confirm dialog (a mod) closes right after its command: app bug #1
  // can drop the discard's exec then, though no pane closed. A discard
  // still running 1.5 s on is taken as lost (Loads.revive), and the repo
  // shown as it is (onLost). From the 300 ms timer, not a task's sleep: a
  // sleep resumed after that drop was seen never to come back.
  confirmClosing() {
    const at = Date.now();
    this.reviveAt = { due: at + 1500, before: at + 1000 };
  }

  // One op on the repo the list came from, then a refresh.
  // `asked`: {tab, seq}: the pane's ask, answered when the status after
  // the op has been shown.
  act(args, where, cx, asked = null) {
    // Its own watch batch can come before the op's reply: from now on.
    this.ownOp = { at: Date.now() + 60000, paths: args.slice(args.indexOf("--") + 1) };
    this.acting = asked;
    this.loads.run(cx, args[0], async (cx) => {
      try {
        // (Another git briefly holding the index: the engine tries again.)
        await gv([args[0], "--repo", where.root, "--root", ...onArgs(where.on), ...args.slice(1)]);
      } catch (e) {
        event("list", { opFailed: args[0], error: message(e) });
        notify({ title: "gitview", body: message(e), level: "error" });
        if (asked) answer(asked.tab, asked.seq);
        this.acting = null;
        this.ownOp = null;
        return;
      }
      if (this.acting === asked) this.acting = null;
      if (asked) this.toAnswer = { ...asked, after: Date.now() };
      if (this.ownOp) this.ownOp.at = Date.now(); // (revive may have dropped it)
      this.refresh(cx);
    });
  }

  // A watch batch that's only this list's own op (git's files, the op's
  // paths), while it runs or within 1.5 s after: the refresh after the op
  // shows it already.
  ownBatch(paths) {
    const op = this.ownOp;
    if (!op || Date.now() - op.at > 1500 || paths === "all") return false;
    return paths.every((p) => p.startsWith(".git/") || op.paths.some((q) => p === q || (q.endsWith("/") && p.startsWith(q))));
  }

  // The engine decides at commit time (as the stock Changes panel commits):
  // the staged changes, or everything when nothing is staged; never while
  // files are in conflict. The button's label is the last status's guess.
  commit(cx) {
    const text = this.commitInput.value().trim();
    const work = this.work;
    if (!text || !work || !this.viewDef().actsOnWork || this.commitRunning()) return;
    this.committing = Date.now();
    const started = Date.now();
    this.ownOp = { at: started + 60000, paths: [] }; // its index and refs writes
    this.loads.run(cx, "commit", async (cx) => {
      try {
        const r = await gv(["commit", "--repo", work.where.root, "--root", ...onArgs(work.where.on), "--", text]);
        this.commitInput.set_value("");
        this.focusHere(cx);
        notify({ title: "Committed", body: r.summary ?? text, level: "success" });
      } catch (e) {
        // The message stays in the box either way.
        if (Date.now() - started >= EXEC_LIMIT_MS) {
          notify({ title: "gitview", body: "the commit is still running or timed out: check git log", level: "warning" });
        } else notify({ title: "Commit failed", body: message(e), level: "error" });
      } finally {
        this.committing = 0;
      }
      if (this.ownOp) this.ownOp.at = Date.now(); // (revive may have dropped it)
      this.refresh(cx);
    });
  }

  // A commit on its way (its start; bounded as the exec is).
  commitRunning() {
    return Boolean(this.committing) && Date.now() - this.committing < EXEC_LIMIT_MS + 1000;
  }

  // `w`: the next view (views.js).
  toggleView(cx) {
    this.setView(nextView(this.viewId).id, cx);
  }

  // The header's view switch, or `w`. It loads the view's files and opens no
  // diff pane: the pane, if there is one, follows what's left of its file
  // (followSelection).
  setView(id, cx) {
    this.menu = null;
    this.chosen = true;
    if (id === this.viewId) return;
    this.viewId = viewById(id).id;
    this.setMode("files", cx);
    this.refresh(cx);
  }

  // ---- the header's menus (viewbar.js) -------------------------------------------

  // The view switch ("view") or the base picker ("base") open; null: shut.
  setMenu(menu, cx) {
    if (menu === this.menu) return;
    this.menu = menu;
    if (menu === "base") this.openBases(cx);
    cx.notify();
  }

  pickView(id, cx) {
    this.setView(id, cx);
    this.focusHere(cx);
    cx.notify();
  }

  // The base picked for this repo: {ref, label}, or null (the engine's own).
  pick() {
    const w = this.work?.where;
    return w ? this.pickNow(w.on, w.root) : null;
  }

  // The base asked for: a review's own (its target), else the person's pick
  // for the repo.
  pickNow(on, root) {
    return this.reviewBase ?? basePick(on, root);
  }

  // `status`'s base arguments for the picked base (resolved against HEAD
  // now), or none: the history's "since the base" uses it.
  async pickedArgs(where) {
    const pick = this.pickNow(where.on, where.root);
    const r = pick ? await this.resolvePick(where.on, where.root, pick) : null;
    return r?.ok ? baseArgs(pick.label, r) : [];
  }

  // The picker's button: the base the list is against now (the engine's
  // when none is picked), else what is picked, else a placeholder.
  baseLabel() {
    return this.work?.status.base?.label ?? this.pick()?.label ?? this.knownBase() ?? "base";
  }

  // The engine's own base of this repo, when a status has said it.
  knownBase() {
    const w = this.work?.where;
    return w && this.defaultBase?.key === notesKey(w.on, w.root) ? this.defaultBase.label : null;
  }

  // The picker's rows (bases.js): the default, the refs, the commits.
  baseOptions() {
    return baseOptions({ defaultLabel: this.knownBase(), refs: this.bases.refs ?? [], commits: this.bases.commits });
  }

  // The picker opened: an empty search with the keyboard in it, and the
  // lists from git in the repo's root, on its machine (`exec`'s `on`, as the
  // engine's `--on`). The default's name is only known once a status
  // came without a pick: when it is not, one is asked for.
  openBases(cx) {
    const where = this.work?.where;
    this.baseInput.set_value("");
    this.baseAt = 0;
    this.baseInput.focus();
    cx.timer.after(60, () => { if (this.menu === "base") this.baseInput.focus(); });
    if (!where) {
      this.bases = { loading: false, error: "No repository yet", refs: null, commits: [] };
      return;
    }
    this.bases = { loading: true, error: null, refs: null, commits: [] };
    const git = (args) => exec("git", args, { cwd: where.root, on: where.on ?? null, timeout: 15000 });
    cx.spawn(async (cx) => {
      try {
        const { refs, commits } = await loadLists(git);
        this.bases = { loading: false, error: null, refs, commits };
      } catch (e) {
        this.bases = { loading: false, error: message(e), refs: null, commits: [] };
      }
      cx.notify();
      const key = notesKey(where.on, where.root);
      if (this.defaultBase?.key === key && this.defaultBase.label) return;
      try {
        const s = await gv(["status", "--repo", where.root, "--root", "--scope", "branch", ...onArgs(where.on)]);
        this.defaultBase = { key, label: s.base?.label ?? null };
      } catch {
        // the row just says "default"
      }
      cx.notify();
    });
  }

  // Up and down in the open picker (the search keeps the other keys; Enter
  // is its `submit`, Escape the Popover's).
  baseKey(e, cx) {
    if (e.key !== "down" && e.key !== "up") return;
    const n = Math.min(shownBases(this).length, SHOWN_MAX);
    if (n) {
      this.baseAt = Math.min(n - 1, Math.max(0, this.baseAt + (e.key === "down" ? 1 : -1)));
      this.baseScroll.scroll_to_item(this.baseAt);
    }
    cx.stop_propagation();
    cx.notify();
  }

  confirmBase(cx) {
    const option = shownBases(this)[this.baseAt];
    if (option) this.pickBase(option, cx);
  }

  // A row picked. The default clears the stored pick. A ref is looked up
  // first (bases.js: a commit, and its merge-base with HEAD): one that fails
  // says why in the footer and the old base stays. Then the list loads against
  // it; no diff pane opens (followSelection).
  pickBase(option, cx) {
    const where = this.work?.where;
    this.menu = null;
    this.focusHere(cx);
    cx.notify();
    if (!where) return;
    const pick = pickOf(option);
    this.reviewBase = null; // the person's pick comes before the review's
    if (!pick) {
      setBasePick(where.on, where.root, null);
      this.resolved = null;
      return this.refresh(cx);
    }
    this.loads.run(cx, "base", async (cx) => {
      const r = await this.resolvePick(where.on, where.root, pick);
      if (!r.ok) return this.flash.set(`can't compare against ${pick.label}: ${r.why}`);
      setBasePick(where.on, where.root, pick);
      this.refresh(cx);
    });
  }

  // The one way the view changes: the mode's `enter` runs (modes.js) when
  // it changes, or when `how` says what to enter with.
  // Each view keeps its own scroll: back in one, it's where it was.
  setMode(mode, cx, how = null) {
    const changed = mode !== this.mode;
    if (changed) {
      this.tops[this.mode] = this.scroll.top;
      this.scroll.top = this.tops[mode] ?? 0;
    }
    this.mode = mode;
    const list = this.list();
    if (list && !(changed && mode in this.tops)) this.reveal(list.selectedIndex(), { center: true });
    if (changed || how) MODES[mode].enter?.(this, cx, how ?? {});
  }

  // Back from history (or the notes list): the diff pane showed a commit's
  // file; it shows the list's selected (else first) changed file again, or
  // nothing when there are no changes.
  reshowWork(cx) {
    const tab = this.tab();
    const view = liveView(viewIn(tab));
    if (!tab || !this.work || !view) return;
    const row = this.work.shownFile();
    if (!row) this.writeView(tab, null);
    else if (!sameFile(view, this.work.viewFor(row))) this.select(row, cx, { open: false, browse: false });
  }

  // ---- viewed marks and the filter (the lens, filelist.js) ---------------------------

  // `e`: the selected file is viewed, or not any more (viewed.js).
  toggleViewed(cx) {
    const list = this.work;
    const row = list?.row();
    if (this.mode !== "files" || !list) return;
    if (row?.kind !== "file") return this.flash.set("select a file to mark it viewed");
    this.setMarks([list.markFor(row, !list.isViewed(row.section, row.file))], cx);
  }

  // The marks changes into the shared store (read afresh: another copy may
  // have written), and the list from them.
  setMarks(changes, cx) {
    const next = withMarks(viewedMarks(), changes);
    setViewedMarks(next);
    this.marksSeq = viewedSeq();
    this.lens.marks = marksMap(next);
    this.relens();
    cx.notify();
  }

  // Whether another copy changed the marks since this one read them.
  syncMarks() {
    const seq = viewedSeq();
    if (seq === this.marksSeq) return false;
    this.marksSeq = seq;
    this.lens.marks = marksMap(viewedMarks());
    return true;
  }

  // `E`: hide the viewed files, or show them again.
  toggleHide(cx) {
    this.lens.hide = !this.lens.hide;
    setHideViewed(this.lens.hide);
    this.relens();
    this.flash.set(this.lens.hide ? "viewed files are hidden (E shows them)" : "viewed files are shown");
    cx.notify();
  }

  // The lens changed: the list's rows again. The selection stays on its row,
  // else moves to the nearest. An open diff pane keeps its file (the
  // selection moves, not the pane: followSelection), so typing a filter
  // doesn't switch the diff under the reader.
  relens() {
    const list = this.work;
    if (!list) return;
    list.relens();
    if (!list.rows.length) this.scroll.top = 0;
    else this.reveal(list.selectedIndex(), { margin: 28 });
  }

  // `/`: the filter's field, with the keys in it.
  openFilter(cx) {
    if (this.mode !== "files" || !this.work) return;
    this.filterOpen = true;
    cx.notify();
    // The field is drawn only while the filter is open: a focus before its
    // first frame goes nowhere, and no key reached it (seen 2026-12-01). So
    // the focus comes after the frame, and once more for a slow one.
    cx.spawn(async (cx) => {
      for (const wait of [30, 120]) {
        await cx.sleep(wait);
        if (!this.filterOpen || this.filtering) return;
        this.filterInput.focus();
        cx.notify();
      }
    });
  }

  setQuery(query, cx) {
    if (query === this.lens.query) return;
    this.lens.query = query;
    this.relens();
    cx.notify();
  }

  // esc (in the field, or on the list with a filter kept): no filter, the
  // keys on the list.
  clearFilter(cx) {
    this.filterOpen = false;
    this.filterInput.set_value("");
    this.setQuery("", cx);
    this.handle.focus();
    cx.notify();
  }

  // ---- notes ----------------------------------------------------------------

  notesKey() {
    return this.work ? notesKey(this.work.where.on, this.work.where.root) : null;
  }

  notes() {
    if (this.reviewing()) return noteViews(reviewIn(this.tab())?.comments);
    const key = this.notesKey();
    return key ? notesOf(key) : [];
  }

  // The notes view's items (notesview.js): a review's come in groups.
  noteItems() {
    return noteItems(this.notes(), this.reviewing());
  }

  // A note deleted from the notes view.
  dropNote(note) {
    if (this.reviewing()) removeComment(this.tab(), note.id);
    else removePlainNote(this.notesKey(), note);
  }

  send(cx) {
    if (this.reviewing()) return this.flash.set("in a review the notes go with Submit (S), not to an agent");
    const key = this.notesKey();
    const space = this.ctx?.space;
    this.loads.run(cx, "send", async () => {
      if (!(await sendNotes(key, space))) this.flash.set("no notes yet: select lines in the diff (v or drag), then a");
    });
  }

  // ---- a review (this fork) ---------------------------------------------------
  //
  // A tab that `local-review` opened (props {review: {id, returnTab, mode,
  // target, head}}, from the gitview-review launcher): the list compares what
  // the item compared (reviewmode.js viewPlan), keeps the lease, and saves the
  // comments. The notes of the pane and of the notes view are the review's
  // comments (reviewstore.js); Submit and Dismiss go through `local-review`.
  // A lease held elsewhere, a closed item, a missing command: the tab is plain
  // gitview and the review bar says why in one line.

  // The tab's notes are a review's comments.
  reviewing() {
    return reviewOn(this.tab());
  }

  // Sets up the review. Returns whether the first status waits (the base of
  // the Committed view is resolved first), else the caller refreshes now.
  startReview(given, cx) {
    const r = given.review;
    const plan = readPlan({ cwd: given.cwd, mode: r?.mode, target: r?.target, head: r?.head });
    const tab = given.tab;
    if (typeof r?.id !== "string" || !REVIEW_ID.test(r.id) || !plan || !tab) return false;
    this.reviewPlan = viewPlan(plan);
    this.viewId = this.reviewPlan.view;
    this.chosen = true;
    this.folds[this.viewId] = new Set(this.reviewPlan.fold);
    this.reviewCommit = this.reviewPlan.commit;
    // A record from before (the app restarted) keeps its comments, saved or not.
    const had = reviewIn(tab);
    if (had?.id === r.id) patchReview(tab, { phase: "loading", message: "" });
    else setReview(tab, newReview({ id: r.id, returnTab: typeof r.returnTab === "string" ? r.returnTab : null, plan }));
    const client = createReviewClient({ exec, write: (path, text) => writeTextFile(path, text, null), home: home() });
    this.review = new ReviewSession({ client, tab, id: r.id });
    cx.timer.every(LEASE_MS, (cx) => { this.review?.tick().then(() => cx.notify()); });
    // The launcher pane closes right after it opened this list, and the app drops an exec that runs while a mod
    // pane closes (RECIPE.md "Watch out"): the first look waits for that, so it is not the one dropped.
    // A tab built in the background (`settled`: its launcher pane closed before anything ran) needs no wait.
    cx.spawn(async (cx) => { await cx.sleep(r.settled ? 0 : 400); await this.review.start(); cx.notify(); });
    // The bar's loading line shows after a moment, not at once: a redraw for it.
    cx.spawn(async (cx) => { await cx.sleep(LOADING_MS + 20); cx.notify(); });
    if (!this.reviewPlan.base) return false;
    // The Committed view against the review's target: the ref git names (the
    // local branch, else the remote one) becomes the review's own base, which
    // the person's pick for the repo never sees.
    this.loads.run(cx, "review-base", async (cx) => {
      const { target } = this.reviewPlan.base;
      for (const ref of baseRefs(target)) {
        const out = await exec("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: plan.cwd, timeout: 15000 });
        if (out.code === 0) {
          this.reviewBase = { ref, label: target };
          break;
        }
      }
      if (!this.reviewBase) this.flash.set(`${target} is not a branch here: the default base shows`);
      this.refresh(cx);
    });
    return true;
  }

  // The reviewed commit's files (Last commit): the item's commit, else HEAD.
  openReviewCommit(commit, cx) {
    this.loads.run(cx, "review-commit", async (cx) => {
      const root = this.work?.where.root;
      if (!root) return;
      const r = await gv(["log", "--repo", root, "--root", "--limit", "1", ...(commit.sha ? ["--rev", commit.sha] : [])]);
      const c = r.commits?.[0];
      if (!c) return this.flash.set("the reviewed commit is not in this repo");
      openCommit(this, c, cx, "files");
    });
  }

  // Every 300 ms: what the pane or the notes view changed is saved at once.
  reviewTick(cx) {
    const rec = this.review ? reviewIn(this.tab()) : null;
    if (!rec || rec.phase !== "ready" || rec.rev === rec.savedRev) return;
    cx.spawn(async (cx) => { await this.review.save(); cx.notify(); });
  }

  // The bar's note count: the notes view.
  openReviewNotes(cx) {
    this.setMode("notes", cx);
  }

  // The bar, and under it the Submit form.
  reviewBars(t) {
    const rec = reviewIn(this.tab());
    if (!rec) return [];
    return [reviewBar(t, this, rec), ...(this.reviewForm && this.reviewing() ? [reviewForm(t, this, this.reviewForm, this.summaryInput, Boolean(this.summaryTyping))] : [])];
  }

  // `S`: the form opens (Approve or Request changes, a summary, Send).
  reviewSubmit(cx) {
    const rec = reviewIn(this.tab());
    if (!rec || !this.reviewing()) return this.flash.set(rec?.message || "there is no review in this tab");
    if (rec.phase !== "ready") return this.flash.set("the review is still loading");
    if (!this.reviewForm) {
      this.reviewForm = { verdict: rec.comments.length ? "changes" : "approve", sending: false };
      this.summaryInput.set_value("");
    }
    this.focusHere(cx); // the pane's S comes here too: the form's keys are the list's
    cx.notify();
  }

  pickVerdict(verdict) {
    if (this.reviewForm) this.reviewForm.verdict = verdict;
  }

  closeReviewForm(cx) {
    this.reviewForm = null;
    this.summaryInput.set_value("");
    this.summaryTyping = false;
    this.focusHere(cx);
    cx.notify();
  }

  // Send: the comments are saved first, then the verdict goes to
  // `local-review`, which delivers it. Its one line shows; the tab closes.
  reviewSend(cx) {
    const form = this.reviewForm;
    if (!form || form.sending || !this.review) return;
    form.sending = true;
    const summary = this.summaryInput.value();
    this.loads.run(cx, "review-submit", async (cx) => {
      const r = await this.review.submit(form.verdict, summary);
      form.sending = false;
      if (!r.ok) {
        this.flash.set(r.error);
        return;
      }
      notify({ title: form.verdict === "approve" ? "Review approved" : "Changes requested", body: r.message, level: "success" });
      this.leaveReview(cx);
    });
  }

  // `X`: asks first, then dismisses (nothing goes to the agent).
  reviewDismiss(cx) {
    const tab = this.tab();
    const rec = reviewIn(tab);
    if (!rec || !this.reviewing()) return this.flash.set(rec?.message || "there is no review in this tab");
    confirmAsk("gitview", { title: "Dismiss this review?", detail: `${rec.title || "This review"}: it closes and nothing goes to the agent.`, verb: "dismiss", traced: rec.id }, { tab, id: rec.id });
  }

  // The confirm dialog's reply, heard by any copy of the list: the review it
  // names is dismissed through the client, and its tab closes.
  dismissConfirmed(command, cx) {
    const p = takeConfirmed("gitview", command);
    if (!p?.tab || !REVIEW_ID.test(p.id ?? "")) return;
    const session = this.review?.tab === p.tab ? this.review : null;
    const client = session?.client ?? createReviewClient({ exec, write: (path, text) => writeTextFile(path, text, null), home: home() });
    this.loads.run(cx, "review-dismiss", async (cx) => {
      const r = await (session ? session.dismiss() : client.dismiss(p.id));
      if (!r.ok) return this.flash.set(r.error);
      notify({ title: "Review dismissed", body: r.message, level: "info" });
      this.leaveReview(cx, p.tab);
    });
  }

  // The review is done: the toast shows a moment, then the tab closes and the
  // tab it came from is selected, when it is still there.
  leaveReview(cx, tab = this.tab()) {
    const back = reviewIn(tab)?.returnTab ?? null;
    cx.spawn(async (cx) => {
      await cx.sleep(900);
      for (const [command, args] of closeSteps({ tab, back, spaces: spaces() })) run(command, args);
    });
  }

  // A note on a commit (notesview.js jumpToNote): the commit's files, as
  // History opens them, with the note's file shown at its lines. `esc` goes
  // back to the notes.
  jumpToCommitNote(note, cx) {
    const where = this.work?.where;
    if (!where || !isSha(note.commit)) return this.flash.set("this note's commit is not a valid id");
    const line = note.end || note.start || null;
    this.loads.run(cx, "note-commit", async (cx) => {
      const r = await gv(["log", "--repo", where.root, "--root", "--limit", "1", "--rev", note.commit, ...onArgs(where.on)]).catch(() => null);
      const c = r?.commits?.[0];
      if (!c || !String(c.sha).toLowerCase().startsWith(note.commit.toLowerCase())) return this.flash.set(`commit ${note.commit.slice(0, 7)} is not in this repo any more`);
      openCommit(this, c, cx, "notes", { path: note.file, line });
    });
  }

  // A note of the notes view: its file in the list, its cursor on the note.
  jumpToReviewNote(note, cx) {
    if (note.kind === "general") return this.flash.set("a general comment is about the whole review");
    const line = note.side === "old" ? null : note.end || note.start;
    // The last commit's files first when that is what is reviewed.
    const lists = [this.work, this.commitFiles].filter(Boolean);
    if (this.reviewPlan?.commit) lists.reverse();
    for (const list of lists) {
      const row = list.findFile(note.file);
      if (!row) continue;
      if (list === this.work) return this.setMode("files", cx, { row, line });
      list.select(row);
      return this.setMode("commit", cx, { list });
    }
    this.flash.set(`${note.file} is not in this comparison`);
  }

  // The tab closes (the × or a submit): the lease goes back at once, not
  // after 15 s. (The app calls this when the pane goes.)
  async close() {
    if (!this.review) return;
    await this.review.flush(); // what is not saved yet
    await this.review.release();
  }

  // ---- keys & mouse -----------------------------------------------------------

  key(e, cx) {
    return handleKey(this, e, cx);
  }

  clickRow(row, e, cx) {
    this.tr.line("input", { click: row.key, count: e.click_count ?? 1, mode: this.mode, scope: this.scope });
    this.focusHere(cx);
    const list = this.list();
    if (!list) return;
    // A section's header folds it (its rows hide, its count stays).
    if (row.kind === "header") {
      list.toggleSection(row.section.id);
      cx.notify();
      return;
    }
    if (row.kind === "dir") {
      list.select(row);
      list.toggleFold(row);
    } else if (e.click_count >= 2) this.edit(row, cx);
    else if (this.handedOff(row)) this.bringBack(row, cx);
    else if (!list.isSelected(row) || !liveView(viewIn(this.tab())) || !diffPane(this.tab())) this.select(row, cx);
    cx.notify();
  }

  hoverRow(key, hovered, cx) {
    if (hovered) this.hover = key;
    else if (this.hover === key) this.hover = null;
    else return;
    cx.notify();
  }

  // ---- view -----------------------------------------------------------------

  // What the list draws now, for the trace (Tracer.drew).
  traceFields() {
    const list = this.list();
    const body = this.mode === "log"
      ? (this.history.commits.length ? "content" : this.history.loading ? (this.loads.shown() ? "loading-text" : "blank") : "empty-state")
      : this.mode === "filelog" ? (this.fileLog?.commits.length ? "content" : this.fileLog?.loading ? (this.loads.shown() ? "loading-text" : "blank") : "empty-state")
      : this.mode === "notes" ? (this.notes().length ? "content" : "empty-state")
      : list?.rows.length ? "content" : list ? "empty-state" : this.loads.busy() ? "loading-text" : "empty-state";
    return {
      tab: this.tab(),
      mode: this.mode,
      focused: this.handle.is_focused() || Boolean(this.typing) || this.filtering,
      viaApp: Boolean(this.viaApp),
      body,
      spinner: this.loads.shown(),
      header: this.mode === "files" ? `${this.work?.status.scope ?? "-"} ${this.work?.files() ?? 0} files` : this.mode,
      selected: list?.row()?.key ?? null,
    };
  }

  // The copy as a snapshot has it (telemetry.js): no commit message.
  traceState() {
    const tab = this.tab();
    const v = viewIn(tab);
    return {
      mode: this.mode,
      scope: this.scope,
      selected: this.list()?.row()?.key ?? null,
      view: v ? { path: v.path, section: v.section, seq: v.seq, showing: v.showing, empty: Boolean(v.empty) } : null,
      shown: this.place.shown(),
      focused: this.showsFocus(),
      ctx: this.ctx?.key ?? null,
      loads: this.loads.names(),
      opening: this.opening ?? null,
      committing: this.committing || 0,
      leaving: Boolean(this.leaving),
      handoff: handoffIn(tab),
      editor: liveEditor(tab),
      diffPane: diffPane(tab)?.pane ?? null,
      error: this.error ?? null,
    };
  }

  render(cx) {
    return this.tr.render(() => this.draw(cx));
  }

  draw(cx) {
    if (this.stale()) this.kick();
    const t = theme();
    const focused = this.showsFocus();
    const notes = this.notes();
    const mode = MODES[this.mode];
    this.tr.drew(() => this.traceFields());
    return this.place
      .frame(v_flex().id("gitview").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13), t, focused)
      .track_focus(this.handle)
      .on_mouse_down("left", (_e, cx) => { this.focusHere(cx); cx.notify(); })
      .on_size_change((size, cx) => {
        // Window px into the px the header's limits are written in (see scroller.js).
        const z = Number(settings()?.zoom);
        const width = size.width / (Number.isFinite(z) && z > 0 ? z : 1);
        if (width === this.width) return;
        this.width = width;
        cx.notify();
      })
      .on_key_down((e, cx) => {
        if (this.menu) return; // an open menu (viewbar.js) has the keys
        const said = this.flash.at; // (a message the key itself sets stays)
        if (this.typing) {
          if (e.key !== "escape") return;
          this.handle.focus(); // esc leaves the commit message
        } else if (this.filtering) {
          // The field types; enter keeps the filter (its `submit`), esc drops it.
          if (e.key !== "escape") return;
          this.clearFilter(cx);
        } else if (!this.key(e, cx)) return;
        this.tr.line("input", { key: e.key, mode: this.mode, scope: this.scope, row: this.list()?.row()?.key ?? null });
        if (this.flash.at === said) this.flash.clear();
        cx.stop_propagation();
        cx.notify();
      })
      .child(mode.header(this, t, notes))
      .children(this.reviewBars(t))
      .children([mode.bar?.(this, t)].filter(Boolean))
      .child(mode.body(this, t, focused, notes))
      .children([mode.under?.(this, t)].filter(Boolean))
      .child(footer(t, { flash: this.flash.text, chips: chipsFor(this), width: this.width, onKeys: () => showKeys(this) }));
  }
}

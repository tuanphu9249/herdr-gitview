// gitview's diff pane: a full-height mod pane at the tab's right edge, left
// of the file list (the Changes panel), or the left half of cmd-g's gitview
// tab. Props: {tab} (or {space, own} in the gitview tab; placement.js holds
// what differs). It shows what the
// list put in shared "gitview.views"[tab] (shared.js): the diff as gitview's
// TUI draws it, with review notes under their lines.
//
// Keys (KEYS below; `?` shows them all): j/k (arrows, wheel, click) move
// the cursor; v or a drag selects; a writes a note on the selection (enter
// saves, esc cancels; in Diff, in Blame and, with words selected by the
// mouse, in a Markdown Preview: notes.js); enter opens nvim at the cursor (on a fold: unfolds);
// s/u/x stage, unstage, discard the file; J/K next/previous file of the
// list; m Diff, Preview (markdown, images, SVGs: preview.js) or Blame
// (blame.js); in Blame b blames the file before the line's commit, enter opens
// that commit's files in the list; | side by side
// (a pane 900 px wide or more: sidebyside.js; < and > move the border of the
// two columns, = makes them equal, a drag does too: split.js); z wraps long
// lines or cuts them at the edge (wrap.js); / searches the diff as you type
// (search.js; enter keeps it, n and N step through the matches); w hides
// whitespace changes; p sends the notes; esc clears. The wrap and the border
// are kept for the next pane in shared "gitview.diffWrap" (on unless false) and
// "gitview.diffSplit" (the old column's share, a number). Commands: `gitview-diff.key:<key>`, `gitview-diff.note:<text>`,
// `gitview-diff.drag:<line>:<line>`, `gitview-diff.close`.

import { View, div } from "gpui-kit";
import { v_flex, InputState, TextareaState } from "gpui-base";
import { exec, focused, props, setShared, settings, shared, spaces, theme, window } from "herdr";
import { Tracer, run } from "./telemetry.js";
import { gv, message } from "./engine.js";
import { diffArgs, isDark, isFolderFile, noteIsOn, noteScope, sameFile, sameShown } from "./model.js";
import { allowed, confirmDiscard, sendNotes, takeDiscard } from "./actions.js";
import { addNote, answerIn, ask, blameOn, cursorIn, diffSide, diffWs, liveView, notesKey, notesOf, previewOff, removeNotes, setBlameOn, setCursor, setDiffSide, setDiffWs, setPreviewOff, viewIn } from "./shared.js";
import { diffPane } from "./layout.js";
import { Flash, Loads, commandLoop, debounced, keyEvent, keyName, takeKeyboard } from "./modkit.js";
import { panePlacement } from "./placement.js";
import { anchorOf, placeNotes, scopeKey, withQuote } from "./reviewmode.js";
import { addComment, evaluateFile, removeComment, reviewIn, reviewOn } from "./reviewstore.js";
import { editorLabel, knowEditor, openNvim } from "./nvim.js";
import { Scroller } from "./scroller.js";
import { unzoom } from "./zoom.js";
import { diffHeader, footer } from "./chrome.js";
import { actionFor, chipsOf, toggleKeys } from "./keymap.js";
import { loadPreview, notesStrip, previewBody, previewKind } from "./preview.js";
import { linkChoice, linkPrompt, openCommand } from "./links.js";
import * as diffs from "./diffview.js";
import { beforeSpec, blameArgs, blameKey, blameRows, blameSpec } from "./blame.js";
import { blameInfo, renderBlameRow } from "./blameview.js";
import { NOTE_SCOPE, blameDisplay, blameNote, blameNotes, blameWhy, fileNote, markColour, previewNotes, previewWhy, selectionNote } from "./notes.js";
import { MIN_WIDTH, indexOf, newSide, pairRows, placeMap, rowsOf } from "./sidebyside.js";
import { HALF, clampShare, columnWidths, dragShare, splitKey, stepShare } from "./split.js";
import { TEXT_SIZE, cellsIn, pageRows } from "./wrap.js";
import { countLine, findIn, firstFrom, inOrder, stepFrom } from "./search.js";
import { searchBar } from "./searchbar.js";

const EMPTY = { rows: [] };
// One column's width (px) before the probe measures it (JetBrains Mono at
// 12 px); replaced by the measured value on the first draw.
const COL_FALLBACK = 7;
// Room after the widest line, in columns (the sideways range's "+ pad").
const PAD_COLS = 2;

// The ways to show a file, as the header's switch names them.
const MODE_OPTIONS = {
  diff: { id: "diff", label: "Diff", icon: "diff" },
  preview: { id: "preview", label: "Preview", icon: "eye" },
  blame: { id: "blame", label: "Blame", icon: "blame" },
};

// While the next file's diff is on its way (the old one still shows) the keys
// that act on what shows wait for it (do nothing).
// Keys that move: in Blame they move its lines.
const moving = (run) => (v, cx) => (v.inPreview() ? v.flash.set("that works in Diff: m switches") : v.ready() ? run(v, cx) : null);
const diffShown = (v) => !v.notDiff();
// Keys of the diff only (search, wrap, the border): in Preview and Blame they say so.
const inDiff = (run) => (v, cx) => (v.notDiff() ? v.flash.set("that works in Diff: m switches") : v.ready() ? run(v, cx) : null);
// The wrap and the columns' border, as other panes left them (shared).
const wrapPref = () => shared("gitview.diffWrap") !== false;
const splitPref = () => clampShare(shared("gitview.diffSplit"));
const blaming = (v) => v.inBlame();
// The tab is a review's (this fork): notes are its comments.
const reviewing = (v) => reviewOn(v.tab());

// The pane's keys (keymap.js): the handling, the footer's keycaps and the
// keys card.
export const KEYS = [
  { caps: ["j", "k"], label: "move", on: { j: moving((v) => v.line(1)), down: moving((v) => v.line(1)), k: moving((v) => v.line(-1)), up: moving((v) => v.line(-1)) } },
  { caps: ["pageup", "pagedown"], label: "a page", on: { pagedown: moving((v) => v.line(v.page(1))), space: moving((v) => v.line(v.page(1))), pageup: moving((v) => v.line(-v.page(-1))) } },
  { caps: ["g", "G"], label: "top / bottom", on: { g: moving((v) => v.line(-Infinity)), home: moving((v) => v.line(-Infinity)), G: moving((v) => v.line(Infinity)), end: moving((v) => v.line(Infinity)) } },
  // Main's sideways scroll (#26), while long lines are cut (z) in the inline
  // layout; wrapped, the lines fit and these keys do nothing.
  { caps: ["h", "l"], label: "scroll sideways", when: (v) => v.sidewaysOn(), on: { h: inDiff((v) => v.sideways(-1)), left: inDiff((v) => v.sideways(-1)), l: inDiff((v) => v.sideways(1)), right: inDiff((v) => v.sideways(1)) } },
  { caps: ["S"], label: "submit the review", rank: 0.5, when: reviewing, on: { S: (v, cx) => v.askReview("review-submit", cx) } },
  { caps: ["s"], label: "stage", rank: 1, on: { s: (v, cx) => v.act("stage", cx) } },
  { caps: ["u"], label: "unstage", rank: 2, on: { u: (v, cx) => v.act("unstage", cx) } },
  { caps: ["m"], label: (v) => v.modes().join(" / "), rank: 4, when: (v) => v.modes().length > 1, on: { m: (v, cx) => v.cycleMode(cx) } },
  { caps: ["b"], label: "blame before this change", rank: 4.5, when: blaming, on: { b: (v, cx) => v.blameBefore(cx) } },
  { caps: ["v"], label: "select", rank: 5, when: (v) => diffShown(v) || blaming(v), on: { v: (v) => v.selectKey() } },
  { caps: ["a"], label: (v) => (v.inPreview() ? (v.pvSel ? "note on the selection" : "note on the file") : "note"), rank: 6, when: (v) => diffShown(v) || blaming(v) || v.markdownPreview(), on: { a: (v) => (v.ready() ? v.annotate() : null) } },
  { caps: ["enter"], label: (v) => (v.inBlame() ? "this commit's files" : editorLabel(v.view?.root, v.view?.on)), rank: 3, on: { enter: (v, cx) => v.enterKey(cx), e: (v, cx) => v.edit(null, cx) } },
  { caps: ["J", "K"], label: "next / previous file", rank: 7, on: { J: (v, cx) => v.nextFile(1, cx), K: (v, cx) => v.nextFile(-1, cx) } },
  { caps: ["|"], label: "side by side", rank: 7.5, when: diffShown, on: { "|": (v, cx) => v.toggleSide(cx) } },
  { caps: ["w"], label: "hide whitespace changes", rank: 7.6, when: diffShown, on: { w: (v, cx) => v.toggleWs(cx) } },
  { caps: ["/"], label: "search", rank: 6.5, when: diffShown, on: { "/": inDiff((v, cx) => v.openSearch(cx)) } },
  { caps: ["n", "N"], label: "next / previous match", rank: 6.6, when: (v) => diffShown(v) && Boolean(v.query), on: { n: inDiff((v, cx) => v.nextMatch(1, cx)), N: inDiff((v, cx) => v.nextMatch(-1, cx)) } },
  { caps: ["z"], label: (v) => (v.wrap ? "cut long lines" : "wrap long lines"), rank: 7.7, when: diffShown, on: { z: inDiff((v, cx) => v.toggleWrap(cx)) } },
  { caps: ["<", ">"], label: "move the column border", rank: 7.8, when: (v) => diffShown(v) && v.sbs(), on: { "<": inDiff((v, cx) => v.moveSplit(-1, cx)), ">": inDiff((v, cx) => v.moveSplit(1, cx)) } },
  { caps: ["="], label: "columns equal", rank: 7.9, when: (v) => diffShown(v) && v.sbs(), on: { "=": inDiff((v, cx) => v.moveSplit(0, cx)) } },
  { caps: ["x"], label: "discard", rank: 8, on: { x: (v, cx) => v.act("discard", cx) } },
  { caps: ["X"], label: "dismiss the review", rank: 8.9, when: reviewing, on: { X: (v, cx) => v.askReview("review-dismiss", cx) } },
  { caps: ["p"], label: "send notes", rank: 9, when: (v) => !reviewing(v), on: { p: (v, cx) => v.send(cx) } },
  { caps: ["r"], label: "reload", on: { r: (v, cx) => v.reload(cx) } },
  { caps: ["escape"], label: (v) => (v.blameTrail.length && v.banchor === null ? "back to the later blame" : v.query && diffShown(v) ? "clear the search" : "clear the selection"), on: { escape: (v, cx) => v.escape(cx) } },
  { caps: ["escape"], label: "back", rank: 4.6, when: (v) => v.inBlame() && v.blameTrail.length > 0, on: {} },
  { caps: ["?"], label: "all keys", on: { "?": (v) => toggleKeys("gitview: the diff pane", [{ title: "Diff pane", table: KEYS }], v) } },
];
const NOTE_KEYS = [{ caps: ["enter"], label: "save the note", rank: 1, on: {} }, { caps: ["escape"], label: "cancel", rank: 2, on: {} }];

// A pane with no file says so only after this long (ms).
const EMPTY_AFTER_MS = 300;

// The "side by side needs a wider pane" line was said in this app run (all copies).
let toldNarrow = false;

const OLD_ENGINE = "the Committed view needs a newer herdr-gitview binary (its diff can't end at HEAD): run herdr-app/install.sh";
const OLD_ENGINE_WS = "hiding whitespace changes needs a newer herdr-gitview binary: run herdr-app/install.sh";

export default class GitDiff extends View {
  init(_props, cx) {
    this.tr = new Tracer("pane", () => {
      const tab = this.tab();
      return { tab, space: spaces().find((s) => s.tabs.some((t) => t.id === tab))?.id ?? null };
    }, () => ({ ...this.traceFields(), loads: this.loads.names(), cursor: this.cursor, error: this.diff?.error ?? null }));
    this.tr.start(cx);
    this.place = panePlacement(props()); // props(): read here only (placement.js)
    this.handle = cx.focus_handle();
    this.scroll = new Scroller("gitview-diff-rows", { horizontal: true });
    this.col = COL_FALLBACK; // one column's width (px), until the probe measures it
    this.maxCols = 0; // the widest row in display columns (from the diff data)
    this.composer = TextareaState.new({ placeholder: "Note for the agent", rows: 3 });
    this.composer.on("submit", (_e, cx) => this.saveNote(this.composer.value(), cx));
    this.view = null; // what's shown (a view from the list), null: nothing
    // "No file selected" shows after a moment, not at once: a pane that opens
    // with its list gets its first file in a few frames, and the line would flash.
    this.bornAt = Date.now();
    cx.spawn(async (cx) => { await cx.sleep(EMPTY_AFTER_MS + 20); cx.notify(); });
    this.reviewAdopted = 0; // the review's `adopted`, as last seen (reviewsession.js)
    this.seq = 0; // the stored view's seq and showing, as last seen
    this.showing = 0;
    this.diff = EMPTY;
    this.cursor = 0;
    this.anchor = null;
    this.dragging = false;
    this.unfold = false;
    this.side = diffSide(); // side by side wanted (shared: kept for the next pane); sbs() says whether it shows
    this.ws = diffWs(); // whitespace changes hidden
    this.wrap = wrapPref(); // long lines wrap (shared: kept for the next pane)
    this.split = splitPref(); // the old column's share of the width side by side (shared)
    this.splitDrag = null; // {x, share}: the border is being dragged
    // Search in the diff (search.js): `query` is what is typed; `found` the
    // matches in this.diff (made when the query or the diff changes, never on a
    // draw); `cur` the current one; `order` the matches in reading order in the
    // layout shown.
    this.searchInput = InputState.new({ placeholder: "Search the diff" });
    this.searchOpen = false; // the bar shows (typing, or a search kept)
    this.searching = false; // ... and its field has the keys
    this.query = "";
    this.found = null;
    this.cur = null;
    this.order = null;
    this.searchInput.on("change", (_e, cx) => this.setQuery(this.searchInput.value(), cx));
    this.searchInput.on("submit", (_e, cx) => this.keepSearch(cx));
    this.searchInput.on("focus", (_e, cx) => { this.searching = true; cx.notify(); });
    this.searchInput.on("blur", (_e, cx) => { this.searching = false; cx.notify(); });
    this.saidNarrow = false; // said once that the pane is too narrow for two columns
    this.width = shared("gitview.paneWidth") ?? 0; // the last pane's: a new pane lays out right away
    this.preview = null; // {view, kind, …} (preview.js), or {view, failed}
    // Blame (blame.js): shown when the person chose it (shared: kept for the
    // next pane) and the file can be blamed.
    this.blameMode = blameOn();
    this.blame = null; // {key, data, rows, commits} | {key, refused} | {key, error}
    this.blameAt = null; // {rev, path}: "before this change" asked, null: the file as the view has it
    this.blameTrail = []; // [{at, cursor}]: where `b` came from, for esc
    this.bscroll = new Scroller("gitview-blame-rows");
    this.bcursor = 0; // the blame's cursor line (0-based)
    this.banchor = null; // where a selection of blame lines began (0-based), null: none
    this.bdragging = false;
    this.blameShown = null; // {rows, key, display}: Blame's rows with the notes, measured
    this.pvSel = null; // the Preview's selection: {range, text} (kept until a new one, esc or a note: Herdr reports null when a button is clicked)
    this.link = null; // a link of the Preview waiting for `o`: {url, text: its line in the footer}
    this.pvPicked = null; // the note picked in the Preview's strip (its mark is stronger)
    this.diffView = null; // the view `diff` is of
    this.lastBody = null; // "diff" | "preview": what the body showed last
    this.switchedAt = 0; // another file was asked for (the old body dims after 150 ms)
    this.cursorKick = debounced(cx, 250, () => this.publishNow());
    this.cursorMoved = false; // the person moved the cursor in this file
    this.dark = isDark(theme().background);
    this.flash = new Flash(cx);
    this.loads = new Loads((m) => this.flash.set(m));
    // What render notices (a new view, a theme switch) loads from here.
    this.kick = debounced(cx, 0, (cx) => this.sync(cx));
    this.sync(cx);
    commandLoop(cx, { tr: this.tr, loads: this.loads, flash: this.flash, name: "gitview-diff", before: (cx) => this.sync(cx), handle: (c, cx) => this.command(c, cx) });
  }

  tab() {
    return this.place.tab();
  }

  // This copy's pane (null: not yet in the app's lists).
  myPane() {
    return diffPane(this.tab())?.pane ?? null;
  }

  // The keys here: the handle when the app's focus is on this pane, else
  // the app's focus first (one focus shows).
  focusHere(cx) {
    if (this.myPane() && focused()?.pane === this.myPane()) this.handle.focus();
    else this.focusPane(cx);
  }

  // The keyboard and the app's focus together.
  focusPane(cx) {
    const me = this.myPane();
    if (me) run("pane.focus", { pane: me });
    takeKeyboard(this, cx);
  }

  // The space of this pane's tab.
  space() {
    const tab = this.tab();
    return spaces().find((s) => s.tabs.some((x) => x.id === tab))?.id ?? null;
  }

  // ---- what to show -----------------------------------------------------------

  // A new view from the list (J/K here ask it), or a theme switch: same file
  // keeps the cursor, another starts at its first change (or at the note
  // the list jumped to). The view's `showing` says whether another file was
  // shown since (the list moved on and back while this pane wasn't drawn):
  // then this one starts afresh too.
  sync(cx) {
    this.loads.panesClosed(cx); // Loads.revive
    if (isDark(theme().background) !== this.dark) {
      this.dark = !this.dark;
      this.reload(cx);
    }
    // Another pane's toggles (shared; a new pane reads them in init).
    if (diffWs() !== this.ws) {
      this.ws = !this.ws;
      if (this.view) this.loadDiff(cx, { keep: true, quiet: true });
    }
    if (diffSide() !== this.side) {
      const was = this.sbs();
      this.side = !this.side;
      this.layoutChanged(was, cx);
    }
    // Another pane's wrap or border (not while this pane drags it).
    if (wrapPref() !== this.wrap) {
      this.keepCursorOnScreen();
      this.wrap = !this.wrap;
    }
    if (!this.splitDrag && splitPref() !== this.split) {
      this.keepCursorOnScreen();
      this.split = splitPref();
    }
    if (blameOn() !== this.blameMode) {
      this.blameMode = blameOn();
      if (this.wantsBlame()) this.loadBlame(cx);
    }
    // The review's comments arrived (or were read again): the shown diff's
    // notes are looked at.
    const adopted = reviewIn(this.tab())?.adopted ?? 0;
    if (adopted !== this.reviewAdopted) {
      this.reviewAdopted = adopted;
      if (this.diffView && sameFile(this.diffView, this.view)) this.reviewLook(this.diffView, this.diff);
    }
    const stored = viewIn(this.tab());
    if ((stored?.seq ?? 0) === this.seq) return;
    const fresh = (stored?.showing ?? 0) !== this.showing;
    this.seq = stored?.seq ?? 0;
    this.showing = stored?.showing ?? 0;
    if (stored?.focus) this.focusPane(cx); // the click-back from nvim: the keys are the diff's
    const view = liveView(stored);
    const same = !fresh && sameFile(view, this.view);
    // The same file written again (the list's j on the last row, a refresh):
    // load again only when its change did (the counts) or a line was asked.
    const changed = !same || view.line || !sameShown(view, this.view);
    this.view = view;
    if (!same) {
      // Another file: the old body stays until the new one is here (dimmed
      // after 150 ms); what belongs to the old rows goes now.
      this.cursorMoved = false;
      this.anchor = null;
      this.unfold = false;
      this.pendingNote = null;
      this.banchor = null;
      this.pvSel = null;
      this.pvPicked = null;
      this.blameAt = null;
      this.blameTrail = [];
      this.switchedAt = Date.now();
      cx.spawn(async (cx) => { await cx.sleep(160); cx.notify(); });
    }
    if (!view) return;
    knowEditor(view.root, view.on, cx);
    // The list is the one that watches the repo: it writes the view again
    // when the file's rev moves, and this loads again then.
    if (changed) {
      this.loadDiff(cx, { keep: same && !view.line, line: view.line, quiet: same });
      if (this.wantsPreview()) this.loadPreview(cx, { quiet: same });
      if (this.wantsBlame()) this.loadBlame(cx, { quiet: same });
    }
  }

  // The shown file again (the repo changed): no spinner.
  reload(cx) {
    if (!this.view) return;
    this.loadDiff(cx, { keep: true, quiet: true });
    if (this.wantsPreview()) this.loadPreview(cx, { quiet: true });
    if (this.wantsBlame()) this.loadBlame(cx, { quiet: true });
  }

  // ---- preview ------------------------------------------------------------------

  // The shown file previews, and the person didn't switch its kind to
  // Diff (kept in shared gitview.previewOff, so a new pane, after nvim say,
  // keeps it).
  wantsPreview() {
    const kind = previewKind(this.view);
    return Boolean(kind) && !previewOff().includes(kind);
  }

  // The mode, decided from the file's path before anything loads: Preview,
  // unless it can't show this file (then the diff, with the reason).
  inPreview() {
    return !this.inBlame() && this.wantsPreview() && !(this.preview?.failed && sameFile(this.preview.view, this.view));
  }

  // Preview or Blame: what the diff's own keys and switches can't act on.
  notDiff() {
    return this.inPreview() || this.inBlame();
  }

  // What the body shows is of the shown file (else the old one still shows).
  ready() {
    if (this.inBlame()) return this.blameReady();
    return this.inPreview() ? Boolean(this.preview && !this.preview.failed && sameFile(this.preview.view, this.view)) : sameFile(this.diffView, this.view);
  }

  // What it can't show (too big, not there, a failed read) falls back to
  // Diff, with the reason in the footer.
  loadPreview(cx, { quiet = false } = {}) {
    this.loads.latest(cx, "preview", async () => {
      const view = this.view;
      if (!view) return;
      try {
        const had = this.preview && !this.preview.failed && sameFile(this.preview.view, view) ? this.preview : null;
        const p = await loadPreview(view, had);
        if (!sameFile(this.view, view) || (had && p.same)) return;
        this.preview = { ...p, view };
        if (!p.same) this.pvSel = null; // its offsets were of the text before
        this.lastBody = "preview";
        this.publishCursor();
      } catch (e) {
        if (!sameFile(this.view, view)) return;
        this.preview = { view, failed: true };
        this.flash.set(message(e));
      }
    }, { quiet });
  }

  // The Preview shows Markdown (it takes notes on selected words).
  markdownPreview() {
    return this.inPreview() && previewKind(this.view) === "markdown";
  }

  // The notes the Preview lists and marks (notes.js previewNotes), of the file
  // it shows. A review's are made again only when they or the text changed.
  previewNotesNow() {
    const p = this.preview;
    if (!p || p.failed || p.kind !== "markdown" || p.deleted) return [];
    const file = p.view.path;
    const rec = reviewOn(this.tab()) ? reviewIn(this.tab()) : null;
    if (rec) {
      const key = [rec.rev, rec.adopted ?? 0, p.text, file];
      if (!this.pnotesKey || key.some((k, i) => k !== this.pnotesKey[i])) {
        this.pnotes = previewNotes({ file, text: p.text, comments: rec.comments });
        this.pnotesKey = key;
      }
      return this.pnotes;
    }
    const key = this.notesKey();
    return key ? previewNotes({ file, text: p.text, plain: notesOf(key), worktree: p.side === "worktree" }) : [];
  }

  // The Preview with its notes: marks on their words, the composer above the
  // text, the notes under it. A click on a note picks it (its mark gets stronger).
  previewBodyNow(t, ctx) {
    const notes = this.previewNotesNow();
    const uiFont = settings().ui_font ?? "Geist";
    return previewBody(this.preview, {
      t, uiFont, narrow: this.width < 560,
      marks: notes.filter((n) => n.from !== null).map((n) => ({ start: n.from, end: n.to, color: markColour(t, this.dark, n.id === this.pvPicked) })),
      onSelect: (s, cx) => this.pvSelect(s, cx),
      onLink: (url, cx) => this.pvLink(url, cx),
      top: this.pendingNoteFor("preview") ? diffs.renderRow({ composer: true }, { t, uiFont, composer: this.composer, pending: this.pendingNote }) : null,
      strip: notes.length
        ? notesStrip(notes, {
          t, uiFont, selected: this.pvPicked,
          onPick: (n, cx) => { this.pvPicked = this.pvPicked === n.id ? null : n.id; cx.notify(); },
          onDelete: (n, cx) => this.deleteNote(n, cx),
        })
        : null,
    });
  }

  // The ways to show the shown file, in the order `m` goes through them:
  // Preview (a file that has one) first, as it is where such a file opens,
  // then Diff, then Blame (a file that can be blamed).
  modes() {
    if (!this.view) return [];
    return [...(previewKind(this.view) ? ["preview"] : []), "diff", ...(blameSpec(this.view) ? ["blame"] : [])];
  }

  curMode() {
    return this.inBlame() ? "blame" : this.inPreview() ? "preview" : "diff";
  }

  cycleMode(cx) {
    const modes = this.modes();
    if (modes.length < 2) return this.flash.set("no other way to show this file");
    this.setShown(modes[(modes.indexOf(this.curMode()) + 1) % modes.length], cx);
  }

  // `m`, or the header's Diff | Preview | Blame. Preview and Diff are kept per
  // kind of file, for every pane (shared gitview.previewOff: Diff on a
  // markdown file keeps markdown files in Diff); Blame for every file, for every
  // pane (gitview.blame).
  setShown(mode, cx) {
    if (!this.modes().includes(mode)) return;
    const blame = mode === "blame";
    if (blame !== this.blameMode) {
      this.blameMode = blame;
      setBlameOn(blame);
      if (blame) this.loadBlame(cx);
    }
    if (!blame && previewKind(this.view)) this.togglePreview(cx, mode === "preview");
    this.pendingNote = null; // it sat in the other mode's body
    this.publishCursor();
  }

  togglePreview(cx, preview = !this.inPreview()) {
    const kind = previewKind(this.view);
    if (!kind) return this.flash.set("no preview for this file (markdown, images, SVGs have one)");
    setPreviewOff(kind, !preview);
    if (preview && !sameFile(this.preview?.view, this.view)) this.loadPreview(cx);
    else if (preview && this.preview?.failed) this.flash.set("can't preview this one: the diff shows");
    this.publishCursor();
  }

  // ---- blame ----------------------------------------------------------------------

  // Blame shows: it was chosen, and the file can be blamed.
  wantsBlame() {
    return this.blameMode && Boolean(this.blameNow());
  }

  inBlame() {
    return this.wantsBlame();
  }

  // What is blamed: "before this change" when asked, else the view's file.
  blameNow() {
    return this.blameAt ?? blameSpec(this.view);
  }

  blameKeyNow() {
    const spec = this.blameNow();
    return this.view && spec ? blameKey(this.view, spec) : null;
  }

  // The blame shown is the one of the shown file now.
  blameReady() {
    return Boolean(this.blame) && this.blame.key === this.blameKeyNow();
  }

  // The blame's lines and the commits they name, once it is loaded.
  blameLines() {
    return this.blameReady() && this.blame.rows ? this.blame : null;
  }

  // The engine's blame of the file (blame.js): a refusal (binary, too long) is
  // shown as the body's text, not an error.
  loadBlame(cx, { quiet = false } = {}) {
    this.loads.latest(cx, "blame", async () => {
      const view = this.view;
      const spec = this.blameNow();
      if (!view || !spec) return;
      const key = blameKey(view, spec);
      // The same file and revision (it changed meanwhile): its cursor stays.
      const where = JSON.stringify([view.root, view.on ?? null, view.section, view.commit ?? null, spec.path, spec.rev ?? null]);
      const was = this.blame?.rows && this.blame.where === where ? this.blame : null;
      let data;
      try {
        data = await gv(blameArgs(view, spec, { dark: this.dark }));
      } catch (e) {
        if (key === this.blameKeyNow()) this.blame = { key, error: message(e) };
        throw e;
      }
      if (key !== this.blameKeyNow()) return;
      if (data.refused) {
        this.blame = { key, refused: data.refused };
        return;
      }
      const rows = blameRows(data);
      this.blame = { key, where, data, rows, commits: data.commits, file: view.path };
      this.lastBody = "blame";
      // Reloaded (the file changed): the cursor stays on its line. A new file,
      // or a look before a change: the line the diff's cursor was on, else the
      // first change's, in the middle of the view.
      if (was?.rows) {
        this.bcursor = Math.min(this.bcursor, Math.max(0, rows.length - 1));
        if (this.banchor !== null) this.banchor = Math.min(this.banchor, Math.max(0, rows.length - 1));
      } else {
        const line = sameFile(this.diffView, view) && this.diff.rows.length ? this.lineAt(this.cursor) : view.line ?? this.diff.first_change ?? 1;
        this.bcursor = Math.min(Math.max(0, line - 1), Math.max(0, rows.length - 1));
        this.banchor = null;
        this.pendingNote = null;
        this.revealBlame(this.bcursor, { center: true });
      }
      this.publishCursor();
    }, { quiet });
  }

  // The body in Blame: the file's lines with their commits (the ones of the
  // file shown before while the new ones come), or why there are none. Notes
  // are cards under their lines, as in Diff (notes.js).
  blameBody(t, focused) {
    const b = this.blame;
    const ready = this.blameReady();
    const note = (text, color = t.dim) => div().flex_1().px(14).py(10).text_color(color).child(text);
    if (ready && b.refused) return note(`${b.refused}. m switches to the diff.`);
    if (ready && b.error) return note(`Couldn't blame: ${b.error}`, t.ansi1);
    if (!b?.rows) return note(this.loads.shown() ? "Loading blame…" : "");
    if (!b.rows.length) return note("Empty file");
    const notes = this.blameNotesNow();
    const after = this.pendingNoteFor("blame")?.after ?? -1;
    const sig = notes.map((n) => `${n.id}:${n.text.length}:${n.at}`).join();
    const shown = this.blameShown;
    if (!shown || shown.rows !== b.rows || shown.sig !== sig || shown.after !== after) {
      const display = blameDisplay(b.rows, notes, after);
      this.bscroll.measure(display.map((item) => (item.row ? diffs.ROW : diffs.rowSize(item))));
      this.blameShown = { rows: b.rows, sig, after, display };
    }
    const { display } = this.blameShown;
    if (this.pendingBReveal) {
      // Rows and their display places now agree: scroll to the one asked for.
      const r = this.pendingBReveal;
      this.pendingBReveal = null;
      this.bscroll.reveal(Math.max(0, display.findIndex((d) => d.row && d.index === r.row)) + (r.after ? 1 : 0), r);
    }
    const now = Date.now() / 1000;
    const uiFont = settings().ui_font ?? "Geist";
    const ctx = {
      t, commits: b.commits, cursor: this.bcursor, selection: this.blameSelection(), focused, now,
      onDown: (i, e, cx) => this.blameDown(i, e, cx),
      onMove: (i, cx) => this.blameOver(i, cx),
    };
    const cards = { t, uiFont, composer: this.composer, pending: this.pendingNote, onDeleteNote: (n, cx) => this.deleteNote(n, cx) };
    const before = this.blameTrail.length ? "esc: back" : null;
    return v_flex()
      .flex_1()
      .min_h(0)
      .font_family(settings().font_family ?? "JetBrains Mono")
      .text_size(12)
      .child(this.bscroll.view(t, (i) => (display[i].row ? renderBlameRow(display[i].row, ctx) : diffs.renderRow(display[i], cards))))
      .child(blameInfo(t, this.blameCommit(), now, { uiFont, before }));
  }

  // Scroll Blame to a line once its display rows are made (as the diff's
  // pendingReveal).
  revealBlame(row, opts = {}) {
    this.pendingBReveal = { row, ...opts };
  }

  // The lines selected in Blame, [first, last] (0-based), or null.
  blameSelection() {
    return this.banchor === null ? null : [Math.min(this.banchor, this.bcursor), Math.max(this.banchor, this.bcursor)];
  }

  // The notes Blame shows (notes.js blameNotes): a review's comments found
  // again by their code in any version; plain notes only on the working
  // tree's text. A review's are looked for again only when they or the lines changed.
  blameNotesNow() {
    const b = this.blame;
    if (!b?.rows) return [];
    const rec = reviewOn(this.tab()) ? reviewIn(this.tab()) : null;
    if (rec) {
      const key = [rec.rev, rec.adopted ?? 0, b.rows];
      if (!this.bnotesKey || key.some((k, i) => k !== this.bnotesKey[i])) {
        this.bnotes = blameNotes({ file: b.file, rows: b.rows, comments: rec.comments });
        this.bnotesKey = key;
      }
      return this.bnotes;
    }
    const key = this.notesKey();
    return key ? blameNotes({ file: b.file, rows: b.rows, plain: notesOf(key), worktree: !this.blameNow()?.rev }) : [];
  }

  // The commit of the cursor's line.
  blameCommit() {
    const b = this.blameLines();
    const row = b?.rows[this.bcursor];
    return row ? b.commits[row.c] : null;
  }

  // `b`: the file as it was before the cursor line's commit, the later blame
  // kept for esc.
  blameBefore(cx) {
    const c = this.blameCommit();
    if (!c) return;
    const spec = beforeSpec(c);
    if (!spec) return this.flash.set(c.boundary ? "that line is from the first commit: nothing before it" : "no earlier version of that line");
    this.blameTrail.push({ at: this.blameAt, cursor: this.bcursor });
    this.blameAt = spec;
    this.loadBlame(cx);
  }

  // esc in Blame: back to the blame it came from; else it clears the selection.
  escape(cx) {
    if (this.query && !this.notDiff()) return this.clearSearch(cx); // a kept search goes before the selection
    if (this.inBlame() && this.banchor !== null) {
      this.banchor = null; // the selection goes first, then the way back
      return;
    }
    const back = this.blameTrail.pop();
    if (!back) {
      this.anchor = null;
      this.pvSel = null;
      this.pvPicked = null;
      return;
    }
    this.blameAt = back.at;
    this.bcursor = back.cursor;
    this.loadBlame(cx);
  }

  // enter on a line: its commit's files, in the list (as History opens one).
  openBlamedCommit(cx) {
    const c = this.blameCommit();
    if (!c) return;
    if (c.uncommitted) return this.flash.set("not committed yet: no commit to open");
    this.askList(cx, "commit", this.view, null, this.tab(), { commit: { sha: c.sha, short: c.short, subject: c.subject } });
  }

  // A click on a line selects it (a drag, or shift-click, more of them); a
  // second click opens its commit.
  blameDown(i, e, cx) {
    this.focusHere(cx);
    this.flash.clear();
    this.bcursor = i;
    if (e.click_count >= 2) {
      this.banchor = null;
      this.openBlamedCommit(cx);
    } else {
      if (!e.modifiers?.shift || this.banchor === null) this.banchor = i;
      this.bdragging = true;
    }
    this.publishCursor();
    cx.notify();
  }

  blameOver(i, cx) {
    if (!this.bdragging || this.bcursor === i) return;
    this.bcursor = i;
    cx.notify();
  }

  // The shown view's diff, one load at a time: asked again meanwhile (the
  // repo changed again, another view), it loads once more afterwards, with
  // the asks merged (`keep`: the cursor stays; else it goes to `line`, or
  // the first change).
  // `quiet`: no spinner (a reload of the same file).
  // A reload of the same rows asks `--unless` their hash: when nothing
  // changed the engine says {same}, and nothing is parsed or redrawn.
  loadDiff(cx, { keep, line = null, quiet = false }) {
    const asked = this.asked;
    this.asked = asked ? { keep: asked.keep && keep, line: line ?? asked.line } : { keep, line };
    this.loads.latest(cx, "diff", async () => {
      const view = this.view;
      const { keep, line } = this.asked ?? { keep: true, line: null };
      this.asked = null;
      if (!view) return;
      // An untracked folder has no diff: nothing to ask, one line to say so.
      if (isFolderFile(view)) {
        this.diff = { rows: [], folder: true };
        this.refind();
        this.diffView = view;
        this.diffArgs = null;
        this.lastBody = "diff";
        return this.publishCursor();
      }
      const ignoreSpace = this.ws;
      const args = diffArgs(view, { dark: this.dark, unfold: this.unfold, ignoreSpace });
      const again = keep && !line && sameFile(this.diffView, view) && JSON.stringify(args) === this.diffArgs;
      let diff;
      try {
        diff = await gv(again && this.diff.hash ? diffArgs(view, { dark: this.dark, unfold: this.unfold, ignoreSpace, unless: this.diff.hash }) : args);
        // An engine from before `--to head` ignores it and shows the base
        // against the working tree: not what this view says. Say so (and
        // the same for `--ignore-all-space`).
        if (view.to && !diff.same && diff.to !== view.to) throw new Error(OLD_ENGINE);
        if (ignoreSpace && !diff.same && !diff.ignore_all_space) throw new Error(OLD_ENGINE_WS);
        // The rows shown are still right; the cursor record follows the
        // file anyway (back from another file's Preview, the same diff).
        if (diff.same) return this.publishCursor();
        this.diffArgs = JSON.stringify(args);
      } catch (e) {
        if (sameFile(this.view, view) && !sameFile(this.diffView, view)) {
          this.resetScroll(); // another file (its load failed): don't keep the old one's sideways offset
          this.diff = { rows: [], error: message(e) }; // said in the body, after the flash too
          this.refind();
          this.diffView = view;
        }
        throw e;
      }
      if (!sameFile(this.view, view)) return;
      const another = !sameFile(this.diffView, view);
      // The same file again (an agent's edit, unfold): the cursor, the
      // selection's anchor and the view stay on their lines, not on their
      // row numbers, which move when lines come or go above them.
      const keepLines = keep && !line && !another ? { cursor: this.lineKey(this.cursor), anchor: this.lineKey(this.anchor), offset: this.rowOffset(this.cursor) } : null;
      this.diff = diff;
      this.diffView = view;
      this.lastBody = "diff";
      this.reviewLook(view, diff);
      const n = diff.rows.length;
      if (line || !keep || another) {
        const at = line ? diff.rows.findIndex((r) => r.n === line) : diff.rows.findIndex((r) => r.k === "add" || r.k === "del");
        this.cursor = Math.max(0, at);
        if (another) this.resetScroll();
        this.pendingReveal = { row: this.cursor, center: true }; // once `display` has these rows
      } else if (keepLines) {
        const at = this.rowOf(keepLines.cursor);
        if (at >= 0) {
          this.cursor = at;
          if (keepLines.offset !== null) this.pendingAnchor = { row: at, offset: keepLines.offset };
        }
        if (this.anchor !== null) this.anchor = Math.max(0, this.rowOf(keepLines.anchor));
      }
      this.cursor = Math.min(this.cursor, Math.max(0, n - 1));
      if (this.anchor !== null) this.anchor = Math.min(this.anchor, Math.max(0, n - 1));
      // Side by side the cursor stands on a display row's own engine row.
      this.cursor = this.snap(this.cursor);
      if (this.anchor !== null) this.anchor = this.snap(this.anchor);
      this.refind(); // a search runs again on the new rows (an unfold, a reload)
      this.publishCursor();
    });
  }

  // Row i as a line: its new-side number, else its old side's (null: a
  // fold, nothing).
  lineKey(i) {
    const r = i === null ? null : this.rowFor(i);
    return r ? (r.n ? { n: r.n } : r.o ? { o: r.o } : null) : null;
  }

  // The engine row the cursor on display row `i` is about: its new side's
  // when side by side (the line a note or the editor means), else row i.
  rowFor(i) {
    const it = this.sbs() ? this.pairs().find((p) => p.index === i) : null;
    return it?.pair ? it.pair.right ?? it.pair.left : this.diff.rows[i];
  }

  // The row of that line in the diff now; a line that went: the nearest.
  rowOf(key) {
    if (!key) return -1;
    const rows = this.diff.rows;
    const exact = rows.findIndex((r) => (key.n ? r.n === key.n : r.o === key.o));
    if (exact >= 0 || !key.n) return exact;
    let best = -1;
    rows.forEach((r, i) => { if (r.n && (best < 0 || Math.abs(r.n - key.n) < Math.abs(rows[best].n - key.n))) best = i; });
    return best;
  }

  // How far row i is below the top of the view (px), null when not drawn.
  rowOffset(i) {
    const at = this.display?.findIndex((d) => d.index === i) ?? -1;
    return at >= 0 && this.scroll.offsets[at] !== undefined ? this.scroll.offsets[at] - this.scroll.top : null;
  }

  // The line under row i (a deleted line: the next line that's there).
  lineAt(i) {
    const rows = this.diff.rows;
    const own = this.sbs() ? newSide(this.pairs(), i) : null;
    if (own !== null && rows[own]?.n) return rows[own].n;
    for (let j = i; j < rows.length; j++) if (rows[j]?.n) return rows[j].n;
    for (let j = i; j >= 0; j--) if (rows[j]?.n) return rows[j].n;
    return this.diff.first_change ?? 1;
  }

  // Where the cursor is, for the list's Enter (the file and its line;
  // `preview`: the pane shows the Preview, then Enter opens line 1 unless
  // the cursor was moved). At most every 250 ms: a held j is one write,
  // not thirty (every shared write renders every mod).
  publishCursor() {
    this.cursorKick();
  }

  publishNow() {
    const v = this.view;
    const tab = this.tab();
    const preview = this.inPreview();
    const blame = this.inBlame();
    if (!v || !tab || !this.ready() || (!this.diff.rows.length && !preview && !blame)) return;
    const line = blame ? this.bcursor + 1 : preview && !this.cursorMoved ? 1 : this.lineAt(this.cursor);
    const was = cursorIn(tab);
    if (was && was.line === line && was.preview === preview && sameFile(was, v)) return;
    setCursor(tab, { root: v.root, on: v.on, path: v.path, section: v.section, commit: v.commit, line, preview });
  }

  // ---- side by side and whitespace -------------------------------------------------

  // The pane's width in the px a script writes (layout px: on_size_change
  // converts it as it arrives, zoom.js unzoom).
  scriptWidth() {
    return this.width;
  }

  // Main's sideways scroll is on while long lines are cut (z) and the diff
  // shows inline (main has no side by side); wrapped, the lines fit.
  sidewaysOn() {
    return !this.wrap && !this.sbs();
  }

  // Whether the diff shows in two columns now: wanted, and the pane wide
  // enough (sidebyside.js MIN_WIDTH); else inline.
  sbs() {
    return this.side && this.scriptWidth() >= MIN_WIDTH;
  }

  // The display rows of this diff side by side (made once per diff).
  pairs() {
    if (this.pairsOf !== this.diff) {
      this.pairsOf = this.diff;
      this.pairsList = pairRows(this.diff.rows);
    }
    return this.pairsList;
  }

  // The engine row a cursor on row `i` is kept on in the layout shown now.
  snap(i) {
    return this.sbs() ? indexOf(this.pairs(), i) ?? i : i;
  }

  // `|`, or the header's button.
  toggleSide(cx) {
    if (this.notDiff()) return this.flash.set("that works in Diff: m switches");
    const was = this.sbs();
    this.side = !this.side;
    setDiffSide(this.side);
    this.saidNarrow = false;
    if (this.side && this.scriptWidth() < MIN_WIDTH) this.sayNarrow();
    this.layoutChanged(was, cx);
  }

  // Said when the person turns side by side on (`|`), and once in an app run
  // at most (module state: every copy shares it): the pane has no room for two
  // columns. A pane that opens or is resized never says it by itself.
  sayNarrow() {
    if (this.saidNarrow || toldNarrow) return;
    this.saidNarrow = true;
    toldNarrow = true;
    this.flash.set(`side by side needs a pane ${MIN_WIDTH} px wide: showing inline`);
  }

  // The layout (inline or two columns) may have changed (the toggle, the
  // pane's width, another pane's choice): the cursor and the selection go to
  // rows the new layout has, and the cursor stays where it is on the screen.
  layoutChanged(was, cx) {
    const now = this.sbs();
    if (now === was) return;
    const offset = this.rowOffset(this.cursor);
    const items = this.pairs();
    // Leaving two columns: on the new side's row (the line the cursor meant).
    const own = (i) => (now ? this.snap(i) : items.find((p) => p.index === i)?.ri ?? i);
    this.cursor = own(this.cursor);
    if (this.anchor !== null) this.anchor = own(this.anchor);
    if (offset !== null) this.pendingAnchor = { row: this.cursor, offset };
    // The note being written sat in the other layout's rows.
    if (this.pendingNoteFor("diff")) {
      this.pendingNote = null;
      this.focusHere(cx);
    }
    this.publishCursor();
  }

  // ---- wrap, the border of the columns -------------------------------------------

  // How many cells a line holds in each column now (wrap.js): {inline}, or
  // {left, right} side by side; null with the wrap off.
  wrapPlan() {
    if (!this.wrap) return null;
    const width = this.scriptWidth();
    if (!this.sbs()) return { inline: cellsIn(width) };
    const [left, right] = columnWidths(width, this.split);
    return { left: cellsIn(left), right: cellsIn(right) };
  }

  // The two columns' widths in px side by side (the rows use these), else null.
  columns() {
    if (!this.sbs()) return null;
    const [left, right] = columnWidths(this.scriptWidth(), this.split);
    return { left, right };
  }

  // The rows are about to change height (the wrap, the width, the border): the
  // cursor row stays where it is on the screen (draw puts it back).
  keepCursorOnScreen() {
    const offset = this.rowOffset(this.cursor);
    if (offset !== null) this.pendingAnchor = { row: this.cursor, offset };
  }

  // `z`: long lines wrap, or are cut at the edge as before; kept for the next pane.
  toggleWrap(cx) {
    this.keepCursorOnScreen();
    this.wrap = !this.wrap;
    this.scroll.setHorizontal(this.sidewaysOn());
    setShared("gitview.diffWrap", this.wrap);
    this.flash.set(this.wrap ? "long lines wrap (z cuts them at the edge)" : "long lines are cut at the edge (z wraps them)");
  }

  // `<`, `>` (one step) and `=` (half and half: dir 0).
  moveSplit(dir, cx) {
    if (!this.sbs()) return this.flash.set(this.side ? `the border needs a pane ${MIN_WIDTH} px wide` : "the border is for side by side (|)");
    const share = dir === 0 ? HALF : stepShare(this.split, dir);
    this.setSplit(share, true);
    this.flash.set(`old column ${Math.round(share * 100)}%, new ${Math.round((1 - share) * 100)}% (= makes them equal)`);
  }

  setSplit(share, save) {
    if (share !== this.split) {
      this.keepCursorOnScreen();
      this.split = share;
    }
    if (save) setShared("gitview.diffSplit", share);
  }

  // A press on the border of a row (diffview.js): a drag begins; a double click
  // makes the columns equal.
  splitDown(e, cx) {
    this.focusHere(cx);
    if (e.click_count >= 2) {
      this.splitDrag = null;
      this.setSplit(HALF, true);
    } else this.splitDrag = { x: e.position.x, share: this.split };
    cx.notify();
  }

  // The pointer, anywhere in the window, while the border is held. A move that
  // reports no left button means the release happened outside the window.
  splitMove(e, cx) {
    const drag = this.splitDrag;
    if (!drag) return;
    if (e.pressed_button !== "left") return this.splitEnd(cx);
    const share = dragShare(drag.share, unzoom(e.position.x - drag.x), this.scriptWidth());
    if (share === this.split) return;
    this.setSplit(share, false);
    cx.notify();
  }

  // The release: the border is kept for the next pane (one shared write).
  splitEnd(cx) {
    if (!this.splitDrag) return;
    this.splitDrag = null;
    this.setSplit(this.split, true);
    cx.notify();
  }

  // ---- search ---------------------------------------------------------------------

  // `/`: the bar's field, with the keys in it.
  openSearch(cx) {
    this.searchOpen = true;
    cx.notify();
    // The field is drawn only while the bar is open: a focus before its first
    // frame goes nowhere (as the list's filter found), so the focus comes after
    // the frame, and once more for a slow one.
    cx.spawn(async (cx) => {
      for (const wait of [30, 120]) {
        await cx.sleep(wait);
        if (!this.searchOpen || this.searching) return;
        this.searchInput.focus();
        cx.notify();
      }
    });
  }

  // What the field holds changed: the matches again, and the view goes to the
  // first one at or after the cursor row.
  setQuery(query, cx) {
    if (query === this.query) return;
    this.query = query;
    this.refind();
    const { list, place } = this.matchOrder();
    const at = firstFrom(list, place, this.cursor);
    if (list.length) this.showMatch(list[at < 0 ? 0 : at]);
    cx.notify();
  }

  // The matches in this.diff for the query: made when the query or the diff
  // changes. The current match stays on its place, else it is the first at or
  // after the cursor; the view does not move.
  refind() {
    this.found = this.query ? findIn(this.diff.rows, this.query) : null;
    this.order = null;
    this.cur = null;
    if (!this.found?.list.length) return;
    const { list, place } = this.matchOrder();
    const at = firstFrom(list, place, this.cursor);
    this.cur = list[at < 0 ? 0 : at];
  }

  // The matches in reading order in the layout shown, with the display row of
  // each engine row: made again when the matches or the layout change.
  matchOrder() {
    const pairs = this.sbs() ? this.pairs() : null;
    const o = this.order;
    if (o && o.found === this.found && o.pairs === pairs) return o;
    const rows = pairs ? placeMap(pairs) : null;
    const place = rows ? (r) => rows.get(r) ?? r : (r) => r;
    this.order = { found: this.found, pairs, place, list: this.found ? inOrder(this.found.list, place) : [] };
    return this.order;
  }

  // The cursor goes to a match; the view follows (in the middle when it was
  // off the screen).
  showMatch(m) {
    const { place } = this.matchOrder();
    const at = place(m.row);
    this.cur = m;
    this.cursor = at;
    this.cursorMoved = true;
    const box = this.rowBox(at);
    const seen = box && box.top >= 0 && box.top + box.height <= this.scroll.height;
    this.pendingReveal = seen ? null : { row: at, center: true };
    this.publishCursor();
  }

  // `n` and `N`: the next and the previous match, round the ends.
  nextMatch(dir, cx) {
    if (!this.query) return this.flash.set("no search yet: / starts one");
    const { list, place } = this.matchOrder();
    if (!list.length) return this.flash.set("no match");
    const { index, wrapped } = stepFrom(list, place, this.cursor, this.cur, dir);
    this.showMatch(list[index]);
    if (wrapped) this.flash.set(dir > 0 ? "no more matches: back at the first one" : "no earlier matches: at the last one");
  }

  // enter in the field: the search stays, the keys go back to the pane. An
  // empty field is no search.
  keepSearch(cx) {
    if (!this.query) return this.clearSearch(cx);
    this.searching = false;
    this.focusHere(cx);
    cx.notify();
  }

  // esc: no search, the bar goes, the keys are the pane's.
  clearSearch(cx) {
    this.query = "";
    this.found = null;
    this.cur = null;
    this.order = null;
    this.searchOpen = false;
    this.searching = false;
    this.searchInput.set_value("");
    this.focusHere(cx);
    cx.notify();
  }

  // Where row `i` is in the view: {top (px from the view's top), height}, null
  // when it is not in the display.
  rowBox(i) {
    const at = this.display?.findIndex((d) => d.index === i) ?? -1;
    return at >= 0 && this.scroll.offsets[at] !== undefined ? { top: this.scroll.offsets[at] - this.scroll.top, height: this.scroll.sizes[at] } : null;
  }

  // `w`, or the header's button: whitespace-only changes out of the diff
  // (the engine's `--ignore-all-space`); kept for the next pane.
  toggleWs(cx) {
    if (this.notDiff()) return this.flash.set("that works in Diff: m switches");
    this.ws = !this.ws;
    setDiffWs(this.ws);
    this.flash.set(this.ws ? "whitespace changes are hidden (w shows them)" : "whitespace changes are shown");
    if (this.view) this.loadDiff(cx, { keep: true });
  }

  // ---- moving -------------------------------------------------------------------

  line(delta) {
    if (this.inBlame()) return this.blameLine(delta);
    const n = this.diff.rows.length;
    if (!n) return;
    this.cursorMoved = true;
    if (this.sbs()) {
      // One display row at a time (a removed row and the added one beside it are one).
      const items = this.pairs();
      const at = Math.max(0, items.findIndex((p) => p.index === this.cursor));
      this.cursor = items[Math.min(items.length - 1, Math.max(0, at + delta))].index;
    } else this.cursor = Math.min(n - 1, Math.max(0, this.cursor + delta));
    this.pendingReveal = { row: this.cursor, margin: diffs.ROW * 2 };
    this.publishCursor();
  }

  blameLine(delta) {
    const n = this.blame?.rows?.length ?? 0;
    if (!this.blameReady() || !n) return;
    this.bcursor = Math.min(n - 1, Math.max(0, this.bcursor + delta));
    this.revealBlame(this.bcursor, { margin: diffs.ROW * 2 });
    this.publishCursor();
  }

  // h/l and ←/→: scroll the rows sideways by 4 columns a press (the cursor
  // stays on its line; only the view moves). on_key_down redraws after a
  // handled key, so this one doesn't notify.
  // Only while sidewaysOn (wrapped lines fit: nothing to reach).
  sideways(dir) {
    if (!this.sidewaysOn()) return;
    this.scroll.scrollBy(dir * 4 * this.col);
  }

  // Another file is now shown: start vertical and sideways scroll at the
  // top-left. Used by both the success and the error path of loadDiff.
  resetScroll() {
    this.scroll.top = 0;
    this.scroll.resetX();
  }

  // The sideways content width, from the data: the widest row's display
  // columns plus room, at one column's width. Redraws when it changed.
  sizeContent(cx) {
    if (this.scroll.setContent((this.maxCols + PAD_COLS) * this.col)) cx?.notify();
  }

  // One column's measured width (px), from the probe: on a font, size or
  // zoom change it re-sizes the content and redraws.
  setColumn(col, cx) {
    if (!(col > 0) || col === this.col) return;
    this.col = col;
    this.sizeContent(cx);
  }

  // J/K: the next or previous file of the list.
  // Presses before the list answered are dropped: each would ask "next"
  // from the same file (one ask slot), so holding J moved one file anyway.
  // (Bounded as the wait is: a dropped exec never gets to `done`.)
  nextFile(delta, cx) {
    if (!this.view || Date.now() - (this.stepping ?? 0) < 6000) return;
    this.stepping = Date.now();
    this.askList(cx, delta > 0 ? "next" : "prev", this.view, () => (this.stepping = 0));
  }

  // ---- actions --------------------------------------------------------------

  // The rows a page moves: the ones that fit in the view (two rows of it stay
  // as they were), up (`dir` -1) or down. Wrapped rows are taller, so fewer.
  page(dir = 1) {
    const height = (this.inBlame() ? this.bscroll.height : this.scroll.height) || 360;
    const rows = Math.max(1, Math.floor(height / diffs.ROW) - 2);
    const at = this.inBlame() ? -1 : this.display?.findIndex((d) => d.index === this.cursor) ?? -1;
    return at < 0 ? rows : pageRows(this.scroll.sizes, (i) => this.display[i].index !== undefined, at, dir, height - diffs.ROW * 2);
  }

  // enter: on a fold unfolds it; else nvim (from Preview: at line 1, or
  // where the cursor was moved to in Diff).
  enterKey(cx) {
    if (this.inBlame()) return this.openBlamedCommit(cx);
    if (this.inPreview()) return this.edit(this.cursorMoved ? null : 1, cx);
    if (this.diff.rows[this.cursor]?.k === "fold") return this.unfoldAll(cx);
    this.edit(null, cx);
  }

  edit(line = null, cx = null) {
    const v = this.view;
    if (!v) return;
    if (v.kind === "deleted") return this.flash.set(`${v.path} is deleted`);
    const o = { root: v.root, on: v.on, path: v.path, line: line ?? (this.inBlame() ? this.bcursor + 1 : this.lineAt(this.cursor)), tab: this.tab(), space: this.space(), view: v, closeDiff: this.place.closesForHerdrNvim };
    // In a task of its own: the editor it starts is looked for a moment after.
    if (cx) cx.spawn(async (cx) => openNvim({ ...o, cx }));
    else openNvim(o);
  }

  // s / u / x on the shown file (x asks first).
  act(op, cx) {
    const v = this.view;
    if (!v || v.commit) return;
    if (!allowed(op, v.section)) return this.flash.set(`can't ${op} it: it's ${v.scope}`);
    if (op === "discard" && isFolderFile(v)) return this.flash.set("discarding a whole untracked folder is not done from here");
    if (op === "discard") confirmDiscard("gitview-diff", v.path, { view: v, tab: this.tab() });
    else this.askList(cx, op, v);
  }

  // s/u/x and J/K: the tab's list (the one writer of its view) does them
  // (gitview.ask) and writes the view they lead to. Until it answers (5 s
  // at most) this counts as loading, so the next key acts on that view.
  askList(cx, op, v, done = null, tab = this.tab(), extra = {}) {
    if (!tab) return done?.();
    const seq = ask(tab, op, v, extra);
    this.loads.run(cx, op, async (cx) => {
      try {
        for (let i = 0; i < 50 && (answerIn(tab)?.seq ?? 0) < seq; i++) await cx.sleep(100);
        const a = answerIn(tab);
        if (a?.seq === seq && a.msg) this.flash.set(a.msg);
        this.sync(cx);
      } finally {
        done?.();
      }
    });
  }

  // (Not `close`: the app calls that one when the pane goes.)
  closePane() {
    const pane = diffPane(this.tab());
    if (pane) run("pane.close", { pane: pane.pane });
  }

  // ---- notes ----------------------------------------------------------------

  notesKey() {
    return this.view ? notesKey(this.view.on, this.view.root) : null;
  }

  selection() {
    return this.anchor === null ? null : [Math.min(this.anchor, this.cursor), Math.max(this.anchor, this.cursor)];
  }

  // The note being written, if it is for `mode`'s body (a note written in
  // Diff has no `mode`).
  pendingNoteFor(mode) {
    return this.pendingNote && (this.pendingNote.mode ?? "diff") === mode ? this.pendingNote : null;
  }

  // `v`: Diff and Blame start or end a selection of lines; in a Preview the
  // words are selected with the mouse.
  selectKey() {
    if (this.inPreview()) return this.flash.set("select words with the mouse, then a");
    if (!this.ready()) return;
    if (this.inBlame()) this.banchor = this.banchor === null ? this.bcursor : null;
    else this.anchor = this.anchor === null ? this.cursor : null;
  }

  // `a`, in Diff, Blame and a Markdown Preview. In Diff a note is about the
  // staged or unstaged side, a commit, or the Committed section (model.js
  // noteScope); not the Branch view's.
  annotate() {
    const v = this.view;
    if (!v) return;
    if (this.inBlame()) return this.annotateBlame();
    if (this.inPreview()) return this.annotatePreview();
    if (reviewOn(this.tab())) return this.annotateReview(v);
    const scope = noteScope(v);
    if (!scope) return this.flash.set("no notes in the Branch view: they go on a commit, the Committed files, or staged and unstaged changes");
    const [a, b] = this.selection() ?? [this.cursor, this.cursor];
    const at = this.sbs() ? rowsOf(this.pairs(), a, b) : Array.from({ length: b - a + 1 }, (_, k) => a + k);
    const range = diffs.noteRangeOf(this.diff, at);
    if (!range) return this.flash.set("select some code to note (v or drag)");
    // A committed note says which side its numbers are of (removed lines: the old one).
    const side = scope.commit || scope.range ? { side: diffs.noteSideOf(this.diff, at) } : {};
    this.pendingNote = { file: v.path, section: v.section, ...scope, ...side, ...range, after: b };
    this.composer.set_value("");
    this.composer.focus();
    this.pendingReveal = { row: b, margin: diffs.COMPOSER + 8, after: true };
  }

  // In a review a note can be written on any diff: on added, context and
  // removed lines (reviewmode.js anchorOf: removed lines only → the old side).
  annotateReview(v) {
    if (reviewIn(this.tab())?.phase !== "ready") return this.flash.set("the review is still loading: write the note in a moment");
    const [a, b] = this.selection() ?? [this.cursor, this.cursor];
    const at = this.sbs() ? rowsOf(this.pairs(), a, b) : Array.from({ length: b - a + 1 }, (_, k) => a + k);
    const anchor = anchorOf(v.path, at.map((i) => this.diff.rows[i]));
    if (!anchor) return this.flash.set("select some code to note (v or drag)");
    this.pendingNote = { review: true, anchor, scope: scopeKey(v), start: anchor.line, end: anchor.endLine ?? anchor.line, after: b };
    this.composer.set_value("");
    this.composer.focus();
    this.pendingReveal = { row: b, margin: diffs.COMPOSER + 8, after: true };
  }

  // Blame's `a`: a note on the selected lines (or the cursor's), the lines'
  // text as its code (notes.js). Plain gitview takes it on the working tree's
  // text only; a review on any version.
  annotateBlame() {
    const v = this.view;
    const spec = this.blameNow();
    const rows = this.blameLines()?.rows;
    if (!v || !spec || !rows) return;
    const tab = this.tab();
    const review = reviewOn(tab);
    const why = blameWhy({ review, ready: reviewIn(tab)?.phase === "ready", rev: spec.rev, before: Boolean(this.blameAt) });
    if (why) return this.flash.set(why);
    const [a, b] = this.blameSelection() ?? [this.bcursor, this.bcursor];
    const note = blameNote(v.path, rows, a, b);
    if (!note) return this.flash.set("select some lines to note (v or drag)");
    this.startNote(v, note, { mode: "blame", after: b }, review);
    this.revealBlame(b, { margin: diffs.COMPOSER + 8, after: true });
  }

  // The Preview's `a`: a note on the words selected with the mouse, else (and
  // it says so) on the whole file. Markdown on a version that takes notes only.
  annotatePreview() {
    const v = this.view;
    const p = this.preview;
    if (!v || !p || p.failed) return;
    const tab = this.tab();
    const review = reviewOn(tab);
    const why = previewWhy({ review, ready: reviewIn(tab)?.phase === "ready", kind: p.kind, deleted: p.deleted, side: p.side });
    if (why) return this.flash.set(why);
    let note = this.pvSel ? selectionNote(v.path, p.text, this.pvSel.range) : null;
    if (!note) {
      note = fileNote(v.path, p.text, { review });
      this.flash.set(this.pvSel ? "no words in that selection: the note is on the whole file" : "no words selected (drag over some): the note is on the whole file");
    }
    this.startNote(v, note, { mode: "preview" }, review);
  }

  // Opens the composer for `note` ({anchor, start, end, snippet, quote?}):
  // a review's comment, or a plain note (`cached` false: the working tree's
  // text; an untracked file stays in its section).
  startNote(v, note, where, review) {
    const quote = note.quote ?? "";
    this.pendingNote = review
      ? { ...where, review: true, anchor: note.anchor, scope: NOTE_SCOPE, start: note.start, end: note.end, quote }
      : { ...where, file: v.path, section: v.section === "untracked" ? "untracked" : "changes", cached: false, start: note.start, end: note.end, snippet: note.snippet, quote };
    this.composer.set_value("");
    this.composer.focus();
  }

  // The Preview's selection, from the app (null, when it clears or a button is
  // clicked, is left alone: the selection stays until a new one, esc or a note).
  pvSelect(selection, cx) {
    if (!selection?.range) return;
    this.pvSel = { range: selection.range, text: selection.text };
    cx.notify();
  }

  // A click on a link of the Preview opens nothing: the footer shows the whole
  // address and waits for `o` (links.js). The keyboard comes to the pane, so
  // that the key reaches it.
  pvLink(url, cx) {
    const choice = linkChoice(url);
    this.focusHere(cx);
    if (!choice.open) {
      this.link = null;
      this.flash.set(choice.why);
    } else {
      this.link = { url: choice.url, text: linkPrompt(choice.url) };
      this.flash.set(this.link.text);
    }
    cx.notify();
  }

  // `o` while a link is waiting (and its line is still in the footer): open it
  // in the system browser, as one argument, no shell. Any other key cancels it.
  linkKey(k) {
    const link = this.link;
    this.link = null;
    if (!link) return false;
    const waiting = this.flash.text === link.text;
    if (waiting) this.flash.clear();
    if (k !== "o" || !waiting) return false;
    const open = openCommand(window()?.platform, link.url);
    if (!open) this.flash.set("this system has no way to open a link from here");
    else exec(open[0], open[1]).catch(() => this.flash.set("the link could not be opened"));
    return true;
  }

  deleteNote(n, cx) {
    if (n.review) removeComment(this.tab(), n.id);
    else removeNotes(this.notesKey(), [n.id]);
    cx.notify();
  }

  saveNote(value, cx) {
    const text = String(value ?? "").trim();
    const p = this.pendingNote;
    if (p?.review) {
      if (text) {
        const r = addComment(this.tab(), { body: withQuote(text, p.quote), anchor: p.anchor }, p.scope);
        if (!r.ok) this.flash.set(r.why);
      }
    } else if (p && text) {
      const where = { ...(p.commit ? { commit: p.commit } : {}), ...(p.range ? { range: p.range } : {}), ...(p.side ? { side: p.side } : {}) };
      addNote(this.notesKey(), { file: p.file, section: p.section, cached: p.cached, ...where, start: p.start, end: p.end, snippet: p.snippet, text, ...(p.quote ? { quote: p.quote } : {}) });
    }
    if (p && text) this.pvSel = null;
    this.pendingNote = null;
    this.anchor = null;
    this.banchor = null;
    this.focusHere(cx);
    cx.notify();
  }

  // `S` / `X`: the tab's list does it (it keeps the review), as for s/u/x.
  askReview(op, cx) {
    if (!reviewOn(this.tab())) return;
    this.askList(cx, op, this.view);
  }

  // The shown diff's rows, for the notes written on it (review mode): they
  // move with their code or turn outdated (reviewmode.js evaluate).
  reviewLook(view, diff) {
    const tab = this.tab();
    if (this.ws || diff.truncated || diff.binary || diff.error || reviewIn(tab)?.phase !== "ready") return;
    evaluateFile(tab, view.path, scopeKey(view), diff.rows);
  }

  send(cx) {
    if (reviewOn(this.tab())) return this.flash.set("in a review the notes go with Submit (S), not to an agent");
    const key = this.notesKey();
    const space = this.space();
    this.loads.run(cx, "send", async () => {
      if (!(await sendNotes(key, space))) this.flash.set("no notes yet: select lines (v or drag), then a");
    });
  }

  // ---- keys -----------------------------------------------------------------

  key(e, cx) {
    const k = splitKey(e) ?? keyName(e);
    if (!k) return false;
    if (this.searching) {
      // The field types; esc drops the search (enter's `submit` keeps it).
      if (k !== "escape") return false;
      this.clearSearch(cx);
      return true;
    }
    if (this.link && this.linkKey(k)) return true;
    if (this.pendingNote) {
      if (k !== "escape") return false; // the composer types
      this.pendingNote = null;
      this.focusHere(cx);
      return true;
    }
    const act = actionFor([KEYS], k);
    if (!act) return false;
    act(this, cx);
    return true;
  }

  unfoldAll(cx) {
    this.unfold = true;
    if (this.view) this.loadDiff(cx, { keep: true });
  }

  command(command, cx) {
    const [what, ...rest] = command.split(":");
    if (command === "focus") takeKeyboard(this, cx);
    else if (command === "close") this.closePane(); // the × button, for scripts
    else if (what === "discard") {
      // The file the person confirmed, through its tab's list (this copy
      // may be another tab's).
      const p = takeDiscard("gitview-diff", command);
      if (p) this.askList(cx, "discard", p.view, null, p.tab);
    } else if (what === "key") this.key(keyEvent(rest.join(":")), cx);
    else if (what === "drag") {
      // A mouse drag over new-side lines <a> to <b>, for scripts (in Blame: the lines).
      if (this.inBlame()) {
        const [x, y] = rest.map(Number).map((n) => n - 1);
        const last = (this.blameLines()?.rows.length ?? 0) - 1;
        if (!(x >= 0 && y >= 0 && x <= last && y <= last)) return this.flash.set(`no lines ${rest.join("-")}`);
        this.banchor = x;
        this.bcursor = y;
        return this.publishCursor();
      }
      const [a, b] = rest.map(Number).map((n) => this.diff.rows.findIndex((r) => r.n === n));
      if (a < 0 || b < 0) return this.flash.set(`no lines ${rest.join("-")}`);
      this.down(this.snap(a), { click_count: 1, modifiers: {} }, cx);
      this.over(this.snap(b), cx);
      this.up(cx);
    } else if (what === "note") {
      this.annotate();
      if (this.pendingNote) this.saveNote(rest.join(":"), cx);
    }
  }

  // ---- mouse ----------------------------------------------------------------

  down(index, e, cx) {
    this.focusHere(cx);
    this.flash.clear();
    if (this.diff.rows[index]?.k === "fold") return this.unfoldAll(cx);
    this.cursor = index;
    this.cursorMoved = true;
    if (e.click_count >= 2) {
      this.anchor = null;
      return this.edit(null, cx);
    }
    if (!e.modifiers?.shift) this.anchor = index;
    else if (this.anchor === null) this.anchor = index;
    this.dragging = true;
    this.publishCursor();
    cx.notify();
  }

  over(index, cx) {
    if (!this.dragging || this.cursor === index) return;
    this.cursor = index;
    cx.notify();
  }

  up(cx) {
    if (this.bdragging) {
      this.bdragging = false;
      if (this.banchor === this.bcursor) this.banchor = null; // a click, not a drag
      this.publishCursor();
      cx.notify();
      return;
    }
    if (!this.dragging) return;
    this.dragging = false;
    if (this.anchor === this.cursor) this.anchor = null; // a click, not a drag
    this.publishCursor();
    cx.notify();
  }

  // ---- view -----------------------------------------------------------------

  // The review's notes in `of`'s diff, made again only when the comments or
  // the diff changed (a render comes on every wheel tick).
  placedNotes(rec, of) {
    const key = [rec.rev, rec.adopted ?? 0, this.diff, of?.path ?? null];
    if (!this.placedKey || key.some((k, i) => k !== this.placedKey[i])) {
      this.placed = of ? placeNotes(rec.comments, of.path, this.diff.rows) : [];
      this.placedKey = key;
    }
    return this.placed;
  }

  // What a render notices, woken in the kick task (never work from render).
  renderLook() {
    if (this.reviewAdopted !== (reviewIn(this.tab())?.adopted ?? 0)) this.kick();
    if ((viewIn(this.tab())?.seq ?? 0) !== this.seq || isDark(theme().background) !== this.dark || this.loads.panesMoved() || diffSide() !== this.side || diffWs() !== this.ws || blameOn() !== this.blameMode || wrapPref() !== this.wrap || (!this.splitDrag && splitPref() !== this.split)) this.kick();
  }

  // What the body shows: {kind: "diff" | "preview" | null, old}: the shown
  // file's, or while it's on its way the one shown before (`old`).
  bodyNow() {
    if (this.inBlame()) return { kind: "blame", old: !this.blameReady() && Boolean(this.blame?.rows) };
    if (this.ready()) return { kind: this.inPreview() ? "preview" : "diff", old: false };
    return { kind: this.lastBody, old: true };
  }

  // What the pane draws now, for the trace (Tracer.drew).
  traceFields() {
    const v = this.view;
    const b = this.bodyNow();
    return {
      tab: this.tab(),
      focused: this.handle.is_focused(),
      ring: Boolean(this.myPane()) && focused()?.pane === this.myPane(),
      seq: this.seq,
      file: v ? `${v.section}:${v.path}${v.commit ? `@${v.commit.slice(0, 7)}` : ""}` : null,
      shown: viewIn(this.tab())?.path ?? null,
      body: !v ? "empty-state"
        : b.kind === "preview" ? "content"
        : b.kind === "blame" ? (this.blame?.rows?.length ? "content" : this.blame?.refused || this.blame?.error ? "empty-state" : "blank")
        : b.kind === "diff" ? (this.diff.rows.length ? "content" : this.diff.empty || this.diff.binary ? "empty-state" : "blank")
        : "blank",
      old: b.old,
      mode: this.curMode(),
      spinner: this.loads.shown(),
      header: v ? `${v.letter ?? ""} ${v.path} +${v.add ?? 0} -${v.del ?? 0} ${v.scope}` : "Diff",
      // The sideways scroll state (#26), so the e2e can watch it without
      // hashing frames: the offset, the range, and the viewport width (the
      // offset clamps at range - width, the tail at the right edge).
      offsetX: Math.round(this.scroll.left),
      rangeX: Math.round(this.scroll.range()),
      viewW: Math.round(this.scroll.vw),
    };
  }

  render(cx) {
    return this.tr.render(() => this.draw(cx));
  }

  draw(cx) {
    const t = theme();
    this.renderLook();
    const focused = this.handle.is_focused();
    const key = this.notesKey();
    // The body shows the shown file, or (just switched) the one before.
    const b = this.bodyNow();
    const of = b.old ? (b.kind === "preview" ? this.preview?.view : this.diffView) : this.view;
    // In a review: the review's comments, found again in this diff by their code.
    const tab = this.tab();
    const rec = reviewOn(tab) ? reviewIn(tab) : null;
    const notes = rec ? this.placedNotes(rec, of)
      // A note's card shows on what it was written on: the staged or unstaged side (notes
      // from before `cached` are the unstaged side's), the commit, or the range (model.js noteIsOn).
      : key && of ? notesOf(key).filter((n) => n.file === of.path && noteIsOn(n, of)) : [];
    // The display rows and their heights only when what they're made of
    // changed (a render comes on every wheel tick and any shared write).
    const pairs = this.sbs() ? this.pairs() : null;
    // The wrap (cells per line in each column) is part of what the heights are
    // made of: a new width or border that changes it measures the rows again.
    const plan = this.wrapPlan();
    // Sideways only while the lines are cut inline (sidewaysOn); wrap or two
    // columns turn it off and take the offset back to 0.
    this.scroll.setHorizontal(this.sidewaysOn());
    const dispKey = [this.diff, notes.map((n) => `${n.id}:${n.text.length}`).join(), this.pendingNoteFor("diff") ? this.pendingNote.after : -1, pairs, plan ? JSON.stringify(plan) : ""];
    if (!this.dispKey || dispKey.some((k, i) => k !== this.dispKey[i])) {
      this.display = diffs.displayRows(this.diff, notes, dispKey[2], pairs);
      this.scroll.measure(this.display.map((d) => diffs.rowSize(d, plan)));
      // The sideways range from the data: recomputed each time the diff
      // changes, so it shrinks after a reload or a smaller font too.
      this.maxCols = diffs.widestColumns(this.diff.rows);
      this.scroll.setContent((this.maxCols + PAD_COLS) * this.col);
      this.dispKey = dispKey;
    }
    if (this.pendingAnchor) {
      // The kept line back where it was on screen.
      const a = this.pendingAnchor;
      this.pendingAnchor = null;
      const at = this.display.findIndex((d) => d.index === a.row);
      if (at >= 0) {
        this.scroll.top = this.scroll.offsets[at] - a.offset;
        this.scroll.clamp();
      }
    }
    if (this.pendingReveal) {
      // Rows and their display places now agree: scroll to the one asked for.
      const r = this.pendingReveal;
      this.pendingReveal = null;
      const at = Math.max(0, this.display.findIndex((d) => d.index === r.row)) + (r.after ? 1 : 0);
      this.scroll.reveal(at, r);
    }
    const ctx = {
      t,
      cursor: this.cursor,
      selection: this.selection(),
      focused,
      composer: this.composer,
      pending: this.pendingNote,
      uiFont: settings().ui_font ?? "Geist",
      // Sideways scrolling: how far the text is pushed left (the tint,
      // selection and cursor bar stay in the visible width); null while it's
      // off (wrapped, or side by side).
      offsetX: this.scroll.horizontal ? this.scroll.left : null,
      onDown: (i, e, cx) => this.down(i, e, cx),
      onMove: (i, cx) => this.over(i, cx),
      onDeleteNote: (n, cx) => this.deleteNote(n, cx),
      wrap: plan,
      search: this.found && b.kind === "diff" ? { byRow: this.found.byRow, cur: this.cur } : null,
      split: this.columns(),
      onSplitDown: (e, cx) => this.splitDown(e, cx),
    };
    const display = this.display;
    const searchShown = this.searchOpen && Boolean(this.view) && !this.notDiff();
    const modes = this.modes();
    const body = (!this.view
      ? v_flex().flex_1().items_center().justify_center().gap(4).text_color(t.dim)
          .when(Date.now() - this.bornAt >= EMPTY_AFTER_MS, (e) => e
            .child(div().child("No file selected"))
            .child(div().text_size(12).child("Click a file in the gitview list.")))
      : b.kind === "preview"
        ? this.previewBodyNow(t, ctx)
        : b.kind === "blame"
        ? this.blameBody(t, focused)
        : b.kind === "diff"
      ? div()
          .flex_1()
          .min_h(0)
          .flex()
          .flex_col()
          .relative()
          .font_family(settings().font_family ?? "JetBrains Mono")
          .text_size(TEXT_SIZE)
          .on_window_mouse_move((e, cx) => this.splitMove(e, cx))
          .on_window_mouse_up("left", (_e, cx) => this.splitEnd(cx))
          .child(this.scroll.view(t, (i) => diffs.renderRow(display[i], ctx)))
          .child(diffs.columnProbe((col, cx) => this.setColumn(col, cx)))
          .when(Boolean(this.diff.error || this.diff.empty || this.diff.binary || this.diff.folder), (e) =>
            e.child(div().absolute().top(10).px(14).text_color(this.diff.error ? t.ansi1 : t.dim).child(this.diff.error ? `Couldn't load the diff: ${this.diff.error}` : this.diff.folder ? "Untracked folder: no diff. Its files are not listed." : this.diff.binary ? "Binary file" : "No text changes")),
          )
      : div().flex_1() // a new pane's first file, on its way
    ).when(b.old && Date.now() - this.switchedAt > 150, (e) => e.opacity(0.55));
    this.tr.drew(() => this.traceFields());
    return v_flex()
      .id("gitview-diff")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .on_mouse_down("left", (_e, cx) => { this.focusHere(cx); cx.notify(); })
      .on_mouse_up("left", (_e, cx) => this.up(cx))
      .on_size_change((size, cx) => {
        const width = unzoom(size.width);
        if (width === this.width) return;
        const was = this.sbs();
        this.keepCursorOnScreen(); // the wrap follows the width: the rows change height
        this.width = width;
        if (Math.abs((shared("gitview.paneWidth") ?? 0) - width) > 20) setShared("gitview.paneWidth", Math.round(width));
        if (this.scriptWidth() >= MIN_WIDTH) this.saidNarrow = false;
        this.layoutChanged(was, cx);
        cx.notify();
      })
      .on_key_down((e, cx) => {
        const said = this.flash.at; // (a message the key itself sets stays)
        if (!this.key(e, cx)) return;
        this.tr.line("input", { key: e.key, shift: Boolean(e.modifiers?.shift), file: this.view?.path ?? null, cursor: this.cursor });
        if (this.flash.at === said) this.flash.clear();
        cx.stop_propagation();
        cx.notify();
      })
      .child(diffHeader(t, this.view, {
        loading: this.loads.shown(),
        onClose: this.place.closeButton ? () => this.closePane() : null,
        modes: modes.length > 1 ? { options: modes.map((id) => MODE_OPTIONS[id]), current: this.curMode(), compact: this.width < 420, onPick: (id, cx) => { this.setShown(id, cx); cx.notify(); } } : null,
        toggles: [
          { id: "gitview-side", icon: "columns", on: this.sbs(), tip: this.side && !this.sbs() ? `Side by side is on, but the pane is under ${MIN_WIDTH} px: inline (|)` : "Side by side (|)", onPress: (cx) => { this.toggleSide(cx); cx.notify(); } },
          { id: "gitview-ws", icon: "whitespace", on: this.ws, tip: this.ws ? "Whitespace changes are hidden: show them (w)" : "Hide whitespace changes (w)", onPress: (cx) => { this.toggleWs(cx); cx.notify(); } },
        ],
        action: this.markdownPreview() && this.ready() && this.pvSel && !this.pendingNote
          ? { id: "gitview-preview-note", label: "Note", tip: "Write a note on the selected words (a)", onPress: (cx) => { this.annotate(); cx.notify(); } }
          : null,
        tags: [...(this.ws && this.width >= 420 && !this.inBlame() ? ["−whitespace"] : []), ...(this.inBlame() && this.blameAt ? [`before ${this.blameAt.rev.slice(0, 7)}`] : [])],
      }))
      .when(searchShown, (e) => {
        const order = this.matchOrder();
        const text = countLine({ query: this.query, total: order.list.length, at: Math.max(0, order.list.indexOf(this.cur)), capped: Boolean(this.found?.capped), folds: (this.found?.folds ?? 0) > 0 });
        return e.child(searchBar(t, { input: this.searchInput, text, typing: this.searching, onClear: (cx) => { this.clearSearch(cx); cx.notify(); } }));
      })
      .child(body)
      .child(footer(t, {
        flash: this.flash.text,
        chips: this.view ? chipsOf([this.pendingNote ? NOTE_KEYS : KEYS], this) : [], // nothing shown: no keys for it
        width: this.width,
        onKeys: (cx) => { KEYS.at(-1).on["?"](this, cx); },
        id: "gitview-diff-keys-button",
      }));
  }
}

# gitview

Review what your agents changed, stage it and commit it, without leaving
Herdr. gitview takes over the Changes panel: it lists the repo's changed
files (staged, unstaged, conflicts; flat or as a tree), and a click opens
the file's diff in a full-height pane beside it. Stage, unstage and discard
with a key or a button, commit from the panel, write review notes on lines
and send them to an agent, and press Enter to edit the file in nvim.

![gitview](preview.png)

## Adding it (for the app's agent)

Don't copy the folders: gitview needs its binary, and it edits the person's
layout (the Changes panel), which copying doesn't do. With the app open,
run its installer:

```sh
curl -fsSL https://raw.githubusercontent.com/ChmaraX/herdr-gitview/main/install.sh | sh -s -- --app
```

Tell the person first what it does:

- downloads the prebuilt `herdr-gitview` for this machine from the GitHub
  release, checked against its SHA-256 (macOS and Linux);
- runs programs (`git`, `hc`, `herdr-app`, an editor) and writes to the repo
  only when they stage, discard or commit; no network of its own (a space on
  another machine is reached through herdr-core);
- adds the gitview mods, adds `cmd-shift-g` and `cmd-g` where they are free,
  and points the layout's Changes panel at gitview (on one of Herdr's own
  layouts, a copy of it, which it switches to).

It needs git. Running the installer again upgrades; `--uninstall` takes all
of it out and brings back the stock Changes panel.

## What you see

- **The panel** (the layout's `changes` block), drawn like the stock one: a
  42px header with `uncommitted` (or `vs <base>`), the branch in `muted`, an
  `N notes` pill, a bordered `N files` pill with the `+A −D` totals, a
  spinner place that never moves anything, and from 340px wide tree/flat
  and history buttons.
- **The list**: section headers (Merge conflicts, Staged, Changes; in the
  Since view Committed, Staged, Changes, Untracked) with a count chip; 28px file rows with the status letter (M `blocked`, A/U
  `ansi2`, D `ansi1`, R `ansi4`), the folder in `dim`, the name, `+adds`
  `ansi2` and `−dels` `ansi1`. Hover `hover`, selected `selected`. On the
  hovered or selected row the counts give way to `+`, `−` and `↺` buttons; a
  hovered section header shows them for all its files. A check at each file
  row's right end is the viewed mark: filled on a viewed file (its row is
  dimmed), empty on the hovered or selected row. Tree mode adds folder
  rows (chevron, folder icon, file count), a folder holding one folder folded
  into it.
- **The bar under the header**: "3 of 12 viewed", the filter (a search
  button; its one-line field once `/` opened it) and the switch that hides
  the viewed files.
- **The commit row** (Since and Uncommitted views): a message box that grows
  to 8 lines and a button: "Commit staged", or "Commit all" with nothing
  staged.
- **The footer**: the view's most useful keys as keycaps (`[s] stage [u]
  unstage [⏎] nvim …`) and a `?` keycap for the keys card; a message replaces
  them for 5s. The commit row and the footer stay at the panel's bottom,
  also when the list is empty or loading.
- **History** (`l`): commits with subject, refs, short sha, age and author;
  a commit opens its files. Left of each commit the graph (this fork): its lane
  lines and node, a ring for a merge, a colour per lane from the theme's ANSI
  colours; refs are pills (the current branch in `accent`, tags `muted`, remote
  branches `dim`); the last row loads the next 500. **File history** (`H` on a
  file; this fork): the same rows without the graph, with "added", "deleted" or
  "renamed from …" under the row, 200 at a time. **Notes** (`n`): each note's
  `file:lines` and first line; a note on a committed change (this fork) adds
  the short sha, or `vs <base>` for the Committed files, in `dim`. Enter or a
  double click on a note of a commit opens that commit's files with the note's
  file at its lines (`esc` comes back to the notes); on a note of the Committed
  files it shows that file there, while the base and HEAD are the same.
- **The diff pane**, full height at the tab's right edge, just left of the
  panel: a header (status, path, `+a −d`, a scope tag: `staged`,
  `uncommitted`, `vs <base>` or `commit <sha>`, ×) and the diff in the
  terminal font: line numbers, syntax colors, inserts and deletes tinted
  `ansi2`/`ansi1` at 15% with changed words at 36%, unchanged runs folded
  (`▸ ⋯ N unchanged lines`). Two buttons in the header switch the layout:
  side by side (the old file in the left column, the new in the right, a fold
  across both; a pane under 900 px stays inline) and whitespace changes left
  out (`−whitespace` shows while it is on). The cursor line is a faint full-width band
  with a 2px bar; colors too dim on a tint are lifted to 3.5 contrast.
  Notes show as cards under their lines. A diff longer than 5,000 lines
  ends with "diff cut at 5,000 lines".
- **Preview**, for markdown, images, SVG and HTML: a `Diff | Preview`
  toggle in the header; markdown rendered, an image fitted, a changed image
  before | after side by side. A Markdown preview takes notes on selected
  words (this fork, `notes.js`): an accent **Note** pill in the header while
  words are selected, the composer (104 px) above the text, the marks as
  `highlight_range` (the theme's `ansi3` at 32 % or 45 %, 55 % or 70 % when
  picked), and a strip under the text (40 px rows, three before it scrolls)
  with the notes.
- **Blame** (this fork), for every file that is text: the toggle is
  `Diff | Blame` (`Diff | Preview | Blame` for a file that previews). A gutter
  of 218 px (short sha in `accent`, author in `muted`, age in `dim`) on the
  first line of each run of one commit, a faint band on every other run, the
  line number, the line in syntax colours. "not committed" in `dim` for lines
  nobody committed. Under the lines, the cursor line's commit in full. Side by
  side and whitespace are of the diff and don't show. Notes (this fork): `v`
  or a drag selects lines (the `selection` tint), the composer and the cards
  sit under the lines as in Diff (the rows are a display list, `blameDisplay`).
- **cmd-g's tab** "gitview": the diff on the left, the list on the right.
- **A review's tab** (this fork), "Review", opened by `local-review`: the same
  layout. Above the list's files the review bar (36 px high): "Review for `<session>` · `<title>`" (`foreground`), a `N notes`
  accent pill, a filled **Submit** and an outlined **Dismiss**. A line under it
  in `ansi1` when a save failed. Submit opens a form under the bar: two
  verdicts as a segmented switch (Approve, Request changes), a summary box of 3
  to 8 lines, **Send** and **Cancel**. When the review is not on (held in
  another tab, closed, no command) the bar is one line in `blocked`. In the notes
  view the notes come in groups under 26 px headers (General, Notes,
  Outdated); an outdated note shows up to 4 lines of its code in the mono font
  under its row. A note card of a removed-side note says "(removed)".
- **Dialogs**: "Discard changes?" (the app's confirm), "Send N notes to…"
  (the agents, this space's first), the keys card (`?`), and "Save them?"
  when an editor gitview started has unsaved changes.

## How it behaves

- **The panel follows the shown space**: the repo of the focused terminal's
  folder, else the space's. Focusing gitview's diff pane or herdr-nvim's
  nvim keeps the repo. It refreshes on a folder watch; a space on another
  machine is polled every 4s while gitview has the keys, else every 10s.
- **Browsing**: a click, `j`/`k` or the arrows select a file and its diff
  shows at once; the pane opens on the first file clicked and is reused.
  Between files the old diff stays (dimmed after 150ms) until the new one is
  there: the pane never blanks.
- **List keys**: `s` stage, `u` unstage, `x` discard (asks first) the row,
  folder or section; `enter` opens the file in the editor (on a folder:
  folds it); `h`/`←` and `→` fold and unfold; `t` flat or tree; `w` the next
  view (Since, Uncommitted, Branch, Committed); `H` the file's history
  (`esc` or `q` back; `enter`, `space` or a click shows a commit's diff); `e` marks the file viewed or
  not; `E` hides or shows the viewed files; `/` filters the files by path
  (every word, any order, any case; `enter` keeps the filter, `esc` clears
  it); `l` history (`a` all branches or this one, `w` the branch's own commits or
  all, `m` or the last row the next 500); `n` notes; `p` send notes; `c` the
  commit message (enter commits, shift-enter a new line, esc leaves it);
  `g`/`G` first and last; `r` refresh; `?` all keys. Chords with cmd, ctrl
  or alt are left to the app.
- **Diff pane keys**: `j`/`k`, page keys, `g`/`G`, the wheel and clicks move
  the cursor; `v` or a drag selects; `a` writes a note on the selection
  (on staged and unstaged diffs, on a commit's diff and on the Committed
  files, this fork; not in the Branch view. In Blame and a Markdown Preview
  too, on the working tree's text only, below); `s`/`u`/`x` act on the shown file; `J`/`K`
  the next or previous file (the list follows); `m` Diff or Preview; `|`
  inline or side by side; `w` hides or shows whitespace changes; `enter` the
  editor at the cursor's line; `esc` clears a kept search, then the selection.
  This fork adds, for the diff only (Preview and Blame say "that works in
  Diff"): `z` wraps long lines or cuts them at the edge (on by default;
  `wrap.js`); `/` opens a search field under the header and marks the matches
  as the person types, with "3 of 17" in the bar (`search.js`, `searchbar.js`);
  `enter` in the field keeps the search and gives the keys back, `n` and `N`
  go to the next and the previous match (round the ends, with a line in the
  footer), `esc` clears it; side by side `<` and `>` move the border of the two
  columns by 5 % and `=` makes them equal (`split.js`; a drag of the border
  does the same, a double click makes them equal). `<` and `>` arrive as shift
  with `,` and `.` (`split.js` splitKey). How the wrap and the search work:
  - A line is a count of cells. The pane has no text measuring call, so one
    cell is 12 px × 0.6 × 1.02 (JetBrains Mono, Geist Mono and Maple Mono are
    all 0.6 em wide; 2 % is in reserve). A column has its width minus 10 px, in
    cells. A wide character is two cells, a combining mark none, a tab four.
    The scroller gets each row's real height from this count (`rowSize` with
    the plan `{inline}` or `{left, right}`), so `j`/`k` still move by row and
    a page (`pageRows`) is the rows that fit. The gutter shows on the first
    line; the other lines start with a blank as wide as it. A row stops at 20
    lines and ends with `… (N more characters)`. A column with less than 4
    cells of room is not wrapped. In side by side the taller column sets the
    height of the row.
  - The search is plain text with smart case (all lower case: any case; an
    upper-case letter: exact), on the row's content, not the number or the sign.
    It runs when the query or the diff changes (a reload, an unfold), never in a
    draw. It keeps 5000 matches (the count then says "N+"). Folded lines are not
    searched; the count says "not in folded lines". Side by side a match in
    either column counts and its column is marked.
  - With the lines cut (`z`) and the diff inline, upstream's sideways scroll
    works: `h`/`l`, the arrows, shift+wheel and the bottom thumb (`Scroller`
    with `horizontal`, `sidewaysOn` in main.js). Wrapped, or side by side, it
    is off (`Scroller.setHorizontal(false)`): the keys do nothing, the thumb is
    gone and the offset goes back to 0.
  - Blame draws its own rows (`blameview.js`) with one line each: it does not
    wrap. A Markdown Preview is not the diff's rows: it does not use this.
  Diff, Preview (when the file has one) and Blame. In Blame `j`/`k`, page keys,
  `g`/`G`, the wheel and clicks move the cursor line; `enter` (or a double click)
  asks the list to open that line's commit (`gitview.ask` op `commit`, the list
  answers as History does); `b` blames the file before the line's commit (`esc`
  goes back, one step at a time; `esc` clears a selection of lines first);
  `v` and `a` select lines and note them (`annotateBlame`); `e` opens the
  editor at the line. Side by side the
  cursor steps over rows (a removed line and the added one beside it are one
  row), a note is about the new side's lines and sits under the row, full
  width.
- **Enter → the editor**, which takes the diff pane's place (as v1's diff
  pane became nvim):
  - the editor: herdr-nvim's nvim when it's installed; else an nvim already
    in the tab; else the one configured (`editor` in config.toml, `$VISUAL`,
    `$EDITOR`, nvim, vim, vi), started in a terminal in the diff's place;
    else the system's opener, in its own window; with no editor, a toast
    says what to install;
  - `:q` brings the diff back on that file with the keys on the list; the
    file's row shows `in nvim`, and a click on it brings the diff back too
    (herdr-nvim keeps the buffer; an nvim gitview started quits when clean);
  - moving to another file: herdr-nvim's pane makes way for the new diff
    (the daemon keeps unsaved edits); an nvim gitview started quits when
    clean and its place goes to the new diff, and stays with "editor has
    unsaved changes — stays open" when not; an editor gitview can't ask
    (vim) stays, and its diff comes when it quits;
  - in cmd-g's tab the diff stays, and the editor opens beside it.
- **Review mode** (this fork; `reviewmode.js`, `reviewstore.js`,
  `reviewclient.js`, `reviewsession.js`, `reviewbar.js`, the launcher mod
  `gitview-review`). `local-review open` runs `tab.new {name: "Review", mod:
  "gitview-review", props: {id, returnTab}}`. The launcher, the tab's only
  pane, reads the item through `local-review json get <id>` (the client in
  `reviewclient.js`, with an `exec` that tests replace), makes the tab's
  layout (`pane.split` the diff pane off itself, `json sidebar` the list at the
  right edge, then `pane.close` itself) and gives both panes `review` in their
  props. The tab gets a record in shared `gitview.reviews[<tab>]` (what the
  mods read; `isOwnTab` is true for it, so the Changes panel stays out):
  - **The list owns the review.** It takes the lease (`json lease`, every 5 s),
    reads the item (`json get`, with the hash), and saves: the pane and the
    notes view change the comments in the record (`rev` moves), the list's 300 ms
    timer sees `rev` ahead of `savedRev` and sends the whole list through `json
    comments --in <file>` (the file in the folder `json tmpdir` names). The
    reply, the list as stored, replaces the comments when nothing changed
    meanwhile. A failed save says so in the bar and runs again after 3 s; a list
    `local-review` refuses (`invalid`) is not sent again until it changes.
    Submit saves what is unsaved first, then `json submit`.
  - **The comparison** comes from the item's `review` object, matched to
    `lib/git.mjs buildDiff` of `local-review` (`viewPlan`): *staged* (HEAD vs
    index) is the Uncommitted view with the sections but Staged folded;
    *uncommitted* (HEAD vs working tree and untracked files) is the Uncommitted
    view; *last-commit* (HEAD~1 vs HEAD) is the files of the commit the item
    names (`head`); *branch* (merge-base of target and HEAD vs HEAD, the working
    tree left out) is the Committed view against `target`, as the review's own
    base (`reviewBase`; the person's base pick for the repo is not changed).
  - **Notes are comments.** `{id: c_<8 hex>, type: "comment", body, anchor: {file,
    side, line, endLine?, code}, outdated?, createdAt}`. `anchorOf` makes the
    anchor from the rows selected: removed rows only → side `old`, old line
    numbers; else side `new`, new numbers; `code` holds the rows with their
    signs (20 rows and 2,000 characters at most). `general` comments are kept
    and listed, not written by gitview. The pane draws a note where its code is
    found in the diff shown (`placeNotes`), so a note shows in any diff that
    holds its rows.
  - **Outdated.** A note remembers where it was written (`scopes`: the section,
    or `commit:<sha>`). When the diff of that scope is loaded for its file
    (`evaluate`), its code is searched for in order, signs left out, the
    nearest to its own line first: found elsewhere → it moves; not found →
    `outdated: true`; found again → not outdated. A note of unknown scope takes
    the scope of the first diff that holds it. Lines inside a fold and diffs
    with whitespace hidden or cut at 5,000 rows are not judged.
  - **Keys:** `S` and `X` in the list and the diff pane, only in a review (the
    pane asks the list: `gitview.ask` ops `review-submit`, `review-dismiss`).
    They were free in both key tables. `p` is off.
- **Views** (`views.js`): Since `<base>` (the default when the branch has a
  base other than itself; else Uncommitted), Uncommitted, Branch, Committed.
  Since is three calls composed in JS (`since.js`): the branch status (the
  base, HEAD, the totals of the merge-base to the working tree), `commit-files
  "<merge-base>..<HEAD>"` and the working tree's status, whose untracked files
  are a section of their own. Its sections are Committed (read only), Staged,
  Changes and Untracked; the engine's `changes` section is both of the last
  two (`engineSection`).
- **Viewed marks** (`viewed.js`): a mark is `[repo, machine, branch, base,
  section, path]` plus the file's stamp (`rev`; a Committed row's is the
  branch status's `rev` of the file, since its own `rev` is HEAD's sha). A new
  stamp is no mark. The 2,000 newest are kept in shared state.
- **Discard** asks first. From Changes it keeps a partly staged file's staged
  part.
- **Commit** commits what's staged, else everything (`git add -A`); with
  conflicts it refuses and changes nothing. A slow hook past 30s says "still
  running or timed out: check git log" and keeps the message.
- **Notes** are kept per repo until sent or deleted. Send places them in the
  agent's input as a bracketed paste (no clipboard), or submits them with
  shift-enter; a program without bracketed paste gets nothing and the dialog
  says why.
- **cmd-shift-g** shows the panel with the keys on the list, or hides it.
  Hiding it (also by the Changes or Files button) closes gitview's unit in
  the space: the diff panes, the herdr-nvim pane gitview handed a file to,
  and an editor gitview started (a clean one quits; unsaved changes ask Save,
  Discard or Cancel). Showing it again opens the selected file. **cmd-g**
  opens the gitview tab for the repo, jumps to it, and from inside closes it.
- **One focus**: the list takes the keyboard through `pane.go right`, so
  only one thing looks focused.
- **Tracing**: gitview keeps a trace of what it did for bug reports (no file
  contents, messages, notes or diff text). The palette has "gitview: mark
  (something's wrong)" and "gitview: tracing on/off".

## Built from

- **Layout**: only the `changes` block of the person's personal layout
  changes, to `{mod: "gitview", props: {replaces: <old content>}}`; the tab
  bar's Changes button then shows gitview. On one of Herdr's own layouts the
  installer clones it once (`<name>-copy`) and switches to the copy. Keys go
  in only where free. Uninstall puts `replaces` back and removes only its
  keys; it never deletes or switches a layout. herdr-nvim edits `files` the
  same way, in either order.
- **Mods**:
  - `gitview`: the list, in the panel and in cmd-g's tab (`placement.js`
    decides which from the props);
  - `gitview-diff`: the diff pane (`props: {tab}`), its Preview, and an image
    cache in `mods/gitview-diff/.cache` (hidden, the newest 50 files);
  - `gitview-sidebar` (cmd-shift-g) and `gitview-tab` (cmd-g): one-shot
    launchers;
  - `gitview-review` (this fork): the launcher `local-review` opens a diff review
    in (a tab mod; it makes the tab's layout and closes itself);
  - `gitview-agents` (the send dialog), `gitview-ask` (Save them?),
    `gitview-keys` (the keys card), `gitview-mark` and `gitview-tracing`
    (the palette commands).

  Files the mods share are symlinks in the repo; the installer copies them.
- **The list is the only writer of what the pane shows**: shared
  `gitview.views[<tab>]` (the file, section, scope, base or commit, its
  `rev`, a `seq` per write and a `showing` per new file). The pane asks the
  list for s/u/x and J/K (`gitview.ask` / `gitview.answer`) and publishes its
  cursor (`gitview.cursor`). Other shared keys: `gitview.notes`,
  `gitview.handoff` (the file handed to herdr-nvim), `gitview.editors` (the
  editors gitview started), `gitview.discards` (pending discards by token),
  `gitview.changed` (a repo changed). Per-tab keys drop tabs that are gone.
  Settings kept for the next copy: `gitview.viewed` (the marks, with
  `gitview.viewedSeq`: a copy reads the list when it moved), `gitview.hideViewed`,
  `gitview.diffSide` (side by side), `gitview.diffWs` (whitespace hidden),
  `gitview.diffWrap` (long lines wrap; on unless false), `gitview.diffSplit`
  (the old column's share, 0.25 to 0.75; absent: half) and
  `gitview.blame` (the pane shows Blame). `gitview.notes` (this fork) may hold
  `quote` on a note (the words selected in a Markdown preview; sent at the
  head of the note's text). A note on a committed change has `commit` (the
  sha) or `range` ({label, mb, head}: the base, its merge-base and the HEAD of
  the list), and `side` ("old" for removed lines); the staged and unstaged
  notes have none of them. A note shows only on the diff it was written on.
  Sent to an agent, a committed note has "in commit <sha>:" or "in the
  committed changes against <base> (<sha>..<sha>):" at the head of its text. `gitview.reviews` (this fork): a
  review tab's record (`reviewstore.js`: the item, its phase, the comments, where
  each was written, `rev` and `savedRev`).
- **The binary** `mods/gitview/bin/herdr-gitview`, paths in
  `mods/gitview/config.json`:
  `json status|diff|file|stage|unstage|discard|commit|log|blame|commit-files|notes|nvim|editor|send|sidebar`
  (`diff --ignore-all-space` leaves out whitespace-only changes, as `git diff -w`;
  `log` takes `--all`, `--skip`, `--rev` and `--path` (a file's history, renames
  followed, each commit with the file's name there) and gives each commit its
  `parents` and `decor`; `blame --path P [--rev R]` is `git blame --porcelain`
  with its limits: 20,000 lines, 2 MiB, no binary)
  and `app-setup install|uninstall`. Every repo op takes `--on <machine>`
  (git runs there through `hc exec --on`) and `--root`. The contract is the
  module doc of `src/appjson.rs`.
- **Keys** (`keys.json`): `cmd-shift-g` gitview-sidebar, `cmd-g`
  gitview-tab; on Linux (`keys.linux.json`) `ctrl-alt-shift-g`,
  `ctrl-alt-g`.
- **Install**: `install.sh` at the repo root (release bundle), or
  `herdr-app/install.sh` in a clone (builds from source).

## Watch out

- Read `props()` only in `init` and keep it: in a task resumed by a promise,
  `props()` can belong to another copy (null 3–12% of the time), and the
  pane skipped files.
- Never start work from `render()`: render notices a change and wakes a task
  made in `init`.
- Rows in the app's virtual lists can't have their own handlers, so the list
  is the mod's own scroller (`scroller.js`).
- A hidden copy (the panel's list while the panel is hidden, or any copy in
  a covered window) isn't drawn: the list also looks every 300ms.
- herdr-app 0.1.12–0.1.13 issues with workarounds in the mods:
  - an exec in flight can be dropped when a mod pane or dialog closes; the
    loads treat it as lost and run again (`Loads.revive`), and a confirmed
    discard still running after 1.5s counts as lost;
  - with two copies waiting on `watchFolder` for one folder, only the newest
    wakes; the waking list stamps `gitview.changed` and every list follows
    it;
  - a copy not waiting on `nextCommand()` when a command comes never gets
    it; one task only queues commands;
  - every hot reload keeps the old code for the app's life: the installer
    swaps each changed mod in with one rename and leaves unchanged ones
    alone;
  - `pane.go` does nothing in a window that never drew.
- `terminal.show` can't put a terminal in a mod pane, so the editor's
  terminal opens right of the diff pane and the diff pane closes, in one
  turn; the copy that ran Enter may be the closing diff pane, so the
  editor's record is written first and any copy finds its terminal.
- The graph's bends are stroked paths in percent of their box, made once per
  shape and reused. Untested against the live app: if `paint_path` doesn't take
  them, the lines and nodes stay and only the bends are missing (the pane
  warns once in the log).
- Swap panes in one turn (open or split the new one off the old one, then
  close the old), or the terminals widen and narrow again.
- herdr-nvim runs in its daemon's folder: don't take its pane's folder as the
  repo.
- `exec` has a 30s limit and no stdin; every call the engine makes to
  herdr-core, herdr-app or nvim has its own deadline.
- macOS is tested end to end; the app version is untested on Linux (the
  release ships a Linux bundle, and CI tests the engine there); Windows
  isn't supported.
- A review's two panes read `review` in their props (`placement.js`): the
  diff pane's tab then comes from its props, not from cmd-g's `own` tab.
- A tab mod gets its props from `props()` (in `init`), not from `init`'s
  argument (live, 2026-12-01).
- The launcher closes its own pane last: the diff pane and the list are split
  first (split the new one off the old one, then close the old).

## Done when

- `herdr-app check` passes for every gitview mod and `herdr-app status`
  shows no errors.
- The Changes button shows the shown space's changes; a click opens one diff
  pane beside the panel, and j/k, clicks and J/K reuse it, each move showing
  its diff.
- A repo with many untracked files (past 200) lists each untracked folder
  as one row that stages whole, has no diff and is never discarded from the
  list.
- A review opens in its final layout: `local-review` builds the tab while it
  is not shown (diff pane, list at 29 %), and the gitview panel selects it in
  the turn it steps aside (`gitview.reveal:<tab>`); text that has not been
  needed for 300 ms is not drawn.
- The Since view lists Committed, Staged, Changes and Untracked; each row
  opens its own comparison; `e` marks viewed and a changed file loses its
  mark; `/` narrows the list; `|` and `w` change the diff's layout and
  whitespace.
- `s`/`u`/`x` and the buttons change exactly what git says; discard asks
  first; the commit row commits the staged files, or everything with none
  staged, and refuses with conflicts.
- History lists commits with their graph (this branch or all, 500 at a time)
  and a commit's files; `H` lists one file's commits and shows its diff in
  any of them; Blame names each line's commit, opens it in the list and goes
  back before it; notes show as cards and reach an agent's input without the
  clipboard.
- Enter opens the editor at the line; with herdr-nvim, `:q` brings the diff
  back and moving to another file swaps nvim for its diff.
- cmd-shift-g hides the panel with its unit and shows it with the selected
  file; cmd-g opens, jumps to and closes the gitview tab.
- A markdown file opens in Preview; a changed image shows before and after.
- Notes work in Blame (lines) and in a Markdown Preview (selected words),
  in plain gitview and in a review (this fork); a note written in one mode
  shows in the others at its lines. Plain gitview takes them there on the
  working tree's text only: on a committed version they go in the diff.
- Outside a review a note can be written on a commit's diff and on the
  Committed files (this fork). It keeps the commit or the range, shows again
  on that commit and file only, and names the commit when it is sent.
- A diff review of `local-review` opens in a "Review" tab of gitview (this
  fork): the comparison of the item, the bar with Submit and Dismiss, notes
  on any diff saved as comments, outdated ones listed apart; a held, closed or
  missing review is one line and plain gitview.
- A space on another machine lists, diffs, stages and edits there.
- An agent's write shows in the list within 2s.
- Uninstall brings back the stock Changes panel and leaves keys.json as it
  was.
- `node --test herdr-app/test/*.test.mjs` and the e2e suites
  (`herdr-app/e2e/run.sh`, `coexist.sh`, `follow.sh`, `jank.sh`,
  `reload.sh`, `package.sh`) pass.

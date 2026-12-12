# herdr-gitview

[![CI](https://github.com/ChmaraX/herdr-gitview/actions/workflows/ci.yml/badge.svg)](https://github.com/ChmaraX/herdr-gitview/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ChmaraX/herdr-gitview)](https://github.com/ChmaraX/herdr-gitview/releases/latest)
[![License](https://img.shields.io/github/license/ChmaraX/herdr-gitview)](LICENSE)

<p align="center">
  <a href="#features">features</a> · <a href="#install">install</a> · <a href="#quick-start">quick start</a> · <a href="#keys">keys</a> · <a href="#configuration">configuration</a> · <a href="#limitations">limitations</a> · <a href="CHANGELOG.md">changelog</a>
</p>

A git view for the [Herdr](https://herdr.dev) app. Review what your agent
changed: the changed files in the Changes panel, a syntax-highlighted diff
beside them. Press `Enter` and the diff pane *becomes* your real nvim, at the
line you're on. You never leave Herdr.

> [!TIP]
> Using the **herdr TUI** (terminal)? Its guide is [TUI.md](TUI.md).

<img width="2560" height="1600" alt="image" src="https://github.com/user-attachments/assets/5dd57c9c-fad9-41af-8959-dda3fabc750c" />

> **Pairs well with**
> - [herdr-nvim](https://github.com/ChmaraX/herdr-nvim): a persistent nvim sidebar, one key away
> - [herdr-chat](https://github.com/ChmaraX/herdr-chat): a native chat for Pi, Claude Code and Codex

## Features

- **Takes over the Changes panel** - the tab bar's **Changes** button (or
  `cmd-shift-g`) shows gitview's file list for the space you're in, and a
  click opens the file's diff in a full-height pane right beside it. Moving
  through the list, the diff follows.
- **Grouped changes** - conflicts, staged, and unstaged changes in separate
  sections, flat or as a folder tree, with `+ added −deleted` counts per file
  and in total.
- **Stage, discard, commit inline** - `s`/`u`/`x` or the `+` `−` `↺` buttons
  on a file, a folder or a whole section; discards confirm first. Write the
  commit message right in the panel (`shift+enter` for more lines) and
  commit what's staged, or everything when nothing is.
- **Readable diffs** - syntax highlighting (dark or light, to match your
  app theme), added and removed lines tinted in the theme's colors,
  word-level emphasis on edited lines, and collapsible context folds.
- **Preview** - markdown renders, images show, and a changed image shows
  before and after side by side. One click switches back to the diff. A
  Markdown preview takes notes on words you select (this fork, below).
- **Edit in real nvim** - `Enter` turns the diff pane into your nvim, at the
  line ([herdr-nvim](https://github.com/ChmaraX/herdr-nvim)'s when it's
  installed). `:q` brings the diff back. Moving to another file swaps nvim
  for that file's diff again; with unsaved changes nvim stays.
- **Commit history** - `l` opens the log; pick a commit to browse its files
  and diffs. `w` filters it to the commits your branch added.
- **Commit graph** (this fork) - the History view draws lanes left of each
  commit: its node, where a branch left and where it was merged, one colour
  per lane (the theme's ANSI colours). Branches, tags and `HEAD` show as
  pills; the branch you are on is in the accent colour, remote-tracking
  branches are dimmer. `a` switches between this branch's history and all
  branches (`--all`, in date order). `w` still limits it to what your branch
  added. 500 commits load at a time; "Load more" (or `m`) adds the next 500.
  The panel draws up to 6 lanes and marks the rest "+N"; gitview's own tab
  draws up to 14.
- **File history** (this fork) - `H` on a file row lists the commits that
  touched that file, newest first, following renames (`git log --follow`), 200
  at a time. The header names the file. Click a commit, or `enter` or `space`:
  the diff pane shows the file's change in that commit, under the name the file
  had there. `esc` or `q` goes back to the list where it was. It works in every
  view, and in a commit's file list (then the history starts at that commit).
- **Blame** (this fork) - `m` in the diff pane cycles Diff, Preview (for
  markdown, images and SVGs) and Blame; the header switch shows all of them. Blame
  shows the whole file with a gutter on the left: the commit's short sha, its
  author and its age, once per run of lines of one commit, and a faint band behind
  each run. Lines nobody committed say "not committed". The line under the cursor
  has its commit in full under the lines (sha, author, date, subject). `enter` opens
  that commit's files in the list, as History does. `b` blames the file as it was
  before that line's commit ("blame before this change"); `esc` comes back. From
  a commit in History, Blame shows that commit's version of the file. A file over
  20,000 lines or 2 MiB, or a binary file, is refused with the reason. Plain git
  only (`git blame --porcelain`); on a remote space it runs there. Blame takes
  notes too (this fork, below).
- **Notes in Blame and Preview** (this fork) - a note was only possible in
  Diff. Now it works in the other two modes of the diff pane. A note written
  in one mode is an ordinary note and shows in the others where its lines are.
  - **Blame.** `v` or a drag selects lines, `a` opens the composer under the
    selection, `enter` saves, `esc` cancels. The note is a card under its last
    line, with the same `x` button as in Diff. Its anchor is the file, the
    new side and the file's line numbers. Its code is the selected lines, each
    with a leading space as its sign (not a diff row), at most 20 lines and
    2,000 characters. A note written in Diff shows in Blame at its new-side
    lines (found again by its code, so it also shows in another version of the
    file in a review); removed lines and old-side notes do not show there.
  - **Where Blame takes a note.** In plain gitview: only when Blame shows the
    working tree's file, as Diff takes notes on working-tree changes. Not on a
    commit's version, in the Committed view, on a deleted file or after `b`
    (blame before); `a` says why in one line. In a review: on any version. A
    note on the staged side (written in Diff on the Staged section) is about
    the index, so Blame does not show it.
  - **Blame's keys.** `v` and `a` were free in Blame. `enter` (the commit) and
    `b` (blame before) keep their work. `esc` clears the selected lines first;
    the next `esc` goes back to the later blame.
  - **Preview, Markdown only.** Select words with the mouse; then `a`, or the
    **Note** button that appears in the pane header while words are selected,
    opens the composer at the top of the pane. The saved note marks its words
    in the text and is listed in a strip under the text (a click on a note
    makes its mark stronger; the preview does not scroll to it; `x` deletes
    it). The anchor is the file, the new side, `line` and `endLine` worked out
    from the selection's offsets in the Markdown source, and `code` (the source
    lines the selection touches, 20 lines and 2,000 characters at most). In
    plain gitview the note also keeps `quote`, the selected source text (500
    characters at most), and the marks use it. Because it has real lines it
    shows in Diff and Blame at those lines.
  - **No mouse.** `a` with no selection writes the whole-file note and says so
    in the footer. (In a review there is no whole-file comment: it goes from
    line 1 to the file's last line.)
  - **No notes** on a preview of an image or HTML, on a deleted file's
    preview, or (plain gitview) on a preview of the index or of a commit;
    `a` says why. The preview still draws images and HTML as before.
  - **A review** keeps all of these as comments. `local-review` keeps no
    `quote` on a diff comment (it builds the stored anchor from file, side,
    line, endLine and code), so a note on selected words starts its text with
    `on “the words”: `. Such a note is not judged against a diff (its scope is
    "file"), so a diff with the lines in another order does not turn it
    outdated.
- **Knows what your branch was cut from** - branch scope diffs against the
  branch you actually branched off ([Branch scope](TUI.md#branch-scope)).
- **Four views** (this fork) - the header's menu or `w` switches between
  **Since `<base>`** (the default), **Uncommitted** (HEAD to the working
  tree), **Branch** (everything the branch differs by, committed or not) and
  **Committed** (the commits only, as a reviewer sees them). Since, Branch and
  Committed compare against a base you pick (`b`, or the base label): the
  default branch, any branch, tag or recent commit, kept per repo. The base
  is the default branch's merge-base unless you pick another with `b`.
- **Since `<base>`** (this fork) - one list with four sections: **Committed**
  (the base's merge-base to HEAD), **Staged** (HEAD to the index),
  **Changes** (the index to the working tree) and **Untracked**. A file can
  be in more than one; each row opens the comparison of its own section. The
  header shows the totals of the merge-base to the working tree. Stage,
  unstage, discard and commit work as in Uncommitted; the Committed rows are
  read only. A section with no file is not shown. It is the default when the
  branch has a base other than itself and HEAD is ahead of it; otherwise
  Uncommitted is (on `master` with `origin/master` at the same commit, there
  is nothing committed to show).
- **Big untracked folders** (this fork) - past 200 untracked files, each
  untracked folder is one row ("untracked folder"), as `git status` shows it,
  not one row per file. The row stages as a whole (`s`). It has no diff, and
  discard refuses it. A folder that has a tracked file keeps listing its
  untracked files. Past 400 changed files a status stamps the files by size
  and change time (not by content) and counts the lines of 300 untracked files
  at most.
- **Viewed marks** (this fork) - `e`, or the check at the end of a file row,
  marks the file viewed. Viewed rows are dimmed and the list says "3 of 12
  viewed". `E` hides the viewed files. A mark belongs to the repo, branch,
  base, section and path, and to the file's content: when the file changes,
  the mark is gone. gitview keeps the 2,000 newest marks.
- **File filter** (this fork) - `/` opens a one-line filter. The list
  narrows as you type to the files whose path holds every word, in any order,
  in any case. `enter` keeps the filter and gives the keys back to the list;
  `esc` clears it. The header shows that a filter is on. It works in the
  flat list, in the tree and in every view.
- **Side by side** (this fork) - `|`, or the button in the diff header, shows
  the old file on the left and the new one on the right: removed and added
  lines side by side, row by row, with context on both sides. Notes, the
  cursor, selecting, `enter` and `s`/`u`/`x` work as inline, on the new side.
  A pane under 900 px stays inline and says so. gitview remembers the choice.
- **Hide whitespace changes** (this fork) - `w` in the diff pane, or the
  button in its header, leaves out the lines that differ only in whitespace
  (as `git diff -w`). The header shows when it is on; gitview remembers the
  choice.
- **Opens no diff on its own** (this fork) - showing the panel or moving
  with `j`/`k` opens nothing. A click on a file or `space` opens the diff;
  an open diff pane follows the selection. A click on a section header
  folds the section.
- **Review notes to any agent** - select diff lines, write a note under them,
  and send the batch into the input of any agent in Herdr. It types, without
  the clipboard; you decide when to press enter.
- **A tab of its own** - `cmd-g` opens gitview in a tab for the repo you're
  in: the diff on the left, the list on the right.
- **Code review for an agent** (this fork) - when `local-review` opens a diff
  review (`/review` in Claude Code or Pi), it opens in gitview: a tab named
  "Review" with the diff on the left and the list on the right, comparing what
  the review item compared. Above the files a bar says "Review for `<session>` ·
  `<title>`", counts the notes, and has **Submit** and **Dismiss**.
  - **Notes are the review's comments.** `a` in the diff writes one on any
    diff the pane shows (also a commit's, and the Committed view), on added,
    context and removed lines. A selection of removed lines only is a note on
    the old side, with the old line numbers; any other selection is a note on
    the new side. Blame and a Markdown Preview take notes too (above). Every change is saved at once through `local-review`; the
    notes are not kept in gitview's own notes, and `p` (send to an agent) is
    off, with a line that says why.
  - **Outdated notes.** When a note's lines no longer hold the code it was
    written on, gitview looks for the same lines elsewhere in that file's
    diff and moves the note. When they are not there the note is listed under
    "Outdated" in the notes view, with its code, and saved as outdated.
  - **Submit** (`S`) opens a small form: Approve or Request changes, an
    optional summary, Send. The reply of `local-review` shows, then the tab
    closes and the tab you came from is selected. **Dismiss** (`X`) asks first.
  - The comparison follows the review's mode: *uncommitted* and *staged* open
    the Uncommitted view (staged: only the Staged section unfolded); *last
    commit* opens the files of that commit; *branch* opens the Committed view
    against the review's target (the merge-base with HEAD to HEAD, as
    `local-review` reviews it). You can still switch views; the notes stay.
  - A review that another tab holds, one that is closed, or a missing
    `local-review` command: the bar says so in one line and the tab works as
    plain gitview. The terminal screen of `local-review` is still there when
    Herdr is not.
- **Remote spaces** - in a space on another machine, git runs there.
- **Mouse support** - click, double-click to open, drag-select diff lines,
  hover buttons.

## Requirements

- The **Herdr desktop app** (herdr-app ≥ 0.1.12).
- **git** on `PATH`.
- An editor for `Enter`: [herdr-nvim](https://github.com/ChmaraX/herdr-nvim),
  else nvim, vim, `$VISUAL`/`$EDITOR`, or the system's default app.
- macOS. Linux should work but is untested; Windows isn't supported.

## Install

With the Herdr app open:

```bash
curl -fsSL https://raw.githubusercontent.com/ChmaraX/herdr-gitview/main/install.sh | sh -s -- --app
```

It downloads the prebuilt gitview for your machine, checks it, adds its
mods, adds `cmd-shift-g` and `cmd-g` where they're free, and puts gitview in
the Changes panel. No git clone, no Rust. Or ask the agent in your Herdr
window to "add the mod at github.com/ChmaraX/herdr-gitview".

- **Update:** run the same command again.
- **Uninstall:** the same command with `--uninstall`; the stock Changes
  panel comes back.

## Quick start

1. **Open it.** Press **Changes** in the tab bar, or `cmd-shift-g`. The
   space's changed files show in the panel.
2. **Browse.** Click a file (or `space`): its diff opens in a full-height pane
   beside the panel and follows your selection.
3. **Edit.** `Enter` turns the diff pane into nvim at the line. `:q`, and
   you're back on the diff.
4. **Stage & commit.** `s` to stage (the file moves up), `x` to discard (asks
   first), `c` to write the commit message, `enter` to commit.
5. **See what your branch did.** The list opens in **Since `<base>`**:
   what is committed, staged, changed and new. `e` marks a file viewed, `/`
   filters the files, `w` switches to the other views; `l` opens the log
   filtered to your branch's commits.
6. **Review for your agent.** In the diff, drag over lines (or `v` +
   `j`/`k`), `a` to write a note, `enter` to save it. `p` → pick an agent →
   the notes land in its input.

The footer shows the keys that work right now; `?` lists them all.

## Keys

| Key | Where | What |
| --- | --- | --- |
| `cmd-shift-g` | anywhere | Show or hide the Changes panel with gitview (Linux: `ctrl-alt-shift-g`) |
| `cmd-g` | anywhere | gitview in a tab of its own; again to go back (Linux: `ctrl-alt-g`) |
| `j` / `k`, arrows | list, diff | Move; in the list an open diff follows |
| `enter` | list, diff | Open the file in the editor at the line |
| `s` / `u` / `x` | list, diff | Stage, unstage, discard |
| `c` | list | Write the commit message (`enter` commits, `shift+enter` new line) |
| `t` | list | Flat or tree |
| `w` | list | Next view: Since, Uncommitted, Branch, Committed |
| `b` | list | Pick the base (Since, Branch and Committed) |
| `e` | list | Mark the file viewed, or not |
| `E` | list | Hide the viewed files, or show them |
| `/` | list | Filter the files (`enter` keeps it, `esc` clears it) |
| `space` | list | Open the selected file's diff |
| `l` / `n` | list | History / notes |
| `H` | list, commit's files | History of the selected file (this fork) |
| `a` | history | All branches, or this branch's history (this fork) |
| `w` | history | Only what the branch added, or the whole history |
| `m` | history, file history | Load the next page of commits (this fork) |
| `enter` / `space` | file history | Show the file's diff in that commit (this fork) |
| `esc` / `q` | file history | Back to the list |
| `J` / `K` | diff | Next / previous file |
| `v`, `a` | diff | Select lines, write a note |
| `v`, `a` | blame | Select lines, write a note on them (this fork) |
| `a` | preview (Markdown) | Write a note on the words selected with the mouse, or on the whole file when none are selected (this fork) |
| `esc` | blame | Clear the selected lines; then go back to the later blame (this fork) |
| `o` | preview (Markdown), after a click on a link | Open the link the footer shows (http, https, mailto only); any other key cancels (this fork) |
| `p` | list, diff | Send the notes to an agent (off in a review) |
| `S` | list, diff, in a review | Submit the review: Approve or Request changes (this fork) |
| `X` | list, diff, in a review | Dismiss the review, after a confirm (this fork) |
| `1` / `2` / `tab` / `enter` / `esc` | Submit form | Approve / Request changes / write the summary / send / cancel (this fork) |
| `m` | diff | Diff, Preview or Blame (this fork) |
| `b` | blame | Blame before the line's commit; `esc` goes back (this fork) |
| `enter` | blame | Open the line's commit in the list (this fork) |
| `\|` | diff | Inline or side by side |
| `w` | diff | Hide whitespace changes, or show them |
| `z` | diff | Wrap long lines, or cut them at the edge (this fork; wrapped by default) |
| `h` / `l` / `←` / `→` | diff, inline, long lines cut (`z`) | Scroll sideways; shift+wheel and a sideways swipe too |
| `/` | diff | Search in the diff as you type; `enter` keeps it, `esc` clears it (this fork) |
| `n` / `N` | diff, with a search | Next / previous match (this fork) |
| `<` / `>` / `=` | diff, side by side | Move the border between the columns / half and half; the border can be dragged too (this fork) |
| `?` | list, diff | All keys |

## Configuration

gitview reads the same `config.toml` as the TUI plugin,
`~/.config/herdr/plugins/config/chmarax.gitview/config.toml`. In the app
these apply: `editor`, `base`, `context_lines`, `show_untracked` and
`view_width_percent` (the diff pane's width). See
[TUI.md](TUI.md#configuration) for each key. Colors follow the app's theme.

## Safety (this fork)

What gitview guards against, and what it does not. A repo, a document and a
review can come from an agent, so none of them is trusted.

**Guarded**

- **No network of its own.** Neither the mods nor the engine open a
  connection. `herdr-app/test/egress.test.mjs` scans every mod file and
  `src/**/*.rs` for network APIs and for programs they start, and it fails on
  a new one that has no row with a reason.
- **A repo's git config does not run programs.** Every git call of the engine
  has `-c core.fsmonitor=false`. Diff, log, show and blame calls have
  `--no-textconv` and, where git has it, `--no-ext-diff`. Blame of a file in
  the working tree names every `filter.<name>.clean`, `smudge` and `process`
  of the config and turns it off for that one call. A test repo whose config
  names programs that write a marker file shows none of them runs
  (`tests/git_config_guard.rs`).
- **A link is never followed.** Blame and Preview show a symlink in the working
  tree as its target path, the text git stores for it, wherever it points (in
  the repo or out of it); a path through a linked folder is not there.
- **A Markdown Preview makes no request and runs no HTML.** Raw HTML shows as
  text. An image that names a URL (http, https, `//host`, any scheme, an
  absolute path) is not loaded: it shows as a link. Images with a relative
  file path load as before. A click on a link opens nothing: the footer shows
  the address and `press o to open`. Only http, https and mailto open. An
  address with a space, a control character or a bidi character is refused.
  An HTML file shows as its source, not rendered.
- **No review title, commit subject or note text goes to the trace.** The
  trace (on by default; the "gitview: tracing" command turns it off) holds ids,
  paths, keys and timings; an error line can still hold a message of git or of
  `local-review` (`herdr-app/test/telemetry.test.mjs`).
- **Text that comes from a review is cleaned.** Control characters, bidi
  controls and zero-width characters are removed from titles, names and
  comment text before they are shown.
- **Placing a review's notes is linear.** 500 notes on a 5,000-row diff take
  about 10 ms. A review holds 500 comments at most; the 501st is refused with
  one line.

**Not guarded**

- **Status and diff still run a clean filter** that the config names. They
  need its output to tell a changed file from an unchanged one: with the
  filter off, every file of a Git LFS repo would show as modified. A repo
  config that an agent can write can still name a program there. Blame of a
  working-tree file does not run one (see above); it finds the filters in the
  config that `git config --get-regexp` reads.
- **A link out of a remote space is checked by a shell script** that needs
  `realpath` or `readlink -f` on that machine; without them any link is
  refused. This was tested on a local `sh` only.
- **A Markdown renderer may read an image in a case the check does not see**
  (for instance a bracket inside a code span). The check then changes the
  image too: a harmless space shows where its `!` was. A document in HTML
  blocks that the app renders as images by itself is not seen.
- **The question dialog runs the steps its opener names** (`gitview-ask`, used
  to close an editor). Any process that can open an app overlay with props can
  name a program.
- **A review's verdict is not tied to a person.** gitview submits through
  `local-review json submit`, which any process of the same user can call. The
  fix is in `local-review`, not here.

## Limitations

- **nvim is the editor gitview knows** - with herdr-nvim's nvim or your own
  nvim, gitview checks for unsaved changes and closes it for you. Other
  editors open the file too; you close them yourself.
- **Notes attach to working-tree text** - you can't annotate historical
  commits. A note works on a working-tree diff, on Blame of the working tree's
  file and on a Markdown preview of it (this fork). In a review a note can be
  written on any diff the pane shows, and on Blame of any version.
- **Preview notes do not scroll** (this fork) - the rendered page is one
  scroll area of the app, so a click on a note in the strip makes its mark
  stronger but does not scroll to it. The selection comes from the mouse only.
  In a review the marks cover the note's lines, not its words (local-review
  keeps no quote).
- **A review's notes are judged against one diff** (this fork) - a note
  remembers the section or commit it was written in. It moves or turns
  outdated when the diff of that section is loaded for its file, not when
  another diff of the file is. A file that is partly staged has two diffs;
  the review's text of `local-review` has one (HEAD to the working tree), so a
  note's line numbers are those of the diff it was written on, and its code
  is what an agent can search for.
- **Blame follows renames of the file, not moved lines** - it is
  `git blame` without `-M` and `-C`. A file renamed in the index but not
  committed yet shows all its lines as "not committed".
- **herdr-nvim on remote spaces** - in a space on another machine, Enter
  starts a plain editor there instead.

## Development

```bash
git clone https://github.com/ChmaraX/herdr-gitview
cd herdr-gitview
herdr-app/install.sh               # builds from source and installs into the running app
herdr-app/install.sh --uninstall
```

`cargo test` runs the engine's tests and `node --test herdr-app/test/*.test.mjs`
the mods'. The e2e suites in `herdr-app/e2e/` (`run.sh`, `coexist.sh`,
`follow.sh`, `jank.sh`, `reload.sh`, `package.sh`) drive a private app in the
background. How the mods are built: [herdr-app/RECIPE.md](herdr-app/RECIPE.md).

## Attribution

The structured diff renderer and highlighting approach are ported, in
simplified form, from [herdr-reviewr](https://github.com/persiyanov/herdr-reviewr)
(MIT).

## License

[MIT](LICENSE)

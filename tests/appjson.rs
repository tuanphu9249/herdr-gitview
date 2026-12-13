//! The JSON engine the Herdr app's gitview panel draws from
//! (`herdr-gitview json …`), run as the panel runs it: the real binary
//! against a real repo. These pin the contract the mod relies on.
//!
//! Failure modes this catches:
//! - status grouped differently from the TUI's list (a partly staged file
//!   in one section only, conflicts mixed into changes), or carrying fields
//!   the mods don't read;
//! - a folder path reaching past its own path component (`src` taking
//!   `src-old/`), or acting on another section than the one asked for (a
//!   conflict folder staging plain changes under it);
//! - a discard from "changes" throwing away the staged part too, or a path
//!   without changes discarded silently;
//! - a message or path starting with `--` read as a flag;
//! - a commit that takes conflict markers as resolved, sweeps in untracked
//!   files the list hides, or takes unstaged changes while something is
//!   staged;
//! - a branch base passed back by the caller kept after HEAD moved;
//! - a diff of a path outside the repo (absolute, `..`) shown, where
//!   `json file` refuses it; or a path inside refused (a subfolder, an
//!   untracked file, `./`, a name with a newline);
//! - spans split where the colors don't change (more for the mod to
//!   build), or their text changed by the merge;
//! - a huge diff's last sent rows left without syntax colors (only the
//!   rows sent are highlighted, so a cap counted wrong shows as plain
//!   text);
//! - HEAD's commit or branch misread: before the first commit, on a branch,
//!   detached;
//! - branch scope or history before the first commit failing with git's
//!   raw message (`Not a valid object name HEAD`), not saying why;
//! - diff rows without their markers, numbers or tint roles; history, a
//!   commit's files or a commit's own diff (the root commit's too) wrong;
//! - history without its parents, its refs told apart, its pages (`--skip`,
//!   `more`), all branches or one file's renames followed; a blame that
//!   names the wrong commit for a line, calls a line committed that is not,
//!   loses a rename, or takes a binary or a huge file.

mod common;

use std::path::Path;

use common::{fixture, write};
use serde_json::Value;

/// `json <op> --repo REPO …`: whether it succeeded, and its one JSON object.
/// The config is `REPO/.git/gitview-config/config.toml` when a test wrote
/// one (see [`config`]), else the defaults.
fn json(repo: &Path, args: &[&str]) -> (bool, Value) {
    let out = common::gitview()
        .arg("json")
        .arg(args[0])
        .args(["--repo", &repo.display().to_string()])
        .args(&args[1..])
        .env("GITVIEW_CONFIG_DIR", repo.join(".git/gitview-config"))
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@t")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@t")
        .output()
        .expect("spawn herdr-gitview");
    let v: Value = serde_json::from_slice(&out.stdout).expect("one JSON object");
    (out.status.success(), v)
}

fn gv(repo: &Path, args: &[&str]) -> Value {
    let (ok, v) = json(repo, args);
    assert!(ok, "json {args:?}: {v}");
    v
}

fn gv_err(repo: &Path, args: &[&str]) -> String {
    let (ok, v) = json(repo, args);
    assert!(!ok, "json {args:?} should fail: {v}");
    v["error"].as_str().unwrap().to_string()
}

/// The person's gitview config for this repo (inside `.git`, so it never
/// shows as an untracked file).
fn config(repo: &Path, toml: &str) {
    write(repo, ".git/gitview-config/config.toml", toml);
}

fn section<'a>(status: &'a Value, id: &str) -> Vec<&'a str> {
    status["sections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .map(|s| {
            s["files"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| f["path"].as_str().unwrap())
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn status_groups_like_the_tui_list_and_stage_moves_a_file() {
    let repo = fixture("json-status");
    write(&repo.dir, "base.txt", "one\nTWO\n");
    write(&repo.dir, "new.txt", "fresh\n");
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "changes"), ["base.txt", "new.txt"]);
    assert!(section(&status, "staged").is_empty());

    gv(&repo.dir, &["stage", "base.txt"]);
    write(&repo.dir, "base.txt", "one\nTWO\nthree\n"); // partly staged now
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "staged"), ["base.txt"]);
    // A partly staged file is in both sections, as in the TUI.
    assert_eq!(section(&status, "changes"), ["base.txt", "new.txt"]);
}

/// Untracked files: `many` in `big/`, `few` in `small/`; `src/` is tracked
/// and has one untracked file.
fn untracked_fixture(name: &str, many: usize) -> common::TempRepo {
    let repo = fixture(name);
    for i in 0..many {
        write(&repo.dir, &format!("big/f{i}.txt"), "x\n");
    }
    write(&repo.dir, "small/a.txt", "a\nb\n");
    write(&repo.dir, "base.txt", "one\nTWO\n");
    repo
}

#[test]
fn many_untracked_files_are_one_row_per_folder_in_worktree_and_branch_scope() {
    let repo = untracked_fixture("json-folders", 210);
    common::git(&repo.dir, &["checkout", "-q", "-b", "feature"]);
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "changes"), ["base.txt", "big/", "small/"]);
    let folder = &status["sections"][0]["files"][1];
    assert_eq!(folder["kind"], "untracked");
    assert!(folder["add"].is_null() && folder["del"].is_null());
    assert!(folder["rev"].is_string());

    let branch = gv(&repo.dir, &["status", "--scope", "branch"]);
    assert_eq!(section(&branch, "branch"), ["base.txt", "big/", "small/"]);
}

#[test]
fn untracked_files_stay_files_up_to_the_limit_and_a_tracked_folder_lists_its_own() {
    let repo = untracked_fixture("json-folders-few", 190); // 190 + small/a.txt: under 200
    let status = gv(&repo.dir, &["status"]);
    let paths = section(&status, "changes");
    assert_eq!(paths.len(), 192);
    assert!(paths.contains(&"big/f0.txt") && paths.contains(&"small/a.txt"));
    assert!(paths.iter().all(|p| !p.ends_with('/')));

    // Over the limit, a folder with a tracked file lists its untracked files
    // one by one, as `git status` does (only wholly untracked folders fold).
    for i in 0..15 {
        write(&repo.dir, &format!("big/g{i}.txt"), "y\n");
    }
    write(&repo.dir, "src/new.rs", "fn main() {}\n");
    common::git(&repo.dir, &["add", "-f", "src/new.rs"]);
    common::git(&repo.dir, &["commit", "-q", "-m", "src"]);
    write(&repo.dir, "src/other.rs", "fn x() {}\n");
    let status = gv(&repo.dir, &["status"]);
    let paths = section(&status, "changes");
    assert!(paths.contains(&"big/") && paths.contains(&"small/"));
    assert!(paths.contains(&"src/other.rs"));
    assert!(!paths.contains(&"src/"));
}

#[test]
fn a_folder_row_stages_with_one_git_add_and_the_rest_are_files_again_under_the_limit() {
    let repo = untracked_fixture("json-folders-stage", 210);
    gv(&repo.dir, &["stage", "--", "big/"]);
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "staged").len(), 210);
    // One untracked file is left: a file again, with its line count.
    assert_eq!(section(&status, "changes"), ["base.txt", "small/a.txt"]);
    assert_eq!(status["sections"][1]["files"][1]["add"], 2);
}

/// Past 400 files, a file's rev goes by its size and change time, not its
/// content (hashing 20,000 files made a status take over 2 s); under it, by
/// its content: a touch that keeps the content leaves the rev alone.
#[test]
fn a_rev_goes_by_content_for_400_files_and_by_size_and_time_past_that() {
    let repo = fixture("json-revs");
    for i in 0..450 {
        write(&repo.dir, &format!("t{i:03}.txt"), "a\n");
    }
    // 450 files in the repo's root are listed one by one only when tracked
    // (a modified file is not an untracked one).
    common::git(&repo.dir, &["add", "."]);
    common::git(&repo.dir, &["commit", "-q", "-m", "many"]);
    for i in 0..450 {
        write(&repo.dir, &format!("t{i:03}.txt"), "b\n");
    }
    let before = gv(&repo.dir, &["status"]);
    let revs = |v: &Value| -> Vec<String> {
        v["sections"][0]["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["rev"].as_str().unwrap().to_string())
            .collect()
    };
    let a = revs(&before);
    assert_eq!(a.len(), 450);
    std::thread::sleep(std::time::Duration::from_millis(20));
    for i in [0, 449] {
        write(&repo.dir, &format!("t{i:03}.txt"), "b\n"); // same content, written again
    }
    let b = revs(&gv(&repo.dir, &["status"]));
    assert_eq!(a[0], b[0], "hashed: the same content, the same rev");
    assert_ne!(a[449], b[449], "stamped: a new change time, a new rev");
    assert_eq!(a[1..449], b[1..449]);
}

#[test]
fn diff_rows_carry_markers_numbers_and_the_tui_colors() {
    let repo = fixture("json-diff");
    write(&repo.dir, "base.txt", "one\n2\n");
    let diff = gv(
        &repo.dir,
        &[
            "diff", "--path", "base.txt", "--kind", "modified", "--theme", "dark",
        ],
    );
    let rows = diff["rows"].as_array().unwrap();
    let kinds: Vec<&str> = rows.iter().map(|r| r["k"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["ctx", "del", "add"]);
    assert_eq!(rows[1]["m"], "-two");
    assert_eq!(rows[1]["o"], 2);
    assert_eq!(rows[2]["m"], "+2");
    assert_eq!(rows[2]["n"], 2);
    // The TUI's tints come as roles, for the panel to paint in the app's theme.
    assert_eq!(rows[1]["bg"], "@del");
    assert_eq!(rows[2]["bg"], "@ins");
    assert_eq!(diff["first_change"], 2);
}

#[test]
fn discard_restores_the_file_and_notes_render_the_agent_message() {
    let repo = fixture("json-discard");
    write(&repo.dir, "base.txt", "changed\n");
    gv(&repo.dir, &["discard", "base.txt"]);
    assert_eq!(
        std::fs::read_to_string(repo.dir.join("base.txt")).unwrap(),
        "one\ntwo\n"
    );

    let notes = r#"[{"file":"base.txt","start":2,"end":3,"text":"why?\nreally","snippet":"+x\n"}]"#;
    let msg = gv(&repo.dir, &["notes", notes]);
    assert_eq!(
        msg["message"],
        "base.txt:2-3 — why?\n  really\n```diff\n+x\n```\n"
    );
}

#[test]
fn folders_stage_unstage_and_discard_what_their_section_holds() {
    let repo = fixture("json-folders");
    write(&repo.dir, "src/a.txt", "a\n");
    write(&repo.dir, "src/deep/b.txt", "b\n");
    write(&repo.dir, "src-old/c.txt", "c\n");
    write(&repo.dir, "base.txt", "changed\n");

    // A folder (with or without the slash) is everything under it, per
    // path component: `src` leaves `src-old/` alone.
    let staged = gv(&repo.dir, &["stage", "src"]);
    assert_eq!(staged["count"], 2);
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "staged"), ["src/a.txt", "src/deep/b.txt"]);
    assert_eq!(section(&status, "changes"), ["base.txt", "src-old/c.txt"]);

    gv(&repo.dir, &["unstage", "src/deep/"]);
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "staged"), ["src/a.txt"]);

    // `.` is the whole repo; `--section` keeps a discard to one side.
    gv(&repo.dir, &["discard", "--section", "changes", "."]);
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "staged"), ["src/a.txt"]);
    assert!(section(&status, "changes").is_empty());
    assert_eq!(
        std::fs::read_to_string(repo.dir.join("base.txt")).unwrap(),
        "one\ntwo\n"
    );
}

#[test]
fn discard_takes_many_paths_and_refuses_one_without_changes() {
    let repo = fixture("json-discard-many");
    write(&repo.dir, "base.txt", "changed\n");
    write(&repo.dir, "new.txt", "fresh\n");
    write(&repo.dir, "dir/x.txt", "x\n");
    let done = gv(&repo.dir, &["discard", "base.txt", "new.txt", "dir/"]);
    assert_eq!(done["count"], 3);
    assert!(
        gv(&repo.dir, &["status"])["sections"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(!repo.dir.join("new.txt").exists());
    assert!(gv_err(&repo.dir, &["discard", "base.txt"]).contains("has no changes"));
}

#[test]
fn log_commit_files_and_a_commits_diff() {
    let repo = fixture("json-log");
    common::git(&repo.dir, &["checkout", "-q", "-b", "feature"]);
    write(&repo.dir, "base.txt", "one\n2\n");
    write(&repo.dir, "added.txt", "new\n");
    common::git(&repo.dir, &["add", "."]);
    common::git(&repo.dir, &["commit", "-q", "-m", "feature work"]);

    let log = gv(&repo.dir, &["log"]);
    let commits = log["commits"].as_array().unwrap();
    let subjects: Vec<&str> = commits
        .iter()
        .map(|c| c["subject"].as_str().unwrap())
        .collect();
    assert_eq!(subjects, ["feature work", "base"]);
    let top = &commits[0];
    assert_eq!(top["author"], "t");
    assert!(
        top["sha"]
            .as_str()
            .unwrap()
            .starts_with(top["short"].as_str().unwrap())
    );
    assert!(top["when"].as_str().unwrap().ends_with("ago"), "{top}");
    assert_eq!(top["refs"], serde_json::json!(["HEAD -> feature"]));
    assert_eq!(commits[1]["refs"], serde_json::json!(["main"]));

    let base_sha = commits[1]["sha"].as_str().unwrap().to_string();
    let only = gv(&repo.dir, &["log", "--merge-base", &base_sha]);
    assert_eq!(only["commits"].as_array().unwrap().len(), 1);
    assert_eq!(
        gv(&repo.dir, &["log", "--limit", "1"])["commits"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let sha = top["sha"].as_str().unwrap();
    let files = gv(&repo.dir, &["commit-files", "--sha", sha]);
    let files = files["files"].as_array().unwrap();
    let got: Vec<(&str, &str, u64)> = files
        .iter()
        .map(|f| {
            (
                f["path"].as_str().unwrap(),
                f["letter"].as_str().unwrap(),
                f["add"].as_u64().unwrap(),
            )
        })
        .collect();
    assert_eq!(got, [("added.txt", "A", 1), ("base.txt", "M", 1)]);

    // The commit's change, even after the worktree moved on.
    write(&repo.dir, "base.txt", "something else\n");
    let diff = gv(
        &repo.dir,
        &[
            "diff", "--path", "base.txt", "--kind", "modified", "--commit", sha,
        ],
    );
    let marks: Vec<&str> = diff["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["m"].as_str().unwrap())
        .collect();
    assert_eq!(marks, [" one", "-two", "+2"]);
    // The root commit diffs against nothing.
    let root = gv(
        &repo.dir,
        &[
            "diff", "--path", "base.txt", "--kind", "added", "--commit", &base_sha,
        ],
    );
    assert_eq!(root["rows"].as_array().unwrap().len(), 2);
}

/// The rows' markers + text of a `diff` reply: `["-two", "+2"]`.
fn marks(diff: &Value) -> Vec<String> {
    diff["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["m"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn diff_to_head_shows_the_branchs_commits_and_leaves_the_working_tree_out() {
    let repo = fixture("json-diff-to-head");
    let d = &repo.dir;
    write(d, "gone.txt", "bye\n");
    write(d, "old.txt", "a\nb\nc\nd\ne\nf\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "more base"]);
    let mb = git_out(d, &["rev-parse", "HEAD"]).trim().to_string();
    common::git(d, &["checkout", "-q", "-b", "feature"]);
    // Two commits: modify, add, delete, rename.
    write(d, "base.txt", "one\n2\n");
    write(d, "added.txt", "new\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "one"]);
    common::git(d, &["rm", "-q", "gone.txt"]);
    common::git(d, &["mv", "old.txt", "new.txt"]);
    write(d, "new.txt", "a\nb\nc\nd\ne\nF\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "two"]);
    // Uncommitted, on a file the commits changed and on one they did not.
    write(d, "base.txt", "one\n2\nUNCOMMITTED\n");
    write(d, "added.txt", "new\nUNCOMMITTED\n");

    let diff = |extra: &[&str]| {
        let mut args = vec!["diff", "--merge-base", &mb, "--base", "main"];
        args.extend_from_slice(extra);
        gv(d, &args)
    };
    // Committed only: base.txt "two" → "2"; the worktree's third line is absent.
    let committed = diff(&["--path", "base.txt", "--kind", "modified", "--to", "head"]);
    assert_eq!(marks(&committed), [" one", "-two", "+2"]);
    assert_eq!(committed["to"], "head");
    // The same call without `--to` is the branch view's: it has the edit.
    let branch = diff(&["--path", "base.txt", "--kind", "modified"]);
    assert_eq!(marks(&branch), [" one", "-two", "+2", "+UNCOMMITTED"]);
    assert!(branch.get("to").is_none());
    // Added: all new, without the uncommitted second line.
    let added = diff(&["--path", "added.txt", "--kind", "added", "--to", "head"]);
    assert_eq!(marks(&added), ["+new"]);
    // Deleted: the old side only.
    let gone = diff(&["--path", "gone.txt", "--kind", "deleted", "--to", "head"]);
    assert_eq!(marks(&gone), ["-bye"]);
    // Renamed with a change: old path at the merge-base, new path at HEAD.
    let moved = diff(&[
        "--path", "new.txt", "--orig", "old.txt", "--kind", "renamed", "--to", "head",
    ]);
    let m = marks(&moved);
    assert!(
        m.contains(&"-f".to_string()) && m.contains(&"+F".to_string()),
        "{m:?}"
    );
    // A file only the working tree changed: nothing to show.
    write(d, "committed-clean.txt", "x\n"); // untracked, not in HEAD
    let none = diff(&[
        "--path",
        "committed-clean.txt",
        "--kind",
        "added",
        "--to",
        "head",
    ]);
    assert_eq!(none["empty"], true);

    // The file list for the same range: commit-files on `<mb>..HEAD`.
    let range = format!("{mb}..HEAD");
    let files = gv(d, &["commit-files", "--sha", &range]);
    let got: Vec<(&str, &str)> = files["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| (f["path"].as_str().unwrap(), f["letter"].as_str().unwrap()))
        .collect();
    assert_eq!(
        got,
        [
            ("added.txt", "A"),
            ("base.txt", "M"),
            ("gone.txt", "D"),
            ("new.txt", "R")
        ]
    );

    // `--head <sha>`: the HEAD the list was built from, after HEAD moved on.
    let listed = git_out(d, &["rev-parse", "HEAD"]).trim().to_string();
    write(d, "base.txt", "one\n2\n3\n");
    common::git(d, &["commit", "-q", "-a", "-m", "three"]);
    let moved_on = diff(&["--path", "base.txt", "--kind", "modified", "--to", "head"]);
    assert_eq!(marks(&moved_on), [" one", "-two", "+2", "+3"]);
    let pinned = diff(&[
        "--path", "base.txt", "--kind", "modified", "--to", "head", "--head", &listed,
    ]);
    assert_eq!(marks(&pinned), [" one", "-two", "+2"]);
    // Only a full hex sha, only with `--to head`.
    for bad in [
        "HEAD",
        "abc123",
        "--force",
        &format!("{listed}^"),
        &"g".repeat(40),
    ] {
        let err = gv_err(
            d,
            &[
                "diff",
                "--path",
                "base.txt",
                "--merge-base",
                &mb,
                "--base",
                "main",
                "--to",
                "head",
                "--head",
                bad,
            ],
        );
        assert!(err.contains("not a full commit sha"), "{bad}: {err}");
    }
    let err = gv_err(
        d,
        &[
            "diff",
            "--path",
            "base.txt",
            "--merge-base",
            &mb,
            "--base",
            "main",
            "--head",
            &listed,
        ],
    );
    assert!(err.contains("--head needs --to head"), "{err}");

    // Needs the pair, and knows only `head`.
    let err = gv_err(d, &["diff", "--path", "base.txt", "--to", "head"]);
    assert!(err.contains("--to head needs"), "{err}");
    let err = gv_err(
        d,
        &[
            "diff",
            "--path",
            "base.txt",
            "--merge-base",
            &mb,
            "--base",
            "main",
            "--to",
            "tip",
        ],
    );
    assert!(err.contains("only `head`"), "{err}");
}

#[test]
fn diff_ignore_all_space_leaves_out_lines_that_differ_only_in_whitespace() {
    let repo = fixture("json-diff-ignore-space");
    let d = &repo.dir;
    write(d, "code.txt", "fn a() {\n    one();\n    two();\n}\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "code"]);
    // `one();` re-indented (whitespace only), `two();` really changed.
    write(d, "code.txt", "fn a() {\n  one();\n  two( 2 );\n}\n");
    let args = |extra: &[&'static str]| {
        let mut a = vec!["diff", "--path", "code.txt", "--kind", "modified"];
        a.extend_from_slice(extra);
        a
    };
    // As git sees it: every line differs.
    let plain = gv(d, &args(&[]));
    let plain_marks = marks(&plain);
    assert!(
        plain_marks.iter().any(|m| m.starts_with("-    one();")),
        "{plain_marks:?}"
    );
    assert!(plain.get("ignore_all_space").is_none());

    // With -w: `one();` is the same line, shown as the new side has it; only
    // the real change stays.
    let ws = gv(d, &args(&["--ignore-all-space"]));
    let m = marks(&ws);
    assert_eq!(
        m,
        [
            " fn a() {",
            "   one();",
            "-    two();",
            "+  two( 2 );",
            " }"
        ]
    );
    assert_eq!(ws["ignore_all_space"], true);
    assert_eq!(ws["first_change"], 3);
    // Not the same rows: not the same hash.
    assert_ne!(plain["hash"], ws["hash"]);

    // Only whitespace changed: nothing to show.
    write(d, "code.txt", "fn a() {\n  one();\n    two();\n}\n");
    let none = gv(d, &args(&["--ignore-all-space"]));
    assert_eq!(none["empty"], true);
    assert!(!gv(d, &args(&[]))["empty"].as_bool().unwrap());
    // It rides along with the other scopes: the staged side too.
    common::git(d, &["add", "code.txt"]);
    let staged = gv(d, &args(&["--cached", "--ignore-all-space"]));
    assert_eq!(staged["empty"], true);
}

/// `git -C dir <args>`'s stdout.
fn git_out(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .expect("spawn git");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// The paths a commit changed.
fn committed(dir: &Path, rev: &str) -> Vec<String> {
    git_out(dir, &["show", "--format=", "--name-only", rev])
        .lines()
        .map(str::to_string)
        .collect()
}

/// `main` in the middle of a merge whose one file, `dir/c.txt`, conflicted.
fn conflicted(repo: &Path) {
    let git = |args: &[&str]| common::git(repo, args);
    write(repo, "dir/c.txt", "base\n");
    git(&["add", "."]);
    git(&["commit", "-q", "-m", "c"]);
    git(&["checkout", "-q", "-b", "other"]);
    write(repo, "dir/c.txt", "theirs\n");
    git(&["commit", "-q", "-am", "theirs"]);
    git(&["checkout", "-q", "main"]);
    write(repo, "dir/c.txt", "ours\n");
    git(&["commit", "-q", "-am", "ours"]);
    common::git_lenient(repo, &["merge", "-q", "other"]);
}

#[test]
fn a_folder_in_merge_conflicts_stages_the_conflicts_not_the_changes_under_it() {
    let repo = fixture("json-conflicts");
    conflicted(&repo.dir);
    write(&repo.dir, "dir/plain.txt", "unrelated change\n");
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "conflicts"), ["dir/c.txt"]);
    assert_eq!(section(&status, "changes"), ["dir/plain.txt"]);

    let staged = gv(
        &repo.dir,
        &["stage", "--section", "conflicts", "--", "dir/"],
    );
    assert_eq!(staged["count"], 1);
    let status = gv(&repo.dir, &["status"]);
    assert!(section(&status, "conflicts").is_empty());
    assert_eq!(section(&status, "staged"), ["dir/c.txt"]);
    assert_eq!(section(&status, "changes"), ["dir/plain.txt"], "left alone");
}

#[test]
fn discard_from_changes_keeps_the_staged_part_of_a_partly_staged_file() {
    let repo = fixture("json-partial");
    write(&repo.dir, "base.txt", "one\nTWO\n");
    gv(&repo.dir, &["stage", "--", "base.txt"]);
    write(&repo.dir, "base.txt", "one\nTWO\nthree\n");
    gv(
        &repo.dir,
        &["discard", "--section", "changes", "--", "base.txt"],
    );
    assert_eq!(
        std::fs::read_to_string(repo.dir.join("base.txt")).unwrap(),
        "one\nTWO\n",
        "the worktree is back to the staged version"
    );
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "staged"), ["base.txt"]);
    assert!(section(&status, "changes").is_empty());

    // Without a section: everything goes, as before.
    write(&repo.dir, "base.txt", "one\nTWO\nthree\n");
    gv(&repo.dir, &["discard", "--", "base.txt"]);
    assert_eq!(
        std::fs::read_to_string(repo.dir.join("base.txt")).unwrap(),
        "one\ntwo\n"
    );
}

#[test]
fn after_a_double_dash_everything_is_positional() {
    let repo = fixture("json-dashes");
    write(&repo.dir, "--odd.txt", "x\n");
    gv(&repo.dir, &["stage", "--", "--odd.txt"]);
    let done = gv(&repo.dir, &["commit", "--", "--wip: a message"]);
    assert!(
        done["summary"]
            .as_str()
            .unwrap()
            .ends_with(" --wip: a message"),
        "{done}"
    );
}

/// A filename that is a git glob (`*`, a Next.js `[slug]` route) must act on
/// exactly the selected file, never on everything the glob matches: git
/// still globs operands after `--`. Before the fix, staging one row also
/// staged its unselected siblings and discarding it destroyed their edits
/// (issue #21).
#[test]
fn glob_named_files_act_only_on_the_selected_file() {
    let repo = fixture("json-literal-pathspec");
    let read = |rel: &str| std::fs::read_to_string(repo.dir.join(rel)).unwrap();
    // `app/s/page.tsx` matches the `[slug]` character class.
    write(&repo.dir, "app/[slug]/page.tsx", "bracket v1\n");
    write(&repo.dir, "app/s/page.tsx", "sibling v1\n");
    write(&repo.dir, "*", "star v1\n");
    write(&repo.dir, "victim.txt", "victim v1\n");
    common::git(&repo.dir, &["add", "-A"]);
    common::git(&repo.dir, &["commit", "-q", "-m", "routes"]);
    for (rel, text) in [
        ("app/[slug]/page.tsx", "bracket v2\n"),
        ("app/s/page.tsx", "sibling v2\n"),
        ("*", "star v2\n"),
        ("victim.txt", "victim v2\n"),
    ] {
        write(&repo.dir, rel, text);
    }

    // Stage: only the selected file.
    gv(&repo.dir, &["stage", "--", "app/[slug]/page.tsx"]);
    gv(&repo.dir, &["stage", "--", "*"]);
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "staged"), ["*", "app/[slug]/page.tsx"]);

    // Unstage: the sibling staged by hand stays staged.
    common::git(&repo.dir, &["add", "app/s/page.tsx", "victim.txt"]);
    gv(&repo.dir, &["unstage", "--", "app/[slug]/page.tsx"]);
    gv(&repo.dir, &["unstage", "--", "*"]);
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "staged"), ["app/s/page.tsx", "victim.txt"]);
    common::git(&repo.dir, &["reset", "-q"]);

    // Discard: the unselected files keep their edits.
    gv(&repo.dir, &["discard", "--", "app/[slug]/page.tsx"]);
    gv(&repo.dir, &["discard", "--", "*"]);
    assert_eq!(read("app/[slug]/page.tsx"), "bracket v1\n");
    assert_eq!(read("*"), "star v1\n");
    assert_eq!(read("app/s/page.tsx"), "sibling v2\n");
    assert_eq!(read("victim.txt"), "victim v2\n");

    // A typed glob that names no changed file stages nothing.
    let _ = json(&repo.dir, &["stage", "--", "*.txt"]);
    assert!(section(&gv(&repo.dir, &["status"]), "staged").is_empty());

    // The app's folder expansion still covers everything under a folder.
    write(&repo.dir, "pkg/a.rs", "a\n");
    write(&repo.dir, "pkg/b.rs", "b\n");
    assert_eq!(gv(&repo.dir, &["stage", "--", "pkg/"])["count"], 2);
}

/// The person's commit hooks see git as they configured it: a hook that
/// lists the staged files with a glob still finds them when gitview commits.
#[test]
fn commit_hooks_keep_their_own_globs() {
    let repo = fixture("json-hook-globs");
    write(&repo.dir, "a.rs", "fn a() {}\n");
    common::git(&repo.dir, &["add", "a.rs"]);
    common::git(&repo.dir, &["config", "core.hooksPath", ".git/hooks"]);
    write(
        &repo.dir,
        ".git/hooks/pre-commit",
        "#!/bin/sh\ngit diff --cached --name-only -- '*.rs' > .git/hook-saw\n",
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let hook = repo.dir.join(".git/hooks/pre-commit");
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    gv(&repo.dir, &["commit", "--", "add a"]);
    assert_eq!(
        std::fs::read_to_string(repo.dir.join(".git/hook-saw")).unwrap(),
        "a.rs\n"
    );
}

#[test]
fn status_carries_only_what_the_mods_read_and_takes_a_base_from_the_caller() {
    let repo = fixture("json-trim");
    common::git(&repo.dir, &["checkout", "-q", "-b", "feature"]);
    write(&repo.dir, "base.txt", "one\n2\n");
    let status = gv(&repo.dir, &["status"]);
    let keys: Vec<&str> = status
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        [
            "root",
            "branch",
            "head",
            "scope",
            "sections",
            "editor",
            "ignored_dirs",
            "ignore_submodules"
        ]
    );
    let file = &status["sections"][0]["files"][0];
    let keys: Vec<&str> = file
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        ["path", "orig", "kind", "letter", "add", "del", "rev"]
    );

    let branch = gv(&repo.dir, &["status", "--scope", "branch"]);
    assert_eq!(branch["base"]["label"], "main");
    // A base passed in (with the HEAD it was for) is used as given, not
    // detected again.
    let sha = branch["base"]["merge_base"].as_str().unwrap().to_string();
    let head = branch["head"].as_str().unwrap().to_string();
    let given = gv(
        &repo.dir,
        &[
            "status",
            "--scope",
            "branch",
            "--base",
            "elsewhere",
            "--merge-base",
            &sha,
            "--head",
            &head,
        ],
    );
    assert_eq!(given["base"]["label"], "elsewhere");
    assert_eq!(given["sections"], branch["sections"]);

    let log = gv(&repo.dir, &["log"]);
    let keys: Vec<&str> = log["commits"][0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        [
            "sha", "short", "subject", "author", "when", "refs", "parents", "decor"
        ]
    );
}

#[test]
fn commit_refuses_while_files_are_in_conflict_and_stages_nothing() {
    let repo = fixture("json-commit-conflicts");
    conflicted(&repo.dir);
    let head = git_out(&repo.dir, &["rev-parse", "HEAD"]);
    let markers = std::fs::read_to_string(repo.dir.join("dir/c.txt")).unwrap();
    assert!(markers.contains("<<<<<<<"), "{markers}");

    let err = gv_err(&repo.dir, &["commit", "--", "merge other"]);
    assert_eq!(err, "resolve the merge conflicts first");
    // Nothing moved: no commit, the conflict still a conflict (an `add`
    // would have marked the markers resolved), the merge still going.
    assert_eq!(git_out(&repo.dir, &["rev-parse", "HEAD"]), head);
    let status = gv(&repo.dir, &["status"]);
    assert_eq!(section(&status, "conflicts"), ["dir/c.txt"]);
    assert!(section(&status, "staged").is_empty());
    assert!(repo.dir.join(".git/MERGE_HEAD").exists());
}

#[test]
fn commit_with_nothing_staged_takes_every_change_but_hidden_untracked_files() {
    let repo = fixture("json-commit-all");
    config(&repo.dir, "show_untracked = false\n");
    write(&repo.dir, "base.txt", "one\n2\n");
    write(&repo.dir, "hidden.txt", "not on screen\n");
    let done = gv(&repo.dir, &["commit", "--", "tracked only"]);
    assert_eq!(done["all"], true, "{done}");
    assert!(done["summary"].as_str().unwrap().ends_with(" tracked only"));
    assert_eq!(committed(&repo.dir, "HEAD"), ["base.txt"]);
    assert_eq!(
        git_out(&repo.dir, &["status", "--porcelain"]),
        "?? hidden.txt\n",
        "an untracked file the list didn't show stays out"
    );

    // With untracked files shown, they're part of "everything".
    config(&repo.dir, "show_untracked = true\n");
    write(&repo.dir, "base.txt", "one\n3\n");
    let done = gv(&repo.dir, &["commit", "--", "everything"]);
    assert_eq!(done["all"], true);
    assert_eq!(committed(&repo.dir, "HEAD"), ["base.txt", "hidden.txt"]);
    assert_eq!(git_out(&repo.dir, &["status", "--porcelain"]), "");
}

#[test]
fn commit_with_something_staged_takes_only_the_staged_changes() {
    let repo = fixture("json-commit-staged");
    write(&repo.dir, "staged.txt", "one\n");
    write(&repo.dir, "base.txt", "one\nTWO\n");
    gv(&repo.dir, &["stage", "--", "staged.txt", "base.txt"]);
    // Changes made after staging: a partly staged file, a new untracked one.
    write(&repo.dir, "base.txt", "one\nTWO\nthree\n");
    write(&repo.dir, "later.txt", "later\n");

    let done = gv(&repo.dir, &["commit", "--", "just the staged"]);
    assert_eq!(done["all"], false, "{done}");
    assert_eq!(committed(&repo.dir, "HEAD"), ["base.txt", "staged.txt"]);
    assert_eq!(
        git_out(&repo.dir, &["show", "HEAD:base.txt"]),
        "one\nTWO\n",
        "the staged version, not the worktree's"
    );
    let status = gv(&repo.dir, &["status"]);
    assert!(section(&status, "staged").is_empty());
    assert_eq!(section(&status, "changes"), ["base.txt", "later.txt"]);
}

#[test]
fn a_branch_base_passed_back_is_resolved_again_once_head_moved() {
    let repo = fixture("json-head-moved");
    let git = |args: &[&str]| common::git(&repo.dir, args);
    git(&["checkout", "-q", "-b", "feature"]);
    write(&repo.dir, "mine.txt", "feature work\n");
    git(&["add", "."]);
    git(&["commit", "-q", "-m", "feature work"]);
    let first = gv(&repo.dir, &["status", "--scope", "branch"]);
    let head = first["head"].as_str().unwrap().to_string();
    let base = first["base"]["merge_base"].as_str().unwrap().to_string();
    assert_eq!(head, git_out(&repo.dir, &["rev-parse", "HEAD"]).trim());
    assert_eq!(section(&first, "branch"), ["mine.txt"]);
    let again = |head: &str| {
        gv(
            &repo.dir,
            &[
                "status",
                "--scope",
                "branch",
                "--base",
                "main",
                "--merge-base",
                &base,
                "--head",
                head,
            ],
        )
    };
    // HEAD where it was: the base is used as given.
    assert_eq!(again(&head)["base"]["merge_base"], base);

    // main moves on and feature merges it: the old merge-base would show
    // main's own file as this branch's change.
    git(&["checkout", "-q", "main"]);
    write(&repo.dir, "theirs.txt", "main moved on\n");
    git(&["add", "."]);
    git(&["commit", "-q", "-m", "main work"]);
    git(&["checkout", "-q", "feature"]);
    git(&["merge", "-q", "--no-edit", "main"]);
    let moved = again(&head);
    let main = git_out(&repo.dir, &["rev-parse", "main"]);
    assert_eq!(moved["base"]["merge_base"], main.trim(), "resolved again");
    assert_eq!(section(&moved, "branch"), ["mine.txt"]);
    assert_ne!(moved["head"], head.as_str());
}

#[test]
fn status_names_heads_commit_and_branch_as_git_has_them() {
    let repo = fixture("json-head");
    let d = &repo.dir;
    let st = gv(d, &["status"]);
    assert_eq!(st["branch"], "main");
    assert_eq!(st["head"], git_out(d, &["rev-parse", "HEAD"]).trim());
    common::git(d, &["checkout", "-q", "--detach"]);
    let st = gv(d, &["status"]);
    assert_eq!(st["branch"], Value::Null, "detached");
    assert_eq!(st["head"], git_out(d, &["rev-parse", "HEAD"]).trim());
    common::git(d, &["checkout", "-q", "--orphan", "fresh"]);
    let st = gv(d, &["status"]);
    assert_eq!(st["branch"], "fresh");
    assert_eq!(st["head"], Value::Null, "before the first commit");
}

#[test]
fn every_row_sent_of_a_huge_diff_has_its_syntax_colors() {
    let repo = fixture("json-huge");
    let d = &repo.dir;
    let line = "fn f() -> u32 { 1 }\n";
    write(d, "big.rs", &line.repeat(6000));
    let v = gv(
        d,
        &[
            "diff",
            "--path",
            "big.rs",
            "--kind",
            "untracked",
            "--unfold",
        ],
    );
    assert_eq!(v["truncated"], true, "more rows than are sent");
    let rows = v["rows"].as_array().unwrap();
    let code = |row: &Value| {
        let spans = row["s"].as_array().unwrap();
        let gutter = spans.iter().position(|s| s[1] == "@gutter").unwrap();
        spans[gutter + 1..].to_vec()
    };
    let first = code(&rows[0]);
    assert!(first.len() > 3, "colored: {first:?}");
    assert_eq!(code(rows.last().unwrap()), first, "the last row sent");
    // Neighbours of the same colors come as one span: the same text.
    let text: String = first.iter().map(|s| s[0].as_str().unwrap()).collect();
    assert_eq!(text, line.trim_end());
    for pair in first.windows(2) {
        assert!(
            (&pair[0][1], &pair[0][2]) != (&pair[1][1], &pair[1][2]),
            "{pair:?}"
        );
    }
}

#[test]
fn a_diff_of_a_path_outside_the_repo_is_refused_as_file_refuses_it() {
    let repo = fixture("json-diff-outside");
    let d = &repo.dir;
    let outside = d
        .parent()
        .unwrap()
        .join(format!("gitview-diff-outside-{}.txt", std::process::id()));
    std::fs::write(&outside, "secret\n").unwrap();
    let rel = format!("../{}", outside.file_name().unwrap().to_str().unwrap());
    let abs = outside.to_str().unwrap();
    for args in [
        vec!["--path", rel.as_str(), "--kind", "untracked"],
        vec!["--path", abs, "--kind", "untracked"],
        vec!["--path", "base.txt", "--orig", abs, "--kind", "renamed"],
    ] {
        let err = gv_err(d, &[&["diff"][..], &args].concat());
        assert!(err.contains("a path inside the repo"), "{args:?}: {err}");
        assert!(!err.contains("secret"));
    }
    let _ = std::fs::remove_file(&outside);

    write(d, "sub/new.txt", "fresh\n");
    write(d, "odd\nname.txt", "fresh\n");
    for path in ["sub/new.txt", "./sub/new.txt", "odd\nname.txt"] {
        let v = gv(d, &["diff", "--path", path, "--kind", "untracked"]);
        assert_eq!(v["rows"].as_array().unwrap().len(), 1, "{path}: {v}");
    }
}

#[test]
fn branch_scope_and_history_before_the_first_commit_say_so() {
    let repo = fixture("json-unborn");
    let d = &repo.dir;
    common::git(d, &["checkout", "-q", "--orphan", "fresh"]);
    for args in [&["status", "--scope", "branch"][..], &["log"]] {
        let err = gv_err(d, args);
        assert!(err.starts_with("no commits yet, so "), "{args:?}: {err}");
        assert!(!err.contains("fatal"), "{err}");
    }
    // With commits, a failure still says git's own words.
    common::git(d, &["checkout", "-q", "main"]);
    let err = gv_err(d, &["log", "--merge-base", "nosuchrev"]);
    assert!(err.contains("nosuchrev"), "{err}");
}

// ---- history for the graph and for one file ------------------------------------------

fn shas(v: &Value) -> Vec<String> {
    v["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["sha"].as_str().unwrap().to_string())
        .collect()
}

fn subjects(v: &Value) -> Vec<&str> {
    v["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["subject"].as_str().unwrap())
        .collect()
}

/// main: base ← side ← merge (side branch `feat`, remote ref `origin/main`,
/// tag `v1`); `other` is a branch HEAD doesn't reach.
fn merged(name: &str) -> common::TempRepo {
    let repo = fixture(name);
    let d = &repo.dir;
    common::git(d, &["checkout", "-q", "-b", "feat"]);
    write(d, "feat.txt", "f\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "on feat"]);
    common::git(d, &["checkout", "-q", "main"]);
    write(d, "main.txt", "m\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "on main"]);
    common::git(d, &["merge", "-q", "--no-ff", "feat", "-m", "merge feat"]);
    common::git(d, &["tag", "v1"]);
    common::git(d, &["checkout", "-q", "-b", "other", "main~1"]);
    write(d, "other.txt", "o\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "only on other"]);
    common::git(d, &["checkout", "-q", "main"]);
    common::git(d, &["update-ref", "refs/remotes/origin/main", "main~1"]);
    repo
}

#[test]
fn log_gives_each_commit_its_parents_and_its_refs_told_apart() {
    let repo = merged("json-log-graph");
    let log = gv(&repo.dir, &["log"]);
    // Parents after their children; HEAD's history only.
    assert_eq!(subjects(&log), ["merge feat", "on main", "on feat", "base"]);
    let commits = log["commits"].as_array().unwrap();
    let all = shas(&log);
    let parents = |i: usize| -> Vec<&str> {
        commits[i]["parents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p.as_str().unwrap())
            .collect()
    };
    // A merge: the first parent is the branch it was made on.
    assert_eq!(parents(0), [all[1].as_str(), all[2].as_str()]);
    assert_eq!(parents(1), [all[3].as_str()]);
    assert!(parents(3).is_empty(), "a root commit has no parents");

    assert_eq!(
        commits[0]["decor"],
        serde_json::json!([
            {"kind": "branch", "name": "main", "current": true},
            {"kind": "tag", "name": "v1"}
        ])
    );
    assert_eq!(
        commits[0]["refs"],
        serde_json::json!(["HEAD -> main", "tag: v1"])
    );
    assert_eq!(
        commits[1]["decor"],
        serde_json::json!([{"kind": "remote", "name": "origin/main"}])
    );
    assert_eq!(commits[1]["refs"], serde_json::json!(["origin/main"]));
    assert_eq!(
        commits[2]["decor"],
        serde_json::json!([{"kind": "branch", "name": "feat"}])
    );
    // A detached HEAD is a pill of its own.
    common::git(&repo.dir, &["checkout", "-q", "--detach"]);
    let detached = gv(&repo.dir, &["log", "--limit", "1"]);
    assert_eq!(
        detached["commits"][0]["decor"][0],
        serde_json::json!({"kind": "head", "name": "HEAD"})
    );
}

#[test]
fn log_all_lists_every_branch_in_date_order_with_children_before_parents() {
    let repo = merged("json-log-all");
    let mine = gv(&repo.dir, &["log"]);
    assert!(!subjects(&mine).contains(&"only on other"));
    let log = gv(&repo.dir, &["log", "--all"]);
    let all = subjects(&log);
    assert_eq!(all.len(), 5, "{all:?}");
    assert!(all.contains(&"only on other"));
    // No commit before one of its children, whatever the clocks say.
    let order = shas(&log);
    for c in log["commits"].as_array().unwrap() {
        let at = order
            .iter()
            .position(|s| s == c["sha"].as_str().unwrap())
            .unwrap();
        for p in c["parents"].as_array().unwrap() {
            let parent = order.iter().position(|s| s == p.as_str().unwrap()).unwrap();
            assert!(parent > at, "{} listed before its child", p);
        }
    }
    // The branch only filter keeps working with it: what the base's
    // merge-base doesn't reach.
    let base = shas(&gv(&repo.dir, &["log"])).pop().unwrap();
    let beyond = gv(&repo.dir, &["log", "--all", "--merge-base", &base]);
    assert_eq!(
        beyond["commits"].as_array().unwrap().len(),
        4,
        "{:?}",
        subjects(&beyond)
    );
    assert!(!subjects(&beyond).contains(&"base"));
}

#[test]
fn log_pages_with_skip_and_says_whether_there_is_more() {
    let repo = fixture("json-log-pages");
    for i in 0..5 {
        write(&repo.dir, "base.txt", &format!("{i}\n"));
        common::git(&repo.dir, &["commit", "-q", "-am", &format!("c{i}")]);
    }
    let first = gv(&repo.dir, &["log", "--limit", "4"]);
    assert_eq!(subjects(&first), ["c4", "c3", "c2", "c1"]);
    assert_eq!(first["more"], true);
    let rest = gv(&repo.dir, &["log", "--limit", "4", "--skip", "4"]);
    assert_eq!(subjects(&rest), ["c0", "base"]);
    assert_eq!(rest["more"], false);
    // Exactly one page left: no more.
    let exact = gv(&repo.dir, &["log", "--limit", "2", "--skip", "4"]);
    assert_eq!(exact["more"], false);
    // Nothing is taken as an option or a revision expression.
    for bad in [
        &["log", "--rev", "--output=x"][..],
        &["log", "--merge-base", "main..HEAD"],
    ] {
        gv_err(&repo.dir, bad);
    }
    // Output stays bounded.
    let big = gv(&repo.dir, &["log", "--limit", "999999"]);
    assert!(big["commits"].as_array().unwrap().len() <= 1000);
}

#[test]
fn log_of_a_file_follows_renames_and_names_the_file_in_each_commit() {
    let repo = fixture("json-log-follow");
    let d = &repo.dir;
    write(d, "old.txt", "a\nb\nc\nd\ne\nf\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "add old"]);
    write(d, "unrelated.txt", "x\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "unrelated"]);
    common::git(d, &["mv", "old.txt", "new name.txt"]);
    common::git(d, &["commit", "-q", "-m", "rename"]);
    write(d, "new name.txt", "a\nb\nc\nd\ne\nf\ng\n");
    common::git(d, &["commit", "-q", "-am", "edit"]);

    let log = gv(d, &["log", "--path", "new name.txt"]);
    assert_eq!(subjects(&log), ["edit", "rename", "add old"]);
    let rows: Vec<(String, Value, String)> = log["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            (
                c["path"].as_str().unwrap().to_string(),
                c["orig"].clone(),
                c["letter"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            ("new name.txt".to_string(), Value::Null, "M".to_string()),
            (
                "new name.txt".to_string(),
                serde_json::json!("old.txt"),
                "R".to_string()
            ),
            ("old.txt".to_string(), Value::Null, "A".to_string()),
        ]
    );
    // What the diff pane asks for: the file as that commit named it.
    let sha = log["commits"][1]["sha"].as_str().unwrap();
    let diff = gv(
        d,
        &[
            "diff",
            "--path",
            "new name.txt",
            "--orig",
            "old.txt",
            "--kind",
            "renamed",
            "--commit",
            sha,
        ],
    );
    assert!(
        diff["empty"] == true || marks(&diff).iter().all(|m| m.starts_with(' ')),
        "{diff}"
    );
    let first = log["commits"][2]["sha"].as_str().unwrap();
    let diff = gv(
        d,
        &[
            "diff", "--path", "old.txt", "--kind", "added", "--commit", first,
        ],
    );
    assert_eq!(marks(&diff).len(), 6);

    // The path is taken literally: a glob names no file.
    write(d, "star*.txt", "s\n");
    common::git(d, &["add", "-f", "."]);
    common::git(d, &["commit", "-q", "-m", "star"]);
    assert_eq!(subjects(&gv(d, &["log", "--path", "star*.txt"])), ["star"]);
    assert!(subjects(&gv(d, &["log", "--path", "st*.txt"])).is_empty());
    // A path outside the repo is refused as the other ops refuse it.
    gv_err(d, &["log", "--path", "../x"]);
    // Pages of a file's history.
    let page = gv(d, &["log", "--path", "new name.txt", "--limit", "2"]);
    assert_eq!(subjects(&page), ["edit", "rename"]);
    assert_eq!(page["more"], true);
    let rest = gv(
        d,
        &[
            "log",
            "--path",
            "new name.txt",
            "--limit",
            "2",
            "--skip",
            "2",
        ],
    );
    assert_eq!(subjects(&rest), ["add old"]);
    assert_eq!(rest["more"], false);
}

// ---- blame ---------------------------------------------------------------------------------

/// `[subject of each line's commit]` of a blame reply; "(not committed)" for an
/// uncommitted line.
fn blamed(b: &Value) -> Vec<String> {
    let commits = b["commits"].as_array().unwrap();
    b["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| {
            let c = &commits[l["c"].as_u64().unwrap() as usize];
            if c["uncommitted"] == true {
                "(not committed)".to_string()
            } else {
                c["subject"].as_str().unwrap().to_string()
            }
        })
        .collect()
}

fn text_of(b: &Value) -> Vec<String> {
    b["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| {
            l["s"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s[0].as_str().unwrap())
                .collect::<String>()
        })
        .collect()
}

#[test]
fn blame_names_the_commit_of_each_line_and_marks_what_is_not_committed() {
    let repo = fixture("json-blame");
    let d = &repo.dir;
    write(d, "f.rs", "fn one() {}\nfn two() {}\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "first"]);
    write(d, "f.rs", "fn one() {}\nfn two() { 2 }\nfn three() {}\n");
    common::git(d, &["commit", "-q", "-am", "second"]);
    write(
        d,
        "f.rs",
        "fn zero() {}\nfn one() {}\nfn two() { 2 }\nfn three() {}\nlet x = 4;\n",
    );
    common::git(d, &["commit", "-q", "-am", "third"]);
    write(
        d,
        "f.rs",
        "fn zero() {}\nfn one() {}\nfn two() { 2 }\nfn three() {}\nlet x = 4;\nlet y = 5;\n",
    );

    let b = gv(d, &["blame", "--path", "f.rs"]);
    assert_eq!(
        text_of(&b),
        [
            "fn zero() {}",
            "fn one() {}",
            "fn two() { 2 }",
            "fn three() {}",
            "let x = 4;",
            "let y = 5;"
        ]
    );
    assert_eq!(
        blamed(&b),
        [
            "third",
            "first",
            "second",
            "second",
            "third",
            "(not committed)"
        ]
    );
    assert_eq!(b["rev"], Value::Null);
    let commits = b["commits"].as_array().unwrap();
    let first = commits.iter().find(|c| c["subject"] == "first").unwrap();
    assert_eq!(first["author"], "t");
    assert_eq!(first["short"].as_str().unwrap().len(), 7);
    assert_eq!(first["file"], "f.rs");
    assert_eq!(first["boundary"], false);
    assert_eq!(first["uncommitted"], false);
    assert!(first["time"].as_i64().unwrap() > 1_600_000_000);
    // Syntax colours, as the diff has them: more than one run in a Rust line.
    let runs = b["lines"][0]["s"].as_array().unwrap();
    assert!(runs.len() > 1, "{runs:?}");
    assert!(runs[0][1].as_str().unwrap().starts_with('#'));
    assert_eq!(b["plain"], false);

    // "Blame before this change": what the line's commit says it came from.
    let third = commits.iter().find(|c| c["subject"] == "third").unwrap();
    let prev = &third["previous"];
    assert_eq!(prev["path"], "f.rs");
    let before = gv(
        d,
        &[
            "blame",
            "--path",
            "f.rs",
            "--rev",
            prev["sha"].as_str().unwrap(),
        ],
    );
    assert_eq!(blamed(&before), ["first", "second", "second"]);
    assert_eq!(before["rev"], prev["sha"]);
    // A root commit's lines have nothing before them.
    let root = gv(d, &["blame", "--path", "base.txt"]);
    assert_eq!(root["commits"][0]["boundary"], true);
    assert_eq!(root["commits"][0]["previous"], Value::Null);
    // The file as of HEAD: no uncommitted line.
    let head = gv(d, &["blame", "--path", "f.rs", "--rev", "HEAD"]);
    assert!(!blamed(&head).contains(&"(not committed)".to_string()));
    // The line the working tree added has HEAD as its "before".
    let uncommitted = b["commits"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["uncommitted"] == true)
        .unwrap();
    assert_eq!(uncommitted["previous"]["path"], "f.rs");
    let at_head = gv(
        d,
        &[
            "blame",
            "--path",
            "f.rs",
            "--rev",
            uncommitted["previous"]["sha"].as_str().unwrap(),
        ],
    );
    assert_eq!(blamed(&at_head).len(), 5);
}

#[test]
fn blame_follows_a_rename_and_a_new_file_is_all_not_committed() {
    let repo = fixture("json-blame-rename");
    let d = &repo.dir;
    write(d, "old.txt", "a\nb\nc\nd\ne\nf\n");
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "add old"]);
    common::git(d, &["mv", "old.txt", "new.txt"]);
    common::git(d, &["commit", "-q", "-m", "rename"]);
    write(d, "new.txt", "a\nb\nc\nd\ne\nf\ng\n");
    common::git(d, &["commit", "-q", "-am", "append"]);

    let b = gv(d, &["blame", "--path", "new.txt"]);
    // The lines from before the rename are the old file's commit's.
    assert_eq!(
        blamed(&b),
        [
            "add old", "add old", "add old", "add old", "add old", "add old", "append"
        ]
    );
    let old = b["commits"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["subject"] == "add old")
        .unwrap();
    assert_eq!(
        old["file"], "old.txt",
        "the name the file had in that commit"
    );

    // Not known to git yet: untracked, then added to the index.
    write(d, "fresh.txt", "x\ny\n");
    let fresh = gv(d, &["blame", "--path", "fresh.txt"]);
    assert_eq!(blamed(&fresh), ["(not committed)", "(not committed)"]);
    assert_eq!(fresh["commits"][0]["author"], "Not Committed Yet");
    common::git(d, &["add", "fresh.txt"]);
    assert_eq!(
        blamed(&gv(d, &["blame", "--path", "fresh.txt"])),
        ["(not committed)", "(not committed)"]
    );
    // An empty file has no lines.
    write(d, "empty.txt", "");
    assert!(
        gv(d, &["blame", "--path", "empty.txt"])["lines"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn blame_refuses_a_binary_file_a_huge_one_and_a_path_that_is_not_there() {
    let repo = fixture("json-blame-refuse");
    let d = &repo.dir;
    std::fs::write(d.join("bin.dat"), [0u8, 159, 146, 150, 1, 2, 3, 0]).unwrap();
    // Not UTF-8, no NUL.
    std::fs::write(d.join("latin.txt"), [b'a', 0xE9, b'\n']).unwrap();
    // 20,001 short lines.
    write(d, "long.txt", &"x\n".repeat(20_001));
    write(d, "edge.txt", &"x\n".repeat(20_000));
    // Over 2 MiB in few lines.
    write(
        d,
        "wide.txt",
        &format!("{}\n", "y".repeat(2 * 1024 * 1024 + 1)),
    );
    common::git(d, &["add", "."]);
    common::git(d, &["commit", "-q", "-m", "many files"]);

    let refused = |args: &[&str]| -> String {
        let v = gv(d, args);
        assert!(v.get("lines").is_none(), "{v}");
        v["refused"]
            .as_str()
            .unwrap_or_else(|| panic!("{v}"))
            .to_string()
    };
    assert!(refused(&["blame", "--path", "bin.dat"]).contains("binary"));
    assert!(refused(&["blame", "--path", "latin.txt"]).contains("binary"));
    let long = refused(&["blame", "--path", "long.txt"]);
    assert!(long.contains("20001") && long.contains("20000"), "{long}");
    let wide = refused(&["blame", "--path", "wide.txt"]);
    assert!(wide.contains("too big") && wide.contains("2 MB"), "{wide}");
    assert!(refused(&["blame", "--path", "nothing.txt"]).contains("not in the working tree"));
    assert!(refused(&["blame", "--path", "bin.dat", "--rev", "HEAD"]).contains("binary"));
    assert!(refused(&["blame", "--path", "nothing.txt", "--rev", "HEAD"]).contains("not in HEAD"));
    // Right at the limit it is blamed (plain text: too long to colour).
    let edge = gv(d, &["blame", "--path", "edge.txt"]);
    assert_eq!(edge["lines"].as_array().unwrap().len(), 20_000);
    assert_eq!(edge["plain"], true);
    assert_eq!(edge["commits"].as_array().unwrap().len(), 1);
}

#[test]
fn blame_takes_no_option_or_outside_path() {
    let repo = fixture("json-blame-args");
    let d = &repo.dir;
    for rev in ["--output=/tmp/x", "-p", "main", "HEAD~1", "a..b", "HEAD^^"] {
        let err = gv_err(d, &["blame", "--path", "base.txt", "--rev", rev]);
        assert!(err.contains("--rev"), "{rev}: {err}");
    }
    gv_err(d, &["blame", "--path", "../base.txt"]);
    gv_err(d, &["blame", "--path", "/etc/passwd"]);
    gv_err(d, &["blame"]);
}

/// Issue #22: a tracked symlink whose target is a file OUTSIDE the repo must
/// not have its target's bytes read back as worktree content. Git stores a
/// symlink as mode 120000 whose blob is the target path string; a worktree
/// preview must stay consistent with that (show the target text), not cross
/// the repo boundary and disclose unrelated local content. Covers the
/// relative and absolute cases and confirms the git-object sides are
/// unaffected.
#[test]
fn a_worktree_symlink_to_an_outside_file_is_not_dereferenced() {
    use std::os::unix::fs::symlink;
    let repo = fixture("json-symlink-outside");
    let d = &repo.dir;
    let outside = d.parent().unwrap().join(format!(
        "gitview-symlink-outside-{}.txt",
        std::process::id()
    ));
    std::fs::write(&outside, "SYNTHETIC_OUTSIDE_SECRET\n").unwrap();

    // review.md -> ../<outside>, committed so git knows it as a symlink.
    let rel_target = format!("../{}", outside.file_name().unwrap().to_str().unwrap());
    symlink(&rel_target, d.join("review.md")).unwrap();
    // abs.md -> /abs/path/outside, an absolute link.
    symlink(&outside, d.join("abs.md")).unwrap();
    common::git(d, &["add", "-A"]);
    common::git(d, &["commit", "-qm", "symlinks"]);

    for (path, target) in [
        ("review.md", rel_target.as_str()),
        ("abs.md", outside.to_str().unwrap()),
    ] {
        let v = gv(d, &["file", "--path", path, "--side", "worktree"]);
        let text = v["text"].as_str().unwrap_or("");
        assert!(
            !v.to_string().contains("OUTSIDE_SECRET"),
            "{path}: worktree read dereferenced the symlink and disclosed outside content: {v}"
        );
        assert_eq!(
            text, target,
            "{path}: a symlink should read as its target text (git's behaviour), got {v}"
        );
        // The git-object sides already store the link blob; they must keep it.
        let head = gv(d, &["file", "--path", path, "--side", "head"]);
        assert_eq!(
            head["text"].as_str().unwrap_or(""),
            target,
            "{path} head: {head}"
        );
    }
    let _ = std::fs::remove_file(&outside);
}

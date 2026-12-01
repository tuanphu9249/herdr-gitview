//! What a repo's own git config can make gitview run (audit G-3), and where
//! a link may lead (G-4). The fixture's config names programs that write a
//! marker file; running the same command through plain git writes the marker
//! (so the fixture works), running the engine's op must not.
//!
//! Failure modes this catches:
//! - an engine git call without `-c core.fsmonitor=false`, or a diff, log,
//!   show or blame call that runs a textconv or an external diff driver;
//! - blame of a working-tree file running the repo's clean filter;
//! - blame or Preview reading a file through a link that leads out of the
//!   repo, or refusing a link that stays inside.

mod common;

use std::path::{Path, PathBuf};
use std::process::Command;

use common::{fixture, git, write};
use serde_json::Value;

/// `json <op> --repo REPO …`: its one JSON object (ok or not).
fn json(repo: &Path, args: &[&str]) -> Value {
    let out = common::gitview()
        .arg("json")
        .arg(args[0])
        .args(["--repo", &repo.display().to_string()])
        .args(&args[1..])
        .env("GITVIEW_CONFIG_DIR", repo.join(".git/gitview-config"))
        .output()
        .expect("spawn herdr-gitview");
    serde_json::from_slice(&out.stdout).expect("one JSON object")
}

/// A program that writes `<name>` in the markers folder and answers like `cat`.
fn program(repo: &Path, name: &str) -> PathBuf {
    let path = repo.join(".git/programs").join(name);
    write(
        repo,
        &format!(".git/programs/{name}"),
        &format!(
            "#!/bin/sh\ntouch '{}'\ncat\n",
            repo.join(".git/markers").join(name).display()
        ),
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    path
}

fn markers(repo: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(repo.join(".git/markers"))
        .map(|d| {
            d.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn clear(repo: &Path) {
    let _ = std::fs::remove_dir_all(repo.join(".git/markers"));
    std::fs::create_dir_all(repo.join(".git/markers")).unwrap();
}

/// A repo with a committed `a.txt` and an uncommitted edit, whose config
/// names an fsmonitor, a textconv, an external diff, a required clean/smudge
/// filter and a long-running process filter, all through `.gitattributes`.
fn trapped(name: &str) -> common::TempRepo {
    let repo = fixture(name);
    let d = &repo.dir;
    write(
        d,
        ".gitattributes",
        "*.txt diff=x filter=y\n*.md filter=p\n",
    );
    write(d, "a.txt", "one\ntwo\n");
    write(d, "b.md", "# one\n");
    git(d, &["add", "."]);
    git(d, &["commit", "-q", "-m", "second"]);
    write(d, "a.txt", "one\ntwo\nthree\n");
    write(d, "b.md", "# one\nmore\n");
    // Set after the commits: setting up must not write markers.
    for (key, value) in [
        ("core.fsmonitor", program(d, "fsmonitor")),
        ("diff.x.textconv", program(d, "textconv")),
        ("diff.x.command", program(d, "extdiff")),
        ("filter.y.clean", program(d, "clean")),
        ("filter.y.smudge", program(d, "smudge")),
        ("filter.y.required", PathBuf::from("true")),
        ("filter.p.process", program(d, "process")),
    ] {
        // Quoted: the folder's name holds characters the shell reads.
        git(
            d,
            &[
                "config",
                key,
                &format!("'{}'", value.display()).replace("'true'", "true"),
            ],
        );
    }
    clear(d);
    repo
}

/// Run `git args` here (what the engine would do without its guards).
fn plain(repo: &Path, args: &[&str]) {
    let o = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .unwrap();
    assert!(
        o.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&o.stderr)
    );
}

#[test]
fn the_fixture_is_a_trap_for_plain_git() {
    // One fixture per probe: a status leaves an fsmonitor token in the index,
    // after which git no longer looks at the files a diff would name.
    let probe = |name: &str, args: &[&str], marker: &[&str]| {
        let repo = trapped(&format!("guard-trap-{name}"));
        plain(&repo.dir, args);
        let got = markers(&repo.dir);
        assert!(
            marker.iter().all(|m| got.contains(&m.to_string())),
            "git {args:?}: {got:?}"
        );
    };
    probe("status", &["status"], &["fsmonitor"]);
    probe("diff", &["diff", "--", "a.txt"], &["extdiff"]);
    probe(
        "blame-textconv",
        &["blame", "--porcelain", "HEAD", "--", "a.txt"],
        &["textconv"],
    );
    probe(
        "blame-clean",
        &["blame", "--porcelain", "--", "a.txt"],
        &["clean"],
    );
    probe(
        "blame-process",
        &["blame", "--porcelain", "--", "b.md"],
        &["process"],
    );
}

#[test]
fn blame_of_the_working_tree_runs_no_program_of_the_config() {
    let repo = trapped("guard-blame");
    let d = &repo.dir;
    for path in ["a.txt", "b.md"] {
        let b = json(d, &["blame", "--path", path]);
        assert!(b["lines"].is_array(), "{b}");
        let last = b["commits"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["uncommitted"] == true);
        assert!(last, "the added line is still blamed as not committed: {b}");
        assert_eq!(markers(d), Vec::<String>::new(), "after blame of {path}");
    }
    let head = json(d, &["blame", "--path", "a.txt", "--rev", "HEAD"]);
    assert!(head["lines"].is_array(), "{head}");
    assert_eq!(markers(d), Vec::<String>::new(), "after blame --rev");
}

#[test]
fn status_diff_commit_files_and_log_run_no_fsmonitor_textconv_or_external_diff() {
    let repo = trapped("guard-reads");
    let d = &repo.dir;
    let sha = json(d, &["log", "--path", "a.txt"])["commits"][0]["sha"]
        .as_str()
        .unwrap()
        .to_string();
    // A staged change as well, so the cached numstat and name-only run.
    git(d, &["add", "b.md"]);
    clear(d);
    for args in [
        vec!["status"],
        vec![
            "status",
            "--scope",
            "branch",
            "--base",
            "main",
            "--merge-base",
            &sha,
            "--head",
            &sha,
        ],
        vec!["diff", "--path", "a.txt", "--kind", "modified"],
        vec![
            "diff", "--path", "a.txt", "--kind", "modified", "--commit", &sha,
        ],
        vec!["diff", "--path", "a.txt", "--kind", "modified", "--cached"],
        vec!["log", "--path", "a.txt"],
        vec!["log"],
        vec!["commit-files", "--sha", &sha],
        vec!["file", "--path", "a.txt", "--side", "head"],
        vec!["file", "--path", "a.txt", "--side", "index"],
    ] {
        let reply = json(d, &args);
        assert!(reply.get("error").is_none(), "{args:?}: {reply}");
        // The clean and process filters still run for status (see the README):
        // everything else must not have.
        let ran: Vec<String> = markers(d)
            .into_iter()
            .filter(|m| m != "clean" && m != "process")
            .collect();
        assert_eq!(ran, Vec::<String>::new(), "after json {args:?}");
        clear(d);
    }
}

// ---- links (G-4) --------------------------------------------------------------------------

#[cfg(unix)]
#[test]
fn blame_and_file_refuse_a_link_out_of_the_repo_and_read_one_inside() {
    use std::os::unix::fs::symlink;
    let repo = fixture("guard-links");
    let d = &repo.dir;
    let outside = d
        .parent()
        .unwrap()
        .join(format!("outside-{}.md", std::process::id()));
    std::fs::write(&outside, "OUTSIDE-SECRET\n").unwrap();
    symlink(&outside, d.join("out.md")).unwrap();
    symlink("base.txt", d.join("in.txt")).unwrap();
    std::fs::create_dir(d.join("sub")).unwrap();
    symlink(d.parent().unwrap(), d.join("sub/up")).unwrap();

    let b = json(d, &["blame", "--path", "out.md"]);
    let reason = b["refused"]
        .as_str()
        .unwrap_or_else(|| panic!("refused: {b}"));
    assert!(
        reason.contains("outside the repo") && !reason.contains('\n'),
        "{reason}"
    );
    assert!(!b.to_string().contains("OUTSIDE-SECRET"), "{b}");

    let f = json(d, &["file", "--path", "out.md"]);
    assert_eq!(f["kind"], "refused", "{f}");
    assert!(f["reason"].as_str().unwrap().contains("outside the repo"));
    assert!(!f.to_string().contains("OUTSIDE-SECRET"), "{f}");

    // A link to a folder out of the repo, and a file below it.
    let through = json(
        d,
        &[
            "file",
            "--path",
            &format!("sub/up/{}", outside.file_name().unwrap().to_string_lossy()),
        ],
    );
    assert_eq!(through["kind"], "refused", "{through}");

    // A link inside the repo still works.
    let inside = json(d, &["file", "--path", "in.txt"]);
    assert_eq!(inside["kind"], "text", "{inside}");
    assert_eq!(inside["text"], "one\ntwo\n");
    let _ = std::fs::remove_file(outside);
}

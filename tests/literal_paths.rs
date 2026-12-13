//! A path from the caller names one file, never a pathspec. A file called
//! `*.txt` or `:!zz` must not make git touch other files. Each test builds a
//! scratch repo in a temp folder and removes it.

use std::path::{Path, PathBuf};
use std::process::Command;

use herdr_gitview::git::{FileEntry, Repo};

struct TempRepo {
    dir: PathBuf,
    repo: Repo,
}

impl Drop for TempRepo {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn git_out(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@t")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@t")
        .output()
        .expect("spawn git");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn write(dir: &Path, rel: &str, content: &str) {
    std::fs::write(dir.join(rel), content).unwrap();
}

fn fixture(name: &str) -> TempRepo {
    // The tests mean to run without the caller-side workaround.
    assert!(
        std::env::var_os("GIT_LITERAL_PATHSPECS").is_none(),
        "unset GIT_LITERAL_PATHSPECS: it hides the bug these tests check"
    );
    let dir = std::env::temp_dir().join(format!("gitview-literal-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    git_out(&dir, &["init", "-q", "-b", "main"]);
    write(&dir, "base.txt", "one\n");
    git_out(&dir, &["add", "."]);
    git_out(&dir, &["commit", "-q", "-m", "base"]);
    let dir = dir.canonicalize().unwrap();
    let repo = Repo::discover(&dir).unwrap();
    TempRepo { dir, repo }
}

fn entry(t: &TempRepo, path: &str) -> FileEntry {
    t.repo
        .status_entries(true)
        .unwrap()
        .into_iter()
        .find(|e| e.path == Path::new(path))
        .unwrap_or_else(|| panic!("no status entry for {path}"))
}

fn staged(t: &TempRepo) -> Vec<String> {
    let mut v: Vec<String> = git_out(&t.dir, &["diff", "--cached", "--name-only"])
        .lines()
        .map(String::from)
        .collect();
    v.sort();
    v
}

#[test]
fn discard_untracked_star_name_keeps_other_files() {
    let t = fixture("discard-star");
    write(&t.dir, "*.txt", "x\n");
    write(&t.dir, "a.txt", "a\n");
    write(&t.dir, "b.txt", "b\n");
    t.repo.discard(&entry(&t, "*.txt")).unwrap();
    assert!(!t.dir.join("*.txt").exists());
    assert!(t.dir.join("a.txt").exists(), "a.txt was deleted");
    assert!(t.dir.join("b.txt").exists(), "b.txt was deleted");
}

#[test]
fn discard_untracked_magic_name_keeps_other_files() {
    let t = fixture("discard-magic");
    write(&t.dir, ":!zz", "x\n");
    write(&t.dir, "one.md", "1\n");
    write(&t.dir, "two.md", "2\n");
    t.repo.discard(&entry(&t, ":!zz")).unwrap();
    assert!(!t.dir.join(":!zz").exists());
    assert!(t.dir.join("one.md").exists(), "one.md was deleted");
    assert!(t.dir.join("two.md").exists(), "two.md was deleted");
}

/// Commit `b*`, `bar` and `baz`, then change `bar` and `baz` and delete `b*`.
/// (A `b*` that still exists is matched as itself first, so the glob only
/// shows once the file is gone from the folder.)
fn glob_fixture(name: &str) -> TempRepo {
    let t = fixture(name);
    for f in ["b*", "bar", "baz"] {
        write(&t.dir, f, "old\n");
    }
    git_out(
        &t.dir,
        &["--literal-pathspecs", "add", "--", "b*", "bar", "baz"],
    );
    git_out(&t.dir, &["commit", "-q", "-m", "b files"]);
    write(&t.dir, "bar", "new\n");
    write(&t.dir, "baz", "new\n");
    std::fs::remove_file(t.dir.join("b*")).unwrap();
    t
}

#[test]
fn stage_glob_name_stages_only_that_file() {
    let t = glob_fixture("stage-glob");
    t.repo.stage(Path::new("b*")).unwrap();
    assert_eq!(staged(&t), ["b*"]);
}

#[test]
fn unstage_glob_name_unstages_only_that_file() {
    let t = glob_fixture("unstage-glob");
    git_out(&t.dir, &["add", "-A"]);
    assert_eq!(staged(&t), ["b*", "bar", "baz"]);
    t.repo.unstage(Path::new("b*")).unwrap();
    assert_eq!(staged(&t), ["bar", "baz"]);
}

#[test]
fn plain_spaced_and_renamed_paths_still_work() {
    let t = fixture("plain");
    write(&t.dir, "plain.txt", "p\n");
    write(&t.dir, "with space.txt", "s\n");
    t.repo.stage(Path::new("plain.txt")).unwrap();
    t.repo.stage(Path::new("with space.txt")).unwrap();
    assert_eq!(staged(&t), ["plain.txt", "with space.txt"]);
    t.repo.unstage(Path::new("with space.txt")).unwrap();
    assert_eq!(staged(&t), ["plain.txt"]);

    // A staged rename: discard puts the old name back and removes the new.
    git_out(&t.dir, &["mv", "base.txt", "moved name.txt"]);
    let e = entry(&t, "moved name.txt");
    t.repo.discard(&e).unwrap();
    assert!(t.dir.join("base.txt").exists());
    assert!(!t.dir.join("moved name.txt").exists());

    // An untracked file with a plain name is discarded alone.
    write(&t.dir, "keep.txt", "k\n");
    t.repo.discard(&entry(&t, "with space.txt")).unwrap();
    assert!(!t.dir.join("with space.txt").exists());
    assert!(t.dir.join("keep.txt").exists());
}

#[test]
fn stage_many_and_unstage_many_take_names_literally() {
    let t = glob_fixture("many-glob");
    t.repo
        .stage_many(&[PathBuf::from("b*"), PathBuf::from("bar")])
        .unwrap();
    assert_eq!(staged(&t), ["b*", "bar"]);
    t.repo.unstage_many(&[PathBuf::from("b*")]).unwrap();
    assert_eq!(staged(&t), ["bar"]);
}

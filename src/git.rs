use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use anyhow::{Context, Result, bail};

use crate::remote::{Contents, FileFacts, Machine, Run};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    Worktree,
    Branch,
}

/// One entry of `git log` for the history view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitInfo {
    pub sha: String,
    pub short: String,
    pub author: String,
    pub date: String,
    pub subject: String,
    /// The author date relative to now (`3 days ago`).
    pub relative: String,
    /// Branch and tag names pointing at it (`HEAD -> main`, `tag: v1`).
    pub refs: Vec<String>,
    /// The same refs, told apart (the graph's pills).
    pub decor: Vec<Decor>,
    /// Full shas of its parents, first parent first (none: a root commit).
    pub parents: Vec<String>,
    /// A file's history only: what the file was in this commit.
    pub file: Option<FileAt>,
}

/// A ref pointing at a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Decor {
    pub kind: DecorKind,
    /// Without `refs/heads/`, `refs/remotes/` or `refs/tags/`.
    pub name: String,
    /// The branch HEAD is on (`HEAD -> main`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub current: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DecorKind {
    /// A detached HEAD.
    Head,
    Branch,
    /// A remote-tracking branch (`origin/main`).
    Remote,
    Tag,
    Other,
}

/// What a file was in one commit of its history (`log --follow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileAt {
    /// Its path in that commit.
    pub path: String,
    /// Its path in the commit before, when that commit renamed it.
    pub orig: Option<String>,
    pub kind: ChangeKind,
}

/// What [`Repo::log`] asks git for.
#[derive(Debug, Clone, Default)]
pub struct LogQuery<'a> {
    /// Start here (a hex sha) instead of at HEAD.
    pub rev: Option<&'a str>,
    /// Every branch, tag and remote-tracking branch, not only what the start
    /// reaches.
    pub all: bool,
    /// Leave out what this commit reaches: the branch's own commits.
    pub since: Option<&'a str>,
    /// Only the commits that touched this file, following renames.
    pub path: Option<&'a str>,
    pub limit: usize,
    pub skip: usize,
    /// Parents after their children, newest first: what a graph needs.
    pub date_order: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageState {
    Unstaged,
    Staged,
    Partial,
    Untracked,
    /// Branch scope / conflicts: staging is not applicable.
    NA,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEntry {
    /// Repo-relative; the *new* path for renames.
    pub path: PathBuf,
    pub orig_path: Option<PathBuf>,
    pub kind: ChangeKind,
    pub stage: StageState,
    /// None = binary (numstat reports `-`).
    pub adds: Option<u32>,
    pub dels: Option<u32>,
}

/// A status for the app's list: the entries, a rev for each path, and the
/// ignored folders.
#[derive(Debug, Clone)]
pub struct AppStatus {
    /// HEAD's commit (`None` before the first) and branch (`None` when
    /// detached); in worktree scope only (`None` in branch scope).
    pub head: Option<String>,
    pub branch: Option<String>,
    /// git status ran with `--ignore-submodules=dirty`: asked to, or it
    /// failed without it (a submodule path that's a symlink, as some
    /// worktree setups have). Worktree scope only.
    pub skipped_submodules: bool,
    pub entries: Vec<FileEntry>,
    /// Per path: changes when what the index or HEAD say about it changes,
    /// or the worktree file does.
    pub revs: HashMap<PathBuf, String>,
    /// The outermost ignored folders, each ending in `/`.
    pub ignored_dirs: Vec<PathBuf>,
}

#[derive(Debug, Clone)]
pub struct Repo {
    pub root: PathBuf,
    /// Where the repo lives: here, or another machine whose git commands
    /// and file reads all run there (`root` is a path on it).
    pub machine: Machine,
}

/// A git object read by [`Repo::read_blobs`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blob {
    pub oid: String,
    pub content: String,
}

/// Parse `git cat-file --batch` output for `count` requests: a
/// `<oid> <type> <size>` header plus the raw bytes per object, or a
/// `<spec> missing` line.
fn parse_batch(out: &[u8], count: usize) -> Result<Vec<Option<Blob>>> {
    let mut blobs = Vec::with_capacity(count);
    let mut rest = out;
    for _ in 0..count {
        let nl = rest
            .iter()
            .position(|&b| b == b'\n')
            .context("truncated git cat-file output")?;
        let header = String::from_utf8_lossy(&rest[..nl]).into_owned();
        rest = &rest[nl + 1..];
        let fields: Vec<&str> = header.split(' ').collect();
        let size = match fields.as_slice() {
            [_, _, size] => size.parse::<usize>().ok(),
            _ => None,
        };
        let Some(size) = size else {
            blobs.push(None); // "<spec> missing" / "ambiguous"
            continue;
        };
        if rest.len() < size + 1 {
            bail!("truncated git cat-file output");
        }
        let content = &rest[..size];
        rest = &rest[size + 1..]; // object bytes + '\n'
        blobs.push((fields[1] == "blob").then(|| Blob {
            oid: fields[0].to_string(),
            content: String::from_utf8_lossy(content).into_owned(),
        }));
    }
    Ok(blobs)
}

impl Repo {
    /// A repo on this machine whose top level is `root`.
    pub fn local(root: PathBuf) -> Repo {
        Repo {
            root,
            machine: Machine::Local,
        }
    }

    pub fn discover(dir: &Path) -> Result<Repo> {
        Repo::discover_on(dir, Machine::Local)
    }

    /// The repo holding `dir` on `machine`.
    pub fn discover_on(dir: &Path, machine: Machine) -> Result<Repo> {
        let cmd = machine.git(dir, &["rev-parse", "--show-toplevel"], Run::default());
        let out = machine.output(cmd, "git")?;
        if !out.status.success() {
            match machine.name() {
                None => bail!("{} is not inside a git repository", dir.display()),
                Some(m) => bail!(
                    "{} on {m}: {}",
                    dir.display(),
                    crate::remote::remote_error(&String::from_utf8_lossy(&out.stderr))
                ),
            }
        }
        let root = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
        Ok(Repo { root, machine })
    }

    // ---- command wrappers -------------------------------------------------

    /// Run git, error on non-zero exit with stderr in the message. A write
    /// that finds another git holding the index (a shell prompt's status, an
    /// agent's git) is tried again a moment later, up to 4 times: here, in
    /// the one process, so a caller that stops waiting (the app can drop an
    /// exec's reply) still gets the write done.
    fn git(&self, args: &[&str]) -> Result<Vec<u8>> {
        let mut out = self.git_lenient(args)?;
        for _ in 0..4 {
            if out.status.success() || !index_locked(&out.stderr) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(150));
            out = self.git_lenient(args)?;
        }
        if !out.status.success() {
            bail!(
                "git {args:?} failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            );
        }
        Ok(out.stdout)
    }

    /// Run git, return the raw Output regardless of exit code.
    fn git_lenient(&self, args: &[&str]) -> Result<Output> {
        self.git_command(args, Run::default())
            .output()
            .with_context(|| format!("spawning git {args:?}"))
    }

    /// `git <args>` in this repo, on its machine. Diff ignores the optional
    /// locks being off and needs its index auto-refresh off too (see
    /// branch_changes for what that costs). Writes (add, restore) still lock.
    fn git_command(&self, args: &[&str], run: Run) -> Command {
        let mut argv = vec!["-c", "diff.autoRefreshIndex=false"];
        argv.extend(args);
        self.machine.git(&self.root, &argv, run)
    }

    /// Commit what the person means, decided now rather than from a list
    /// that may be stale: with unmerged paths, refuse and change nothing (an
    /// `add` would mark the conflict markers resolved); with something
    /// staged, commit just that; with nothing staged, stage every change
    /// first (`add -A`, or `add -u` when untracked files are hidden, so
    /// none the person can't see go in). Returns whether it staged
    /// everything. Hooks may take a while, so a remote commit gets hc's
    /// longest timeout.
    pub fn commit(&self, message: &str, show_untracked: bool) -> Result<bool> {
        let run = |args: &[&str]| -> Result<()> {
            let out = self
                .git_command(
                    args,
                    Run {
                        timeout: Some(600),
                        ..Run::default()
                    },
                )
                .output()
                .with_context(|| format!("spawning git {args:?}"))?;
            if !out.status.success() {
                bail!("{}", String::from_utf8_lossy(&out.stderr).trim());
            }
            Ok(())
        };
        if !self.git(&["ls-files", "--unmerged", "-z"])?.is_empty() {
            bail!("resolve the merge conflicts first");
        }
        let all = self.staged_count()? == 0;
        if all {
            run(&["add", if show_untracked { "-A" } else { "-u" }])?;
        }
        run(&["commit", "-m", message])?;
        Ok(all)
    }

    /// `(adds, dels)` for untracked files: every line is an add; none for
    /// binaries and files over 1 MiB (see [`untracked_stats`]).
    ///
    /// Only the first [`Self::UNTRACKED_STATS_MAX`] files are read: counting
    /// lines reads each file, and a folder of 20,000 untracked files made
    /// every status take over 2 s (seen 2026-12-01). The rest get no counts.
    fn untracked_stats_many(&self, paths: &[&Path]) -> Vec<(Option<u32>, Option<u32>)> {
        let read = paths.len().min(Self::UNTRACKED_STATS_MAX);
        let mut stats: Vec<(Option<u32>, Option<u32>)> = self
            .machine
            .measure(&self.root, &paths[..read])
            .into_iter()
            .map(untracked_stats)
            .collect();
        stats.resize(paths.len(), (None, None));
        stats
    }

    /// How many untracked files a status reads to count their lines.
    const UNTRACKED_STATS_MAX: usize = 300;

    // ---- branch / base ----------------------------------------------------

    /// Current branch name, None when detached.
    pub fn head_branch(&self) -> Option<String> {
        let out = self
            .git_lenient(&["symbolic-ref", "--quiet", "--short", "HEAD"])
            .ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    /// Ancestor branches considered as the fork parent. Each costs one
    /// `rev-list`, and the most recently updated ancestor is almost always
    /// the one; a handful is enough to be sure.
    const ANCESTOR_CANDIDATES: usize = 4;

    /// Trunk names tried when no ancestor branch explains the fork — the
    /// usual case, because the trunk moves on after a branch is cut from it.
    const TRUNKS: &'static [&'static str] = &[
        "origin/main",
        "origin/master",
        "origin/next",
        "origin/develop",
        "main",
        "master",
        "next",
        "develop",
    ];

    /// The branch this one was most likely created from.
    ///
    /// Ranks candidates by *ancestry*: how many commits separate HEAD from
    /// the point where it diverged from that candidate. Fewest wins, because
    /// that is the branch HEAD left most recently — which is the branch it
    /// was cut from. A branch stacked on another feature branch therefore
    /// diffs against that branch, not against the trunk.
    ///
    /// Known limitation: a branch created *from this one* also has a recent
    /// divergence point. Candidates containing all of HEAD are skipped, which
    /// covers the common shape; set `base` in the config to pin it otherwise.
    fn detect_fork_base(&self) -> Option<String> {
        let head = self.head_sha()?;
        let branch = self.head_branch();
        // A trunk is not cut *from* anything: every branch ever merged into
        // it is an ancestor, and picking the most recent of those would make
        // "branch scope" mean "the last few commits on main".
        if branch.as_deref().map(is_trunk_name).unwrap_or(false) {
            return None;
        }
        let existing = self.ref_names();
        let mut scored: Vec<(u32, u8, usize, String)> = Vec::new();

        // Branches whose tip is an ancestor of HEAD: the tip *is* the
        // divergence point, so this is the strongest evidence of a fork and
        // it costs one call to enumerate.
        for name in self.ancestor_refs(branch.as_deref()) {
            let distance = self.commits_between(&name, "HEAD");
            if distance > 0 {
                scored.push((distance, conventional_rank(&name), name.len(), name));
            }
        }

        // The trunks, which usually are *not* ancestors: they moved on after
        // this branch was cut, so they need a real merge-base.
        for name in self.trunk_refs(branch.as_deref(), &existing) {
            match self.merge_base(&name) {
                // A trunk containing every commit of HEAD has nothing to diff.
                Ok(mb) if mb != head && !mb.is_empty() => {
                    let distance = self.commits_between(&mb, "HEAD");
                    if distance > 0 {
                        scored.push((distance, conventional_rank(&name), name.len(), name));
                    }
                }
                _ => {}
            }
        }

        // Fewest commits since the divergence; ties (siblings cut from one
        // commit) go to the conventional trunk, then to a stable name order.
        scored.sort();
        scored.into_iter().next().map(|(_, _, _, name)| name)
    }

    /// Branch refs whose tip is an ancestor of HEAD, most recently updated
    /// first, minus this branch's own refs.
    fn ancestor_refs(&self, branch: Option<&str>) -> Vec<String> {
        let raw = self
            .git(&[
                "for-each-ref",
                "--merged",
                "HEAD",
                "--sort=-committerdate",
                "--format=%(refname:short)",
                "refs/heads",
                "refs/remotes",
            ])
            .unwrap_or_default();
        let remotes = self.remotes();
        String::from_utf8_lossy(&raw)
            .lines()
            .map(str::trim)
            .filter(|name| !name.is_empty() && !name.ends_with("/HEAD"))
            .filter(|name| !is_own_branch(name, branch, &remotes))
            .take(Self::ANCESTOR_CANDIDATES)
            .map(str::to_string)
            .collect()
    }

    /// Every branch ref name, so trunk candidates can be filtered without a
    /// process per guess.
    fn ref_names(&self) -> std::collections::HashSet<String> {
        String::from_utf8_lossy(
            &self
                .git(&[
                    "for-each-ref",
                    "--format=%(refname:short)",
                    "refs/heads",
                    "refs/remotes",
                ])
                .unwrap_or_default(),
        )
        .lines()
        .map(str::to_string)
        .collect()
    }

    /// The trunk candidates that exist here, `origin/HEAD` first.
    fn trunk_refs(
        &self,
        branch: Option<&str>,
        existing: &std::collections::HashSet<String>,
    ) -> Vec<String> {
        let mut names = Vec::new();
        if let Ok(out) = self.git_lenient(&["symbolic-ref", "refs/remotes/origin/HEAD"])
            && out.status.success()
            && let Some(rest) = String::from_utf8_lossy(&out.stdout)
                .trim()
                .strip_prefix("refs/remotes/")
        {
            names.push(rest.to_string());
        }
        names.extend(Self::TRUNKS.iter().map(|s| s.to_string()));
        let remotes = self.remotes();
        let mut seen = std::collections::HashSet::new();
        names
            .into_iter()
            .filter(|name| existing.contains(name))
            .filter(|name| !is_own_branch(name, branch, &remotes))
            .filter(|name| seen.insert(name.clone()))
            .collect()
    }

    fn remotes(&self) -> Vec<String> {
        String::from_utf8_lossy(&self.git(&["remote"]).unwrap_or_default())
            .lines()
            .map(str::to_string)
            .collect()
    }

    /// Commits in `from..to`, capped: the walk stops once a candidate is
    /// clearly too far away to be the parent, which keeps the search from
    /// paying for the whole history of a large repo. `u32::MAX` when git
    /// can't say, so an unanswerable candidate sorts last rather than first.
    fn commits_between(&self, from: &str, to: &str) -> u32 {
        const FAR_ENOUGH: &str = "--max-count=500";
        let range = format!("{from}..{to}");
        self.git(&["rev-list", "--count", FAR_ENOUGH, &range])
            .ok()
            .and_then(|out| String::from_utf8_lossy(&out).trim().parse().ok())
            .unwrap_or(u32::MAX)
    }

    /// Base branch for branch scope: the branch this one forked from, else
    /// origin/HEAD → origin/main → origin/master → main → master. Last
    /// resort: "HEAD".
    pub fn detect_base(&self) -> String {
        if let Some(fork) = self.detect_fork_base() {
            return fork;
        }
        if let Ok(out) = self.git_lenient(&["symbolic-ref", "refs/remotes/origin/HEAD"])
            && out.status.success()
        {
            let full = String::from_utf8_lossy(&out.stdout);
            // refs/remotes/origin/main -> origin/main
            if let Some(rest) = full.trim().strip_prefix("refs/remotes/") {
                return rest.to_string();
            }
        }
        for candidate in ["origin/main", "origin/master", "main", "master"] {
            if let Ok(out) = self.git_lenient(&["rev-parse", "--verify", "--quiet", candidate])
                && out.status.success()
            {
                return candidate.to_string();
            }
        }
        "HEAD".to_string()
    }

    /// The configured or auto-detected base ref plus its merge-base with
    /// HEAD, resolved in one place for both panes.
    pub fn resolve_base(&self, cfg_base: &str) -> Result<(String, String)> {
        let base = if cfg_base.is_empty() {
            self.detect_base()
        } else {
            cfg_base.to_string()
        };
        let mb = self.merge_base(&base)?;
        Ok((base, mb))
    }

    /// How many commits HEAD has on top of `from` (a ref or merge-base),
    /// so the header can say how much "vs <base>" actually covers. None when
    /// git cannot answer.
    pub fn commits_ahead(&self, from: &str) -> Option<u32> {
        match self.commits_between(from, "HEAD") {
            u32::MAX => None,
            n => Some(n),
        }
    }

    /// The current HEAD commit id (cache key for base resolution).
    pub fn head_sha(&self) -> Option<String> {
        let out = self.git_lenient(&["rev-parse", "HEAD"]).ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    pub fn merge_base(&self, base: &str) -> Result<String> {
        let out = self.git(&["merge-base", "HEAD", base])?;
        Ok(String::from_utf8_lossy(&out).trim().to_string())
    }

    // ---- worktree status --------------------------------------------------

    /// `git status --porcelain=v2`, with a fallback for repositories git
    /// refuses to report on at all.
    ///
    /// A path recorded as a submodule but present as a symlink (which is how
    /// some worktree setups link back to their main checkout) makes status
    /// exit 128 with *no output* — "expected submodule path 'x' not to be a
    /// symbolic link". Retrying with `--ignore-submodules=dirty` gets a full
    /// answer, still listing the submodule path itself as changed; only its
    /// internal dirtiness is hidden. Without this the whole pane had nothing
    /// to show and died.
    ///
    /// `app`: the app's status, with the ignored paths too
    /// (`--ignored=matching`: an ignored folder as one `folder/` record; it
    /// needs `show_untracked`) and the branch headers (`--branch`: HEAD's
    /// commit and branch, so the app asks no one else).
    ///
    /// `skip_submodules`: start with `--ignore-submodules=dirty` (the caller
    /// knows this repo needs it). Also says whether that flag was used.
    ///
    /// `folders`: an untracked folder is one `folder/` record, as git's own
    /// `--untracked-files=normal` has it, not a record per file.
    fn status_raw_with(
        &self,
        show_untracked: bool,
        app: bool,
        skip_submodules: bool,
        folders: bool,
    ) -> Result<(Vec<u8>, bool)> {
        let untracked = match (show_untracked, folders) {
            (false, _) => "--untracked-files=no",
            (true, false) => "--untracked-files=all",
            (true, true) => "--untracked-files=normal",
        };
        let mut args = vec!["status", "--porcelain=v2", "-z", untracked];
        if app {
            args.extend(["--branch", "--no-ahead-behind"]);
            if show_untracked {
                args.push("--ignored=matching");
            }
        }
        let skip = [&args[..], &["--ignore-submodules=dirty"][..]].concat();
        if skip_submodules {
            let out = self.git_lenient(&skip)?;
            if out.status.success() {
                return Ok((out.stdout, true));
            }
            bail!(
                "git status failed: {}",
                first_line(&String::from_utf8_lossy(&out.stderr))
            );
        }
        let out = self.git_lenient(&args)?;
        if out.status.success() {
            return Ok((out.stdout, false));
        }
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let retry = self.git_lenient(&skip)?;
        if retry.status.success() {
            // The app's status says so in its reply instead (one line per
            // status would fill the log in such a repo).
            if !crate::logx::is_app() {
                crate::logx::log(format!(
                    "git status failed ({stderr}); retried ignoring submodule contents"
                ));
            }
            return Ok((retry.stdout, true));
        }
        bail!("git status failed: {}", first_line(&stderr));
    }

    /// [`Repo::status_raw_with`] the plain way: its bytes.
    fn status_raw(&self, show_untracked: bool, app: bool) -> Result<Vec<u8>> {
        Ok(self.status_raw_with(show_untracked, app, false, false)?.0)
    }

    pub fn worktree_status(&self, show_untracked: bool) -> Result<Vec<FileEntry>> {
        let numstats = self.start_numstats();
        let raw = self.status_raw(show_untracked, false);
        // Status's own failure is the one to tell (the numstats fail too).
        let numstats = finish_numstats(numstats);
        self.worktree_entries(&raw?, &numstats?)
    }

    /// [`Repo::worktree_status`]'s entries without their line counts (no
    /// numstat, no untracked file read): one git call, for what only needs
    /// the paths, kinds and stages.
    pub fn status_entries(&self, show_untracked: bool) -> Result<Vec<FileEntry>> {
        let mut entries = parse_porcelain_v2(&self.status_raw(show_untracked, false)?)?;
        sort_entries(&mut entries);
        Ok(entries)
    }

    /// The unstaged and the staged `diff --numstat`, started now so they run
    /// beside the status; see [`finish_numstats`].
    fn start_numstats(
        &self,
    ) -> [(
        &'static [&'static str],
        std::io::Result<std::process::Child>,
    ); 2] {
        use std::process::Stdio;
        NUMSTATS.map(|args| {
            let child = self
                .git_command(args, Run::default())
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn();
            (args, child)
        })
    }

    /// [`Repo::worktree_status`] with what the app's list needs on top: a
    /// rev per file and the ignored folders (see [`AppStatus`]).
    /// `skip_submodules`: what the last reply's
    /// [`AppStatus::skipped_submodules`] said for this repo.
    pub fn app_worktree_status(
        &self,
        show_untracked: bool,
        skip_submodules: bool,
    ) -> Result<AppStatus> {
        let numstats = self.start_numstats();
        let raw = self.status_raw_with(show_untracked, true, skip_submodules, false);
        // Too many untracked files for a list: the folders, as git shows
        // them (a second status, only for such a repo).
        let raw = match raw {
            Ok((raw, skipped)) if untracked_count(&raw) > UNTRACKED_FILES_MAX => {
                self.status_raw_with(show_untracked, true, skipped, true)
            }
            other => other,
        };
        let numstats = finish_numstats(numstats);
        let ((raw, skipped_submodules), numstats) = (raw?, numstats?);
        let entries = self.worktree_entries(&raw, &numstats)?;
        let records = porcelain_records(&raw);
        let (head, branch) = branch_headers(&raw);
        let dirty: Vec<&Path> = records
            .iter()
            .filter(|r| r.worktree_dirty)
            .map(|r| r.path.as_path())
            .collect();
        let mut prints = self.machine.fingerprints(&self.root, &dirty).into_iter();
        let mut revs = HashMap::new();
        let mut ignored = Vec::new();
        for r in &records {
            if r.ignored {
                if r.path.as_os_str().to_string_lossy().ends_with('/') {
                    ignored.push(r.path.clone());
                }
                continue;
            }
            let print = if r.worktree_dirty {
                prints.next().unwrap_or_default()
            } else {
                String::new()
            };
            revs.insert(
                r.path.clone(),
                rev_of(&[r.fields.as_bytes(), print.as_bytes()]),
            );
        }
        let ignored_dirs = if show_untracked {
            ignored
        } else {
            self.ignored_dirs()?
        };
        Ok(AppStatus {
            head,
            branch,
            skipped_submodules,
            entries,
            revs,
            ignored_dirs: cap(ignored_dirs),
        })
    }

    /// [`Repo::branch_changes`] with a rev per file and the ignored folders;
    /// past [`UNTRACKED_FILES_MAX`] untracked files, each untracked folder is
    /// one entry (its path ends in `/`).
    pub fn app_branch_status(&self, merge_base: &str, show_untracked: bool) -> Result<AppStatus> {
        let entries = self.branch_changes_with(merge_base, show_untracked, true)?;
        let present: Vec<&Path> = entries
            .iter()
            .filter(|e| e.kind != ChangeKind::Deleted)
            .map(|e| e.path.as_path())
            .collect();
        let mut prints = self.machine.fingerprints(&self.root, &present).into_iter();
        let mut revs = HashMap::new();
        for e in &entries {
            let print = if e.kind == ChangeKind::Deleted {
                String::new()
            } else {
                prints.next().unwrap_or_default()
            };
            revs.insert(
                e.path.clone(),
                rev_of(&[b"branch", merge_base.as_bytes(), print.as_bytes()]),
            );
        }
        Ok(AppStatus {
            head: None,
            branch: None,
            skipped_submodules: false,
            entries,
            revs,
            ignored_dirs: cap(self.ignored_dirs()?),
        })
    }

    /// The outermost ignored folders (`git ls-files -o -i --exclude-standard
    /// --directory`), each ending in `/`.
    fn ignored_dirs(&self) -> Result<Vec<PathBuf>> {
        let raw = self.git(&[
            "ls-files",
            "-o",
            "-i",
            "--exclude-standard",
            "--directory",
            "-z",
        ])?;
        Ok(String::from_utf8_lossy(&raw)
            .split('\0')
            .filter(|s| s.ends_with('/'))
            .map(PathBuf::from)
            .collect())
    }

    /// `git status`'s porcelain v2 `raw` as the list's entries, with their
    /// line counts, sorted.
    fn worktree_entries(&self, raw: &[u8], numstats: &[Vec<u8>; 2]) -> Result<Vec<FileEntry>> {
        let mut entries = parse_porcelain_v2(raw)?;

        // Merge line stats from numstat (unstaged + staged, summed per path).
        let mut stats: HashMap<PathBuf, Option<(u32, u32)>> = HashMap::new();
        for numstat in numstats {
            for (path, stat) in parse_numstat(numstat) {
                merge_stat(&mut stats, path, stat);
            }
        }
        // A folder entry has no counts (and nothing to read).
        let untracked: Vec<&Path> = entries
            .iter()
            .filter(|e| e.kind == ChangeKind::Untracked && !is_folder(&e.path))
            .map(|e| e.path.as_path())
            .collect();
        let mut untracked = self.untracked_stats_many(&untracked).into_iter();
        for entry in &mut entries {
            match entry.kind {
                ChangeKind::Untracked if is_folder(&entry.path) => {}
                ChangeKind::Untracked => {
                    (entry.adds, entry.dels) = untracked.next().unwrap_or((None, None));
                }
                _ => {
                    if let Some(stat) = stats.get(&entry.path) {
                        (entry.adds, entry.dels) = match stat {
                            Some((a, d)) => (Some(*a), Some(*d)),
                            None => (None, None), // binary
                        };
                    }
                }
            }
        }
        sort_entries(&mut entries);
        Ok(entries)
    }

    // ---- branch scope -----------------------------------------------------

    pub fn branch_changes(&self, merge_base: &str, show_untracked: bool) -> Result<Vec<FileEntry>> {
        self.branch_changes_with(merge_base, show_untracked, false)
    }

    /// [`Repo::branch_changes`]; `folders`: past [`UNTRACKED_FILES_MAX`]
    /// untracked files, an untracked folder is one entry ending in `/`.
    fn branch_changes_with(
        &self,
        merge_base: &str,
        show_untracked: bool,
        folders: bool,
    ) -> Result<Vec<FileEntry>> {
        let raw = self.git(
            &[
                &["diff", merge_base, "--name-status", "-z", "-M"][..],
                &NO_DRIVERS[..],
            ]
            .concat(),
        )?;
        let mut entries = parse_name_status(&raw)?;

        let mut stats: HashMap<PathBuf, Option<(u32, u32)>> = HashMap::new();
        let numstat = self.git(
            &[
                &["diff", merge_base, "--numstat", "-z", "-M"][..],
                &NO_DRIVERS[..],
            ]
            .concat(),
        )?;
        for (path, stat) in parse_numstat(&numstat) {
            merge_stat(&mut stats, path, stat);
        }
        // Without the index auto-refresh, name-status also lists files
        // whose stat info is stale but whose content is unchanged; numstat
        // compares content and leaves them out, so it decides membership.
        entries.retain(|entry| stats.contains_key(&entry.path));
        for entry in &mut entries {
            if let Some(stat) = stats.get(&entry.path) {
                (entry.adds, entry.dels) = match stat {
                    Some((a, d)) => (Some(*a), Some(*d)),
                    None => (None, None),
                };
            }
        }

        // `git diff <rev>` never reports untracked files, but branch scope
        // is documented as merge-base -> working tree, so they belong here
        // too — same as worktree scope, gated by the same setting.
        if show_untracked {
            let seen: std::collections::HashSet<PathBuf> =
                entries.iter().map(|e| e.path.clone()).collect();
            let others = ["ls-files", "--others", "--exclude-standard", "-z"];
            let mut raw = self.git(&others)?;
            if folders && untracked_count_nul(&raw) > UNTRACKED_FILES_MAX {
                // `--directory` gives a wholly untracked folder as one
                // `folder/`, as git status does.
                raw = self
                    .git(&[&others[..], &["--directory", "--no-empty-directory"][..]].concat())?;
            }
            let paths: Vec<PathBuf> = String::from_utf8_lossy(&raw)
                .split('\0')
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .filter(|p| !seen.contains(p))
                .collect();
            let files: Vec<&Path> = paths
                .iter()
                .map(PathBuf::as_path)
                .filter(|p| !is_folder(p))
                .collect();
            let mut stats = self.untracked_stats_many(&files).into_iter();
            for path in paths {
                let (adds, dels) = if is_folder(&path) {
                    (None, None)
                } else {
                    stats.next().unwrap_or((None, None))
                };
                entries.push(FileEntry {
                    path,
                    orig_path: None,
                    kind: ChangeKind::Untracked,
                    stage: StageState::NA,
                    adds,
                    dels,
                });
            }
        }

        sort_entries(&mut entries);
        Ok(entries)
    }

    // ---- diff rendering ---------------------------------------------------

    // ---- file content (for the structured diff renderer) ------------------

    /// A file's content at `rev` (e.g. `HEAD`, a sha, `<sha>^`), or at the
    /// index when `rev` is `":0"`. `None` when the path doesn't exist there.
    pub fn file_at(&self, rev: &str, path: &Path) -> Result<Option<String>> {
        let spec = format!("{rev}:{}", path.to_string_lossy());
        let out = self.git_lenient(&["show", "--no-textconv", "--no-ext-diff", &spec])?;
        if !out.status.success() {
            // hc's own failure (the machine dropped) answers in JSON.
            let stderr = String::from_utf8_lossy(&out.stderr);
            if self.machine != Machine::Local && crate::remote::hc_failure(&stderr).is_some() {
                bail!("git show: {}", crate::remote::remote_error(&stderr));
            }
            return Ok(None); // path absent at that rev (add/delete/rename)
        }
        Ok(Some(String::from_utf8_lossy(&out.stdout).into_owned()))
    }

    /// Read several `rev:path` specs (`:0:path` = the index) in one git
    /// call, each with its object id. `None` = absent at that rev (or not a
    /// file). Paths containing a newline can't be sent this way: error.
    pub fn read_blobs(&self, specs: &[String]) -> Result<Vec<Option<Blob>>> {
        if specs.iter().any(|s| s.contains('\n')) {
            bail!("path contains a newline");
        }
        let out = self.cat_file("--batch", &specs.join("\n"))?;
        parse_batch(&out, specs.len())
    }

    /// The bytes of the blob `spec` (`rev:path`, `:path` = the index),
    /// exact, unless it's over `max` bytes. Missing: no such path at that
    /// rev, or not a file there (a folder, a submodule). Two git calls: the
    /// size first, so a big blob is never read.
    pub fn read_object(&self, spec: &str, max: u64) -> Result<Contents> {
        if spec.contains('\n') {
            bail!("path contains a newline");
        }
        let out = self.cat_file("--batch-check", spec)?;
        // `<oid> <type> <size>`, or `<spec> missing` (exit 0 either way).
        let header = String::from_utf8_lossy(&out);
        let (oid, size) = match header.trim_end().rsplitn(3, ' ').collect::<Vec<_>>()[..] {
            [size, "blob", oid] => (oid.to_string(), size.parse::<u64>().ok()),
            _ => return Ok(Contents::Missing),
        };
        let size = size.context("git cat-file: a blob without a size")?;
        if size > max {
            return Ok(Contents::TooBig(size));
        }
        Ok(Contents::Bytes(self.git(&["cat-file", "blob", &oid])?))
    }

    /// `git cat-file <mode>` (`--batch`, `--batch-check`) answering the
    /// specs in `lines` (one per line): its output. Its failure (on another
    /// machine, hc's: it dropped) is an error that says so.
    fn cat_file(&self, mode: &str, lines: &str) -> Result<Vec<u8>> {
        use std::io::Write;
        use std::process::Stdio;
        let mut child = self
            .git_command(
                &["cat-file", mode],
                Run {
                    stdin: true,
                    ..Run::default()
                },
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .context("spawning git cat-file")?;
        // A few short lines fit the pipe buffer, so writing them all before
        // reading can't deadlock against git's output.
        // A git that exits early (on another machine: hc lost the
        // connection) closes its input, so the write can fail with a broken
        // pipe. Its exit status and stderr say why; report that, not the pipe.
        let wrote = child
            .stdin
            .take()
            .context("git cat-file stdin")?
            .write_all(format!("{lines}\n").as_bytes());
        let out = child.wait_with_output()?;
        if !out.status.success() {
            bail!(
                "git cat-file: {}",
                crate::remote::remote_error(&String::from_utf8_lossy(&out.stderr))
            );
        }
        wrote.context("writing to git cat-file")?;
        Ok(out.stdout)
    }

    /// The working-tree content of a repo-relative path; `None` when
    /// missing. A remote read that fails is an error, not a missing file.
    pub fn file_in_worktree(&self, path: &Path) -> Result<Option<String>> {
        Ok(self
            .machine
            .read(&self.root, path)?
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
    }

    // ---- history ----------------------------------------------------------

    /// Recent commits, newest first.
    pub fn log_commits(&self, limit: usize) -> Result<Vec<CommitInfo>> {
        self.log(&LogQuery {
            limit,
            ..LogQuery::default()
        })
    }

    /// Commits reachable from HEAD but not from `merge_base` — i.e. the
    /// commits this branch added on top of its base.
    pub fn log_branch_commits(&self, merge_base: &str, limit: usize) -> Result<Vec<CommitInfo>> {
        self.log(&LogQuery {
            since: Some(merge_base),
            limit,
            ..LogQuery::default()
        })
    }

    /// `git log` as `q` says, newest first. The file's history takes its
    /// path literally (no globbing) and, for each commit, says what the file
    /// was called there.
    pub fn log(&self, q: &LogQuery) -> Result<Vec<CommitInfo>> {
        // `--skip` does nothing under `--follow`, and a page of a file's
        // history must know the name the file had at its top: so a file's
        // history is read from its start and cut here.
        let (fetch, skip) = match q.path {
            Some(_) => (q.skip + q.limit, 0),
            None => (q.limit, q.skip),
        };
        let n = fetch.to_string();
        let skip = skip.to_string();
        let since = q.since.map(|s| format!("^{s}"));
        // The path is one operand taken literally (`pathspec`), not the global
        // `--literal-pathspecs`, which would reach hooks and filters too.
        let literal = q.path.map(|p| pathspec(Path::new(p)));
        let mut args = vec!["log", "-z", "--decorate=full"];
        args.extend(NO_DRIVERS);
        args.push("--format=%H%x00%P%x00%h%x00%an%x00%ad%x00%s%x00%ar%x00%D%x00");
        args.extend(["--date=short", "-n", &n, "--skip", &skip]);
        if q.date_order {
            args.push("--date-order");
        }
        if q.path.is_some() {
            args.extend(["--follow", "-M", "--name-status"]);
        }
        if q.all {
            args.push("--all");
        } else {
            args.push(q.rev.unwrap_or("HEAD"));
        }
        if let Some(since) = &since {
            args.push(since);
        }
        if let Some(path) = &literal {
            args.extend(["--", path.as_str()]);
        }
        let raw = self.git(&args)?;
        let mut commits = parse_log(&raw, q.path);
        if q.path.is_some() {
            commits.drain(..q.skip.min(commits.len()));
        }
        Ok(commits)
    }

    /// `git blame --porcelain` of `path` as of `rev`, or of the working tree
    /// (see [`crate::blame`]). `rev` must have passed `blame::check_rev`.
    pub fn blame_porcelain(&self, rev: Option<&str>, path: &str) -> Result<String> {
        // Blame of a working-tree file runs the repo's clean filter on it, and
        // a filter is a program the repo's config names. A `-c` that empties
        // each configured filter keeps git from running one (an empty command
        // is no filter; `required` off keeps git from dying on that).
        let overrides = match rev {
            None => self.filter_overrides()?,
            Some(_) => Vec::new(),
        };
        let mut args: Vec<&str> = overrides.iter().map(String::as_str).collect();
        args.extend(["blame", "--porcelain", "--no-textconv"]);
        args.extend(rev);
        // A file name, not a pathspec: blame takes it as it is (no globs, and
        // a `:(literal)` prefix would be part of the name).
        args.extend(["--", path]);
        Ok(String::from_utf8_lossy(&self.git(&args)?).into_owned())
    }

    /// `-c filter.<name>.clean= …` for every filter the config names (in any
    /// file git reads), so git runs none of them. Status and diff still run
    /// them: they need the filter's output to tell a changed file from an
    /// unchanged one (see the README's Safety section).
    fn filter_overrides(&self) -> Result<Vec<String>> {
        let out = self.git_lenient(&[
            "config",
            "--null",
            "--get-regexp",
            r"^filter\..*\.(clean|smudge|process)$",
        ])?;
        // Exit 1: no such key.
        if !out.status.success() && out.status.code() != Some(1) {
            bail!(
                "git config: {}",
                first_line(&String::from_utf8_lossy(&out.stderr))
            );
        }
        let mut names: Vec<String> = String::from_utf8_lossy(&out.stdout)
            .split('\0')
            .filter_map(|entry| entry.split('\n').next())
            .filter_map(|key| {
                let name = [".clean", ".smudge", ".process"]
                    .iter()
                    .find_map(|var| key.strip_suffix(var))?;
                Some(name.to_string())
            })
            .collect();
        names.sort();
        names.dedup();
        Ok(names
            .iter()
            .flat_map(|name| {
                ["clean", "smudge", "process", "required"].map(|var| {
                    let value = if var == "required" { "false" } else { "" };
                    format!("{name}.{var}={value}")
                })
            })
            .flat_map(|setting| ["-c".to_string(), setting])
            .collect())
    }

    /// Files changed by one commit (vs its parent; root commits work too).
    pub fn commit_files(&self, sha: &str) -> Result<Vec<FileEntry>> {
        let common = [
            &["diff-tree", "-r", "--root", "--no-commit-id", "-z", "-M"][..],
            &NO_DRIVERS[..],
        ]
        .concat();
        let raw = self.git(&[&common[..], &["--name-status", sha]].concat())?;
        let mut entries = parse_name_status(&raw)?;

        let numstat = self.git(&[&common[..], &["--numstat", sha]].concat())?;
        let mut stats: HashMap<PathBuf, Option<(u32, u32)>> = HashMap::new();
        for (path, stat) in parse_numstat(&numstat) {
            merge_stat(&mut stats, path, stat);
        }
        for entry in &mut entries {
            if let Some(stat) = stats.get(&entry.path) {
                (entry.adds, entry.dels) = match stat {
                    Some((a, d)) => (Some(*a), Some(*d)),
                    None => (None, None),
                };
            }
        }
        sort_entries(&mut entries);
        Ok(entries)
    }

    // ---- write side (phase 5) ---------------------------------------------

    pub fn stage(&self, p: &Path) -> Result<()> {
        self.stage_many(std::slice::from_ref(&p.to_path_buf()))
    }

    pub fn unstage(&self, p: &Path) -> Result<()> {
        self.unstage_many(std::slice::from_ref(&p.to_path_buf()))
    }

    /// Stage several paths in one `git add` (used for whole folders).
    pub fn stage_many(&self, paths: &[PathBuf]) -> Result<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let owned: Vec<String> = paths.iter().map(|p| pathspec(p)).collect();
        let mut args = vec!["add", "--"];
        args.extend(owned.iter().map(String::as_str));
        self.git(&args)?;
        Ok(())
    }

    /// Throw away a path's worktree changes, keeping what's staged
    /// (`git restore -- <path>`).
    pub fn restore_worktree(&self, p: &Path) -> Result<()> {
        self.git(&["restore", "--", &pathspec(p)])?;
        Ok(())
    }

    /// Unstage several paths in one `git restore --staged`.
    pub fn unstage_many(&self, paths: &[PathBuf]) -> Result<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let owned: Vec<String> = paths.iter().map(|p| pathspec(p)).collect();
        let mut args = vec!["restore", "--staged", "--"];
        args.extend(owned.iter().map(String::as_str));
        self.git(&args)?;
        Ok(())
    }

    /// Throw away all changes to this entry (worktree + index), per kind.
    pub fn discard(&self, e: &FileEntry) -> Result<()> {
        let path = pathspec(&e.path);
        match e.kind {
            ChangeKind::Conflicted => {
                bail!("resolve the conflict in the editor first")
            }
            ChangeKind::Untracked => {
                self.git(&["clean", "-f", "--", &path])?;
            }
            ChangeKind::Renamed => {
                // Unstage restores the old path in the index; then reset the
                // old path's content and sweep the new-path remnant.
                let orig = e
                    .orig_path
                    .as_ref()
                    .map(|p| pathspec(p))
                    .unwrap_or_else(|| path.clone());
                self.git(&["restore", "--staged", "--", &orig, &path])?;
                self.git(&["restore", "--", &orig])?;
                self.git(&["clean", "-f", "--", &path])?;
            }
            _ => match e.stage {
                StageState::Unstaged => {
                    self.git(&["restore", "--", &path])?;
                }
                _ => {
                    // Staged or partial: revert index first, then worktree.
                    self.git(&["restore", "--staged", "--", &path])?;
                    // Newly added files have no HEAD version to restore.
                    if e.kind == ChangeKind::Added {
                        self.git(&["clean", "-f", "--", &path])?;
                    } else {
                        self.git(&["restore", "--", &path])?;
                    }
                }
            },
        }
        Ok(())
    }

    /// Number of files with staged changes.
    pub fn staged_count(&self) -> Result<usize> {
        let out = self.git(
            &[
                &["diff", "--cached", "--name-only", "-z"][..],
                &NO_DRIVERS[..],
            ]
            .concat(),
        )?;
        Ok(out.split(|b| *b == 0).filter(|s| !s.is_empty()).count())
    }

    /// `git log -1 --format=%h %s` — flavor text after a commit.
    pub fn last_commit_summary(&self) -> Option<String> {
        let out = self.git(&["log", "-1", "--format=%h %s"]).ok()?;
        let s = String::from_utf8_lossy(&out).trim().to_string();
        (!s.is_empty()).then_some(s)
    }

    // ---- change detection -------------------------------------------------

    /// Cheap fingerprint of the working tree state; a change means the file
    /// list should refresh. FNV-1a over the raw status bytes. Honors the
    /// untracked setting so hidden untracked churn can't cause refreshes.
    pub fn fingerprint(&self, show_untracked: bool) -> u64 {
        // Same fallback as `worktree_status`, or auto-refresh would go blind
        // in exactly the repositories that need the fallback.
        let raw = self.status_raw(show_untracked, false).unwrap_or_default();
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in &raw {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        hash
    }
}

// ---- parsers (pure functions, unit-testable) ------------------------------

/// A path operand that git takes as exactly this path. After `--` git still
/// globs `*`, `?` and `[...]`, so `app/[slug]/page.tsx` would also hit
/// `app/s/page.tsx`. Folders (`src/`, `.`) still cover what's under them.
/// Per path, not the global `--literal-pathspecs`: that flag exports
/// `GIT_LITERAL_PATHSPECS=1` to hooks and filters, whose own globs would then
/// match nothing.
fn pathspec(p: &Path) -> String {
    format!(":(literal){}", p.to_string_lossy())
}

/// First line of a multi-line git error — git puts the news on top and the
/// advice underneath, and a footer only has room for the news.
pub fn first_line(s: &str) -> String {
    s.lines().next().unwrap_or(s).trim().to_string()
}

/// Parse `git status --porcelain=v2 -z` output. Records are NUL-terminated;
/// rename records (`2 …`) carry one extra NUL-separated field: the orig path.
fn parse_porcelain_v2(raw: &[u8]) -> Result<Vec<FileEntry>> {
    let text = String::from_utf8_lossy(raw);
    let mut fields = text.split('\0');
    let mut entries = Vec::new();

    while let Some(record) = fields.next() {
        if record.is_empty() {
            continue;
        }
        let mut entry = match record.chars().next() {
            Some('1') => {
                let (xy, path) = split_ordinary(record, 8)?;
                FileEntry {
                    path: PathBuf::from(path),
                    orig_path: None,
                    kind: kind_from_xy(xy),
                    stage: stage_from_xy(xy),
                    adds: None,
                    dels: None,
                }
            }
            Some('2') => {
                // `2 XY sub mH mI mW hH hI Xscore path` + NUL + origPath
                let (xy, path) = split_ordinary(record, 9)?;
                let orig = fields
                    .next()
                    .context("rename record missing orig path field")?;
                FileEntry {
                    path: PathBuf::from(path),
                    orig_path: Some(PathBuf::from(orig)),
                    kind: ChangeKind::Renamed,
                    stage: stage_from_xy(xy),
                    adds: None,
                    dels: None,
                }
            }
            Some('u') => {
                let (_, path) = split_ordinary(record, 10)?;
                FileEntry {
                    path: PathBuf::from(path),
                    orig_path: None,
                    kind: ChangeKind::Conflicted,
                    stage: StageState::NA,
                    adds: None,
                    dels: None,
                }
            }
            Some('?') => FileEntry {
                path: PathBuf::from(record[2..].to_string()),
                orig_path: None,
                kind: ChangeKind::Untracked,
                stage: StageState::Untracked,
                adds: None,
                dels: None,
            },
            Some('!') => continue, // ignored files
            _ => continue,         // headers (`# …`) or unknown record types
        };
        // Conflicted overrides whatever kind_from_xy said for '1' records
        // (can't happen — u is its own record type — but keep sort stable).
        if entry.kind == ChangeKind::Conflicted {
            entry.stage = StageState::NA;
        }
        entries.push(entry);
    }
    Ok(entries)
}

/// Split an ordinary/rename/unmerged record: field 1 is XY, the path is
/// everything from field index `path_field` on (paths may contain spaces).
/// The two `diff --numstat` calls of a worktree status: unstaged, staged.
const NUMSTATS: [&[&str]; 2] = [
    &[
        "diff",
        "--numstat",
        "-z",
        "-M",
        "--no-textconv",
        "--no-ext-diff",
    ],
    &[
        "diff",
        "--numstat",
        "-z",
        "-M",
        "--cached",
        "--no-textconv",
        "--no-ext-diff",
    ],
];

/// The outputs of [`Repo::start_numstats`]'s calls; a call that failed is
/// an error, as [`Repo::git`] has it.
fn finish_numstats(
    started: [(
        &'static [&'static str],
        std::io::Result<std::process::Child>,
    ); 2],
) -> Result<[Vec<u8>; 2]> {
    let [unstaged, staged] = started.map(|(args, child)| -> Result<Vec<u8>> {
        let out = child
            .with_context(|| format!("spawning git {args:?}"))?
            .wait_with_output()?;
        if !out.status.success() {
            bail!(
                "git {args:?} failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            );
        }
        Ok(out.stdout)
    });
    Ok([unstaged?, staged?])
}

/// `--branch`'s headers in a porcelain v2 status: HEAD's commit (`None`
/// before the first) and its branch (`None` when detached).
fn branch_headers(raw: &[u8]) -> (Option<String>, Option<String>) {
    let text = String::from_utf8_lossy(raw);
    let (mut head, mut branch) = (None, None);
    for record in text.split('\0') {
        if let Some(oid) = record.strip_prefix("# branch.oid ") {
            head = (oid != "(initial)").then(|| oid.to_string());
        } else if let Some(name) = record.strip_prefix("# branch.head ") {
            branch = (name != "(detached)").then(|| name.to_string());
        }
    }
    (head, branch)
}

/// What a status record says about one path, for its rev.
struct Record {
    path: PathBuf,
    /// Everything but the path: XY, the modes and the HEAD and index object
    /// ids (and for a rename, its score and old path). `?` for untracked.
    fields: String,
    /// The worktree's file may differ from the index (`Y` isn't `.`, an
    /// untracked or conflicted file): its own fingerprint counts.
    worktree_dirty: bool,
    /// A `!` record: an ignored path (a folder ends in `/`).
    ignored: bool,
}

fn porcelain_records(raw: &[u8]) -> Vec<Record> {
    let text = String::from_utf8_lossy(raw);
    let mut fields = text.split('\0');
    let mut out = Vec::new();
    while let Some(record) = fields.next() {
        let path_field = match record.chars().next() {
            Some('1') => 8,
            Some('2') => 9,
            Some('u') => 10,
            Some(c @ ('?' | '!')) if record.len() > 2 => {
                out.push(Record {
                    path: PathBuf::from(&record[2..]),
                    fields: c.to_string(),
                    worktree_dirty: c == '?',
                    ignored: c == '!',
                });
                continue;
            }
            _ => continue,
        };
        let Ok((xy, path)) = split_ordinary(record, path_field) else {
            continue;
        };
        let mut head = record[..record.len() - path.len()].to_string();
        if record.starts_with('2') {
            head.push_str(fields.next().unwrap_or_default());
        }
        out.push(Record {
            path: PathBuf::from(path),
            worktree_dirty: record.starts_with('u') || xy.chars().nth(1) != Some('.'),
            fields: head,
            ignored: false,
        });
    }
    out
}

/// More untracked files than this: a status lists the untracked folders, not
/// their files (21,000 rows made the list slow, seen 2026-12-01).
pub const UNTRACKED_FILES_MAX: usize = 200;

/// An entry that is an untracked folder (its path ends in `/`).
fn is_folder(path: &Path) -> bool {
    path.as_os_str().as_encoded_bytes().ends_with(b"/")
}

/// The untracked (`? `) records of a porcelain status.
fn untracked_count(raw: &[u8]) -> usize {
    raw.split(|b| *b == 0)
        .filter(|r| r.starts_with(b"? "))
        .count()
}

/// The paths of a `ls-files -z` answer.
fn untracked_count_nul(raw: &[u8]) -> usize {
    raw.split(|b| *b == 0).filter(|r| !r.is_empty()).count()
}

/// A rev: a hash of `parts`, 16 hex digits.
fn rev_of(parts: &[&[u8]]) -> String {
    crate::appfile::digest(parts)[..16].to_string()
}

/// At most this many ignored folders go in a reply.
const IGNORED_DIRS_MAX: usize = 200;

/// For every call that can print a diff or its counts: the repo's config (and
/// a `.gitattributes` choosing from it) can name a program for a file type;
/// we read bytes, never what such a program makes of them.
const NO_DRIVERS: [&str; 2] = ["--no-textconv", "--no-ext-diff"];

fn cap(mut dirs: Vec<PathBuf>) -> Vec<PathBuf> {
    dirs.truncate(IGNORED_DIRS_MAX);
    dirs
}

fn split_ordinary(record: &str, path_field: usize) -> Result<(&str, &str)> {
    let xy = record
        .split(' ')
        .nth(1)
        .context("porcelain record missing XY field")?;
    let mut start = 0;
    for _ in 0..path_field {
        start = record[start..]
            .find(' ')
            .map(|i| start + i + 1)
            .context("porcelain record too short")?;
    }
    Ok((xy, &record[start..]))
}

fn kind_from_xy(xy: &str) -> ChangeKind {
    let mut chars = xy.chars();
    let x = chars.next().unwrap_or('.');
    let y = chars.next().unwrap_or('.');
    // Prefer the index (staged) letter; fall back to worktree letter.
    let letter = if x != '.' { x } else { y };
    match letter {
        'A' => ChangeKind::Added,
        'D' => ChangeKind::Deleted,
        'R' => ChangeKind::Renamed,
        _ => ChangeKind::Modified,
    }
}

/// git's stderr when another git holds the index: `Unable to create
/// '…/.git/index.lock': File exists.`
fn index_locked(stderr: &[u8]) -> bool {
    let s = String::from_utf8_lossy(stderr);
    s.contains("index.lock") && s.contains("File exists")
}

fn stage_from_xy(xy: &str) -> StageState {
    let mut chars = xy.chars();
    let x = chars.next().unwrap_or('.');
    let y = chars.next().unwrap_or('.');
    match (x != '.', y != '.') {
        (true, false) => StageState::Staged,
        (false, true) => StageState::Unstaged,
        (true, true) => StageState::Partial,
        (false, false) => StageState::Unstaged, // shouldn't appear
    }
}

/// Parse `git diff --name-status -z -M`: entries are
/// `status NUL path NUL` — renames are `Rnnn NUL orig NUL new NUL`.
fn parse_name_status(raw: &[u8]) -> Result<Vec<FileEntry>> {
    let text = String::from_utf8_lossy(raw);
    let mut fields = text.split('\0');
    let mut entries = Vec::new();
    while let Some(status) = fields.next() {
        if status.is_empty() {
            continue;
        }
        let letter = status.chars().next().unwrap_or('M');
        let (kind, path, orig_path) = match letter {
            'R' | 'C' => {
                let orig = fields.next().context("rename missing orig path")?;
                let new = fields.next().context("rename missing new path")?;
                (ChangeKind::Renamed, new, Some(PathBuf::from(orig)))
            }
            other => {
                let path = fields.next().context("name-status missing path")?;
                let kind = match other {
                    'A' => ChangeKind::Added,
                    'D' => ChangeKind::Deleted,
                    'U' => ChangeKind::Conflicted,
                    _ => ChangeKind::Modified,
                };
                (kind, path, None)
            }
        };
        entries.push(FileEntry {
            path: PathBuf::from(path),
            orig_path,
            kind,
            stage: StageState::NA,
            adds: None,
            dels: None,
        });
    }
    Ok(entries)
}

/// Parse `git diff --numstat -z`. Entry: `adds TAB dels TAB path NUL`;
/// renames instead end with `NUL orig NUL new NUL`. `-` = binary → None.
fn parse_numstat(raw: &[u8]) -> Vec<(PathBuf, Option<(u32, u32)>)> {
    let text = String::from_utf8_lossy(raw);
    let mut fields = text.split('\0');
    let mut out = Vec::new();
    while let Some(field) = fields.next() {
        if field.is_empty() {
            continue;
        }
        let mut cols = field.split('\t');
        let (Some(adds), Some(dels)) = (cols.next(), cols.next()) else {
            continue;
        };
        let path = match cols.next() {
            Some(p) if !p.is_empty() => p.to_string(),
            // rename form: path came as two extra NUL fields (orig, new)
            _ => {
                let _orig = fields.next();
                match fields.next() {
                    Some(new) => new.to_string(),
                    None => continue,
                }
            }
        };
        let stat = match (adds.parse::<u32>(), dels.parse::<u32>()) {
            (Ok(a), Ok(d)) => Some((a, d)),
            _ => None, // `-` = binary
        };
        out.push((PathBuf::from(path), stat));
    }
    out
}

/// How "trunk-like" a branch name is, for breaking ties between candidates
/// that were all cut from the same commit. Lower is more conventional.
fn conventional_rank(name: &str) -> u8 {
    let short = name.rsplit_once('/').map(|(_, b)| b).unwrap_or(name);
    match short {
        "main" => 0,
        "master" => 1,
        "next" => 2,
        "develop" | "development" => 3,
        _ => 4,
    }
}

/// Is this a trunk name rather than a feature branch?
fn is_trunk_name(branch: &str) -> bool {
    conventional_rank(branch) < 4
}

/// Is `name` this branch's own ref? `origin/feature/x` is the same branch as
/// `feature/x`, and diffing a branch against itself shows nothing.
fn is_own_branch(name: &str, branch: Option<&str>, remotes: &[String]) -> bool {
    match branch {
        Some(b) => name == b || remotes.iter().any(|r| name == format!("{r}/{b}")),
        None => false,
    }
}

/// Sum stats per path; binary (None) is contagious.
fn merge_stat(
    stats: &mut HashMap<PathBuf, Option<(u32, u32)>>,
    path: PathBuf,
    stat: Option<(u32, u32)>,
) {
    let slot = stats.entry(path).or_insert(Some((0, 0)));
    *slot = match (*slot, stat) {
        (Some((a1, d1)), Some((a2, d2))) => Some((a1 + a2, d1 + d2)),
        _ => None,
    };
}

/// Untracked file "stats": every line is an add. None for an unreadable
/// file, a binary (NUL byte in the first chunk) and one over 1 MiB, however
/// the machine measured it.
fn untracked_stats(facts: Option<FileFacts>) -> (Option<u32>, Option<u32>) {
    match facts.and_then(|f| f.lines) {
        Some(lines) => (Some(lines), Some(0)),
        None => (None, None),
    }
}

/// Conflicted first, then directory-grouped lexicographic by path.
/// `git log -z --decorate=full` with [`Repo::log`]'s format: per commit
/// eight fields (sha, parents, short sha, author, date, subject, relative
/// date, decorations), each ended by a NUL, one more NUL, and with
/// `--name-status` (`path` is given) `\n<status>` and one or two paths. A
/// merge git lists for a file has no status: the file kept its name there.
///
/// A file's name is followed from the newest commit back: a rename (`R`)
/// gives the name the commits before it knew.
fn parse_log(raw: &[u8], path: Option<&str>) -> Vec<CommitInfo> {
    const FIELDS: usize = 8;
    let text = String::from_utf8_lossy(raw);
    let tokens: Vec<&str> = text.split('\0').collect();
    let mut name = path.map(str::to_string);
    let mut commits = Vec::new();
    let mut i = 0;
    while i + FIELDS <= tokens.len() && !tokens[i].is_empty() {
        let f = &tokens[i..i + FIELDS];
        i += FIELDS + 1; // the record's own terminator
        let mut file = None;
        let status = tokens.get(i).and_then(|t| t.strip_prefix('\n'));
        if let (true, Some(status)) = (name.is_some(), status) {
            let moved = status.starts_with('R') || status.starts_with('C');
            let (orig, now) = if moved {
                let pair = (tokens.get(i + 1), tokens.get(i + 2));
                i += 3;
                match pair {
                    (Some(a), Some(b)) => (Some(a.to_string()), b.to_string()),
                    _ => break,
                }
            } else {
                let one = tokens.get(i + 1).map(|p| p.to_string());
                i += 2;
                match one {
                    Some(p) => (None, p),
                    None => break,
                }
            };
            let kind = match status.chars().next() {
                Some('A') => ChangeKind::Added,
                Some('D') => ChangeKind::Deleted,
                Some('R' | 'C') => ChangeKind::Renamed,
                _ => ChangeKind::Modified,
            };
            name = Some(orig.clone().unwrap_or_else(|| now.clone()));
            file = Some(FileAt {
                path: now,
                orig,
                kind,
            });
        } else if let Some(known) = &name {
            // A merge: the name the commits after it gave.
            file = Some(FileAt {
                path: known.clone(),
                orig: None,
                kind: ChangeKind::Modified,
            });
        }
        let decorations = parse_decorations(f[7]);
        commits.push(CommitInfo {
            sha: f[0].to_string(),
            parents: f[1].split_whitespace().map(str::to_string).collect(),
            short: f[2].to_string(),
            author: f[3].to_string(),
            date: f[4].to_string(),
            subject: f[5].to_string(),
            relative: f[6].to_string(),
            refs: decorations.iter().map(|(short, _)| short.clone()).collect(),
            decor: decorations.into_iter().map(|(_, d)| d).collect(),
            file,
        });
    }
    commits
}

/// `%D` with `--decorate=full` (`HEAD -> refs/heads/main, tag: refs/tags/v1,
/// refs/remotes/origin/main`): each ref as git's short form prints it
/// (`HEAD -> main`, `tag: v1`, `origin/main`) and as a [`Decor`].
fn parse_decorations(raw: &str) -> Vec<(String, Decor)> {
    let mut out = Vec::new();
    for item in raw.split(", ").filter(|r| !r.is_empty()) {
        let decor = |kind, name: &str, current| Decor {
            kind,
            name: name.to_string(),
            current,
        };
        let (short, d) = if let Some(full) = item.strip_prefix("HEAD -> ") {
            let name = full.strip_prefix("refs/heads/").unwrap_or(full);
            (
                format!("HEAD -> {name}"),
                decor(DecorKind::Branch, name, true),
            )
        } else if let Some(full) = item.strip_prefix("tag: ") {
            let name = full.strip_prefix("refs/tags/").unwrap_or(full);
            (format!("tag: {name}"), decor(DecorKind::Tag, name, false))
        } else if let Some(name) = item.strip_prefix("refs/heads/") {
            (name.to_string(), decor(DecorKind::Branch, name, false))
        } else if let Some(name) = item.strip_prefix("refs/remotes/") {
            (name.to_string(), decor(DecorKind::Remote, name, false))
        } else if item == "HEAD" {
            (item.to_string(), decor(DecorKind::Head, item, false))
        } else {
            (item.to_string(), decor(DecorKind::Other, item, false))
        };
        out.push((short, d));
    }
    out
}

fn sort_entries(entries: &mut [FileEntry]) {
    entries.sort_by(|a, b| {
        let conflict = |e: &FileEntry| e.kind != ChangeKind::Conflicted;
        conflict(a)
            .cmp(&conflict(b))
            .then_with(|| a.path.cmp(&b.path))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn porcelain_ordinary_records() {
        // staged-only, unstaged-only, partial
        let raw = b"1 M. N... 100644 100644 100644 abc def staged.rs\0\
                    1 .M N... 100644 100644 100644 abc def unstaged.rs\0\
                    1 MM N... 100644 100644 100644 abc def partial.rs\0";
        let entries = parse_porcelain_v2(raw).unwrap();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].stage, StageState::Staged);
        assert_eq!(entries[1].stage, StageState::Unstaged);
        assert_eq!(entries[2].stage, StageState::Partial);
        assert!(entries.iter().all(|e| e.kind == ChangeKind::Modified));
    }

    #[test]
    fn porcelain_rename_carries_orig_path() {
        let raw = b"2 R. N... 100644 100644 100644 abc def R100 new name.rs\0old name.rs\0";
        let entries = parse_porcelain_v2(raw).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, PathBuf::from("new name.rs"));
        assert_eq!(entries[0].orig_path, Some(PathBuf::from("old name.rs")));
        assert_eq!(entries[0].kind, ChangeKind::Renamed);
        assert_eq!(entries[0].stage, StageState::Staged);
    }

    #[test]
    fn porcelain_untracked_conflicted_ignored() {
        let raw = b"? new file.txt\0\
                    u UU N... 100644 100644 100644 100644 a b c conflict.rs\0\
                    ! ignored.log\0";
        let entries = parse_porcelain_v2(raw).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].kind, ChangeKind::Untracked);
        assert_eq!(entries[0].path, PathBuf::from("new file.txt"));
        assert_eq!(entries[1].kind, ChangeKind::Conflicted);
        assert_eq!(entries[1].stage, StageState::NA);
    }

    #[test]
    fn numstat_parses_plain_binary_and_rename() {
        let raw = b"3\t1\tsrc/a.rs\0-\t-\timg.png\x000\t0\0old.rs\0new.rs\0";
        let stats = parse_numstat(raw);
        assert_eq!(stats.len(), 3);
        assert_eq!(stats[0], (PathBuf::from("src/a.rs"), Some((3, 1))));
        assert_eq!(stats[1], (PathBuf::from("img.png"), None));
        assert_eq!(stats[2], (PathBuf::from("new.rs"), Some((0, 0))));
    }

    #[test]
    fn name_status_kinds_and_rename() {
        let raw = b"M\0mod.rs\0A\0added.rs\0D\0gone.rs\0R087\0old.rs\0new.rs\0";
        let entries = parse_name_status(raw).unwrap();
        assert_eq!(entries.len(), 4);
        assert_eq!(entries[0].kind, ChangeKind::Modified);
        assert_eq!(entries[1].kind, ChangeKind::Added);
        assert_eq!(entries[2].kind, ChangeKind::Deleted);
        assert_eq!(entries[3].kind, ChangeKind::Renamed);
        assert_eq!(entries[3].path, PathBuf::from("new.rs"));
        assert_eq!(entries[3].orig_path, Some(PathBuf::from("old.rs")));
    }

    #[test]
    fn merge_stat_sums_and_binary_is_contagious() {
        let mut stats = HashMap::new();
        merge_stat(&mut stats, "a.rs".into(), Some((1, 2)));
        merge_stat(&mut stats, "a.rs".into(), Some((3, 4)));
        merge_stat(&mut stats, "b.png".into(), Some((5, 0)));
        merge_stat(&mut stats, "b.png".into(), None);
        assert_eq!(stats[&PathBuf::from("a.rs")], Some((4, 6)));
        assert_eq!(stats[&PathBuf::from("b.png")], None);
    }

    #[test]
    fn sort_puts_conflicts_first_then_paths() {
        let entry = |path: &str, kind| FileEntry {
            path: path.into(),
            orig_path: None,
            kind,
            stage: StageState::NA,
            adds: None,
            dels: None,
        };
        let mut entries = vec![
            entry("z/deep.rs", ChangeKind::Modified),
            entry("a.rs", ChangeKind::Modified),
            entry("m/conflict.rs", ChangeKind::Conflicted),
        ];
        sort_entries(&mut entries);
        let paths: Vec<_> = entries
            .iter()
            .map(|e| e.path.to_string_lossy().to_string())
            .collect();
        assert_eq!(paths, vec!["m/conflict.rs", "a.rs", "z/deep.rs"]);
    }

    /// One record of `git log -z` as [`Repo::log`] asks for it.
    fn record(sha: &str, parents: &str, subject: &str, decor: &str) -> String {
        format!(
            "{sha}\0{parents}\0{}\0t\0 2026-12-01\0{subject}\03 days ago\0{decor}\0\0",
            &sha[..3]
        )
    }

    #[test]
    fn log_records_carry_parents_and_refs_told_apart() {
        let raw = [
            record("aaa111", "bbb222 ccc333", "merge", "HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main, refs/heads/x"),
            record("bbb222", "", "root", ""),
        ]
        .concat();
        let commits = parse_log(raw.as_bytes(), None);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].parents, ["bbb222", "ccc333"]);
        assert!(commits[1].parents.is_empty());
        assert_eq!(
            commits[0].refs,
            ["HEAD -> main", "tag: v1", "origin/main", "x"]
        );
        let kinds: Vec<_> = commits[0]
            .decor
            .iter()
            .map(|d| (d.kind, d.name.as_str(), d.current))
            .collect();
        assert_eq!(
            kinds,
            [
                (DecorKind::Branch, "main", true),
                (DecorKind::Tag, "v1", false),
                (DecorKind::Remote, "origin/main", false),
                (DecorKind::Branch, "x", false),
            ]
        );
        assert!(commits[0].file.is_none());
        assert_eq!(commits[1].subject, "root");
        assert_eq!(parse_decorations("HEAD")[0].1.kind, DecorKind::Head);
        assert_eq!(parse_decorations("refs/stash")[0].0, "refs/stash");
        assert!(parse_decorations("").is_empty());
    }

    #[test]
    fn a_files_log_follows_the_name_back_through_a_rename() {
        // Newest first: an edit, a merge git lists with no status, the
        // rename (new.rs from old.rs), then the file's own start.
        let raw = [
            record("aaa111", "bbb222", "edit", ""),
            "\nM\0new.rs\0".to_string(),
            record("bbb222", "ccc333 ddd444", "merge", ""),
            record("ccc333", "eee555", "rename", ""),
            "\nR087\0old.rs\0new.rs\0".to_string(),
            record("eee555", "", "add", ""),
            "\nA\0old.rs\0".to_string(),
        ]
        .concat();
        let commits = parse_log(raw.as_bytes(), Some("new.rs"));
        let files: Vec<_> = commits
            .iter()
            .map(|c| {
                let f = c.file.as_ref().unwrap();
                (
                    c.subject.as_str(),
                    f.path.as_str(),
                    f.orig.as_deref(),
                    f.kind,
                )
            })
            .collect();
        assert_eq!(
            files,
            [
                ("edit", "new.rs", None, ChangeKind::Modified),
                ("merge", "new.rs", None, ChangeKind::Modified),
                ("rename", "new.rs", Some("old.rs"), ChangeKind::Renamed),
                ("add", "old.rs", None, ChangeKind::Added),
            ]
        );
    }

    #[test]
    fn a_log_cut_short_gives_what_was_whole() {
        let mut raw = record("aaa111", "", "one", "");
        raw.push_str("bbb222\0");
        assert_eq!(parse_log(raw.as_bytes(), None).len(), 1);
        assert!(parse_log(b"", None).is_empty());
    }
}

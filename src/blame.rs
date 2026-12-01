//! `herdr-gitview json blame`: who last changed each line of a file, for the
//! diff pane's Blame mode. The op's contract is in [`crate::appjson`]'s
//! module doc; this is how it's read.
//!
//! The file's text is read first (the working tree's, or `REV:PATH`), with
//! the limits below, so git is never asked to blame a file the pane
//! couldn't show; `git blame --porcelain` then says which commit each line
//! came from. Every git call and file read goes through [`Repo`], so
//! `--on <machine>` works as for the other ops.

use std::collections::HashMap;
use std::path::Path;

use anyhow::{Result, bail};
use serde::Serialize;

use crate::config::Theme;
use crate::git::Repo;
use crate::remote::Contents;

/// A file with more lines is refused.
pub const MAX_LINES: usize = 20_000;

/// A file over this many bytes is refused.
pub const MAX_BYTES: u64 = 2 * 1024 * 1024;

/// A file with more lines than this is sent as plain text: syntax colours
/// cost a parse of the whole file, and the diff pane doesn't colour more
/// than its own row limit either.
const COLOR_LINES: usize = 5_000;

/// The commit blame names for a line nobody committed yet.
const UNCOMMITTED: &str = "0000000000000000000000000000000000000000";

/// What `blame` replies: the lines with their commit, or why not.
#[derive(Debug, Serialize, PartialEq)]
#[serde(untagged)]
pub enum Reply {
    Refused { refused: String },
    Blame(Blame),
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Blame {
    pub path: String,
    /// The revision blamed (`None`: the working tree).
    pub rev: Option<String>,
    pub commits: Vec<CommitOut>,
    pub lines: Vec<LineOut>,
    /// The text has no syntax colours (a long file).
    pub plain: bool,
}

/// One line's `[text, colour]` runs.
type Runs = Vec<(String, Option<String>)>;

/// One commit the lines came from, once.
#[derive(Debug, Serialize, PartialEq)]
pub struct CommitOut {
    pub sha: String,
    pub short: String,
    pub author: String,
    /// Author time, seconds since 1970.
    pub time: i64,
    pub subject: String,
    /// The lines are not committed yet.
    pub uncommitted: bool,
    /// A root commit of the blamed history: nothing before it.
    pub boundary: bool,
    /// The file's path in that commit.
    pub file: String,
    /// The commit and path "blame before this change" asks for.
    pub previous: Option<Previous>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Previous {
    pub sha: String,
    pub path: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct LineOut {
    /// Index into `commits`.
    pub c: usize,
    /// `[text, colour]` runs.
    pub s: Runs,
}

/// `rev` is a commit id, `HEAD`, or one of them with `^`: it becomes a git
/// argument, so nothing that reads as an option or a range.
pub fn check_rev(rev: &str) -> Result<()> {
    let id = rev.strip_suffix('^').unwrap_or(rev);
    let hex = (4..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit());
    if hex || id == "HEAD" {
        Ok(())
    } else {
        bail!("--rev {rev}: a commit id, or HEAD, with an optional ^")
    }
}

/// Blame `raw` (a path inside the repo) as of `rev`, or in the working tree.
pub fn blame(
    repo: &Repo,
    raw: &str,
    rev: Option<&str>,
    theme: Theme,
    tab_width: usize,
) -> Result<Reply> {
    let path = crate::appfile::inside(raw)?;
    if let Some(rev) = rev {
        check_rev(rev)?;
    }
    let name = path.to_string_lossy().into_owned();
    let contents = match rev {
        None => repo.machine.read_at_most(&repo.root, &path, MAX_BYTES)?,
        Some(rev) => repo.read_object(&format!("{rev}:{name}"), MAX_BYTES)?,
    };
    let bytes = match contents {
        Contents::Missing => {
            return Ok(refused(match rev {
                None => format!("{name} is not in the working tree"),
                Some(rev) => format!("{name} is not in {rev}"),
            }));
        }
        Contents::TooBig(n) => {
            return Ok(refused(format!(
                "{name} is too big to blame ({:.1} MB; the limit is {} MB)",
                n as f64 / 1_048_576.0,
                MAX_BYTES / 1_048_576
            )));
        }
        Contents::Outside => {
            return Ok(refused(crate::appfile::outside_reason(&name)));
        }
        Contents::Bytes(bytes) => bytes,
    };
    let Some(text) = std::str::from_utf8(&bytes)
        .ok()
        .filter(|t| !t.contains('\0'))
    else {
        return Ok(refused(format!("{name} is a binary file")));
    };
    let count = text.lines().count();
    if count > MAX_LINES {
        return Ok(refused(format!(
            "{name} has {count} lines; blame takes at most {MAX_LINES}"
        )));
    }
    let (commits, owner) = match rev {
        // A file git doesn't have yet (untracked, a new staged file): every
        // line is the working tree's own.
        None if matches!(
            repo.read_object(&format!("HEAD:{name}"), 0)?,
            Contents::Missing
        ) =>
        {
            (vec![uncommitted(&name)], vec![0; count])
        }
        _ => parse_porcelain(&repo.blame_porcelain(rev, &name)?, count)?,
    };
    let lines = line_spans(text, &path, theme, tab_width);
    Ok(Reply::Blame(Blame {
        path: name,
        rev: rev.map(str::to_string),
        commits,
        lines: owner
            .into_iter()
            .zip(lines.0)
            .map(|(c, s)| LineOut { c, s })
            .collect(),
        plain: lines.1,
    }))
}

fn refused(reason: String) -> Reply {
    Reply::Refused { refused: reason }
}

fn uncommitted(name: &str) -> CommitOut {
    CommitOut {
        sha: UNCOMMITTED.to_string(),
        short: UNCOMMITTED[..7].to_string(),
        author: "Not Committed Yet".to_string(),
        time: 0,
        subject: String::new(),
        uncommitted: true,
        boundary: false,
        file: name.to_string(),
        previous: None,
    }
}

/// `git blame --porcelain`: per line a `<sha> <orig line> <final line>`
/// header, and the first time a commit comes up its facts (`author`,
/// `author-time`, `summary`, `boundary`, `previous <sha> <path>`,
/// `filename`), then the line itself after a tab. Returns the commits in
/// the order they first come up, and the commit of each of `count` lines.
fn parse_porcelain(raw: &str, count: usize) -> Result<(Vec<CommitOut>, Vec<usize>)> {
    let mut commits: Vec<CommitOut> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut owner = vec![usize::MAX; count];
    let mut rows = raw.split('\n');
    while let Some(header) = rows.next() {
        if header.is_empty() {
            continue;
        }
        let mut f = header.split(' ');
        let (sha, _orig, line) = (f.next(), f.next(), f.next());
        let (Some(sha), Some(line)) = (sha, line.and_then(|l| l.parse::<usize>().ok())) else {
            bail!("git blame: unexpected output {header:?}");
        };
        if !(sha.len() == 40 || sha.len() == 64) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            bail!("git blame: unexpected output {header:?}");
        }
        if line == 0 || line > count {
            bail!("git blame: line {line} of a file of {count} lines");
        }
        let index = match seen.get(sha) {
            // A commit seen before: its line's text follows at once.
            Some(&i) => {
                rows.next();
                i
            }
            // A new one: its facts, up to the line's text.
            None => {
                let mut c = CommitOut {
                    sha: sha.to_string(),
                    short: sha[..7].to_string(),
                    author: String::new(),
                    time: 0,
                    subject: String::new(),
                    uncommitted: sha == UNCOMMITTED,
                    boundary: false,
                    file: String::new(),
                    previous: None,
                };
                for row in rows.by_ref() {
                    if row.starts_with('\t') {
                        break;
                    }
                    let (key, value) = row.split_once(' ').unwrap_or((row, ""));
                    match key {
                        "author" => c.author = value.to_string(),
                        "author-time" => c.time = value.parse().unwrap_or(0),
                        "summary" => c.subject = value.to_string(),
                        "boundary" => c.boundary = true,
                        "filename" => c.file = value.to_string(),
                        "previous" => {
                            if let Some((sha, path)) = value.split_once(' ') {
                                c.previous = Some(Previous {
                                    sha: sha.to_string(),
                                    path: path.to_string(),
                                });
                            }
                        }
                        _ => {}
                    }
                }
                commits.push(c);
                seen.insert(sha.to_string(), commits.len() - 1);
                commits.len() - 1
            }
        };
        owner[line - 1] = index;
    }
    if owner.contains(&usize::MAX) {
        bail!("git blame: the lines it named are not the file's");
    }
    Ok((commits, owner))
}

/// Each line's `[text, colour]` runs, tabs expanded as the diff does, and
/// whether they are plain (no syntax colours).
fn line_spans(text: &str, path: &Path, theme: Theme, tab_width: usize) -> (Vec<Runs>, bool) {
    let text = crate::preview::render::expand_tabs(text, tab_width);
    let hl = crate::preview::highlight::Highlighter::new(theme);
    let plain = text.lines().count() > COLOR_LINES;
    let ext = path.extension().and_then(|e| e.to_str());
    let runs = if plain {
        text.lines().map(|l| hl.plain(l)).collect()
    } else {
        hl.highlight(&text, ext)
    };
    let lines = runs
        .into_iter()
        .map(|line| {
            let mut out: Runs = Vec::new();
            for run in line {
                let colour = Some(format!(
                    "#{:02x}{:02x}{:02x}",
                    run.color.0, run.color.1, run.color.2
                ));
                match out.last_mut() {
                    Some(last) if last.1 == colour => last.0.push_str(&run.text),
                    _ => out.push((run.text, colour)),
                }
            }
            out
        })
        .collect();
    (lines, plain)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn revs_are_commit_ids_or_head_with_an_optional_caret() {
        for ok in ["HEAD", "HEAD^", "abcd", "ABCDEF0123", &format!("{A}^")] {
            assert!(check_rev(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "--output=x",
            "-p",
            "main",
            "a..b",
            "abc",
            "HEAD~1",
            "HEAD^^",
            "abcd^^",
            "x y",
        ] {
            assert!(check_rev(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn porcelain_gives_each_commit_once_and_each_line_its_commit() {
        let raw = format!(
            "{A} 1 1 2\nauthor Ann\nauthor-time 100\nsummary first\nboundary\nfilename f.txt\n\tone\n\
             {A} 2 2\n\ttwo\n\
             {B} 1 3 1\nauthor Bob\nauthor-time 200\nsummary second\nprevious {A} old name.txt\nfilename f.txt\n\tthree\n\
             {A} 3 4\n\tfour\n"
        );
        let (commits, owner) = parse_porcelain(&raw, 4).unwrap();
        assert_eq!(owner, [0, 0, 1, 0]);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].author, "Ann");
        assert!(commits[0].boundary);
        assert_eq!(commits[0].short, "aaaaaaa");
        assert_eq!(commits[1].subject, "second");
        assert_eq!(commits[1].time, 200);
        let prev = commits[1].previous.as_ref().unwrap();
        assert_eq!((prev.sha.as_str(), prev.path.as_str()), (A, "old name.txt"));
        assert!(!commits[1].uncommitted);
    }

    #[test]
    fn porcelain_that_does_not_cover_the_file_is_an_error() {
        let raw = format!("{A} 1 1 1\nauthor Ann\nsummary s\nfilename f\n\tone\n");
        assert!(parse_porcelain(&raw, 2).is_err());
        assert!(parse_porcelain("garbage\n", 1).is_err());
        assert!(parse_porcelain(&format!("{A} 1 9 1\nfilename f\n\tx\n"), 1).is_err());
    }
}

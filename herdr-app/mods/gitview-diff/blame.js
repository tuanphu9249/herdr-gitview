// The diff pane's Blame mode, as data: what to blame for the file shown, the
// engine's reply turned into rows with their bands, and the texts of the
// gutter and the info line. No drawing here (blameview.js draws).

import { previewKind } from "./preview.js";

// What `json blame` is asked for the file a view shows: {rev, path}, or null
// when there's nothing to blame (no file, an image). `rev` null: the working
// tree's file.
// - a commit's file (History, a file's history): the file as that commit has it;
// - the Committed view: the file as of the HEAD the list was built from;
// - a deleted file: as HEAD has it (the working tree has nothing);
// - anything else: the working tree's file, its uncommitted lines marked.
export function blameSpec(view) {
  if (!view || previewKind(view) === "image" || view.path.endsWith("/")) return null; // (an untracked folder: no lines)
  if (view.commit) return { rev: view.commit, path: view.path };
  if (view.section === "committed") return { rev: view.head ?? "HEAD", path: view.path };
  if (view.kind === "deleted") return { rev: "HEAD", path: view.orig ?? view.path };
  return { rev: null, path: view.path };
}

// "Blame before this change" for the line's commit: the parent it came from
// and the file's name there, or null (a root commit: nothing before it).
export function beforeSpec(commit) {
  return commit?.previous ? { rev: commit.previous.sha, path: commit.previous.path } : null;
}

// `herdr-gitview json blame` arguments.
export function blameArgs(view, spec, { dark }) {
  const args = ["blame", "--repo", view.root, "--root", "--path", spec.path, "--theme", dark ? "dark" : "light"];
  if (spec.rev) args.push("--rev", spec.rev);
  if (view.on) args.push("--on", view.on);
  return args;
}

// What identifies a blame: when it changes, the reply is of something else.
// `rev` the file's stamp (the list writes the view again when the file changes).
export const blameKey = (view, spec) => JSON.stringify([view.root, view.on ?? null, spec.path, spec.rev ?? null, view.rev ?? null, view.section, view.commit ?? null]);

// The reply's lines as rows: {i, c (index of its commit), n (line number),
// first (starts a run of lines of one commit: it shows the gutter text), band
// (the run's number, even or odd: the faint band alternates)}.
export function blameRows(data) {
  const rows = [];
  let band = -1;
  let was = -1;
  for (const [i, line] of (data?.lines ?? []).entries()) {
    const first = line.c !== was;
    if (first) band++;
    was = line.c;
    rows.push({ i, c: line.c, n: i + 1, first, band, s: line.s });
  }
  return rows;
}

// How long ago, in the least text: "now", "5m", "3h", "12d", "7mo", "2y".
export function ageOf(time, now = Date.now() / 1000) {
  const s = Math.max(0, now - time);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  const d = Math.floor(s / 86400);
  if (d < 30) return `${d}d`;
  if (d < 365) return `${Math.floor(d / 30)}mo`;
  return `${Math.floor(d / 365)}y`;
}

export const dateOf = (time) => new Date(time * 1000).toISOString().slice(0, 10);

// The left gutter of a run's first line: {sha, author, age}, or {note} for lines
// nobody committed.
export function gutterOf(commit, now) {
  if (!commit || commit.uncommitted) return { note: "not committed" };
  return { sha: commit.short, author: commit.author, age: ageOf(commit.time, now) };
}

// The info line under the lines, for the cursor's commit: the sha, author, date
// and subject in full.
export function infoOf(commit, now) {
  if (!commit) return "";
  if (commit.uncommitted) return "Not committed yet";
  return `${commit.short} · ${commit.author} · ${dateOf(commit.time)} (${ageOf(commit.time, now)} ago) · ${commit.subject || "(no message)"}`;
}

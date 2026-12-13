// The "Since <base>" view's list: one status of four sections from the
// engine's own answers, so nothing new is asked of git. Pure; main.js runs the
// engine.
//   Committed   the base's merge-base → HEAD   (`commit-files`, committed.js)
//   Staged      HEAD → the index               (worktree status)
//   Changes     the index → the working tree   (worktree status)
//   Untracked   files git doesn't know yet     (worktree status, kind "untracked")
// A file can be in more than one. Merge conflicts, when there are any, come
// first: nothing is committed while they stand. The header's totals are of the
// base's merge-base → the working tree (the branch status's files, `whole`).

import { committedStatus } from "./committed.js";

// Whether a branch status found a base other than the branch itself: the
// engine's last resort is "HEAD", and on the trunk its own name. HEAD at the
// merge-base itself (master and origin/master at one commit) has nothing
// committed on top of the base: no base to look from.
export const hasBase = (status) =>
  Boolean(status?.base?.merge_base) && status.base.label !== "HEAD" && status.base.label !== status.branch && status.base.merge_base !== status.head;

// `work`: the worktree status; `branch`: the branch-scope status (the base,
// HEAD and the merge-base → working tree files); `files`: the committed files
// (null: nothing is committed on top of the base).
export function sinceStatus(work, branch, files) {
  const by = (id) => work.sections.find((s) => s.id === id);
  const changes = by("changes")?.files ?? [];
  const staged = by("staged");
  const sections = [
    by("conflicts"),
    ...committedStatus(branch, files).sections.map((s) => ({ ...s, title: "Committed" })),
    staged && { ...staged, title: "Staged" },
    { id: "changes", title: "Changes", cached: false, files: changes.filter((f) => f.kind !== "untracked") },
    { id: "untracked", title: "Untracked", cached: false, files: changes.filter((f) => f.kind === "untracked") },
  ].filter((s) => s?.files.length);
  return {
    ...work,
    scope: "since",
    head: branch.head ?? work.head ?? null,
    base: branch.base ?? null,
    sections,
    whole: branch.sections.flatMap((s) => s.files),
  };
}

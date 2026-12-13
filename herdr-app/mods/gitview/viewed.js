// "Viewed" marks on the list's files. A mark belongs to one file of one
// section of one view: repo, machine, branch, base, section, path, and the
// file's content stamp (`rev` from the status). When the stamp moves the mark
// is gone: the file is not the one that was looked at. The marks are a list of
// [key, stamp] pairs, the newest last, kept in shared state (shared.js
// viewedMarks) and capped, so the store can't grow without limit. Pure.

export const MARKS_MAX = 2000;

// What identifies a file's mark apart from its stamp. `where`: {root, on,
// base}; `branch`: the status's (null on a detached HEAD); `base` is null in
// the Uncommitted view.
export const markKey = (where, branch, section, path) =>
  JSON.stringify([where.on ?? "", where.root, branch ?? "", where.base?.label ?? "", section, path]);

// The content stamp of a list row's file: `stamp` when the list gave one (the
// Committed rows' `rev` is HEAD's sha, which the diff needs, so they carry
// the branch status's stamp of the file as well), else its `rev`.
export const stampOf = (file) => file?.stamp ?? file?.rev ?? null;

// The marks as a lookup: key → stamp.
export const marksMap = (entries) => new Map(entries ?? []);

// Whether the file is marked as it is now. No stamp, no mark.
export const isMarked = (map, key, stamp) => stamp !== null && stamp !== undefined && map.get(key) === stamp;

// The store after `changes`: [{key, stamp, on}]; an `on` change replaces that
// key's mark (a new stamp, and now the newest), an off one removes it. The
// newest `max` marks stay.
export function withMarks(entries, changes, max = MARKS_MAX) {
  const touched = new Set(changes.map((c) => c.key));
  const kept = (entries ?? []).filter(([key]) => !touched.has(key));
  for (const c of changes) if (c.on && c.stamp !== null && c.stamp !== undefined) kept.push([c.key, c.stamp]);
  return kept.slice(-max);
}

// "N of M viewed" over the files of some sections; `viewed(section, file)`.
export function progress(sections, viewed) {
  let done = 0;
  let total = 0;
  for (const s of sections ?? []) {
    for (const f of s.files) {
      total++;
      if (viewed(s, f)) done++;
    }
  }
  return { done, total };
}

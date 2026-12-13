// The list's file filter and its "hide viewed" lens: which files of a status
// the list shows. Pure; filelist.js applies it and the tests run it on plain
// objects.

// The words of a typed filter, lower case: a path matches when it holds every
// one of them, in any order.
export const queryWords = (query) => String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);

export function matchesWords(path, words) {
  const hay = String(path).toLowerCase();
  return words.every((w) => hay.includes(w));
}

// The status with only the files that match `query` and that `skip(section,
// file)` doesn't name (the viewed ones when they're hidden); a section left
// with no file goes. The same object when nothing narrows it.
export function narrow(status, { query = "", skip = null } = {}) {
  const words = queryWords(query);
  if (!words.length && !skip) return status;
  const sections = (status?.sections ?? [])
    .map((s) => ({ ...s, files: s.files.filter((f) => matchesWords(f.path, words) && !skip?.(s, f)) }))
    .filter((s) => s.files.length);
  return { ...status, sections };
}

// The files of a plain list (`whole`: merge-base to the working tree) that match.
export function narrowFiles(files, query) {
  const words = queryWords(query);
  return words.length ? files.filter((f) => matchesWords(f.path, words)) : files;
}

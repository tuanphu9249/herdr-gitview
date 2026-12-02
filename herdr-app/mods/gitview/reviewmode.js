// Review mode (this fork): what gitview does for a diff review that
// `local-review` opened (`tab.new {mod: "gitview-review", props: {id}}`). Pure
// functions, no herdr module: the contract with `local-review json` is the
// shapes here (see reviewclient.js for the calls).
//
// - the item's comparison (`review: {cwd, mode, target, head}`) as a view of
//   the list (`viewPlan`);
// - a note is a review comment: {id, type: "comment", body, anchor: {file,
//   side, line, endLine?, code}, outdated?, createdAt}; `anchorOf` makes the
//   anchor from the diff rows a person selected, `locate` finds the same rows
//   again in a diff, `evaluate` moves a note or marks it outdated;
// - what the pane and the notes list draw (`placeNotes`, `noteViews`).
// Shared by the review mods (linked; install copies it).

export const REVIEW_ID = /^r_[0-9a-f]{12}$/;
export const COMMENT_ID = /^c_[0-9a-f]{8}$/;
export const TAB_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
export const MODES = ["staged", "uncommitted", "last-commit", "branch"];
const SEVERITIES = ["blocker", "major", "minor", "nit"];

// The limits `local-review json comments` enforces (a list that breaks one is
// refused whole).
export const MAX_COMMENTS = 500;
export const MAX_BODY = 20000;
export const MAX_CODE_LINES = 20;
export const MAX_CODE_CHARS = 2000;
const MAX_PATH = 4096;

// Characters that show nothing or reorder what is shown: zero-width space,
// joiners and marks (U+200B-200F), bidi embeds and overrides (U+202A-202E),
// word joiner and invisible operators (U+2060-2064), bidi isolates
// (U+2066-2069) and the byte order mark (U+FEFF). A title that carries them
// can read as another text than the one that was sent (display spoofing).
const HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

// Text from outside (an item, a diff, an agent) without control characters
// (a newline and a tab stay when `multiline`) and without those hidden ones,
// cut at `max` characters. A line or paragraph separator is a control here.
export function cleanText(value, max, { multiline = false } = {}) {
  let s = typeof value === "string" ? value : "";
  s = s.replace(HIDDEN, "");
  s = multiline ? s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, "") : s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

// A repo-relative path as `local-review` accepts it.
export const validRepoPath = (p) =>
  typeof p === "string" && p !== "" && p.length <= MAX_PATH && !/[\u0000-\u001f\u007f-\u009f]/.test(p) && !p.startsWith("/") && !p.split(/[\\/]/).includes("..");

export function newCommentId() {
  return `c_${Math.floor(Math.random() * 2 ** 32).toString(16).padStart(8, "0")}`;
}

// ---- the opening props -------------------------------------------------------------

const word = (value, max) => (typeof value === "string" && value.length <= max && TAB_ID.test(value) ? value : null);

// The props of the launcher mod, `{id, returnTab}`: null without a valid id.
export function launchProps(p) {
  return typeof p?.id === "string" && REVIEW_ID.test(p.id) ? { id: p.id, returnTab: word(p.returnTab, 64) } : null;
}

// The item's `review` object: where the diff is and what it compares; null
// when something is missing (the caller says "not a diff review").
export function readPlan(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mode = MODES.includes(raw.mode) ? raw.mode : null;
  const cwd = typeof raw.cwd === "string" && raw.cwd.startsWith("/") && raw.cwd.length <= MAX_PATH && !/[\u0000-\u001f\u007f]/.test(raw.cwd) ? raw.cwd : null;
  const named = typeof raw.target === "string" && raw.target !== "" && raw.target.length <= 256 && !raw.target.startsWith("-") && !/[\u0000-\u001f\u007f]/.test(raw.target);
  const target = named ? raw.target : null;
  const head = typeof raw.head === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(raw.head) ? raw.head : null;
  if (!mode || !cwd || (mode === "branch" && !target)) return null;
  return { cwd, mode, target, head };
}

// The commands that close the review's tab and go back: [[command, args], …].
// `back` is selected only while it is still a tab of the same space.
export function closeSteps({ tab, back, spaces }) {
  const steps = [["tab.close", { id: tab, confirmed: true }]];
  const space = (spaces ?? []).find((s) => s.tabs?.some((t) => t.id === tab));
  if (back && back !== tab && space?.tabs.some((t) => t.id === back)) steps.push(["tab.select", { id: back }]);
  return steps;
}

// The list's view for a comparison (views.js ids), matched to what
// `local-review` reviews for that mode (lib/git.mjs buildDiff):
// - staged: HEAD vs the index → the Uncommitted view, only its Staged section
//   unfolded (`fold`: the section ids to fold);
// - uncommitted: HEAD vs the working tree and the untracked files → the
//   Uncommitted view;
// - last-commit: HEAD~1 vs HEAD → the files of that commit (`commit`; the
//   item's `head` when it has one, else HEAD);
// - branch: merge-base(target, HEAD) vs HEAD, the working tree left out → the
//   Committed view against `target` (`base`; not the Branch view, which ends
//   at the working tree).
export function viewPlan(plan) {
  switch (plan.mode) {
    case "staged": return { view: "uncommitted", fold: ["changes", "conflicts", "untracked"], commit: null, base: null };
    case "last-commit": return { view: "uncommitted", fold: [], commit: { sha: plan.head }, base: null };
    case "branch": return { view: "committed", fold: [], commit: null, base: { target: plan.target } };
    default: return { view: "uncommitted", fold: [], commit: null, base: null };
  }
}

// The full ref names a branch target can be, best first: `buildDiff` lists the
// local branches, then the remote-tracking ones, and names a branch by git's
// short name (`heads/x` when a tag has the same name).
export const baseRefs = (target) => [`refs/heads/${target}`, `refs/remotes/${target}`, `refs/${target}`];

// What a diff of the pane is, for a note to remember where it was written:
// the section ("staged", "changes", "committed", …) or the commit.
export const scopeKey = (view) => (view?.commit ? `commit:${view.commit}` : view?.section ?? "");

// ---- comments ----------------------------------------------------------------------

function readAnchor(a) {
  if (!a || typeof a !== "object" || !validRepoPath(a.file) || (a.side !== "old" && a.side !== "new") || !Number.isSafeInteger(a.line) || a.line < 1) return null;
  const out = { file: a.file, side: a.side, line: a.line };
  if (Number.isSafeInteger(a.endLine) && a.endLine > a.line) out.endLine = a.endLine;
  if (typeof a.code === "string") out.code = cleanText(a.code, MAX_CODE_CHARS + 20, { multiline: true });
  return out;
}

// One comment of `json get`, cleaned; null for what gitview cannot keep (a
// text comment, a broken one). `suggestion` and `severity` are kept: a list
// gitview saves again must not lose them.
export function readComment(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !COMMENT_ID.test(raw.id)) return null;
  const type = raw.type === "general" ? "general" : raw.type === undefined || raw.type === "comment" ? "comment" : null;
  if (!type) return null;
  const out = { id: raw.id, type, body: cleanText(raw.body, MAX_BODY, { multiline: true }) };
  if (typeof raw.suggestion === "string" && type === "comment") out.suggestion = cleanText(raw.suggestion, MAX_BODY, { multiline: true });
  if (SEVERITIES.includes(raw.severity) && type === "comment") out.severity = raw.severity;
  if (type === "comment") {
    const anchor = readAnchor(raw.anchor);
    if (!anchor) return null;
    out.anchor = anchor;
    if (raw.outdated === true) out.outdated = true;
  }
  out.createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : 0;
  return out;
}

export const readComments = (list) => (Array.isArray(list) ? list.map(readComment).filter(Boolean).slice(0, MAX_COMMENTS) : []);

// ---- anchors from a selection --------------------------------------------------------

const rowText = (r) => cleanText(typeof r?.m === "string" ? r.m.slice(1) : "", 10000, { multiline: true }).replace(/\n/g, " ");

// A note on selected words (Markdown Preview) names them at the head of its
// text: `local-review json comments` keeps no `quote` on a diff anchor (it
// builds the stored anchor from file, side, line, endLine and code), and the
// feedback is made from the text. One line, 200 characters at most.
export function withQuote(text, quote) {
  const words = cleanText(String(quote ?? "").replace(/\s+/g, " ").trim(), 200);
  return words ? `on “${words}”: ${text}` : text;
}

// A note on a committed change names where it was written at the head of its
// text, so the agent knows that the lines are of a commit (or a range of
// commits) and not of the working tree: the engine's message has the file and
// the lines only (a plain note has no more fields there). `note`: {commit},
// {range: {label, mb, head}} or neither; `side` "old": the removed lines'
// numbers. One line; the base's label is cleaned and cut.
export function withWhere(text, note) {
  const old = note.side === "old" ? ", removed lines" : "";
  const short = (sha) => cleanText(String(sha ?? ""), 80).slice(0, 7);
  if (note.commit) return `in commit ${short(note.commit)}${old}: ${text}`;
  if (note.range) {
    const label = cleanText(String(note.range.label ?? ""), 60);
    return `in the committed changes${label ? ` against ${label}` : ""} (${short(note.range.mb)}..${short(note.range.head)})${old}: ${text}`;
  }
  return text;
}

// The anchor of the engine rows a person selected (folds ignored): removed
// rows only → side "old" with old line numbers; anything else → side "new"
// with new line numbers. `code`: the rows with their signs, 20 rows and 2,000
// characters at most. Null when no row has a line number.
export function anchorOf(file, rows) {
  const sel = (rows ?? []).filter((r) => r && r.k !== "fold");
  if (!sel.length || !validRepoPath(file)) return null;
  const old = sel.every((r) => r.k === "del");
  const nums = sel.map((r) => (old ? r.o : r.n)).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!nums.length) return null;
  const line = Math.min(...nums);
  const end = Math.max(...nums);
  let code = "";
  for (const r of sel.slice(0, MAX_CODE_LINES)) {
    const text = `${typeof r.m === "string" && r.m ? r.m[0] : " "}${rowText(r)}`;
    const next = code ? `${code}\n${text}` : text;
    if (next.length > MAX_CODE_CHARS) {
      code = next.slice(0, MAX_CODE_CHARS);
      break;
    }
    code = next;
  }
  return { file, side: old ? "old" : "new", line, ...(end > line ? { endLine: end } : {}), code };
}

// ---- finding a note's rows again --------------------------------------------------------

const numberOn = (side, r) => (side === "old" ? r.o : r.n);

// What `locate` asks of one diff's rows, made once per diff (a diff load places
// every note, and 500 notes of 20 identical lines each on 5,000 rows cost
// seconds when each looks at every position): the texts of the rows that are
// not folds, each text as a number (a comparison is a number test), where each
// number is, and the matches of each code already found.
const indexes = new WeakMap();
function indexOf(rows) {
  let ix = indexes.get(rows);
  if (ix && ix.size === rows.length) return ix;
  const at = [];
  rows.forEach((r, i) => { if (r.k !== "fold") at.push(i); });
  const texts = at.map((i) => rowText(rows[i]));
  const ids = new Map();
  const id = texts.map((t) => {
    if (!ids.has(t)) ids.set(t, ids.size);
    return ids.get(t);
  });
  ix = { size: rows.length, at, texts, ids, id, matches: new Map() };
  indexes.set(rows, ix);
  return ix;
}

// Every place the code's rows are in the diff, for a side: [{first, last,
// line, end, gap: of the anchor's line}], in diff order.
function matchesOf(ix, rows, anchor) {
  const key = `${anchor.side}\n${anchor.code}`;
  const known = ix.matches.get(key);
  if (known) return known;
  const want = anchor.code.split("\n").map((l) => l.slice(1));
  // A code cut at the limit ends in the middle of its last line.
  const cut = anchor.code.length >= MAX_CODE_CHARS;
  const wid = want.map((w) => ix.ids.get(w) ?? -1);
  const last = want.length - 1;
  const out = [];
  for (let p = 0; p + want.length <= ix.at.length; p++) {
    let same = true;
    for (let k = 0; k < want.length && same; k++) same = ix.id[p + k] === wid[k] || (cut && k === last && ix.texts[p + k].startsWith(want[k]));
    if (!same) continue;
    const run = ix.at.slice(p, p + want.length);
    const nums = run.map((i) => numberOn(anchor.side, rows[i])).filter((n) => Number.isSafeInteger(n) && n > 0);
    out.push({ first: run[0], last: run.at(-1), line: nums.length ? Math.min(...nums) : null, end: nums.length ? Math.max(...nums) : null });
  }
  ix.matches.set(key, out);
  return out;
}

// Where the anchor's rows are in a diff's engine rows: {first, last (engine
// indexes), line, endLine}, or null. The rows' texts are compared in order,
// without their signs (a line that was added and is now unchanged still
// holds); when the same rows are in several places, the one nearest to the
// anchor's own line wins.
export function locate(anchor, rows) {
  if (!anchor?.code) return null;
  let best = null;
  let bestGap = Infinity;
  for (const m of matchesOf(indexOf(rows), rows, anchor)) {
    const gap = m.line === null ? Infinity : Math.abs(m.line - anchor.line);
    if (!best || gap < bestGap) {
      best = m;
      bestGap = gap;
    }
  }
  return best && { first: best.first, last: best.last, line: best.line, endLine: best.end };
}

// The anchor's lines lie inside a fold (unchanged lines the diff doesn't
// show): nothing can be said about them.
export function hiddenInFold(anchor, rows) {
  const lo = anchor.line;
  const hi = anchor.endLine ?? anchor.line;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].k !== "fold") continue;
    const before = rows.slice(0, i).findLast((r) => r.k !== "fold" && numberOn(anchor.side, r));
    const after = rows.slice(i + 1).find((r) => r.k !== "fold" && numberOn(anchor.side, r));
    if (lo > (before ? numberOn(anchor.side, before) : 0) && hi < (after ? numberOn(anchor.side, after) : Infinity)) return true;
  }
  return false;
}

// A note without code can only go by its line numbers.
function byLines(anchor, rows) {
  const line = anchor.endLine ?? anchor.line;
  const i = rows.findIndex((r) => r.k !== "fold" && numberOn(anchor.side, r) === line && (anchor.side === "old" ? r.k !== "add" : r.k !== "del"));
  return i < 0 ? null : { first: i, last: i, line: anchor.line, endLine: anchor.endLine ?? null };
}

// The comments of file `file` as the diff of scope `scope` (`scopeKey`) now
// shows them, with the list's `scopes` ({comment id: where it was written}):
// - written in this scope: its rows found elsewhere in the diff → the note
//   moves; not found → outdated (listed apart, saved with `outdated: true`);
//   found again later → not outdated;
// - written nowhere known (a list gitview just read): found → it is of this
//   scope from now; not found proves nothing, it stays as it is;
// - written in another scope: not looked at (the file has other diffs).
// Rows inside a fold can't be checked and stay. Returns `{comments, scopes}`
// (the same objects when nothing changed).
export function evaluate(comments, scopes, file, scope, rows) {
  let list = comments;
  let map = scopes;
  const setComment = (i, next) => {
    if (list === comments) list = [...comments];
    list[i] = next;
  };
  comments.forEach((c, i) => {
    if (c.type !== "comment" || c.anchor.file !== file || !c.anchor.code) return;
    const own = scopes[c.id];
    if (own && own !== scope) return;
    const hit = locate(c.anchor, rows);
    if (!hit) {
      if (own && !c.outdated && !hiddenInFold(c.anchor, rows)) setComment(i, { ...c, outdated: true });
      return;
    }
    const line = hit.line ?? c.anchor.line;
    const endLine = hit.endLine !== null && hit.endLine > line ? hit.endLine : undefined;
    if (line !== c.anchor.line || endLine !== c.anchor.endLine || c.outdated) {
      const { outdated: _gone, ...rest } = c;
      const { endLine: _end, ...anchor } = c.anchor;
      setComment(i, { ...rest, anchor: { ...anchor, line, ...(endLine ? { endLine } : {}) } });
    }
    if (!own) {
      if (map === scopes) map = { ...scopes };
      map[c.id] = scope;
    }
  });
  return { comments: list, scopes: map };
}

// The notes of `file` the pane draws in a diff: each as the pane's note
// {id, text, start, end, side, outdated, at: the engine row it follows}. A
// note whose rows aren't in this diff isn't drawn.
export function placeNotes(comments, file, rows) {
  const out = [];
  for (const c of comments ?? []) {
    if (c.type !== "comment" || c.anchor.file !== file) continue;
    const hit = c.anchor.code ? locate(c.anchor, rows) : byLines(c.anchor, rows);
    if (!hit) continue;
    out.push({
      id: c.id, text: c.body || " ", start: hit.line ?? c.anchor.line, end: hit.endLine ?? hit.line ?? c.anchor.endLine ?? c.anchor.line,
      side: c.anchor.side, outdated: Boolean(c.outdated), at: hit.last, review: true,
    });
  }
  return out;
}

// The list's rows for the notes view: the general comments, the notes, then
// the outdated ones (each with its code), in the order written.
// {id, kind: "general" | "note" | "outdated", file, start, end, side, text, code}
export function noteViews(comments) {
  const view = (c) => ({
    id: c.id,
    kind: c.type === "general" ? "general" : c.outdated ? "outdated" : "note",
    file: c.anchor?.file ?? "",
    start: c.anchor?.line ?? 0,
    end: c.anchor ? c.anchor.endLine ?? c.anchor.line : 0,
    side: c.anchor?.side ?? "new",
    text: c.body,
    code: c.anchor?.code ?? "",
  });
  const all = (comments ?? []).map(view);
  return ["general", "note", "outdated"].flatMap((kind) => all.filter((n) => n.kind === kind));
}

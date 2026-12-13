// A review's state in shared state (key "gitview.reviews"), one record per
// review tab: what the list, the diff pane and the launcher all read. The list
// owns it (loads the item, keeps the lease, saves the comments: reviewsession.js);
// the diff pane and the list's notes view change the comments through
// here, and the list saves what changed (`rev` ahead of `savedRev`).
//
//   {id, returnTab, plan: {cwd, mode, target, head}, phase, message, title,
//    session, comments: [comment], scopes: {<comment id>: where it was written},
//    rev, savedRev, hash, saveError}
//
// `phase`: "loading" and "ready" are review mode (notes are the review's
// comments); "held" (another tab has it), "closed" and "error" are not: the
// tab is plain gitview, and `message` says why in one line.
// Shared by the review mods (linked; install copies it).

import { setShared, shared, spaces } from "herdr";
import { MAX_BODY, MAX_COMMENTS, evaluate, newCommentId } from "./reviewmode.js";

export const reviews = () => shared("gitview.reviews") ?? {};

export function reviewIn(tab) {
  return tab ? reviews()[tab] ?? null : null;
}

// The tab's notes are the review's comments.
export function reviewOn(tab) {
  const phase = reviewIn(tab)?.phase;
  return phase === "loading" || phase === "ready";
}

// The record of a review that is just opening.
export const newReview = ({ id, returnTab = null, plan }) => ({
  id, returnTab, plan, phase: "loading", message: "", title: "", session: "", comments: [], scopes: {}, rev: 0, savedRev: 0, adopted: 0, hash: null, saveError: "",
  opened: Date.now(), // when it began (the bar shows its loading line only after a moment)
});

// Writes the tab's record (the tabs that are gone drop out, so shared.json
// stays bounded).
export function setReview(tab, rec) {
  const live = new Set(spaces().flatMap((s) => s.tabs.map((t) => t.id)));
  const all = Object.fromEntries(Object.entries(reviews()).filter(([t]) => t === tab || live.has(t)));
  all[tab] = rec;
  setShared("gitview.reviews", all);
  return rec;
}

// `patch` over the record, if there is one.
export function patchReview(tab, patch) {
  const rec = reviewIn(tab);
  if (!rec) return null;
  const next = { ...rec, ...patch };
  setShared("gitview.reviews", { ...reviews(), [tab]: next });
  return next;
}

// A change of the comments: `edit(comments, scopes)` returns {comments,
// scopes}, the same objects when it changes nothing. A change of the comments
// moves `rev`, which is what makes the list save. Returns whether it wrote.
export function editComments(tab, edit) {
  const rec = reviewIn(tab);
  if (!rec) return false;
  const scopes = rec.scopes ?? {};
  const r = edit(rec.comments, scopes);
  if (!r || (r.comments === rec.comments && r.scopes === scopes)) return false;
  const edited = r.comments !== rec.comments;
  setShared("gitview.reviews", { ...reviews(), [tab]: { ...rec, comments: r.comments, scopes: r.scopes, rev: rec.rev + (edited ? 1 : 0) } });
  return true;
}

// A new note, written in `scope` (reviewmode.js scopeKey). {ok: true, id} or
// {ok: false, why}.
export function addComment(tab, { body, anchor }, scope) {
  const text = String(body ?? "").trim();
  if (!text) return { ok: false, why: "the note is empty" };
  if (text.length > MAX_BODY) return { ok: false, why: `a note holds ${MAX_BODY.toLocaleString("en-US")} characters at most` };
  const rec = reviewIn(tab);
  if (!rec) return { ok: false, why: "this tab has no review" };
  if (rec.phase !== "ready") return { ok: false, why: "the review is not open" };
  if (rec.comments.length >= MAX_COMMENTS) return { ok: false, why: `a review holds ${MAX_COMMENTS} comments at most` };
  const id = newCommentId();
  const comment = { id, type: "comment", body: text, anchor, createdAt: Date.now() };
  editComments(tab, (comments, scopes) => ({ comments: [...comments, comment], scopes: { ...scopes, [id]: scope } }));
  return { ok: true, id };
}

export function removeComment(tab, id) {
  return editComments(tab, (comments, scopes) => {
    if (!comments.some((c) => c.id === id)) return { comments, scopes };
    const { [id]: _gone, ...rest } = scopes;
    return { comments: comments.filter((c) => c.id !== id), scopes: rest };
  });
}

// The diff of `file` in `scope` was loaded (rows: the engine's): its notes
// move or turn outdated (reviewmode.js evaluate).
export function evaluateFile(tab, file, scope, rows) {
  return editComments(tab, (comments, scopes) => evaluate(comments, scopes, file, scope, rows));
}

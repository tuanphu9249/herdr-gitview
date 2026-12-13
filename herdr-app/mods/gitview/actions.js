// The actions both gitview mods offer, in one place: which section allows
// which op, the discard confirm, sending notes. Shared (linked; install
// copies it).

import { agents, openOverlay, setShared, shared } from "herdr";
import { gv } from "./engine.js";
import { tracer } from "./telemetry.js";
import { notesOf } from "./shared.js";
import { withQuote, withWhere } from "./reviewmode.js";

// Where stage, unstage and discard apply (the engine checks it too). The
// Since view's Untracked section is the engine's `changes` section of
// untracked files (engineSection).
const SECTIONS = { stage: ["changes", "conflicts", "untracked"], unstage: ["staged"], discard: ["changes", "untracked"] };

// The engine's name for a list section: it has no `untracked` one.
export const engineSection = (section) => (section === "untracked" ? "changes" : section);

export function allowed(op, section) {
  return Boolean(SECTIONS[op]?.includes(section));
}

// The ops a row of that section offers, in button order.
export function opsFor(section) {
  return ["stage", "unstage", "discard"].filter((op) => allowed(op, section));
}

// Asks first (the app's confirm dialog). Its Confirm runs
// `<mod>.<verb>:<token>`, which reaches one copy of the mod, not always
// the one that asked (another tab's, while the app's focus lags): what the
// action is goes in shared "gitview.discards" by token, so whichever copy
// hears it does it, once. A token without its record (cancelled long ago,
// or made up) does nothing. `verb`: "discard", or "dismiss" (a review's).
// `traced`: what the trace line says about it. Only ids and paths: the
// detail can hold a review's title, which is not traced.
const DISCARD_MS = 10 * 60 * 1000;
export function confirmAsk(mod, { title, detail, verb, traced }, payload) {
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  const all = Object.fromEntries(Object.entries(shared("gitview.discards") ?? {}).filter(([, r]) => now - r.at < DISCARD_MS));
  setShared("gitview.discards", { ...all, [token]: { mod, verb, at: now, payload } });
  tracer().line("state", { [`${verb}Ask`]: token, what: String(traced ?? "").slice(0, 200) });
  openOverlay({
    mod: "confirm",
    kind: "dialog",
    modal: true,
    width: 420,
    height: 190,
    props: { title, detail, command: { name: `${mod}.${verb}:${token}` } },
  });
}

export function confirmDiscard(mod, what, payload) {
  confirmAsk(mod, { title: "Discard changes?", detail: `${what}: this can't be undone.`, verb: "discard", traced: what }, payload);
}

// The action a `<verb>:<token>` command confirms (taken: it runs once), or
// null.
export function takeConfirmed(mod, command) {
  const verb = command.slice(0, command.indexOf(":"));
  const token = command.slice(verb.length + 1);
  const all = { ...(shared("gitview.discards") ?? {}) };
  const rec = token ? all[token] : null;
  tracer().line("state", { [`${verb}Confirm`]: token, found: Boolean(rec && rec.mod === mod && rec.verb === verb) });
  if (!rec || rec.mod !== mod || rec.verb !== verb || Date.now() - rec.at > DISCARD_MS) return null;
  delete all[token];
  setShared("gitview.discards", all);
  return rec.payload;
}

// The discard a `discard:<token>` command confirms.
export const takeDiscard = takeConfirmed;

// The send dialog for a repo's notes (`key`: shared.js notesKey). Resolves
// false when there are none.
export async function sendNotes(key, space) {
  const notes = key ? notesOf(key) : [];
  if (!notes.length) return false;
  // The engine takes each note's side (`cached`), not our id or section. A
  // note on selected words (this fork) names them at the head of its text, a
  // note on a committed change (this fork) the commit or the range.
  const plain = notes.map(({ id, section, quote, commit, range, side, ...note }) => ({ ...note, text: withWhere(withQuote(note.text, quote), { commit, range, side }), cached: Boolean(note.cached) }));
  const { message } = await gv(["notes", "--", JSON.stringify(plain)]);
  const height = Math.min(420, 140 + 32 * Math.max(1, agents().length));
  openOverlay({ mod: "gitview-agents", kind: "dialog", modal: true, width: 460, height, props: { message, count: notes.length, space, key, ids: notes.map((n) => n.id) } });
  return true;
}

// The review tab's side of `local-review json <op>` (this fork). gitview is a
// screen: the item, its lease, the comments, the verdict and the delivery stay
// with `local-review`, and every call goes through its command. `exec` and
// `write` are passed in, so a test gives canned replies and no process starts.
//
// Every call gives an object: `{ok: true, ...}`, or `{ok: false, error, code}`
// with a one-line error. It never throws. What came from outside is cleaned
// and cut before it gets to the screen.
// Shared by the review mods (linked; install copies it).

import { REVIEW_ID, TAB_ID, cleanText, readComments, readPlan } from "./reviewmode.js";

// The command is called by its path in the person's home, as the other mods
// call their helpers: the script picks its own node.
export const commandPath = (home) => `${String(home).replace(/\/+$/, "")}/.local/bin/local-review`;

const CALL_MS = 20000;
const SUBMIT_MS = 90000; // the delivery may wait for an agent's draft
const MAX_INPUT_CHARS = 700000; // the command takes 2 MiB of input; a char is at most 3 bytes
const HASH = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,199}$/;

const fail = (error, code = "failed", extra = {}) => ({ ok: false, error: cleanText(error, 300) || "local-review failed", code, ...extra });

// The first "...Error: message" line of a crash text, else its last line.
function stderrLine(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /^[A-Za-z]*Error\b/.test(l)) ?? lines.at(-1) ?? "";
}

// The item of a `json get` reply, for a diff review: null when it isn't one.
export function readItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    id: typeof raw.id === "string" ? raw.id : "",
    kind: cleanText(raw.kind, 20),
    title: cleanText(raw.title, 200) || "Untitled",
    state: cleanText(raw.state, 20) || "open",
    session: { harness: cleanText(raw.session?.harness, 40), name: cleanText(raw.session?.name, 80) },
    plan: readPlan(raw.review),
    comments: readComments(raw.comments),
    verdict: raw.verdict === "approve" || raw.verdict === "changes" ? raw.verdict : null,
  };
}

export function createReviewClient({ exec, write, home, now = Date.now }) {
  let tmp = null; // the folder for input files, from `json tmpdir`
  let seq = 0;

  // Runs `local-review json <args>`. The command exits 0 also for a refusal.
  async function call(args, timeout = CALL_MS) {
    let r;
    try {
      r = await exec(commandPath(home), ["json", ...args], { timeout });
    } catch (e) {
      return fail(`Cannot run local-review: ${e?.message ?? e}`, "exec");
    }
    if (r?.code !== 0) return fail(stderrLine(r?.stderr) || `local-review ended with code ${r?.code}`, "crash");
    let data;
    try { data = JSON.parse(r.stdout); } catch { return fail("local-review gave a reply that is not JSON", "parse"); }
    if (!data || typeof data !== "object" || typeof data.ok !== "boolean") return fail("local-review gave an unexpected reply", "parse");
    if (!data.ok) return fail(data.error, typeof data.code === "string" ? cleanText(data.code, 30) : "failed", { data });
    return data;
  }

  const badId = (id) => (typeof id === "string" && REVIEW_ID.test(id) ? null : fail("That is not a review id", "not_found"));

  async function tmpdir(fresh = false) {
    if (tmp && !fresh) return { ok: true, dir: tmp };
    const r = await call(["tmpdir"]);
    if (!r.ok) return r;
    if (typeof r.dir !== "string" || !r.dir.startsWith("/") || /[\u0000-\u001f\u007f]/.test(r.dir)) return fail("local-review named no folder for input files", "parse");
    tmp = r.dir.replace(/\/+$/, "");
    return { ok: true, dir: tmp };
  }

  // Writes `value` as JSON into a new file of the input folder; gives its path.
  // A folder that was cleaned away is asked for again.
  async function inputFile(id, value) {
    const text = JSON.stringify(value);
    if (text.length > MAX_INPUT_CHARS) return fail("That is too much text for one save", "too_big");
    for (let attempt = 0; attempt < 2; attempt++) {
      const dir = await tmpdir(attempt > 0);
      if (!dir.ok) return dir;
      const path = `${dir.dir}/gitview-${id}-${now()}-${++seq}.json`;
      try {
        await write(path, text);
        return { ok: true, path };
      } catch (e) {
        if (attempt > 0) return fail(`Cannot write the input file: ${e?.message ?? e}`, "write");
      }
    }
    return fail("Cannot write the input file", "write");
  }

  return {
    tmpdir,

    // The item. With `unless` (the hash of the last reply) an unchanged item
    // gives {ok, same: true}. A closed item comes with the refusal (`item`).
    async get(id, unless = null) {
      const bad = badId(id);
      if (bad) return bad;
      const r = await call(["get", id, ...(typeof unless === "string" && HASH.test(unless) ? ["--unless", unless] : [])]);
      const hash = typeof r.hash === "string" ? r.hash : typeof r.data?.hash === "string" ? r.data.hash : null;
      if (!r.ok) {
        const item = r.data?.item ? readItem(r.data.item) : null;
        return item ? { ...r, item, hash } : r;
      }
      if (r.same === true) return { ok: true, same: true, hash };
      const item = readItem(r.item);
      return item ? { ok: true, hash, item } : fail("local-review gave no item", "parse");
    },

    // The lease of this tab: {ok: true}, or {ok: false, code: "held", tab}.
    async lease(id, tab, release = false) {
      const bad = badId(id);
      if (bad) return bad;
      if (typeof tab !== "string" || !TAB_ID.test(tab)) return fail("This tab has no usable id", "no_tab");
      const r = await call(["lease", id, "--tab", tab, ...(release ? ["--release"] : [])]);
      if (r.ok) return { ok: true };
      return { ...r, tab: typeof r.data?.tab === "string" ? cleanText(r.data.tab, 64) : null };
    },

    // Replaces the comment list; the reply has it as stored.
    async comments(id, list) {
      const bad = badId(id);
      if (bad) return bad;
      const file = await inputFile(id, { comments: list });
      if (!file.ok) return file;
      const r = await call(["comments", id, "--in", file.path]);
      if (!r.ok) return r;
      return { ok: true, hash: typeof r.hash === "string" ? r.hash : null, comments: readComments(r.comments) };
    },

    // The verdict, "approve" or "changes", with an optional summary. The
    // reply has one line for the person.
    async submit(id, verdict, summary = "") {
      const bad = badId(id);
      if (bad) return bad;
      if (verdict !== "approve" && verdict !== "changes") return fail("The verdict is approve or changes", "invalid");
      const text = typeof summary === "string" ? summary.trim() : "";
      let args = ["submit", id, "--verdict", verdict];
      if (text) {
        const file = await inputFile(id, { summary: text });
        if (!file.ok) return file;
        args = [...args, "--in", file.path];
      }
      const r = await call(args, SUBMIT_MS);
      if (!r.ok) return r;
      return { ok: true, delivered: r.delivered === true, message: cleanText(r.message, 300) || "Submitted." };
    },

    async dismiss(id) {
      const bad = badId(id);
      if (bad) return bad;
      const r = await call(["dismiss", id]);
      return r.ok ? { ok: true, message: cleanText(r.message, 300) || "Dismissed." } : r;
    },
  };
}

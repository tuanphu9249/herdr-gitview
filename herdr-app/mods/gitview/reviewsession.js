// The list's side of a review (this fork): it takes the lease, reads the item,
// saves the comments the pane and the notes list changed, and sends the
// verdict. Everything goes through the client (reviewclient.js → `local-review
// json`); what the screens read is the record in shared state (reviewstore.js).
// One job at a time, so a save never runs over a lease call.
//
// `client`: createReviewClient()'s. Methods never throw; `submit` and
// `dismiss` give {ok, message} or {ok: false, error}.

import { patchReview, reviewIn } from "./reviewstore.js";

export const LEASE_MS = 5000; // a lease is live 15 s after its last call
const RETRY_MS = 3000;
export const STUCK_MS = 8000; // an exec has its own 30 s limit; a dropped one never answers

const HELD = "This review is open in another tab. Close it there, or switch to that tab.";
const CLOSED = "This review is already closed.";
const NOT_DIFF = "This is not a diff review. Open it in the Review panel.";

export class ReviewSession {
  constructor({ client, tab, id, now = Date.now }) {
    this.client = client;
    this.tab = tab;
    this.id = id;
    this.now = now;
    this.tail = Promise.resolve();
    this.leasedAt = 0;
    this.failed = null; // {rev, until}: a save that failed, and when it may run again
    this.released = false;
    this.gen = 0;
    this.busySince = 0;
  }

  // One job at a time. A job whose exec the app dropped never settles (a mod
  // pane closing while it runs: RECIPE.md "Watch out"; the launcher closes
  // right when the first look runs, seen live 2026-12-01): `tick` gives up on
  // a job that has run for STUCK_MS and starts the line again.
  queue(job) {
    const gen = this.gen;
    const step = async () => {
      this.busySince = this.now();
      try { return await job(); } finally { if (gen === this.gen) this.busySince = 0; }
    };
    const run = this.tail.then(step, step);
    this.tail = run.catch(() => {});
    return run;
  }

  unstick() {
    if (!this.busySince || this.now() - this.busySince < STUCK_MS) return;
    this.gen++;
    this.busySince = 0;
    this.saving = false;
    this.tail = Promise.resolve();
  }

  rec() {
    return reviewIn(this.tab);
  }

  // A phase that ends review mode: the tab is plain gitview, one line says why.
  stop(phase, message) {
    patchReview(this.tab, { phase, message });
  }

  // The first look: the lease, then the item.
  start() {
    return this.queue(() => this.claim(true));
  }

  // Every LEASE_MS: the lease again, and the item when it changed (`hash`).
  tick() {
    this.unstick();
    const rec = this.rec();
    if (!rec || this.released || !["ready", "loading"].includes(rec.phase)) return Promise.resolve();
    return this.queue(() => this.claim(false));
  }

  async claim(first) {
    const rec = this.rec();
    if (!rec || this.released) return;
    const lease = await this.client.lease(this.id, this.tab);
    this.leasedAt = this.now();
    if (!lease.ok) {
      if (lease.code === "held") return this.stop("held", HELD);
      if (lease.code === "not_found") return this.stop("error", "This review does not exist any more.");
      if (lease.code !== "closed") {
        // A passing failure of a review that is showing stays; a first look that failed ends review mode.
        return first || rec.phase === "loading" ? this.stop("error", lease.error) : patchReview(this.tab, { saveError: lease.error });
      }
    }
    await this.read(first);
  }

  async read(force) {
    const rec = this.rec();
    const r = await this.client.get(this.id, force ? null : rec?.hash ?? null);
    if (r.ok && r.same) return rec?.saveError ? patchReview(this.tab, { saveError: "" }) : undefined;
    const item = r.item ?? null;
    if (!r.ok && !item) {
      if (r.code === "not_found") return this.stop("error", "This review does not exist any more.");
      return rec?.phase === "ready" ? patchReview(this.tab, { saveError: r.error }) : this.stop("error", r.error);
    }
    if (item.kind !== "review" || !item.plan) return this.stop("error", NOT_DIFF);
    if (item.state !== "open") return this.stop("closed", CLOSED);
    // The comments on screen are newer than the item's while one isn't saved.
    const saved = rec.rev === rec.savedRev;
    patchReview(this.tab, {
      phase: "ready", message: "", saveError: "", hash: r.hash ?? rec.hash ?? null,
      title: item.title, session: item.session.name || item.session.harness || "",
      ...(saved ? { comments: item.comments, adopted: (rec.adopted ?? 0) + 1 } : {}),
    });
  }

  // What the pane and the notes list changed is saved at once (called from the
  // list's short timer): the whole list, then the list as stored.
  save() {
    const rec = this.rec();
    if (!rec || rec.phase !== "ready" || rec.rev === rec.savedRev || this.saving || this.released) return Promise.resolve();
    if (this.failed && this.failed.rev === rec.rev && this.now() < this.failed.until) return Promise.resolve();
    this.saving = true;
    return this.queue(() => this.writeOut()).finally(() => { this.saving = false; });
  }

  async writeOut() {
    const rec = this.rec();
    if (!rec || rec.phase !== "ready" || rec.rev === rec.savedRev) return;
    const sent = rec.rev;
    const r = await this.client.comments(this.id, rec.comments);
    if (!r.ok) {
      if (r.code === "closed") return this.stop("closed", CLOSED);
      // A list the command refuses stays refused: no retry until it changes.
      this.failed = { rev: sent, until: r.code === "invalid" ? Infinity : this.now() + RETRY_MS };
      return void patchReview(this.tab, { saveError: `Not saved: ${r.error}` });
    }
    this.failed = null;
    const now = this.rec();
    // A change made while the call ran is saved by the next one.
    patchReview(this.tab, { savedRev: sent, saveError: "", hash: r.hash ?? now?.hash ?? null, ...(now?.rev === sent ? { comments: r.comments, adopted: (now.adopted ?? 0) + 1 } : {}) });
  }

  // Saves until nothing is left or a save fails.
  async flush() {
    for (let i = 0; i < 5; i++) {
      const rec = this.rec();
      if (!rec || rec.rev === rec.savedRev) return true;
      this.failed = null;
      await this.queue(() => this.writeOut());
      if (this.rec()?.saveError) return false;
    }
    return this.rec()?.rev === this.rec()?.savedRev;
  }

  // The verdict: what is unsaved goes first. Gives {ok, message}.
  async submit(verdict, summary) {
    if (!(await this.flush())) return { ok: false, error: this.rec()?.saveError || "The notes could not be saved." };
    const r = await this.queue(() => this.client.submit(this.id, verdict, summary));
    if (r.ok) this.released = true; // the item is closed: nothing to renew
    return r;
  }

  async dismiss() {
    const r = await this.queue(() => this.client.dismiss(this.id));
    if (r.ok) this.released = true;
    return r;
  }

  // Gives the lease back. Never throws; a lease nobody renews ends in 15 s.
  async release() {
    if (this.released) return;
    this.released = true;
    try { await this.client.lease(this.id, this.tab, true); } catch { /* it runs out */ }
  }
}

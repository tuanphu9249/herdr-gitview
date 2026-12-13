// What the review launcher decides, as pure functions (main.js does the
// app's side): which tab and pane are its own, why an item cannot open here,
// and the props of the two panes it makes.

import { REVIEW_ID } from "./reviewmode.js";

// The launcher's own tab and pane. A mod pane doesn't know its tab: it is the
// tab of a gitview-review pane that holds the keyboard, else the only tab with
// one. Null while it can't be told (two review tabs, neither focused): the
// caller asks again.
export function ownPane({ panes, focusedTab }) {
  const mine = (panes ?? []).filter((p) => p?.mod === "gitview-review");
  const here = mine.find((p) => p.tab === focusedTab);
  if (here) return { tab: here.tab, pane: here.pane };
  const tabs = [...new Set(mine.map((p) => p.tab))];
  const only = tabs.length === 1 ? mine.find((p) => p.tab === tabs[0]) : null;
  return only ? { tab: only.tab, pane: only.pane } : null;
}

// One line when the reply of `client.get` is not an open diff review (null:
// it is one).
export function refusal(reply, id) {
  if (!reply?.ok && !reply?.item) return reply?.error || "local-review gave no answer";
  const item = reply.item;
  if (item.id && item.id !== id) return "local-review sent another review";
  if (item.kind !== "review" || !item.plan) return "This is not a diff review. Open it in the Review panel.";
  if (item.state !== "open") return "This review is already closed.";
  return null;
}

// The props of the list and of the diff pane (placement.js: a review's tab).
export function layoutProps({ id, returnTab, plan, space, tab }) {
  return {
    list: { cwd: plan.cwd, on: null, space, tab, review: { id, returnTab, mode: plan.mode, target: plan.target, head: plan.head } },
    diff: { tab, space, review: { id } },
  };
}

export const validId = (id) => typeof id === "string" && REVIEW_ID.test(id);

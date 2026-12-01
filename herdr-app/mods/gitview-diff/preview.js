// The diff pane's Preview: a file shown as what it is, not as a diff:
// markdown rendered, images and SVGs drawn. One side of the file comes from
// the engine (`json file`): the side the diff's new version comes from (the
// worktree for a change, the index for a staged one, the commit for a
// history file, the worktree for the branch's diff, HEAD for the committed
// one); a deleted file shows
// its old version; a changed image shows before and after.
//
// Images are written by the engine into the cache under the app home
// (`mods/gitview-diff/.cache`, hidden, so saving there reloads no mod),
// named by content, and drawn with image() by their path relative to the
// app home, as Herdr's own mods do. The cache keeps the newest 50 files and
// 50 MB.

import { div, image } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { appHome } from "herdr";
import * as fs from "fs/promises";
import { gv, onArgs } from "./engine.js";
import { iconButton, noteLines, pill } from "./chrome.js";
import { safeMarkdown } from "./links.js";

const KINDS = {
  md: "markdown", markdown: "markdown", mdx: "markdown",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", bmp: "image", ico: "image", svg: "image",
  html: "html", htm: "html",
};
const CACHE = "mods/gitview-diff/.cache";
const KEEP = { files: 50, bytes: 50 * 1024 * 1024 };

// What a view's file previews as: "markdown", "image", "html", or null.
export function previewKind(view) {
  const ext = /\.([^./]+)$/.exec(view?.path ?? "")?.[1]?.toLowerCase();
  return (ext && KINDS[ext]) || null;
}

// The sides to show: `side` (the file as it is now, or its old version when
// deleted) and, for a changed image, `before`.
function sidesOf(v, kind) {
  const [after, before] = v.commit
    ? [`commit:${v.commit}`, `parent:${v.commit}`]
    : v.section === "branch" || v.section === "committed"
      ? [v.section === "committed" ? (v.head ? `commit:${v.head}` : "head") : "worktree", v.base?.merge_base ? `base:${v.base.merge_base}` : null]
      : v.cached
        ? ["index", "head"]
        : ["worktree", "index"];
  if (v.kind === "deleted") return { side: before, deleted: true };
  const changed = kind === "image" && v.kind !== "added" && v.kind !== "untracked";
  return { side: after, before: changed ? before : null };
}

const SIDE_NAMES = { worktree: "worktree", index: "index", head: "HEAD" };
const sideName = (s) => SIDE_NAMES[s] ?? (s?.startsWith("commit:") ? "this commit" : s?.startsWith("parent:") ? "the commit before" : "the base");

function reason(r) {
  if (r.kind === "too_big") return `too big to preview (${(r.bytes / 1048576).toFixed(1)} MB)`;
  if (r.kind === "missing") return "not there on that side";
  if (r.kind === "binary") return "not text";
  if (r.kind === "refused") return r.reason;
  return `can't preview a ${r.kind}`;
}

// `had`: what this side gave last time; when the engine says it's the same
// (`--unless` its hash), that comes back as it is.
async function fetchSide(v, path, side, want, had) {
  const unless = had?.hash ? ["--unless", had.hash] : [];
  const r = await gv(["file", "--repo", v.root, "--root", "--path", path, "--side", side, "--out", `${appHome()}/${CACHE}`, ...unless, ...onArgs(v.on)]);
  if (r.same) return had;
  if (r.kind !== want) throw new Error(`preview: ${reason(r)}`);
  if (want === "image") r.src = r.path.startsWith(`${appHome()}/`) ? r.path.slice(appHome().length + 1) : r.path;
  return r;
}

// Loads what the preview shows: {kind, text?, after?, before?, deleted,
// sides}. Rejects with the reason it can't (the pane shows the diff then).
// `had`: this file's preview from before; what's unchanged is reused
// (`same` true when nothing changed).
export async function loadPreview(v, had = null) {
  const kind = previewKind(v);
  const { side, before, deleted } = sidesOf(v, kind);
  if (!side) throw new Error("preview: no side to show");
  const path = deleted ? v.orig ?? v.path : v.path;
  if (kind !== "image") {
    const r = await fetchSide(v, path, side, "text", had?.textReply);
    return { kind, text: r.text, textReply: r, deleted: Boolean(deleted), side, same: r === had?.textReply };
  }
  const after = await fetchSide(v, path, side, "image", had?.after);
  let old = null;
  if (before) {
    try {
      old = await fetchSide(v, v.orig ?? v.path, before, "image", had?.before);
    } catch {
      old = null; // no before (new on that side): after only
    }
  }
  prune([after.path, old?.path].filter(Boolean));
  return { kind, after, before: old, deleted: Boolean(deleted), side, beforeSide: before, same: after === had?.after && old === (had?.before ?? null) };
}

// The newest KEEP files and bytes stay (`keep`: the ones on screen).
async function prune(keep) {
  try {
    const dir = `${appHome()}/${CACHE}`;
    const files = [];
    for (const name of await fs.readdir(dir)) {
      const st = await fs.stat(`${dir}/${name}`);
      files.push({ path: `${dir}/${name}`, at: st.mtimeMs, bytes: st.size });
    }
    files.sort((a, b) => b.at - a.at);
    let bytes = 0;
    for (const [i, f] of files.entries()) {
      bytes += f.bytes;
      if ((i >= KEEP.files || bytes > KEEP.bytes) && !keep.includes(f.path)) await fs.unlink(f.path);
    }
  } catch (e) {
    console.warn(`gitview-diff: cache: ${e?.message ?? e}`);
  }
}

// A file shown as its text: a code block whose fence is longer than any run of
// backticks in it.
export function asSource(text) {
  const run = Math.max(0, ...[...String(text ?? "").matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, run + 1));
  return `${fence}html\n${text}\n${fence}`;
}

// The Markdown a Preview shows takes notes on selected words (this fork): its
// `marks` ([{start, end, color}]: source offsets, highlight_range) show where
// notes are, `onSelect(selection, cx)` hears the selection (on_selection_change),
// `top` (the composer) goes above the text and `strip` (the notes) under it.
// Images are drawn as they were: no marks, no selection events.
//
// A document may not make the app do anything by itself (links.js): raw HTML
// in Markdown is shown as text, an image that is not a relative file is a link
// (never loaded), a click on a link calls `onLink(url, cx)` and opens nothing,
// and an HTML file is shown as its source (HTML would load what it names).
//
// The body: ctx {t, uiFont, narrow, marks, onSelect, onLink, top, strip}.
export function previewBody(p, ctx) {
  const { t } = ctx;
  const tag = p.deleted ? pill(t, "deleted") : p.kind === "html" ? pill(t, "source (not rendered)") : null;
  if (p.kind === "image") {
    const shot = (img, caption) =>
      v_flex()
        .flex_1()
        .min_w(0)
        .min_h(0)
        .gap(6)
        .child(h_flex().gap(6).items_center().child(div().text_size(11).text_color(t.dim).child(caption)).children([tag].filter(Boolean)))
        .child(div().flex_1().min_h(0).w_full().child(image(img.src).size_full()));
    const now = shot(p.after, p.before ? `after · ${sideName(p.side)}` : p.deleted ? `as it was · ${sideName(p.side)}` : sideName(p.side));
    const box = ctx.narrow ? v_flex() : h_flex();
    return box
      .id("gitview-preview")
      .flex_1()
      .min_h(0)
      .p(14)
      .gap(14)
      .children(p.before ? [shot(p.before, `before · ${sideName(p.beforeSide)}`), now] : [now]);
  }
  let text = TextView.markdown("gitview-preview-text", p.kind === "html" ? asSource(p.text) : safeMarkdown(p.text)).raw_html(false);
  if (ctx.onLink) text = text.on_link_click((url, cx) => ctx.onLink(url, cx));
  if (p.kind === "markdown") {
    for (const m of ctx.marks ?? []) text = text.highlight_range(m.start, m.end, m.color);
    if (ctx.onSelect) text = text.on_selection_change(ctx.onSelect);
  }
  return v_flex()
    .id("gitview-preview")
    .flex_1()
    .min_h(0)
    .gap(8)
    .font_family(ctx.uiFont)
    .text_size(13)
    .text_color(t.foreground)
    .children(ctx.top ? [ctx.top] : [])
    .child(v_flex().flex_1().min_h(0).px(18).pt(12).gap(8).children([tag].filter(Boolean)).child(text.selectable(true).scrollable(true).flex_1().min_h(0)))
    .children(ctx.strip ? [ctx.strip] : []);
}

// ---- the notes of the Preview (this fork) --------------------------------------------------

const STRIP_ROW = 40;
const STRIP_ROWS = 3; // rows shown before the strip scrolls

// The notes of the file under the text: where (lines), the words it is
// about, its first line. A click picks it: its mark in the text is
// stronger. ctx: {t, uiFont, selected (id), onPick(note, cx), onDelete(note, cx)}
export function notesStrip(notes, ctx) {
  const { t } = ctx;
  const row = (n) => {
    const on = n.id === ctx.selected;
    return h_flex()
      .id(`pn-${n.id}`)
      .h(STRIP_ROW)
      .flex_none()
      .mx(6)
      .pl(10)
      .pr(4)
      .gap(6)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .when(on, (e) => e.bg(t.raised))
      .when(!on, (e) => e.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => ctx.onPick(n, cx))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            h_flex()
              .gap(6)
              .min_w(0)
              .child(div().flex_none().text_size(11).text_color(t.accent).child(`note · ${noteLines(n, true)}`))
              .when(Boolean(n.quote), (e) => e.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`“${n.quote.replace(/\s+/g, " ")}”`))),
          )
          .child(div().min_w(0).truncate().text_size(12).text_color(t.foreground).child(n.text.split("\n")[0] || " ")),
      )
      .child(iconButton(t, `pn-x-${n.id}`, "x", "Delete note", (cx) => ctx.onDelete(n, cx), { size: 18 }));
  };
  return v_flex()
    .id("gitview-preview-notes")
    .flex_none()
    .h(Math.min(notes.length, STRIP_ROWS) * STRIP_ROW + 8) // a scroll area takes the height it is given, not its content's
    .py(4)
    .border_t(1)
    .border_color(t.border)
    .font_family(ctx.uiFont)
    .overflow_y_scrollbar()
    .children(notes.map(row));
}

// Links and images of a Markdown Preview (this fork). A document is written by
// someone else (an agent, a dependency), so it may not make the app do
// anything by itself:
// - an image whose target is not a relative file path (a URL, a protocol-
//   relative address, any scheme) is not loaded: it is shown as link text
//   (`safeMarkdown`);
// - a click on a link opens nothing. It shows the whole address in the footer
//   and waits for `o`; any other key cancels (`linkChoice`);
// - only http, https and mailto addresses open; one with a space, a control or
//   a bidi character does not (`linkChoice`).
// The checks are those of the review mod (mods/review/links.js in the
// dotfiles), written again here: the mods do not import each other.
// Pure: no Herdr import.

export const MAX_LINK = 2000;
// An address has no space, no control character, no line or paragraph
// separator and no bidi control: a bidi control can make the address read in
// another order than the one that opens.
const CONTROL = /[\u0000-\u0020\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const WEB = /^https?:\/\/[^\s/?#]+/i;
const MAIL = /^mailto:[^\s]+$/i;

// The address as the footer shows it: control characters, separators and bidi
// controls become "?" (nothing can hide or move the text on screen).
export const shown = (url) => String(url ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "?");

/** What a click on `url` does: { open: true, url } when `o` may open it, else { open: false, why } (a sentence for the footer). */
export function linkChoice(url) {
  if (typeof url !== "string" || !url) return { open: false, why: "This link has no address." };
  if (url.length > MAX_LINK) return { open: false, why: `This link is longer than ${MAX_LINK} characters. It is not opened.` };
  if (CONTROL.test(url)) return { open: false, why: `This link has a space, a control character or a bidi control, so it is not opened: ${shown(url)}` };
  if (WEB.test(url) || MAIL.test(url)) return { open: true, url };
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url)?.[1];
  return { open: false, why: `${scheme ? `A ${scheme.toLowerCase()} link` : "This link"} is not opened (only http, https and mailto links open): ${url}` };
}

/** The footer line for a link. */
export const linkPrompt = (url) => `Link: ${shown(url)}   Press o to open it, any other key to cancel.`;

/** The program and arguments that open `url` in the system browser, or null for a platform without one. The address was checked (linkChoice): it starts with http, https or mailto, so it is no option of the program. One argument, no shell. */
export function openCommand(platform, url) {
  if (!linkChoice(url).open) return null;
  if (platform === "macos") return ["/usr/bin/open", [url]];
  if (platform === "linux") return ["xdg-open", [url]];
  return null;
}

// ---- images ------------------------------------------------------------------------

// A destination that is a relative file path: nothing a renderer reads as an
// address. No scheme (a ":" before the first "/", "?" or "#"), not starting
// with "/" (protocol-relative or absolute) or "\" , and no "&" or "\" at all
// (an entity or an escape can spell "http:" in a way this check does not see).
export function localTarget(dest) {
  if (typeof dest !== "string" || !dest || /[\u0000-\u0020\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff&\\<>]/.test(dest)) return false;
  if (dest.startsWith("/") || dest.startsWith("~")) return false;
  const head = dest.split(/[/?#]/, 1)[0];
  return !head.includes(":");
}

// The `]` that closes the `[` at `open` (brackets nest; a backslash escapes), or -1.
function closeBracket(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i;
  }
  return -1;
}

// The destination of an inline link that starts right after `(` at `open`: the
// text up to the first space or the closing parenthesis, parentheses balanced,
// or an `<…>` form. Null when it does not look like a plain one.
function inlineDest(text, open) {
  let i = open + 1;
  while (i < text.length && /[ \t\n]/.test(text[i])) i++;
  if (text[i] === "<") {
    const end = text.indexOf(">", i);
    return end < 0 ? null : text.slice(i + 1, end);
  }
  let depth = 0;
  const from = i;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "(") depth++;
    else if (c === ")") {
      if (depth === 0) break;
      depth--;
    } else if (/[ \t\n]/.test(c)) break;
  }
  return text.slice(from, i);
}

const label = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();

// The reference definitions of a document: {label: destination}.
function definitions(text) {
  const defs = {};
  for (const m of text.matchAll(/^ {0,3}\[((?:[^\]\\]|\\.)+)\]:[ \t]*\n?[ \t]*(<[^>\n]*>|\S+)/gm)) {
    const key = label(m[1]);
    if (!(key in defs)) defs[key] = m[2].startsWith("<") ? m[2].slice(1, -1) : m[2];
  }
  return defs;
}

// The ranges of text inside closed fenced code blocks: what is there is code,
// not an image. An unclosed fence is not skipped (a renderer reads it as code
// to the end; here an image in it is changed, which can only show a space).
function fences(text) {
  const out = [];
  let at = 0;
  let open = null;
  for (const line of text.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})[^`]*$/.exec(line.replace(/\r$/, ""));
    if (open && new RegExp(`^ {0,3}${open.mark[0]}{${open.mark.length},}[ \\t]*$`).test(line.replace(/\r$/, ""))) {
      out.push([open.from, at + line.length]);
      open = null;
    } else if (!open && m) open = { mark: m[1], from: at };
    at += line.length + 1;
  }
  return out;
}

/** `text` for a Markdown view, with every image that is not a relative file made a link. The `!` of such an image becomes a space, so `![alt](https://…)` reads as the link ` [alt](https://…)`: the text keeps its length, so offsets into it (a selection's range, a note's marks) are the same as in the original. An image whose target cannot be shown to be a relative file path is changed too, a reference that is not defined as well (a renderer may still read it as an image where this check does not: a bracket in a code span). */
export function safeMarkdown(text) {
  if (typeof text !== "string" || !text.includes("![")) return text;
  const defs = definitions(text);
  const code = fences(text);
  const inCode = (i) => code.some(([a, b]) => i >= a && i <= b);
  let out = text;
  let from = 0;
  for (;;) {
    const at = text.indexOf("![", from);
    if (at < 0) break;
    from = at + 2;
    if (inCode(at)) continue;
    const close = closeBracket(text, at + 1);
    if (close < 0) continue;
    let safe;
    if (text[close + 1] === "(") {
      safe = localTarget(inlineDest(text, close + 1));
    } else {
      // `![alt][ref]`, `![alt][]` and `![alt]`.
      const refMatch = /^\[((?:[^\]\\]|\\.)*)\]/.exec(text.slice(close + 1));
      const key = label(refMatch && refMatch[1] ? refMatch[1] : text.slice(at + 2, close));
      safe = key in defs && localTarget(defs[key]);
    }
    if (!safe) out = `${out.slice(0, at)} ${out.slice(at + 1)}`;
  }
  return out;
}

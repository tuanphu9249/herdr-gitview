// A document may not make the app do anything by itself (G-5 of the audit): a Markdown Preview shows raw HTML as text,
// loads no image that names a URL, and opens no link on a click.
import "./stub.mjs";
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { linkChoice, linkPrompt, localTarget, openCommand, safeMarkdown, shown } = await import("../mods/gitview-diff/links.js");
const { asSource, previewBody } = await import("../mods/gitview-diff/preview.js");

const T = new Proxy({}, { get: () => "#000" });
const viewsOf = () => globalThis.__gvTextViews;

// ---- images ------------------------------------------------------------------------------------

test("an image that names a URL becomes link text; the text keeps its length (G-5)", () => {
  const urls = [
    "![logo](https://evil.example/p.png)",
    "![logo](http://evil.example/p.png)",
    "![logo](//evil.example/p.png)",
    "![logo](ftp://evil.example/p.png)",
    "![logo](file:///etc/passwd)",
    "![logo](data:image/png;base64,AAAA)",
    "![logo](HTTPS://EVIL.example/p.png)",
    "![logo](https://evil.example/p.png \"title\")",
    "![logo](<https://evil.example/a b.png>)",
    "![logo](  https://evil.example/p.png)",
    "![logo](h&#116;tp://evil.example/p.png)",
    "![logo](http\\://evil.example/p.png)",
    "![logo](/etc/hosts)",
    "![logo](\\\\host\\share\\p.png)",
    "![a [nested] b](https://evil.example/p.png)",
    "\\\\![logo](https://evil.example/p.png)",
  ];
  for (const md of urls) {
    const out = safeMarkdown(`before\n${md}\nafter`);
    assert.equal(out.length, `before\n${md}\nafter`.length, md);
    assert.ok(!out.includes("!["), `${md} -> ${out}`);
    assert.equal(out, `before\n${md.replace("![", " [")}\nafter`, md);
  }
});

test("a reference image whose definition is a URL, or is missing, becomes link text; a local one stays (G-5)", () => {
  const doc = "![a][r]\n![b][]\n![c]\n![d][nope]\n\n[r]: https://evil.example/r.png\n[b]: //evil.example/b.png\n[c]: <http://evil.example/c.png>\n";
  assert.ok(!safeMarkdown(doc).includes("!["));
  assert.equal(safeMarkdown(doc).length, doc.length);
  const local = "![a][r]\n\n[r]: img/a.png\n";
  assert.equal(safeMarkdown(local), local);
});

test("a relative file image stays as it is; so do code blocks and text without an image (G-5)", () => {
  for (const md of ["![a](img/a.png)", "![a](./img/a.png \"t\")", "![a](../a.png)", "![a](a.png)", "![a](dir/a:b.png)", "![a](a.png?x=1:2)", "no image here", "", "hi! [not an image](https://x.example)"]) {
    assert.equal(safeMarkdown(md), md, md);
  }
  const fenced = "```md\n![a](https://x.example/a.png)\n```\n![b](https://x.example/b.png)\n";
  assert.equal(safeMarkdown(fenced), "```md\n![a](https://x.example/a.png)\n```\n [b](https://x.example/b.png)\n");
  // An unclosed fence is not trusted: the image in it is changed.
  assert.ok(!safeMarkdown("```\n![a](https://x.example/a.png)\n").includes("!["));
  assert.equal(localTarget("a.png"), true);
  for (const bad of ["", "https://x", "//x/y", "/abs", "~/x", "a b.png", "c:\\x", "x:y", "a&b", "a\\b", "a\u202eb"]) assert.equal(localTarget(bad), false, bad);
});

test("a Preview sets raw_html(false), gives the TextView the safe text and a link handler (G-5)", () => {
  globalThis.__gvTextViews = [];
  const doc = "# t\n<img src=\"https://evil.example/x.png\">\n![l](https://evil.example/y.png)\n![ok](a.png)\n";
  const clicked = [];
  previewBody({ kind: "markdown", text: doc }, { t: T, uiFont: "x", marks: [], onSelect: () => {}, onLink: (u) => clicked.push(u) });
  const [view] = viewsOf();
  assert.equal(view.kind, "markdown");
  assert.equal(view.text, doc.replace("![l]", " [l]"));
  assert.deepEqual(view.calls.find((c) => c[0] === "raw_html"), ["raw_html", false]);
  const link = view.calls.find((c) => c[0] === "on_link_click");
  assert.ok(link, "on_link_click is set");
  link[1]("https://x.example/", {});
  assert.deepEqual(clicked, ["https://x.example/"]);
});

test("an HTML file is shown as its source, not rendered (G-5)", () => {
  globalThis.__gvTextViews = [];
  const html = "<img src=\"https://evil.example/x.png\"><script>fetch('//e')</script>\n```\n";
  previewBody({ kind: "html", text: html }, { t: T, uiFont: "x", marks: [], onLink: () => {} });
  const [view] = viewsOf();
  assert.equal(view.kind, "markdown");
  assert.equal(view.text, asSource(html));
  assert.ok(view.text.startsWith("````html\n") && view.text.endsWith("\n````"), view.text);
  assert.ok(view.calls.some((c) => c[0] === "raw_html" && c[1] === false));
  assert.equal(globalThis.__gvTextViews.some((v) => v.kind === "html"), false);
});

// ---- links -------------------------------------------------------------------------------------

test("only http, https and mailto open; a space, a control or a bidi character refuses (G-5)", () => {
  for (const ok of ["https://example.com/a?b=c#d", "http://example.com", "HTTPS://Example.com/", "mailto:a@example.com"]) assert.deepEqual(linkChoice(ok), { open: true, url: ok });
  for (const no of [
    "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "ftp://x.example/", "ssh://h/", "vscode://x", "x-man-page://ls", "relative/path.md", "#anchor", "//evil.example/", "", null, undefined,
    "https://example.com/a b", "https://example.com/\u202eexe.txt", "https://example.com/\u2066x", "https://example.com/\u0007", "https://example.com/\u007f", "https://exa\u200bmple.com", "https://example.com/\n",
    `https://example.com/${"a".repeat(2000)}`, "https://", "mailto:a b",
  ]) {
    const r = linkChoice(no);
    assert.equal(r.open, false, String(no).slice(0, 40));
    assert.ok(r.why && !r.why.includes("\n") && !/[\u202e\u2066\u0007\u007f\u200b]/.test(r.why), r.why);
  }
  assert.match(linkChoice("https://example.com/\u202eexe").why, /bidi/);
  assert.equal(shown("a\u202eb\u0007c"), "a?b?c");
  assert.match(linkPrompt("https://example.com/"), /Press o to open/);
});

test("the program that opens a link takes the address as one argument; nothing for an address that is refused (G-5)", () => {
  assert.deepEqual(openCommand("macos", "https://example.com/"), ["/usr/bin/open", ["https://example.com/"]]);
  assert.deepEqual(openCommand("linux", "mailto:a@example.com"), ["xdg-open", ["mailto:a@example.com"]]);
  assert.equal(openCommand("macos", "file:///etc/passwd"), null);
  assert.equal(openCommand("macos", "-a Calculator"), null);
  assert.equal(openCommand("windows", "https://example.com/"), null);
  assert.equal(openCommand(undefined, "https://example.com/"), null);
});

test("a click shows the address and opens nothing; o opens it, any other key cancels (G-5)", async () => {
  reset({ spaces: [{ id: "s1", tabs: [{ id: "t1" }] }], panes: [{ pane: "p1", tab: "t1", mod: "gitview-diff" }] });
  const runs = [];
  world.exec = async (...a) => { runs.push(a); return { code: 0, stdout: "", stderr: "" }; };
  world.window = { platform: "macos" };
  const { DiffPane } = await import("../mods/gitview-diff/main.js").then((m) => ({ DiffPane: Object.values(m).find((v) => typeof v === "function" && v.prototype?.pvLink) }));
  assert.ok(DiffPane, "the pane class is exported");
  const flash = { text: null, at: 0, set(t) { this.text = t; }, clear() { this.text = null; } };
  const pane = Object.create(DiffPane.prototype);
  Object.assign(pane, { flash, link: null, focusHere() {} });
  const cx = { notify() {} };
  pane.pvLink("https://example.com/a?x=1", cx);
  assert.deepEqual(runs, [], "a click opens nothing");
  assert.match(flash.text, /https:\/\/example\.com\/a\?x=1.*Press o to open/);
  assert.equal(pane.linkKey("j"), false);
  assert.deepEqual(runs, []);
  assert.equal(flash.text, null);
  pane.pvLink("https://example.com/a?x=1", cx);
  assert.equal(pane.linkKey("o"), true);
  assert.deepEqual(runs, [["/usr/bin/open", ["https://example.com/a?x=1"]]]);
  // A refused address gives a reason and nothing to open.
  pane.pvLink("file:///etc/passwd", cx);
  assert.match(flash.text, /not opened/);
  assert.equal(pane.linkKey("o"), false);
  assert.equal(runs.length, 1);
  // Once the line has gone from the footer, o does nothing.
  pane.pvLink("https://example.com/", cx);
  flash.clear();
  assert.equal(pane.linkKey("o"), false);
  assert.equal(runs.length, 1);
});

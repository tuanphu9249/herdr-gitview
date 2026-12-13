// Tests that gitview opens no network connection and starts only known programs (G-9 of the audit): a static scan of
// every mod file (JS) and of the engine's source (Rust), and a test of each scanner. Local only, no network.
// A new call that this scan refuses needs a row in an allow list below, with a reason: that is the point.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MODS = join(REPO, "herdr-app/mods");

// ---- the mods (JS) ----------------------------------------------------------------------------

// Network modules: no mod file may import one.
const NET_MODULES = ["http", "http2", "https", "net", "tls", "dns", "dgram", "child_process"];
// Network globals: a call or a construction of one.
const NET_GLOBALS = /(?<![.\w$])(?:XMLHttpRequest|WebSocket|EventSource)\b|navigator\.sendBeacon|(?<![.\w$])fetch\s*\(/;

// Trimmed lines that may use a name the scan refuses, each with a reason.
const LINE_ALLOW = new Map([
  ["const r = await fetch(more ? this.commits.length : 0);", "history.js: `fetch` is the callback parameter of `page(fetch, …)`, a function of the caller (the file's or the repo's log), not the web"],
]);

// First arguments allowed for exec/spawn in every file: fixed program names. Each has a reason.
const EXEC_ALLOW = new Map([
  ['"git"', "read git state (a repo's, here or on a machine)"],
  ['"/usr/bin/env"', "engine.js: runs the herdr-gitview binary and herdr-app with an environment, as one argument list, no shell"],
]);
// A variable as first argument says nothing about the program, so each row names the one file that may use it.
// Key: "<real path below herdr-app/mods>:<first argument>".
const EXEC_ALLOW_IN = new Map([
  ["gitview/engine.js:cfg.hc", "hc, the herdr-core client (`hc ls`, `hc kill`): the path the installer wrote"],
  ["gitview/editors.js:rec.bin", "the nvim that the person runs (--remote-expr, quit): its path from herdr's process list"],
  ["gitview/nvim.js:editor.argv[0]", "the person's editor (nvim) opening a file"],
  ["gitview/reviewclient.js:commandPath(home", "~/.local/bin/local-review json <op>, array arguments, no shell"],
  ["gitview-diff/main.js:open[0]", "the system's link opener (/usr/bin/open or xdg-open) with one address that links.js checked: http, https or mailto only; after the person pressed o"],
  ["gitview-ask/main.js:s.exec[0]", "the question dialog runs the steps its opener names; gitview's editors.js names the editor's quit command (rec.bin). Open: any process that can open an overlay with props can name a program"],
]);

const CALLS = "execFile|execFileSync|execSync|exec|spawn|spawnSync|fork";
// A call of one of the functions, not a method of another object (`re.exec(`) and not part of a longer name.
const CALL = new RegExp(`(?<![.\\w$])(${CALLS})\\(\\s*([^,)\\s]*)`, "g");
const NAMESPACE_CALL = new RegExp(`\\b(?:child_process|childProcess)\\.(?:${CALLS})\\(`);
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost"]);
const isComment = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);

/** The problems of one source file. `rel` is its real path below herdr-app/mods. Pure: tests call it with samples. */
export function scanJs(rel, text) {
  const problems = [];
  const lineOf = (index) => text.slice(0, index).split("\n").length;
  text.split("\n").forEach((line, i) => {
    const at = `${rel}:${i + 1}`;
    if (LINE_ALLOW.has(line.trim()) || isComment(line)) return;
    for (const m of line.matchAll(/https?:\/\/([^/\s"'`:?#)\]>]+)/g)) {
      if (!ALLOWED_HOSTS.has(m[1])) problems.push(`${at}: remote URL host "${m[1]}"`);
    }
    for (const mod of NET_MODULES) {
      if (new RegExp(`(?:from\\s*|import\\s*\\(\\s*|import\\s*|require\\s*\\(\\s*)["'](?:node:)?${mod}["']`).test(line)) problems.push(`${at}: import of ${mod}`);
    }
    if (NET_GLOBALS.test(line)) problems.push(`${at}: network API`);
    const shell = /\bshell\s*:\s*(\S+)/.exec(line);
    if (shell && !shell[1].startsWith("false")) problems.push(`${at}: shell option in a process call`);
  });
  for (const m of text.matchAll(CALL)) {
    if (isComment(text.slice(text.lastIndexOf("\n", m.index) + 1, text.indexOf("\n", m.index) + 1 || undefined))) continue;
    const arg = m[2];
    if (!EXEC_ALLOW.has(arg) && !EXEC_ALLOW_IN.has(`${rel}:${arg}`)) problems.push(`${rel}:${lineOf(m.index)}: ${m[1]}( first argument "${arg}" not allowed in this file`);
  }
  for (const m of text.matchAll(new RegExp(NAMESPACE_CALL, "g"))) problems.push(`${rel}:${lineOf(m.index)}: child_process namespace call`);
  return problems;
}

// Every mod file once: the folders link the shared files, so a file is scanned under its real path.
function modFiles() {
  const out = new Map();
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|mjs|ts)$/.test(name)) out.set(relative(MODS, realpathSync(p)), p);
    }
  };
  walk(MODS);
  return out;
}

test("static scan of the mods: no network API, no remote URL, only known process calls", () => {
  const files = modFiles();
  for (const must of ["gitview/engine.js", "gitview/main.js", "gitview-diff/main.js", "gitview-diff/links.js", "gitview-diff/preview.js", "gitview-ask/main.js"]) assert.ok(files.has(must), `${must} is scanned`);
  const problems = [];
  for (const [rel, path] of files) problems.push(...scanJs(rel, readFileSync(path, "utf8")));
  assert.deepEqual(problems, []);
});

test("every allow-list row of the mods is still used (a row for code that is gone is removed)", () => {
  const seen = new Set();
  const lines = new Set();
  for (const [rel, path] of modFiles()) {
    const text = readFileSync(path, "utf8");
    for (const m of text.matchAll(CALL)) seen.add(`${rel}:${m[2]}`);
    for (const line of text.split("\n")) lines.add(line.trim());
  }
  for (const key of EXEC_ALLOW_IN.keys()) assert.ok(seen.has(key), `unused row: ${key}`);
  for (const line of LINE_ALLOW.keys()) assert.ok(lines.has(line), `unused row: ${line}`);
});

test("the mod scanner catches what a later change could add: a fetch, a socket, a URL, a new program", () => {
  const ok = (rel, text) => assert.deepEqual(scanJs(rel, text), [], `${rel}: ${text}`);
  const bad = (rel, text, pattern) => {
    const problems = scanJs(rel, text);
    assert.ok(problems.length > 0, `expected a problem: ${rel}: ${text}`);
    assert.match(problems.join("\n"), pattern, `${rel}: ${text}`);
  };
  // What is there today passes.
  ok("gitview/main.js", 'const git = (args) => exec("git", args, { cwd: root });');
  ok("gitview/engine.js", 'await exec("/usr/bin/env", [...env, cfg.bin]);');
  ok("gitview/engine.js", 'await exec(cfg.hc || "hc", ["ls"]);');
  ok("gitview/x.js", "const m = /^a/.exec(text); re.exec(x); const prefetch = 1; client.fetch;");
  ok("gitview/x.js", "// fetch(url) in a comment, https://example.com/x too");
  ok("gitview/x.js", 'const n = { shell: false };');
  // What a change could add.
  bad("gitview/main.js", "const r = await fetch(url);", /network API/);
  bad("gitview/main.js", 'const s = new WebSocket("ws://127.0.0.1/");', /network API/);
  bad("gitview/main.js", "const x = new XMLHttpRequest();", /network API/);
  bad("gitview/main.js", "const e = new EventSource(u);", /network API/);
  bad("gitview/main.js", "navigator.sendBeacon(u, d);", /network API/);
  bad("gitview/main.js", 'const u = "https://tracker.example/x";', /remote URL host "tracker.example"/);
  for (const mod of ["http", "https", "net", "dgram", "tls", "dns", "http2", "child_process"]) {
    bad("gitview/main.js", `import x from "node:${mod}";`, new RegExp(`import of ${mod}`));
    bad("gitview/main.js", `const m = await import("${mod}");`, new RegExp(mod));
    bad("gitview/main.js", `const m = require('${mod}');`, new RegExp(mod));
  }
  bad("gitview/main.js", 'exec("curl", [url]);', /first argument "\\?"curl\\?""/);
  bad("gitview/main.js", 'exec("sh", ["-c", cmd]);', /"sh"/);
  bad("gitview/main.js", "exec(cmd, args);", /first argument "cmd"/);
  bad("gitview/main.js", 'execFileSync("ls");', /execFileSync/);
  bad("gitview/main.js", 'spawn("git", [], { shell: true });', /shell option/);
  bad("gitview/main.js", 'child_process.exec("ls")', /namespace/);
  // A row is for one file: the opener is not allowed in another mod, nor the editor in the diff pane.
  bad("gitview/main.js", "exec(open[0], open[1]);", /first argument "open\[0\]"/);
  bad("gitview-diff/main.js", "exec(rec.bin, args);", /first argument "rec.bin"/);
  ok("gitview-diff/main.js", "exec(open[0], open[1]);");
});

// ---- the engine (Rust) ------------------------------------------------------------------------

// Sockets and HTTP clients or servers: not in the engine's source or its dependencies. (The Unix sockets of ipc.rs are
// local files and stay allowed.)
const RUST_NET = /\b(TcpStream|TcpListener|UdpSocket|SocketAddr|reqwest|ureq|hyper|curl|isahc|attohttpc|surf|tungstenite|native_tls|rustls|openssl|tiny_http|std::net)\b/;
const CARGO_NET = /^\s*(reqwest|ureq|hyper|curl|isahc|attohttpc|surf|tungstenite|native-tls|rustls|openssl|tiny_http|http|h2|mio|socket2|tokio|async-std)\s*(=|\.)/m;

// First arguments of Command::new allowed, per file. The programs: git (git_bin), sh (a script run through hc exec,
// and the test of one), hc (hc_bin), herdr-app (the app's CLI), herdr (the TUI host's CLI), the person's editors
// (nvim, vim, vi, or the configured one), pgrep (the app's own process), the engine itself (`close`).
const RUST_EXEC_ALLOW = new Map([
  ["src/popup.rs:&env.herdr_bin", "herdr (the host CLI): `--version`, `plugin pane open`"],
  ["src/popup.rs:bin", "herdr (the host CLI)"],
  ["src/popup.rs:&bin", "herdr (the host CLI)"],
  ["src/orchestrate.rs:exe", "the engine's own executable: `close`"],
  ["src/orchestrate.rs:crate::remote::git_bin()", "git"],
  ["src/orchestrate.rs:&bin", "herdr (the host CLI)"],
  ["src/hcpaste.rs:&bin", "hc (hc send: types the notes into an agent's terminal)"],
  ["src/remote.rs:hc_bin()", "hc (hc exec: a command on another machine)"],
  ["src/remote.rs:argv[0]", "a program on this machine, as the engine's own callers name it (git, the editor probes)"],
  ["src/remote.rs:git_bin()", "git"],
  ["src/remote.rs:\"sh\"", "the unit test of the remote read script"],
  ["src/herdr_cli.rs:bin", "herdr (the host CLI)"],
  ["src/apphost.rs:&self.bin", "herdr-app (the app's CLI)"],
  ["src/apphost.rs:hc_bin()", "hc (hc connect)"],
  ["src/apphost.rs:&bin", "herdr-app or herdr-nvim (the app's CLI and its editor)"],
  ["src/apphost.rs:\"pgrep\"", "pgrep: is the app running"],
  ["src/preview/session.rs:crate::remote::git_bin()", "git"],
  ["src/preview/session.rs:&self.env.herdr_bin", "herdr (the host CLI)"],
  ["src/preview/editor.rs:&argv[0]", "the person's editor"],
  ["src/nvim.rs:editor", "the person's editor (nvim)"],
]);
// The first argument of every `Command::new(` in `text`: [{arg, at}], the argument up to its closing parenthesis.
function commandCalls(text) {
  const out = [];
  for (const m of text.matchAll(/Command::new\(/g)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < text.length && depth > 0; i++) depth += text[i] === "(" ? 1 : text[i] === ")" ? -1 : 0;
    out.push({ arg: text.slice(m.index + m[0].length, i - 1).trim(), at: m.index });
  }
  return out;
}

/** The problems of one Rust source (`rel`: path below the repo). Pure. */
export function scanRust(rel, text) {
  const problems = [];
  text.split("\n").forEach((line, i) => {
    if (/^\s*\/\//.test(line)) return;
    const m = RUST_NET.exec(line.replace(/(^|\s)\/\/.*$/, ""));
    if (m) problems.push(`${rel}:${i + 1}: network use "${m[1]}"`);
  });
  for (const { arg, at } of commandCalls(text)) {
    const line = text.slice(0, at).split("\n").length;
    if (!RUST_EXEC_ALLOW.has(`${rel}:${arg}`)) problems.push(`${rel}:${line}: Command::new( first argument "${arg}" not allowed in this file`);
  }
  return problems;
}

function rustFiles(dir = join(REPO, "src")) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? rustFiles(p) : name.endsWith(".rs") ? [p] : [];
  });
}

test("static scan of the engine: no socket, no HTTP, no dependency for either, only known programs", () => {
  const files = rustFiles();
  assert.ok(files.length > 20 && files.some((f) => f.endsWith("src/git.rs")) && files.some((f) => f.endsWith("src/remote.rs")));
  const problems = [];
  for (const f of files) problems.push(...scanRust(relative(REPO, f), readFileSync(f, "utf8")));
  assert.deepEqual(problems, []);
  const cargo = readFileSync(join(REPO, "Cargo.toml"), "utf8");
  const deps = cargo.slice(cargo.indexOf("[dependencies]"));
  assert.doesNotMatch(deps, CARGO_NET);
  assert.doesNotMatch(readFileSync(join(REPO, "Cargo.lock"), "utf8"), /^name = "(reqwest|ureq|hyper|curl|isahc|attohttpc|rustls|native-tls|openssl)"/m);
});

test("every allow-list row of the engine is still used", () => {
  const seen = new Set();
  for (const f of rustFiles()) {
    const rel = relative(REPO, f);
    for (const { arg } of commandCalls(readFileSync(f, "utf8"))) seen.add(`${rel}:${arg}`);
  }
  for (const key of RUST_EXEC_ALLOW.keys()) assert.ok(seen.has(key), `unused row: ${key}`);
});

test("the engine scanner catches a socket, an HTTP crate and a new program", () => {
  const bad = (text, pattern) => {
    const problems = scanRust("src/git.rs", text);
    assert.ok(problems.length > 0, text);
    assert.match(problems.join("\n"), pattern, text);
  };
  assert.deepEqual(scanRust("src/git.rs", "// a TcpStream in a comment\nlet x = 1; // hyper\nlet unix = UnixStream::pair();"), []);
  bad("let s = TcpStream::connect(a);", /TcpStream/);
  bad("let s = std::net::UdpSocket::bind(a);", /(std::net|UdpSocket)/);
  bad("use reqwest::blocking::get;", /reqwest/);
  bad("let r = ureq::get(u).call();", /ureq/);
  bad("use hyper::Client;", /hyper/);
  bad('Command::new("curl").arg(u);', /Command::new\( first argument "\\?"curl\\?""/);
  bad('Command::new("ssh");', /"ssh"/);
  bad("Command::new(prog);", /"prog"/);
  // A row is for one file.
  assert.match(scanRust("src/git.rs", "Command::new(&bin);").join("\n"), /not allowed/);
  assert.deepEqual(scanRust("src/hcpaste.rs", "Command::new(&bin)\n    .arg(x);"), []);
});

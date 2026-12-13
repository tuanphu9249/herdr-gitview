// The app's modules for node: `herdr` over an in-memory world the tests
// set (`world`), and gpui-kit/gpui-base as inert element builders (as
// e2e/colors.mjs). Import this first; then the mods' files load as they
// are in the repo.
import { registerHooks } from "node:module";

export const world = { shared: {}, spaces: [], panes: [], focused: null, props: null, runs: [], terminals: [], exec: null, config: null, nextCommand: null };
globalThis.__gvWorld = world;

// Fresh state per test.
export function reset({ spaces = [], panes = [], focused = null, props = null, layout = null } = {}) {
  Object.assign(world, { shared: {}, spaces, panes, focused, props, layout, runs: [], terminals: [], exec: null, config: null, nextCommand: null });
}

const HERDR = `
const w = globalThis.__gvWorld;
export const shared = (k) => w.shared[k];
export const setShared = (k, v) => { w.shared[k] = v === undefined ? undefined : JSON.parse(JSON.stringify(v)); };
export const spaces = () => w.spaces;
export const panes = () => w.panes;
export const focused = () => w.focused;
export const props = () => w.props;
export const terminals = () => w.terminals;
export const layout = () => w.layout ?? null;
export const run = (name, args) => { w.runs.push([name, args ?? null]); };
export const notify = () => {};
export const theme = () => ({});
export const window = () => w.window ?? null;
export const settings = () => ({});
export const agents = () => [];
export const appHome = () => "/tmp/gv-test-home";
export const home = () => "/tmp/gv-test-home";
export const checking = () => false;
export const writeTextFile = async () => null;
export const exec = async (...a) => { if (w.exec) return w.exec(...a); throw new Error("no exec in unit tests"); };
export const watchFolder = () => new Promise(() => {});
export const nextCommand = () => (w.nextCommand ? w.nextCommand() : new Promise(() => {}));
export const readTextFile = async () => w.config ?? "";
export const openOverlay = () => {};
export const closeOverlay = () => {};
`;
const GPUI = `
const el = () => new Proxy({}, { get: (t, k) => (k === "when" ? (c, f) => (c ? f(el()) : el()) : () => el()) });
const factory = () => el();
export const div = factory, svg = factory, image = factory, h_flex = factory, v_flex = factory;
export const PathBuilder = { fill: factory, stroke: factory }, Background = { solid: factory };
// A TextView records what it was given and every method called on it (globalThis.__gvTextViews), for tests of what a document may make it do.
const textView = (kind) => (id, text) => {
  const rec = { kind, id, text, calls: [] };
  (globalThis.__gvTextViews ??= []).push(rec);
  const self = new Proxy({}, { get: (t, k) => (k === "when" ? (c, f) => (c ? f(self) : self) : (...args) => (rec.calls.push([k, ...args]), self)) });
  return self;
};
export const Input = { new: factory }, Textarea = { new: factory }, TextView = { new: factory, markdown: textView("markdown"), html: textView("html") };
export const InputState = { new: factory }, TextareaState = { new: factory };
export const Popover = { new: factory }, ScrollHandle = { new: factory };
export class View {}
`;
const url = (src) => `data:text/javascript,${encodeURIComponent(src)}`;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "herdr") return { url: url(HERDR), shortCircuit: true };
    if (spec === "gpui-kit" || spec === "gpui-base") return { url: url(GPUI), shortCircuit: true };
    return next(spec, ctx);
  },
});

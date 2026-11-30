// Every gitview mod's main.js links: each name it (and every file it
// imports, linked or its own) takes from another file is there. A renamed or
// missing export fails here, not as a mod that won't load in the app.
import "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const mods = join(dirname(fileURLToPath(import.meta.url)), "../mods");

for (const name of readdirSync(mods).filter((d) => d.startsWith("gitview"))) {
  test(`${name} loads`, async () => {
    const mod = await import(join(mods, name, "main.js"));
    assert.equal(typeof mod.default, "function");
  });
}

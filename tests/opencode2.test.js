import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "./tmp.js";
import { join } from "node:path";
import plugin from "../src/index.js";

// OpenCode 2 calls setup(ctx) and hands every tool call to the hook "execute.before".
async function hook(ctx = {}) {
  const hooks = {};
  await plugin.setup({ location: { directory: mkdtempSync(join(tmpdir(), "guards-v2-")) }, ...ctx, tool: { hook: async (name, fn) => { hooks[name] = fn; } } });
  assert.deepEqual(Object.keys(hooks), ["execute.before"]);
  return hooks["execute.before"];
}
const blocks = (before, tool, input) => { try { before({ tool, input }); return ""; } catch (e) { return e.message; } };

test("OpenCode 2: setup blocks and allows the same as server", async () => {
  const before = await hook();
  const v1 = (await plugin.server({ directory: tmpdir() }))["tool.execute.before"];
  for (const [tool, input, blocked] of [
    ["shell", { command: "rm -rf build" }, true],
    ["shell", { command: "git push --force origin main" }, true],
    ["shell", { command: "cat .env" }, true],
    ["read", { path: ".env" }, true],
    ["write", { path: "opencode.json", content: "{}" }, true],
    ["edit", { path: "opencode.json", oldString: "a", newString: "b" }, true],
    ["shell", { command: "npm test" }, false],
    ["read", { path: "README.md" }, false],
    ["write", { path: "notes.txt", content: "x" }, false],
  ]) {
    const why = blocks(before, tool, input);
    assert.equal(Boolean(why), blocked, `${tool} ${JSON.stringify(input)}: ${why}`);
    if (blocked) assert.match(why, /^\[guards\] /);
    let old = "";
    await v1({ tool }, { args: input }).catch((e) => { old = e.message; });
    assert.equal(old, why);
  }
});

test("OpenCode 2: a permit lets one action through, once", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "guards-v2-permit-")), "permit.json");
  writeFileSync(file, JSON.stringify({ rule: "delete", expires: Date.now() + 60000 }));
  process.env.OPENCODE_GUARDS_PERMIT = file;
  try {
    const before = await hook();
    assert.equal(blocks(before, "shell", { command: "rm x" }), "");
    assert.equal(existsSync(file), false);
    assert.match(blocks(before, "shell", { command: "rm x" }), /^\[guards\] /);
  } finally { delete process.env.OPENCODE_GUARDS_PERMIT; }
});

test("OpenCode 2: without a location it still blocks", async () => {
  assert.match(blocks(await hook({ location: undefined }), "shell", { command: "rm x" }), /^\[guards\] /);
});

test("OpenCode 2: the project folder and the settings file are read as in OpenCode 1", async () => {
  const directory = mkdtempSync(join(tmpdir(), "guards-v2-dir-"));
  const before = await hook({ location: { directory } });
  assert.match(blocks(before, "write", { path: join(directory, "opencode.json"), content: "{}" }), /^\[guards\] path is protected/);
  process.env.OPENCODE_GUARDS_CONFIG = join(directory, "missing.json");
  try { assert.match(blocks(before, "read", { path: "README.md" }), /config file not found/); } finally { delete process.env.OPENCODE_GUARDS_CONFIG; }
});

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ask = (...commands) => spawnSync(process.execPath, [fileURLToPath(new URL("../examples/ask.mjs", import.meta.url)), ...commands], { encoding: "utf8" });

test("the example answers about each command, and without one it says how to use it", () => {
  const one = ask("npm test");
  assert.deepEqual([one.status, one.stdout.split(/\s+/)[0], one.stderr], [0, "allowed", ""]);
  const none = ask();
  assert.deepEqual([none.status, none.stdout], [2, ""]);
  assert.match(none.stderr, /^usage: node examples\/ask\.mjs /);
});

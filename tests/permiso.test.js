import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "./tmp.js";
import { join } from "node:path";
import plugin from "../src/index.js";

async function run(rule, command, files = []) {
  const dir = mkdtempSync(join(tmpdir(), "guards-permit-"));
  for (const f of files) f.endsWith("/") ? mkdirSync(join(dir, f)) : writeFileSync(join(dir, f), "{}");
  const file = join(mkdtempSync(join(tmpdir(), "guards-permit-file-")), "permit.json");
  writeFileSync(file, JSON.stringify({ rule, expires: Date.now() + 60000 }));
  process.env.OPENCODE_GUARDS_PERMIT = file;
  const before = (await plugin.server({ directory: dir }))["tool.execute.before"];
  let blocked = false;
  try { await before({ tool: "bash" }, { args: { command } }); } catch { blocked = true; }
  return { blocked, used: !existsSync(file) };
}

test("a permit does not let a second kind of blocked action through", async () => {
  for (const [rule, command] of [
    ["delete", "rm x; echo y > opencode.json"],
    ["delete", "rm x && cat .env"],
    ["delete", "python3 <<EOF\nimport os\nos.remove('x')\nEOF\ncat .env"],
    ["secrets", "cat .env; rm x"],
    ["secrets", "rm x > .env"],
    // deleting the protected path itself is not a "delete" the permit can cover
    ["delete", "rm opencode.json"],
    ["delete", "rm -rf .opencode"],
    ["delete", "rm -rf ."],
    ["delete", "find .opencode -delete"],
    ["delete", "git rm -r .opencode"],
    ["delete", "zip -m out.zip opencode.json"],
    ["delete", "node -e 'require(`node:fs`).rmSync(`.opencode`,{recursive:true})'"],
    ["delete", "python3 -c 'import shutil; shutil.rmtree(\".opencode\")'"],
  ]) assert.deepEqual(await run(rule, command), { blocked: true, used: false }, command);
});

test("a permit still allows the action it names", async () => {
  for (const [rule, command] of [["delete", "rm x; rm y"], ["secrets", "cat .env"], ["delete", "bash -c 'rm x'"]])
    assert.deepEqual(await run(rule, command), { blocked: false, used: true }, command);
});

test("a delete permit does not reach a protected path through wildcards, git clean or find", async () => {
  for (const command of ["rm open*.json", "rm opencode.jso?", "rm opencode.{json,bak}", "rm -rf .open*", "rm -rf .[o]pencode", "rm -rf *",
    "rm -rf .*", "rm *.json", "cd sub && rm ../open*", "git rm -r 'open*'","find . -exec sh -c 'rm x' \\;"])
    assert.deepEqual(await run("delete", command), { blocked: true, used: false }, command);
  for (const command of ["git clean -fdx", "git clean -f", "git clean -fd .", "find . -delete", "find . -name '*.json' -delete"])
    assert.deepEqual(await run("delete", command, ["opencode.json"]), { blocked: true, used: false }, command);
  assert.deepEqual(await run("delete", "find . -name '*.tmp' -delete", [".opencode/"]), { blocked: true, used: false });
  assert.deepEqual(await run("wildcard-command", "/bin/r? opencode.json"), { blocked: true, used: false });
});

test("a delete permit still works for ordinary cleanups", async () => {
  for (const command of ["rm *.log", "rm -rf build/*", "rm sub/*", "rm -rf node_modules dist", "git clean -fdx", "git clean -fdx sub",
    "find . -name '*.tmp' -delete", "find . -name '*.pyc' -exec rm {} +", "zip -r a.zip . ; rm x", "find . -name '*.js' -exec wc -l {} + && rm x"])
    assert.deepEqual(await run("delete", command), { blocked: false, used: true }, command);
  assert.deepEqual(await run("delete", "find . -name '*.tmp' -delete", ["opencode.json"]), { blocked: false, used: true });
});

test("a delete permit does not reach a protected path through rsync", async () => {
  assert.deepEqual(await run("delete", "rsync -a --remove-source-files ./ /tmp/b/", ["opencode.json"]), { blocked: true, used: false });
});

test("a delete permit does not reach a protected path through git global options", async () => {
  assert.deepEqual(await run("delete", "git --attr-source HEAD rm -r .opencode", ["opencode.json"]), { blocked: true, used: false });
});

test("a delete permit does not reach a protected path through git --work-tree", async () => {
  for (const command of ["git -C build --work-tree ../.opencode clean -fdx", "git -C build --work-tree=../.opencode clean -fdx", "git --work-tree .opencode clean -fd",
    "git --work-tree=.opencode rm -r .", "git --work-tree ~/.config/opencode clean -fdx", "git --git-dir x --work-tree .opencode clean -f"])
    assert.deepEqual(await run("delete", command, ["opencode.json", ".opencode/", "build/"]), { blocked: true, used: false }, command);
  assert.deepEqual(await run("delete", "git --work-tree build clean -fdx", ["opencode.json", ".opencode/", "build/"]), { blocked: false, used: true });
});

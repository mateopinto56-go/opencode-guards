// A guard that takes minutes is a broken guard. The commands are text for evaluate(): none of them runs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { evaluate } from "../src/rules.js";

const RULES = new URL("../src/rules.js", import.meta.url).href;
// in a child process, so that a slow answer fails the test instead of hanging the suite
function inTime(command, input = {}) {
  const code = `import(${JSON.stringify(RULES)}).then((m) => console.log(JSON.stringify(m.evaluate("bash", { command: process.argv[1], ...JSON.parse(process.argv[2]) }))))`;
  const r = spawnSync(process.execPath, ["-e", code, command, JSON.stringify(input)], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 0, `no answer in 10 seconds: ${command.slice(0, 80)} ${r.stderr}`);
  return JSON.parse(r.stdout);
}
const quote = (s) => `"${s.replace(/[\\"]/g, "\\$&")}"`;
const nest = (core, wrap) => { let s = core; for (let i = 1; i <= 8; i++) s = wrap(quote(s), i); return s; };

test("nested shells with redirections at every level are answered in time", () => {
  const shell = (s) => `sh -c ${s} &>z >!y 2>x`;
  assert.equal(inTime(nest("ls", shell)).block, false);
  assert.equal(inTime(nest("cat .env", shell)).rule, "secrets");
  assert.equal(inTime(nest("cat .env", (s) => `bash 2>x >! y <<< ${s}`)).rule, "secrets");
  inTime(nest("ls", (s, i) => `eval ${s} ${i}>x${i} >! y${i} &>z${i}`));
});

test("a command that would take too much work is stopped", () => {
  assert.equal(inTime("find . -exec ".repeat(40) + "ls \\;").rule, "depth");
});

test("a workdir longer than any real path is stopped at once", () => {
  for (const workdir of ["a/".repeat(50000), "/" + "packages/".repeat(11000)]) assert.equal(inTime("ls", { workdir }).rule, "depth");
  assert.equal(inTime("ls", { workdir: "a/".repeat(2048) }).block, false); // 4096 letters, the longest that is still read
});

test("many heredocs and shifts are answered in time", () => {
  assert.equal(inTime("echo $((1<<2));\n".repeat(700)).block, false);
  assert.equal(inTime(Array.from({ length: 300 }, (_, i) => `cat <<EOF > ${i}.txt\nit's ${i}\nEOF\n`).join("")).block, false);
  assert.equal(inTime(Array.from({ length: 3000 }, (_, i) => `cat <<d${i}\n`).join("")).rule, "depth");
  assert.equal(inTime("cat <<a; " + "((".repeat(20000)).rule, "depth");
});

test("long and nested everyday commands are not stopped", () => {
  const run = (command) => assert.equal(evaluate("bash", { command }).block, false, command.slice(0, 80));
  run("echo one 2>&1 >> build.log; ".repeat(700));
  run("echo $(date) ".repeat(1500));
  run(`cat <<'EOF' > notes.txt\n${"some text > with < signs & more\n".repeat(3000)}EOF`);
  run("find . -name '*.js' -exec sh -c 'node --check \"$1\" 2>/dev/null || echo bad' _ {} \\;");
});

// how many times the disk is asked, which does not depend on how fast the machine is
function lookups(command, input) {
  const { realpathSync } = fs;
  let n = 0;
  fs.realpathSync = (...args) => { n++; return realpathSync(...args); };
  syncBuiltinESMExports();
  try { assert.equal(evaluate("bash", { command, ...input }).block, false); } finally { fs.realpathSync = realpathSync; syncBuiltinESMExports(); }
  return n;
}

test("a long command asks the disk once for each path", () => {
  const some = lookups("cp a b 2>/dev/null");
  assert.ok(some > 0, "the count does not see the lookups");
  assert.equal(lookups("cp a b 2>/dev/null; ".repeat(500)), some);
  const moves = Array.from({ length: 200 }, (_, i) => `mv a${i} b${i} 2>x >!y &>z`).join("; ");
  assert.ok(lookups(moves) < 1000, `${lookups(moves)} lookups for 400 paths`);
  assert.ok(lookups(moves, { workdir: "/tmp" }) < 2000, `${lookups(moves, { workdir: "/tmp" })} lookups for 400 paths in two folders`);
});

test("an inner string seen before still moves the shell", () => {
  for (const command of ["eval 'cd .opencode' 2>x; tee a.js", "eval 'cd .opencode' &>z; eval 'cd ..' >! y; eval 'cd .opencode'; tee a.js"])
    assert.equal(evaluate("bash", { command }).rule, "protected-path", command);
});

test("the time grows with the length of the command, not with its square", () => {
  // each of these took between 1 and 4 seconds, and four times as much for twice the length
  const started = process.hrtime.bigint();
  for (const s of ["|!", "<<", "/|"]) evaluate("bash", { command: "echo " + s.repeat(40000) });
  evaluate("bash", { command: "echo " + "node ".repeat(20000) });
  for (const patchText of ["\n".repeat(80000) + "x", "*** Move to:" + "a ".repeat(40000)]) evaluate("apply_patch", { patchText });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 3000, `${Math.round(ms)} ms`);
});

test("code sent to an interpreter is still found after pipes, paths and heredoc marks", () => {
  const code = "import os; os.remove('a')";
  for (const command of [
    `echo "${code}" | python3`, `echo "${code}" | sudo env /usr/bin/python3 -`, `echo "${code}" | "/opt/a|b/"/bin/python3`,
    `python3 <<EOF\n${code}\nEOF`, `echo a | node; python3 - x <<EOF\n${code}\nEOF`,
  ]) assert.equal(inTime(command).block, true, command);
});

test("a patch header is read with spaces around the path, and on the next line", () => {
  for (const head of ["*** Update File: .env", "  *** Move to:   .env  \r", "\n\n*** Add File:\n.env"]) {
    assert.equal(evaluate("apply_patch", { patchText: head + "\n" }).rule, "secrets", JSON.stringify(head));
  }
});

test("many wrappers in a row are read in time that grows with their number", () => {
  const started = process.hrtime.bigint();
  for (const s of ["sudo ", "env A=1 ", "sudo -u x "]) assert.equal(evaluate("bash", { command: s.repeat(40000) + "ls" }).block, false);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 2500, `${Math.round(ms)} ms`);
  assert.equal(evaluate("bash", { command: "sudo env A=1 nohup ".repeat(5000) + "cat .env" }).rule, "secrets");
});

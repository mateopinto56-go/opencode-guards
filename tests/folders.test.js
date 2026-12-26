// A relative path is checked from every folder the shell may be in. The commands are text for evaluate(): none of them runs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { tmpdir } from "./tmp.js";
import { join } from "node:path";
import { evaluate, DEFAULT_CONFIG } from "../src/rules.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "guards-folders-"))), cwd = join(root, "app");
for (const d of ["app/sub/deep", "app/deep", "app/.opencode"]) mkdirSync(join(root, d), { recursive: true });
const ctx = { cwd, extraProtected: [join(cwd, "permit.json")] };
const rule = (command, extra, blockDelete = true) => { const v = evaluate("bash", { command, ...extra }, { ...DEFAULT_CONFIG, blockDelete }, ctx); return v.block ? v.rule : "pass"; };
const each = (list, extra, want) => { for (const bd of [true, false]) for (const c of list) assert.equal(rule(c, extra, bd), want, `${c} ${JSON.stringify(extra)}`); };
const stop = (list, extra = {}) => each(list, extra, "protected-path");
const pass = (list, extra = {}) => each(list, extra, "pass");

test("a cd that only some readings see still counts after the inner command", () => {
  stop(["eval '>! cd .opencode'; tee a.js", "eval '>! cd .opencode'; cp e a.js", "eval '>>! cd .opencode'; echo x > a.js", "eval 'true &>z cd .opencode'; tee a.js", "eval '>! cd sub'; tee ../permit.json"]);
  stop(["eval '2>x cd .opencode'; tee a.js", "eval 'cd .opencode >! x'; tee a.js", "eval '>! cd .opencode' 2>x; tee a.js", "2>x eval '>! cd .opencode'; tee a.js", "eval '>! pushd .opencode'; tee a.js"]);
  // a folder destination is only checked from known folders
  stop(["eval '>! cd ..'; tar -xf a.tar -C app", "eval 'true &>z cd ..'; unzip a.zip -d app"]);
});

test("the folders of several inner commands add up", () => {
  stop(["eval '>! cd sub'; eval '>! cd ../.opencode'; tee a.js", "eval '>! cd sub'; cd deep; tee ../../permit.json", "cd sub; eval '>! cd deep'; cd ..; cd ..; tee permit.json", "eval \"eval '>! cd .opencode'\"; tee a.js",
    "eval '>! cd .opencode'; eval '>! cd noexiste'; tee ../a.js"]);
  stop(["sh -c \"eval '>! cd .opencode'; tee a.js\"", "bash <<< \"eval '>! cd .opencode'; tee a.js\"", "echo $(eval '>! cd .opencode'; tee a.js)", "echo \"$(eval 'true &>z cd .opencode'; tee a.js)\""]);
  assert.equal(rule(Array.from({ length: 40 }, (_, i) => `eval '>! cd a${i}'`).join("; ")), "depth"); // too many to follow
});

test("substitutions and here-strings are followed in order, repeats included", () => {
  stop(["echo $(cd sub) $(cd sub); tee ../../permit.json", "echo $(cd sub) $(cd sub) 2>x; tee ../../permit.json", "echo `cd sub` \"$(cd sub)\" > ../../permit.json"]);
  stop(["bash <<< 'cd .opencode' > a.js", "bash <<< 'cd .opencode' > a.js <<< 'cd ../sub'", "env -C sub bash -c 'tee ../../permit.json' <<< 'cd deep'", "env -C sub <<< 'tee ../permit.json' bash", "env -C sub bash -c 'tee ../permit.json' <<< 'cd /tmp'"]);
  pass(["env -C .opencode bash <<< 'ls' > a.js", "bash <<< 'cd sub; make' > notes.txt", "echo $(cd sub && ls) > notes.txt"]);
});

test("a cd in another process does not hide the workdir nor the project folder", () => {
  stop(["bash -c 'cd deep && npm test'; cp e ../opencode.json", "sh -c 'cd deep'; echo x > ../permit.json", "sh -c 'cd /tmp'; echo x > ../permit.json", "(cd deep; ls); echo x > ../permit.json", "nice cd deep; tee ../permit.json", "echo $(cd /tmp) > ../permit.json",
    "bash <<< 'cd /tmp'; tee ../permit.json", "eval '>! cd deep'; tee ../../permit.json", "sh -c 'cd noexiste'; sh -c 'cd /tmp'; tee ../permit.json", "tee ../permit.json", "tar -xf a.tar -C ..", "cd ..; tee .opencode/a.js"], { workdir: "sub" });
  stop(["cp e ../opencode.json", "tee ../.opencode/a.js"], { workdir: "sub" }); // the relative names the project protects
  stop(["tee opencode.json", "tee ./permit.json", "cd /tmp; tee " + join(cwd, "permit.json")], { workdir: "/tmp" });
  assert.equal(rule("rm x", { workdir: "sub" }), "delete");
  assert.equal(rule("cat ../.env", { workdir: "sub" }), "secrets");
});

test("a workdir is read from the process folder and from the project, links before ..", () => {
  // other/link -> app/sub, so other/link/.. is app and not other
  mkdirSync(join(root, "other/app"), { recursive: true });
  symlinkSync(join(cwd, "sub"), join(root, "other/link"));
  symlinkSync(join(cwd, "sub"), join(root, "link"));
  const other = { ...ctx, cwd: join(root, "other") }; // a project that does not hold the protected file
  const at = (command, workdir) => evaluate("bash", { command, workdir }, DEFAULT_CONFIG, other).block;
  assert.equal(at("tee permit.json"), false);
  for (const workdir of ["link/..", root + "/other/link/..", "../link/..", "./link/../", "link/../sub/.."]) assert.equal(at("tee permit.json", workdir), true, workdir);
  for (const workdir of ["link", "link/.", "link/deep/.."]) assert.equal(at("tee ../permit.json", workdir), true, workdir);
  for (const workdir of ["app", "link/../..", "noexiste"]) assert.equal(at("tee permit.json", workdir), false, workdir);
  const before = process.cwd();
  process.chdir(cwd);
  try {
    assert.equal(at("tee ../permit.json", "sub"), true);
    assert.equal(at("tee permit.json", "."), true);
    assert.equal(at("tee ../permit.json", "../other/link"), true);
    assert.equal(at("tee notes.txt", "sub"), false);
  } finally { process.chdir(before); }
});

test("everyday commands in a workdir still pass", () => {
  pass(["npm test", "tar -xzf a.tgz -C out", "tar -xzf a.tgz -C sub", "unzip a.zip -d sub", "cp e a.js", "sh -c 'cd deep && make' > ../notes.txt", "cd deep && tee notes.txt"], { workdir: "sub" });
});

test("what a path pointed to is forgotten when the command ends", () => {
  const link = join(cwd, "current");
  symlinkSync(join(cwd, "sub"), link);
  pass(["tee current/a.js"]);
  renameSync(link, link + "-old");
  symlinkSync(join(cwd, ".opencode"), link);
  stop(["tee current/a.js"]);
});

test("an inner command that ends in known folders does not stop what is harmless there", () => {
  pass(["eval '>! cd sub'; tee notes.txt", "eval 'cd sub 2>x'; tee ../notes.txt", "eval 'make >! log'; tee a.js", "eval '>! cd sub'; tar -xf a.tar -C out", "sh -c 'cd sub && make &> log'; cp e notes.txt"]);
});

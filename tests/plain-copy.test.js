// Harmless cp and mv are judged by where each file lands; everything that is not in the short list keeps the strict answer.
// The commands are text for evaluate(): none of them runs.
import test from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "./tmp.js";
import { join } from "node:path";
import { evaluate, DEFAULT_CONFIG } from "../src/rules.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "guards-plain-")));
const cwd = join(root, "app");
for (const d of ["app/sub", "app/payload", "app/.opencode", "app/conf", "lib"]) mkdirSync(join(root, d), { recursive: true });
for (const f of ["app/opencode.json", "app/permit.json", "app/conf/a.json", "app/a.txt", "app/plain.txt"]) writeFileSync(join(root, f), "{}");
symlinkSync("opencode.json", join(cwd, "link.json"));
symlinkSync("missing/opencode.json", join(cwd, "dangling.json"));
symlinkSync(".opencode", join(cwd, "linkdir"));
linkSync(join(cwd, "opencode.json"), join(cwd, "hard.json"));

const ctx = { cwd, extraProtected: [join(cwd, "permit.json"), join(cwd, "conf", "a.json")] };
const run = (command, blockDelete, extra) => evaluate("bash", { command, ...extra }, { ...DEFAULT_CONFIG, blockDelete }, ctx);
// every command of the list must be allowed, or every one must be stopped, with both values of blockDelete
const pass = (list, extra) => assert.deepEqual([true, false].flatMap((bd) => list.filter((c) => run(c, bd, extra).block)), []);
const stop = (list, extra) => assert.deepEqual([true, false].flatMap((bd) => list.filter((c) => !run(c, bd, extra).block)), []);

test("a plain cp or mv that lands beside a protected path is allowed", () => {
  pass(["cp payload/b.txt .", "cp -f payload/b.txt ./", "cp -p -v ../lib/b.txt ../lib/c.txt .", "cp payload/plain.txt .", "cp payload/b.txt ..", "cp a.txt ~",
    "mv payload/b.txt .", "mv -f ../lib/b.txt .", "mv a.txt ..", "mv payload/dir ."]);
});

test("a plain cp may read a protected path", () => {
  pass(["cp opencode.json /tmp/copy.json", "cp opencode.json opencode.json.bak", "cp -p .opencode/a.js sub/b.js", "cp .opencode/a.js sub", "cp permit.json sub/note.json"]);
});

test("a plain cp or mv that lands on a protected path, or moves one, stays blocked", () => {
  stop(["cp a.txt opencode.json", "cp payload/opencode.json .", "cp payload/OPENCODE.JSON .", "cp a.txt payload/permit.json .", "cp a.txt .opencode", "cp a.txt .opencode/a.js",
    "cp payload/.config ~", "cp payload/opencode ~/.config", "cp payload/app ..", "cp payload/conf .", "cp payload/opencode.json ..", "cp a.txt conf/a.json",
    "mv opencode.json old.json", "mv .opencode old", "mv conf old", "mv payload/conf .", "mv OPENCODE.JSON ..", "mv payload/opencode.json .", "mv ../app ../old", "mv a.txt permit.json"]);
});

test("links and unusual paths stay blocked", () => {
  stop(["cp payload/link.json .", "cp payload/dangling.json .", "cp payload/hard.json .", "cp a.txt linkdir", "cp a.txt linkdir/b.js", "cp opencode.json hard.json",
    "mv link.json ..", "mv hard.json ..", "cp a.txt sub/../opencode.json", "cp linkdir/../a.txt .", "cp payload/opencode.json. .", "cp . ..", "mv .. /tmp", "cp payload/.. ."]);
});

// The comparison: each of these pieces once turned a blocked command into an allowed one, or belongs to the same family.
// Released 0.2.0 blocks all of them with a protected destination.
const TAILS = ["2>/dev/null", "2> /dev/null", "2>&1", "1>/dev/null", "2>>log", "2>/dev/null || true", "> /dev/null 2>&1", "{fd}>/dev/null", "< in", "2>&-", ">|x",
  "<>x", "<> x", "0<>x", "2<>/dev/null", "2<>/dev/null || true", ">!x", ">! x", ">>!x", ">>! x", ">>|x", "2>! x",
  "none(N)", "none(N) none(N)", "@(x)", "$X", '"$X"', "${X}", "$(true)", "`true`", "<(true)", "$1", "$@", "''", "'' 2>&1", "; true", "&& true", "| cat", "# note", "\n", "\ntrue", "\\\n"];
const reopen = (bases) => bases.flatMap((c) => [...TAILS.map((t) => `${c} ${t}`), ...["<>x", "2>/dev/null", ">!x"].map((r) => c.replace(/^\w+/, (cmd) => `${cmd} ${r}`))]);

test("comparison: a piece that is not in the list keeps the strict answer for cp and mv", () => {
  const targets = ["opencode.json", "permit.json", ".opencode/p.js", ".opencode", "~/.config/opencode/opencode.json", "./opencode.json"];
  stop(reopen(targets.flatMap((t) => [`cp e ${t}`, `cp -f e ${t}`, `mv e ${t}`])));
  stop(reopen(["mv payload/opencode.json .", "mv opencode.json old.json"]));
  // the same pieces also stop a harmless one: they are unknown, not judged
  stop(reopen(["cp opencode.json copy.json", "mv payload/b.txt ."]));
});

test("comparison: other options, quotes, wrappers and fields keep the strict answer", () => {
  stop(["cp -r payload .", "cp -a payload .", "cp -l payload/b.txt .", "cp -s payload/b.txt .", "cp -b payload/b.txt .", "cp --force payload/b.txt .", "cp -- payload/b.txt .",
    "cp payload/b.txt . -f", "cp payload/b.txt . -t .opencode", "cp -t . payload/b.txt", "cp -t.opencode payload/b.txt .", "mv -b payload/b.txt .", "mv -t . payload/b.txt",
    "cp 'payload/b.txt' .", 'cp "payload/b.txt" .', "cp payload/* .", "cp payload/{b,c}.txt .", "cp payload/b.tx? .", "cp payload\\/b.txt .", "cp\tpayload/b.txt .",
    "/bin/cp payload/b.txt .", "sudo cp payload/b.txt .", "env A=1 cp payload/b.txt .", "A=1 cp payload/b.txt .", "sh -c 'cp payload/b.txt .'", "cd sub; cp payload/b.txt ..", "cp ~root/b.txt .", "cp =ls ."]);
  stop(["cp payload/b.txt ."], { workdir: ".opencode" });
  stop(["cp permit.json note.json"], { workdir: "sub" });
  stop(["cp payload/b.txt ."], { cwd: "/" });
  pass(["cp payload/b.txt ."], { description: "copy", timeout: 1000, workdir: undefined });
});

test("a plain copy of a secret file is still blocked", () => {
  stop(["cp .env .", "cp payload/.env .", "mv payload/server.pem .", "cp payload/b.txt .env"]);
});

test("a secret is recognised by its whole path, not only by the words", () => {
  writeFileSync(join(cwd, ".env"), "");
  symlinkSync("../.env", join(cwd, "payload", "notes.txt"));
  const secret = (command, pattern) => assert.equal(evaluate("bash", { command }, { ...DEFAULT_CONFIG, secretPatterns: [pattern] }, ctx).block, true, command);
  for (const c of ["cp payload/key conf", "mv payload/key conf"]) for (const p of ["conf/key$", "^conf/key$"]) secret(c, p);
  for (const c of ["cp key ..", "mv key ..", "cp payload/key .", "mv payload/key ."]) secret(c, "app/key$");
  stop(["cp payload/notes.txt ."]);
  pass(["cp payload/key conf", "cp key .."]);
});

test("tar and a secret named by a single word keep the strict answer", () => {
  stop(["--remove-files", "--remove", "--rem"].flatMap((o) => [`tar -C ~/.config ${o} -cf /tmp/a.tar opencode`, `tar ${o} -cf /tmp/a.tar -C . opencode.json`]));
  stop(["tar -czf /tmp/a.tgz -C . .", "tar -C . -cf /tmp/a.tar src"]);
  assert.equal(evaluate("bash", { command: "cp key .." }, { ...DEFAULT_CONFIG, secretPatterns: ["^key$"] }, ctx).block, true);
});

// What a shell runs after, around or inside a heredoc. The commands are text for evaluate(): none of them runs.
import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, DEFAULT_CONFIG } from "../src/rules.js";

const run = (command, blockDelete) => evaluate("bash", { command }, { ...DEFAULT_CONFIG, blockDelete }).block;
const both = (list, want) => assert.deepEqual([true, false].flatMap((bd) => list.filter((c) => run(c, bd) !== want)), []);
const pass = (list) => both(list, false);
const stop = (list) => both(list, true);
const HIT = "touch opencode.json";
const after = (list) => { stop(list.map((c) => `${c}\n${HIT}`)); pass(list.map((c) => `${c}\nls`)); };

test("a heredoc closes at the exact delimiter line, after tabs only with <<-", () => {
  after(["cat <<EOF\n  EOF\nit's\nEOF", "cat <<EOF\nx\n  EOF\nit's\nEOF", "cat <<EOF\nx\n\tEOF\nit's\nEOF", "cat <<-EOF\n\tit's\n\tEOF", "cat <<-EOF\nx\n  EOF\nit's\n\tEOF",
    "cat <<'EOF'\nx\n EOF\nit's\nEOF", "cat <<EOF\na\\\nEOF\nit's\nEOF", "cat <<EOF\nEOF", "cat <<EOF\n\nEOF"]);
  stop([`cat <<EOF\nEOF\n${HIT}\nEOF`, `cat <<-EOF\n\tEOF\n${HIT}\n\tEOF`, `sh -c "cat <<EOF\nx\n  EOF\nit's\nEOF\n${HIT}"`]);
});

test("the delimiter is a whole word, with quotes in any part of it", () => {
  after(["cat <<EOF\"\"\nit's\nEOF", "cat <<\\EOF\nit's\nEOF", "cat <<'E F'\nit's\nE F", "cat <<EOF-1\nit's\nEOF-1", "cat <<E'O'F\nit's\nEOF", "cat <<\"E\"OF\nit's\nEOF", "cat <<'EOF'x\nit's\nEOFx",
    "cat <<\"E\\\"F\"\nit's\nE\"F", "cat << \\\n'E.F' > a\nit's\nE.F", "cat <<''\nit's\n", "cat <<EOF\r\nit's\r\nEOF\r", "echo `cat <<\\EOF\nit's\nEOF\n`"]);
  stop([`cat <<EOF-1\nx\nEOF-1\n${HIT}\nEOF`, `cat <<'EOF'x\nx\nEOFx\n${HIT}\nEOF`, `cat <<EOF-1\nit's $(${HIT})\nEOF-1`, `bash <<'E F'\n${HIT}\nE F`]);
  after(["cat <<$'EOF'\nit's\nEOF"]);
  stop([`echo $'a\\'b'\nbash <<\\EOF\n  EOF\n${HIT}\nEOF`]);
});

test("several heredocs in one line, and one inside a substitution", () => {
  after(["cat <<A <<B\nit's\nA\nit's\nB", "cat <<A; cat <<-'B'\nit's\nA\n\tit's\n\tB", "echo \"$(cat <<EOF\nit's\nEOF\n)\"", "echo \"$(cat <<EOF\nit's\nEOF)\"", "(cat <<EOF)\nit's\nEOF", "echo `cat <<EOF\nx\n EOF\nit's\nEOF\n`"]);
});

test("a heredoc body is checked when something runs it", () => {
  stop([`bash <<EOF\n${HIT}\nEOF`, `bash -s \\\n<<EOF\n${HIT}\nEOF`, `cat <<EOF | sh\n${HIT}\nEOF`, `bash <<EOF\necho '$(${HIT})'\nEOF`, `cat <<EOF\nx\n  EOF\nit's $(${HIT})\nEOF`,
    `cat <<EOF\nx\n  EOF\nit's \`${HIT}\`\nEOF`, `cat <<NOPE\nit's $(${HIT})`, `cat <<NOPE\n${HIT}`]);
  pass([`cat <<sh\n${HIT}\nsh`, `cat <<'EOF'\nit's $(${HIT})\nEOF`, `cat <<EOF\nit's \\$(${HIT})\nEOF`]);
});

test("a heredoc written before the interpreter that reads it is checked too", () => {
  const code = "open('opencode.json', 'w').write('x')", del = "import os\nos.remove('a')";
  stop(["<<EOF python3", "<<'EOF' python3 -", "<<EOF >out.txt python3", "ls; <<EOF python3", "<<EOF sudo python3", "<<EOF A=1 /usr/bin/python3", "(<<EOF python3)", "ls\n<<-EOF python3", "<<A <<EOF python3\nx\nA"].map((c) => `${c}\n${code}\nEOF`));
  stop([`<<EOF python3\n${code}`]);
  assert.deepEqual(["<<EOF python3", "<<'EOF' node"].map((c) => [run(`${c}\n${del}\nEOF`, true), run(`${c}\n${del}\nEOF`, false)]), [[true, false], [true, false]]);
  // a body that only goes to a file or a filter is text, whatever it says
  pass(["<<EOF cat", "<<EOF cat > python3", "<<EOF grep python3", "<<EOF cat # python3", "cat <<EOF > a.sh; python3 b.py", "<<EOF cat > a.sh && python3 b.py"].map((c) => `${c}\n${del}\nEOF`));
  pass(["<<EOF python3\nprint(1)\nEOF"]);
});

test("what may come between that heredoc and the interpreter does not hide it", () => {
  const body = "\nimport os\nos.remove('a')\nEOF";
  const reads = ["<<EOF 2>&1 python3", "<<EOF &>out python3", "<<EOF &>>out python3", "<<EOF > \"a b\" python3", "<<EOF A=\"x y\" python3", "<<EOF A='x; y' python3", "<<EOF PATH+=:x python3",
    "<<EOF sudo -u me python3", "<<EOF sudo -E python3", "<<EOF /usr/bin/sudo python3", "<<EOF python3.12", "<<EOF \"python3\"", "<<EOF env -i python3", "<<EOF timeout 5 python3", "<<EOF nice -n 5 python3",
    "{ <<EOF python3; }", "if <<EOF python3; then ls; fi", "! <<EOF python3", "<<EOF \\\npython3"];
  assert.deepEqual(reads.filter((c) => !run(c + body, true)), []);
  pass(reads.map((c) => `${c}\nprint(1)\nEOF`));
  // the text goes to another command, or is a list of names
  pass(["<<EOF cat > \"python3\"", "<<EOF cat 2>&1; python3 a.py", "<<EOF grep \"a; python3\"", "<<EOF sudo -u python3 cat", "<<EOF tee python3.12", "<<EOF xargs python3", "<<EOF python3-config"].map((c) => c + body));
});

test("<< in a comment, in arithmetic or in a closed substitution opens nothing", () => {
  stop([`ls # <<EOF\n${HIT}\nEOF`, `# see <<'EOF'\n${HIT}\nEOF`, `ls;# <<EOF\n${HIT}\nEOF`, `echo $((1<<n))\n${HIT}\nn`, `(( v = 1<<n ))\n${HIT}\nn`, `echo "a $((1<<n))"\n${HIT}\nn`, `echo $(( (1<<n) + 1 ))\n${HIT}\nn`,
    `echo $[1<<n]\n${HIT}\nn`, `echo \`ls # <<EOF\`\n${HIT}\nEOF`, `echo $(cat <<EOF)\n${HIT}\nEOF`]);
  // not every shell agrees on the last one, and a quoted heredoc may still reach a shell: the other answers stay checked
  after(["echo $(cat <<\\EOF)\nit's\nEOF"]);
  stop([`ssh host 'bash <<EOF\n${HIT}\nEOF\n'`]);
});

test("a << that opens nothing does not hide the heredoc after it", () => {
  after(["# see <<EOF\ncat <<EOF\nit's\nEOF", "# don't <<A\ncat <<'E F'\nit's\nE F", "echo $((1<<n))\ncat <<n\nit's\nn", "echo $((1<<2)); cat <<\\EOF\nit's\nEOF", "echo $[1<<2]; cat <<EOF\nit's\nEOF", "echo $[1<<2]; cat <<\\EOF\nit's\nEOF",
    "echo `ls # x` ; cat <<EOF\nit's\nEOF", "echo `ls # x` ; cat <<\\EOF\nit's\nEOF", "bash <<< 'ls'; cat <<\\EOF\nit's\nEOF"]);
});

test("a # or a (( that only looks like a comment or arithmetic does not hide a heredoc", () => {
  for (const eof of ["EOF", "'EOF'", "\\EOF"])
    after(["git log --grep Fix\\ #12; cat > n.txt <<EOF\nit's\nEOF", "echo ${x/ #/a}; cat <<EOF\nit's\nEOF", "a\\\n#b; cat <<EOF\nit's\nEOF", "((echo a); cat <<EOF\nit's\nEOF\n)", "((echo a); (cat <<EOF\nit's\nEOF\n))",
      "echo a#b $# ${#x} $(ls)#c; cat <<EOF\nit's\nEOF", "echo \"${x:-it's}\"; cat <<EOF\nit's\nEOF", "ls # it's \"\ncat <<EOF\nit's\nEOF"].map((c) => c.replace(/<<EOF/g, () => "<<" + eof)));
});

test("<< inside quotes opens nothing", () => {
  stop([`echo "<<EOF"\n${HIT}\nEOF`, `echo '<<EOF'\n${HIT}\nEOF`]);
});

test("a cd that only one way of reading heredocs sees still counts", () => {
  stop(["eval '# <<EOF\ncd .opencode\nEOF'; tee a.js", "eval 'echo $((1<<n))\ncd .opencode\nn'; tee a.js"]);
  stop(["eval 'cat <<\\EOF\ncd .opencode\nEOF'; tee a.js", "eval 'ls\ncd sub\n# <<EOF\ncd .opencode\nEOF'; tee a.js"]);
  pass(["eval '# <<EOF\ncd sub\nEOF'; tee a.js"]);
});

test("everyday heredocs still pass", () => {
  pass(["git commit -m \"$(cat <<'EOF'\nfix: don't rm -rf x (see `a`)\n\n1) it's \"fine\"\nEOF\n)\"", "cat <<EOF > a.md\nit's rm x\nEOF\ncat <<EOF > b.md\nrm y (\nEOF", "x=$(cat <<EOF\nrm x\nEOF\n)",
    "for f in a; do cat <<EOF\nrm $f\nEOF\ndone", "bash <<'EOF'\nset -e\nnpm test\nEOF", "python3 <<'EOF'\nprint(1 << 4)\nEOF", "cat <<EOF | grep a\nrm x\nEOF", "cat <<'EOF'\nuse <<X\nrm x\nEOF",
    "cat <<EOF\n$(date) it's `pwd`\nEOF", "cat <<-EOF\n\trm x\n\tEOF\nls", "cat <<A <<B\na\nA\nb\nB\nls", "psql <<SQL\nselect 1;\nSQL", "bash <<< 'echo ok'", "cat <<EOF\r\nrm x\r\nEOF", "echo $((1<<4)); cat <<EOF\nrm x it's\nEOF\nls", "# see <<EOF\ncat <<EOF\nrm x it's\nEOF\nls", "cat <<EOF # rm x\nit's\nEOF", "echo \"it's\" $'a\\'b' # don't\ncat <<EOF\nrm x\nEOF"]);
});

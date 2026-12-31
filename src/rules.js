// Rule evaluation. It parses shell commands with a small quote-aware lexer; it is a pattern-based safety net, not a sandbox.
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";

export const DEFAULT_CONFIG = {
  blockDelete: true,
  deleteAlternative: "safe-trash",
  secretPatterns: ["(^|/)\\.env($|\\.)", "id_rsa", "\\.pem$", "\\.p12$", "credentials\\.json$"],
  protectedPaths: ["opencode.json", "opencode.jsonc", ".opencode", "~/.config/opencode"],
};

const WRAPPERS = {
  sudo: ["-u", "-g", "-h", "-p", "-C", "-R", "-T", "-U", "-r", "-t"], doas: ["-u", "-C"],
  env: ["-u"], command: [], builtin: [], nohup: [], exec: ["-a"], time: ["-f", "-o"],
  nice: ["-n"], ionice: ["-c", "-n", "-p"], timeout: ["-k", "-s"], stdbuf: ["-i", "-o", "-e"], setsid: [], busybox: [],
  xargs: ["-I", "-n", "-L", "-P", "-s", "-E", "-d", "-a", "-R", "-S"],
  caffeinate: ["-t", "-w"], chrt: [], flock: ["-w", "--timeout", "-E", "--conflict-exit-code"], watch: ["-n", "--interval"],
  parallel: ["-j", "--jobs", "-n", "-N", "-S", "-a", "--sshlogin", "--results", "--colsep", "-L", "-l", "--delimiter", "-d"],
};
const RESERVED = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "for", "case", "esac", "{", "}", "!", "coproc", "select"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "csh", "tcsh"]);
const DELETERS = new Set(["rm", "rmdir", "unlink", "shred", "srm"]);
const SAFE_WITH_SECRETS = new Set(["ls", "stat", "test", "[", "[["]);
const READERS = new Set(["dd", "tar", "zip", "unzip", "7z", "7za", "jq", "yq", "openssl", "gpg", "rev", "paste", "cat", "tac", "nl", "bat", "grep", "egrep", "fgrep", "rg", "ag", "ack", "sed", "awk", "gawk", "mawk", "less", "more",
  "head", "tail", "cut", "strings", "base64", "xxd", "od", "hexdump", "cp", "mv", "scp", "rsync", "curl", "sort", "uniq", "diff", "cmp",
  "source", ".", "vi", "vim", "nano", "emacs", "open", "tee", "ln"]);
const WRITERS = new Set(["tee", "cp", "mv", "touch", "truncate", "install", "ln", "dd", "rsync", "chmod", "chown", "chgrp"]);
const INTERPRETERS = new Set(["python", "python2", "python3", "node", "nodejs", "perl", "ruby", "php", "deno", "bun"]);
const CODE_DELETE = /(os\.(remove|unlink|rmdir|removedirs)|shutil\.rmtree|\.unlink\(|rmSync|rmdirSync|unlinkSync|fs\.(rm|unlink|rmdir)\b|\bunlink\s*\(|File\.delete|FileUtils\.rm|rm_rf|(^|[\s"'`;|&(])rm\s)/;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// git global options that take their value as a separate word
const GIT_VALUE_OPTS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env", "--attr-source"];

function matchParen(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\") { i++; continue; }
    if (ch === "'") { const j = s.indexOf("'", i + 1); i = j < 0 ? s.length : j; continue; }
    if (ch === '"') { i++; while (i < s.length && s[i] !== '"') { if (s[i] === "\\") i++; i++; } continue; }
    if (ch === "(") depth++;
    if (ch === ")" && --depth === 0) return i;
  }
  return s.length;
}

function heredocSubs(body) {
  const out = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\") { i++; continue; }
    if (ch === "$" && body[i + 1] === "(") { const e = matchParen(body, i + 1); out.push(body.slice(i + 2, e)); i = e; continue; }
    if (ch === "`") { const e = body.indexOf("`", i + 1); const z = e < 0 ? body.length : e; out.push(body.slice(i + 1, z)); i = z; }
  }
  return out;
}

// Heredocs: drop the body, but keep it as code to check when the line feeds a shell
// (fail-closed: a shell name anywhere on the line counts, so sudo csh, env tcsh or ssh host csh are covered).
// checkString reads them in more than one way: this loose pattern, and cutHeredocs, which goes line by line as a shell does.
const FEEDS_SHELL = /\b(ba|z|da|k|a|c|tc)?sh\b|fish\b/;
function cutByPattern(input) {
  const subs = [];
  const src = input.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n([\s\S]*?)\n[ \t]*\2(?=\n|$)/g, (m, q, d, rest, body, off, whole) => {
    const line = whole.slice(whole.lastIndexOf("\n", off - 1) + 1, off) + rest;
    if (FEEDS_SHELL.test(line)) subs.push(body);
    else if (!q && !d.startsWith("\\")) subs.push(...heredocSubs(body)); // an unquoted delimiter still runs $( ) and backticks
    return "<< " + d + rest;
  });
  return { src, subs };
}

// The word after "<<", without its quotes and backslashes: one of them anywhere in the word and the body is not expanded.
function delimiter(s, from) {
  let i = from, word = "", quoted = false, quote = "";
  const dash = s[i] === "-";
  if (dash) i++;
  for (; s[i] === " " || s[i] === "\t" || (s[i] === "\\" && s[i + 1] === "\n"); i++) if (s[i] === "\\") i++;
  for (; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "\n" && quote !== "'") { i++; continue; }
    if (quote) {
      if (ch === quote) quote = "";
      else word += quote === '"' && ch === "\\" && /["\\$`]/.test(s[i + 1] ?? "") ? s[++i] : ch;
      continue;
    }
    if (/[ \t\n;&|<>()`]/.test(ch)) break; // not "\r": it is part of the word, here and in the closing line
    if (ch === "'" || ch === '"') { quote = ch; quoted = true; continue; }
    if (ch === "\\") { word += s[++i] ?? ""; quoted = true; continue; }
    if (ch === "$" && /['"]/.test(s[i + 1] ?? "")) continue;
    word += ch;
  }
  return word || quoted ? { dash, quoted, word, end: Math.min(i, s.length) } : null;
}

// Where the body that starts at "from" ends: at a line equal to the delimiter, after its tabs only with "<<-".
function closing(s, from, { word, dash, quoted, inSub }) {
  let start = from, joined = "";
  for (let i = from; i <= s.length;) {
    const nl = s.indexOf("\n", i), end = nl < 0 ? s.length : nl;
    let line = s.slice(i, end), odd = false;
    i = end + 1;
    // without quotes, a line that ends in a backslash goes on in the next one
    if (!quoted && nl >= 0) for (let k = line.length; line[k - 1] === "\\"; k--) odd = !odd;
    if (odd) { joined += line.slice(0, -1); continue; }
    line = joined + line;
    if (dash) line = line.replace(/^\t+/g, "");
    if (line === word || (nl < 0 && line + "\r" === word)) return { start, end };
    if (inSub && line.startsWith(word + ")")) return { start, end: end - line.length + word.length }; // "EOF)" also closes in $( )
    start = i; joined = "";
  }
  return null;
}

// "<<EOF python3": the command may also come after the heredoc it reads.
const RUNS_CODE = /^(?:.*\/)?(?:python[\d.]*|node(?:js)?|ruby|perl|php|deno|bun)$/;
function runsCode(line) {
  // "2>&1" does not end the command, and a quoted word is one word
  const flat = line.replace(/\\\n/g, " ").replace(/&>>?|[<>]&/g, ">").replace(/"[^"]*"|'[^']*'/g, (q) => (q.includes("<<") ? q : q.slice(1, -1).replace(/[\s|;&()`]/g, "_")));
  return flat.split(/[|;&()`]/).some((part) => {
    if (!part.includes("<<")) return false; // the body goes to another command
    const words = part.split(/\s+/).filter(Boolean);
    let i = 0;
    // skip what may come before the command: redirections, variables, shell words, and wrappers with their options
    for (; i < words.length; i++) {
      if (/^\d*[<>]+$/.test(words[i])) i++;
      else if (/^-[ugCT]$/.test(words[i])) i++; // sudo -u NAME
      else if (!/^(?:\d*[<>]|\w+\+?=|-|\d+[smhd]?$|(?:!|\{|if|then|elif|else|while|until|do)$|(?:.*\/)?(?:sudo|doas|env|nohup|time|command|exec|nice|timeout|stdbuf)$)/.test(words[i])) break;
    }
    return RUNS_CODE.test(words[i] ?? "");
  });
}

// Read the heredocs as a shell does. Returns null when that takes too much work.
// "every" also takes for a heredoc a "<<" that seems to be in a comment, in an arithmetic expression or in a closed $( ).
const live = (top) => !top || top === "(" || top === "$(" || top === "`";
function cutHeredocs(s, every) {
  const subs = [], codes = [], stack = [], lost = new Set(), most = 1e7 + 200 * s.length;
  let done = "", cur = "", kept = 0; // text ready, line being read, and first character not copied yet
  let said = ""; // the line without its delimiters: "<<sh" is not a shell
  let pending = [], cost = 0, rest = false;
  let fresh = true; // a word would start here, so "#" would open a comment
  const arithmetic = (open) => { const e = matchParen(s, open); cost += e - open; return s[e + 1] === ")"; }; // "((" may also be two subshells
  const close = () => {
    fresh = stack.pop() === "(";
    // the lines after a closed $( ) are not the body of a heredoc left open inside
    if (!every && !fresh && pending.length) { cost += pending.length; pending = pending.filter((doc) => doc.level <= stack.length); }
  };
  for (let i = 0; i < s.length; i++) {
    if (cost > most) return null;
    const ch = s[i], next = s[i + 1], top = stack.at(-1);
    if (top === "'") { if (ch === "'") stack.pop(); continue; }
    if (ch === "\\" && top !== "#") { if (next !== "\n") fresh = false; i++; continue; }
    if (top === "$'") { if (ch === "'") stack.pop(); continue; }
    if (ch === "<" && next === "<" && (live(top) || (every && top !== '"'))) {
      if (s[i + 2] === "<") { i += 2; fresh = true; continue; }
      const doc = delimiter(s, i + 2);
      if (doc) {
        cost += doc.end - i;
        pending.push({ ...doc, real: live(top), level: stack.length, inSub: top === "$(" });
        if (!live(top)) { i++; continue; }
        said += s.slice(kept, i) + " ";
        cur += s.slice(kept, i) + "<< " + (/^\w+$/.test(doc.word) ? doc.word : "_");
        kept = doc.end; i = doc.end - 1; fresh = false;
        continue;
      }
    }
    if (top === "#" && ch !== "\n") {
      if (ch === "`" && stack.at(-2) === "`") { stack.pop(); close(); } // it also ends a comment inside backticks
      continue;
    }
    if (ch === "\n" && top !== '"') {
      if (top === "#") stack.pop();
      fresh = true;
      if (!every && !live(stack.at(-1))) continue;
      cur += s.slice(kept, i);
      const shell = pending.length > 0 && FEEDS_SHELL.test(said + s.slice(kept, i));
      const code = pending.length > 0 && runsCode(cur);
      let end = i;
      for (const doc of pending) {
        const key = [doc.dash, doc.quoted, doc.inSub, doc.word].join(), from = end + 1;
        const at = lost.has(key) ? null : closing(s, from, doc);
        if (!lost.has(key)) cost += (at ? at.end : s.length) - from;
        if (cost > most) return null;
        if (code && !lost.has(key)) codes.push(s.slice(from, at ? Math.max(from, at.start - 1) : s.length));
        // without its delimiter the body is all that follows: those lines are still read as commands
        if (!at) { lost.add(key); if (!doc.real || doc.quoted || rest) continue; rest = true; }
        const body = s.slice(from, at ? Math.max(from, at.start - 1) : s.length);
        if (at && shell) subs.push(body);
        if (!doc.quoted) for (const sub of heredocSubs(body)) subs.push(sub);
        if (at) end = at.end;
      }
      pending = [];
      done += cur; cur = said = ""; kept = end;
      if (end > i) i = end - 1;
      continue;
    }
    const literal = top === '"' || (top === "{" && stack.at(-2) === '"'); // a single quote is an ordinary character here
    if (ch === "$" && next === "'" && !literal) { stack.push("$'"); i++; fresh = false; continue; }
    if (next === "(" && (ch === "$" || (top !== '"' && (ch === "<" || ch === ">")))) {
      if (ch === "$" && s[i + 2] === "(" && arithmetic(i + 2)) { stack.push("a", "a"); i += 2; fresh = false; } else { stack.push("$("); i++; fresh = true; }
      continue;
    }
    if (ch === "$" && (next === "{" || (next === "[" && top !== "["))) { stack.push(next); i++; fresh = false; continue; }
    if (ch === "`") { if (top === "`") close(); else { stack.push("`"); fresh = true; } continue; }
    if (ch === '"') { if (top === '"') stack.pop(); else stack.push('"'); fresh = false; continue; }
    if (top === '"') continue;
    if (ch === "'" && !literal) { stack.push("'"); fresh = false; continue; }
    if (top === "{") { if (ch === "}") { stack.pop(); fresh = false; } continue; }
    if (top === "[") { if (ch === "[") stack.push("["); else if (ch === "]") { stack.pop(); fresh = false; } continue; }
    if (top === "a") { if (ch === "(") stack.push("a"); else if (ch === ")") { stack.pop(); fresh = false; } continue; }
    if (ch === "(") { if (next === "(" && arithmetic(i + 1)) { stack.push("a", "a"); i++; } else stack.push("("); fresh = true; continue; }
    if (ch === ")") { if (top === "(" || top === "$(") close(); else fresh = true; continue; }
    if (ch === "#" && fresh) { stack.push("#"); continue; }
    fresh = /[\s;&|<>]/.test(ch);
  }
  return { src: done + cur + s.slice(kept), subs, codes, cost };
}

// Shells disagree on some redirections: "&>" is one operator in bash and zsh and two in a plain sh, and ">!" is one only in zsh.
// The guard does not know which shell runs the command, so checkString checks every reading. "plain" splits at each sign and
// keeps the descriptor as a word, as csh does.
const MAIN_READING = { both: true, clobber: true };
const OTHER_READINGS = [{ plain: true }, {}, { both: true }, { clobber: true }];

export function lex(input, read = MAIN_READING, cut = cutByPattern(String(input ?? ""))) {
  const src = cut.src, subs = [...cut.subs];
  const segs = []; let cur = []; let word = ""; let has = false;
  let bare = true; // the word has no quote, escape or substitution so far
  const flushWord = () => { if (has) cur.push(word); word = ""; has = false; bare = true; };
  const flushSeg = () => { flushWord(); if (cur.length) segs.push(cur); cur = []; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (/['"$`]/.test(ch) || (ch === "\\" && src[i + 1] !== "\n")) bare = false;
    if (ch === "\\") { if (src[i + 1] === "\n") { i++; continue; } if (i + 1 < src.length) { word += src[++i]; has = true; } continue; }
    if (ch === "'") { const j = src.indexOf("'", i + 1); const e = j < 0 ? src.length : j; word += src.slice(i + 1, e); has = true; i = e; continue; }
    if (ch === '"') {
      has = true; i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && src[i + 1] === "\n") { i += 2; continue; }
        if (src[i] === "\\" && i + 1 < src.length) { word += src[i + 1]; i += 2; continue; }
        if (src[i] === "$" && src[i + 1] === "(") { const e = matchParen(src, i + 1); subs.push(src.slice(i + 2, e)); word += "SUB"; i = e + 1; continue; }
        if (src[i] === "`") { const e = src.indexOf("`", i + 1); const z = e < 0 ? src.length : e; subs.push(src.slice(i + 1, z)); word += "SUB"; i = z + 1; continue; }
        word += src[i++];
      }
      continue;
    }
    if (ch === "$" && src[i + 1] === "(") { const e = matchParen(src, i + 1); subs.push(src.slice(i + 2, e)); word += "SUB"; has = true; i = e; continue; }
    if (ch === "`") { const e = src.indexOf("`", i + 1); const z = e < 0 ? src.length : e; subs.push(src.slice(i + 1, z)); word += "SUB"; has = true; i = z; continue; }
    if ((ch === "<" || ch === ">") && src[i + 1] === "(") { const e = matchParen(src, i + 1); subs.push(src.slice(i + 2, e)); flushWord(); if (!read.plain) cur.push("SUB"); i = e; continue; }
    if (ch === "#" && !has) { while (i < src.length && src[i] !== "\n") i++; flushSeg(); continue; }
    if (ch === "&" && src[i + 1] === "&") { flushSeg(); i++; continue; }
    const both = !!read.both && ch === "&" && src[i + 1] === ">"; // "&> file"
    if (!read.plain && (both || ch === ">" || ch === "<")) {
      // a number or {name} right before the operator is its descriptor, not a word of the command
      if (!both && bare && /^(\d+|\{\w+\})$/.test(word)) { word = ""; has = false; }
      flushWord();
      if (both) i++;
      const dir = src[i]; let op = dir;
      if (dir === "<" && src[i + 1] === ">") op += src[++i];
      else while (src[i + 1] === dir || (dir === ">" && src[i + 1] === "|")) op += src[++i];
      if (!both && src[i + 1] === "&") {
        const copy = /^&[ \t]*(\d+|-)(?![^\s;&|()<>])/.exec(src.slice(i + 1)); // ">&2", "<&-": no file
        if (copy) { i += copy[0].length; continue; }
        i++;
      }
      if (read.clobber && dir === ">" && (src[i + 1] === "!" || src[i + 1] === "|")) i++;
      cur.push(op); continue;
    }
    if (ch === ";" || ch === "&" || ch === "|" || ch === "\n" || ch === "(" || ch === ")") { flushSeg(); continue; }
    if (ch === ">" || ch === "<") {
      flushWord(); let op = ch;
      while (src[i + 1] === ch || (ch === ">" && src[i + 1] === "|")) op += src[++i];
      // ">& file" redirects stdout and stderr into the file; ">&2" and ">&-" only copy or close a descriptor
      if (ch === ">" && src[i + 1] === "&" && !/^\s*(\d+|-)(?![^\s;&|()<>])/.test(src.slice(i + 2))) i++;
      cur.push(op); continue;
    }
    if (/\s/.test(ch)) { flushWord(); continue; }
    word += ch; has = true;
  }
  flushSeg();
  return { segs, subs };
}

export function normalize(words, chdirs = []) {
  let w = [...words], s = 0; // s: where the command starts now; copying the rest for each wrapper took time that grew with the square
  outer: for (;;) {
    while (s < w.length && ASSIGN.test(w[s])) s++;
    if (s >= w.length) return [];
    if (RESERVED.has(w[s])) { s++; continue; }
    const base = basename(w[s]);
    if (!Object.hasOwn(WRAPPERS, base)) return w.slice(s);
    if (base === "watch" || base === "parallel" || base === "flock") {
      let i = s + 1, cmdString;
      while (i < w.length) {
        const x = w[i];
        if (x === "--") { i++; break; }
        if (base === "flock" && (x === "-c" || x === "--command") && w[i + 1] !== undefined) { cmdString = w[i + 1]; i += 2; continue; }
        if (x.startsWith("-") && x.length > 1) { i += WRAPPERS[base].includes(x) ? 2 : 1; continue; }
        break;
      }
      if (base === "flock" && cmdString === undefined) {
        i++; // skip the lock file
        if ((w[i] === "-c" || w[i] === "--command") && w[i + 1] !== undefined) { cmdString = w[i + 1]; i += 2; }
      }
      let rest = w.slice(i);
      if (base === "parallel") { const k = rest.findIndex((y) => y === ":::" || y === "::::"); if (k >= 0) rest = rest.slice(0, k); }
      w = ["sh", "-c", cmdString !== undefined ? cmdString : rest.join(" ")]; s = 0;
      continue;
    }
    if (base === "command" && /^-p?[vV]$/.test(w[s + 1] === "-p" ? w[s + 2] : w[s + 1])) return []; // only looks the name up
    const withArg = WRAPPERS[base];
    let i = s + 1;
    while (i < w.length) {
      const x = w[i];
      if (x === "--") { i++; break; }
      if (base === "env") {
        // -S STRING / --split-string STRING: the string is a command line that env splits and runs
        const sp = /^-([0iv]*)S(.*)$/.exec(x) || /^--split-string(?:=(.*))?$/.exec(x);
        if (sp) {
          const inline = x.startsWith("--") ? sp[1] : sp[2];
          const used = inline !== undefined && inline !== "" ? 1 : 2;
          const payload = used === 1 ? inline : w[i + 1] ?? "";
          w = ["sh", "-c", [payload, ...w.slice(i + used)].join(" ")]; s = 0;
          continue outer;
        }
      }
      if (base === "env" && ASSIGN.test(x)) { i++; continue; }
      if ((base === "env" && x === "-C") || (base === "sudo" && x === "-D") || x === "--chdir") { if (w[i + 1] !== undefined) chdirs.push(w[i + 1]); i += 2; continue; }
      if (x.startsWith("--chdir=")) { chdirs.push(x.slice(8)); i++; continue; }
      const grp = base === "env" ? /^-([a-zA-Z]*?)C(.*)$/.exec(x) : base === "sudo" ? /^-([a-zA-Z]*?)D(.*)$/.exec(x) : null;
      if (grp) { if (grp[2] !== "") { chdirs.push(grp[2]); i++; } else { if (w[i + 1] !== undefined) chdirs.push(w[i + 1]); i += 2; } continue; }
      if (x.startsWith("-") && x.length > 1) { i += withArg.includes(x) ? 2 : 1; continue; }
      break;
    }
    if (base === "timeout" && i < w.length) i++;
    if (base === "chrt" && /^\d+$/.test(w[i] || "")) i++;
    s = i;
  }
}

function expand(p) { return p === "~" || p.startsWith("~/") ? homedir() + p.slice(1) : p; }
const seen = new Map(); // absolute path -> real path; evaluate() empties it each time, because links can change between two commands
function resolved(p, cwd) {
  const abs = resolve(cwd, expand(p));
  let probe = abs, real = seen.get(abs); const tail = [];
  while (real === undefined) {
    try { real = realpathSync(probe); } catch {
      const up = dirname(probe); if (up === probe) { real = probe; break; }
      tail.push(basename(probe)); probe = up; real = seen.get(up);
    }
  }
  seen.set(probe, real);
  if (tail.length) seen.set(abs, real = resolve(real, ...tail.reverse()));
  return real;
}
const uniq = (list) => [...new Set(list)];
// also the value glued to a short option (-T.env), and to -T behind others (curl -sT.env); no other bundle, or -Sprocess.env.X would look like .env.X
function parts(arg) { return [arg, ...(/^-[a-zA-Z0-9]./.test(arg) ? [arg.slice(2), arg.replace(/^-[a-zA-Z0-9]*?T/, "")] : []), ...arg.split(/[=@:,]/)].filter(Boolean); }

class Ctx {
  constructor(cfg, ctx) {
    this.c = { ...DEFAULT_CONFIG, ...cfg };
    this.cwd0 = ctx.cwd || process.cwd();
    // the folders the shell may be in: cwds follows every cd; reals skips those that run in another process
    this.at = [[this.cwd0], [this.cwd0], false];
    this.allow = ctx.allow; // the one rule a permit covers: every other rule is still checked
    if (this.allow === "delete") this.c.blockDelete = false;
    this.secrets = this.c.secretPatterns.map((p) => new RegExp(p, "i"));
    this.protected = [...this.c.protectedPaths, ...(ctx.extraProtected || [])];
    this.checked = new Map(); this.work = 0; this.limit = 0; // see checkString
  }
  get at() { return [this.cwds, this.reals, this.cwdUnknown]; }
  set at([cwds, reals, unknown]) { this.cwds = cwds; this.reals = reals; this.cwdUnknown = unknown; }
  secret(a) { return this.allow !== "secrets" && parts(a).some((x) => this.secrets.some((r) => r.test(x))); }
  codeTouchesProtected(code) {
    if (!/(open|write|put_contents|fs\.|unlink|rename|copy|move|remove|truncate|File\.|touch|chmod|>)/i.test(code) && !CODE_DELETE.test(code)) return false;
    return this.protected.some((e) => {
      const rs = this.bases().map((d) => resolved(e, d)), b = basename(rs[0]);
      return code.includes(e) || rs.some((r) => code.includes(r)) || (this.cwdUnknown && !e.startsWith("/")) || (b.length >= 4 && (b.includes(".") || b.length >= 8) && code.includes(b));
    });
  }
  // the protected paths as seen from every folder of bases(); kept until a folder changes
  targets() {
    const at = this.bases(), key = at.join("\0");
    if (this.targetsAt !== key) { this.targetsAt = key; this.targetList = uniq(this.protected.flatMap((e) => at.map((b) => resolved(e, b)))); }
    return this.targetList;
  }
  containsProt(a) { if (!this.protected.length || !a) return false; const targets = this.targets(); return this.bases().some((d) => { const r = resolved(a, d); return targets.some((t) => t.startsWith(r + sep)); }); }
  // a cd in a subshell or behind a wrapper does not move the shell: a relative path is checked from every folder it could be in
  bases() { return uniq([this.cwd0, ...this.cwds, ...this.reals]); }
  prot(a) {
    if (!this.protected.length) return false;
    const at = this.bases(), targets = this.targets();
    return parts(a).some((x) => x.length > 0 && ((this.cwdUnknown && !x.startsWith("/") && !x.startsWith("~")) || at.some((d) => { const r = resolved(x, d); return targets.some((t) => r === t || r.startsWith(t + sep)); })));
  }
  chdir(target) {
    if (target === undefined) { this.cwds = this.reals = [homedir()]; return; }
    if (target === "-" || /[$*?[{]|SUB/.test(target)) { this.cwdUnknown = true; return; }
    this.cwds = uniq(this.cwds.map((d) => resolved(target, d)));
    this.reals = uniq(this.reals.map((d) => resolved(target, d)));
  }
}
const hit = (rule, reason) => ({ block: true, rule, reason });
const TOO_MUCH = hit("depth", "the command can be read in too many ways to inspect it");
const MAX_FOLDERS = 32; // readings that disagree on a cd can double the folders each time

function checkArgv(argv, x, depth) {
  x.work += argv.length;
  if (x.work > x.limit) return TOO_MUCH;
  const words = [], redirections = [], hereStrings = [];
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i];
    if (!/^[<>]+\|?$/.test(w)) words.push(w);
    else if (argv[i + 1] !== undefined) (w === "<<<" ? hereStrings : redirections).push([w, argv[++i]]);
  }
  const badTarget = () => {
    x.work += redirections.length;
    for (const [op, target] of redirections) {
      if (op.includes(">")) {
        if (x.prot(target)) return hit("protected-path", `redirect into a protected path: ${target}`);
        if (x.secret(target)) return hit("secrets", `redirect into a secret file: ${target}`);
      } else if (op === "<" && x.secret(target)) return hit("secrets", `reading a secret file: ${target}`);
    }
    return null;
  };
  const bad = badTarget();
  if (bad) return bad;
  const chdirs = [];
  const w = normalize(words, chdirs);
  if (!w.length) return null;
  const reals = x.reals, feeds = SHELLS.has(basename(w[0])) ? hereStrings : [];
  for (const [, s] of feeds) {
    let v = checkString(s, x, depth + 1);
    x.reals = reals;
    v ??= badTarget(); // its cd counts for the redirections too, as for any path that comes later
    if (v) return v;
  }
  if (!chdirs.length) {
    const v = checkCmd(w, x, depth);
    // only a cd run by this shell moves it: not one behind env, nice or sudo, nor one inside "sh -c"
    const prefix = words.slice(0, words.length - w.length);
    if (!["cd", "pushd", "eval"].includes(w[0]) || !prefix.every((a) => ASSIGN.test(a) || RESERVED.has(a) || /^(command|builtin|time|-.*)$/.test(a))) x.reals = reals;
    return v;
  }
  const saved = x.at;
  for (const d of chdirs) x.chdir(d);
  const moved = x.at;
  try {
    for (const [, s] of feeds) { const v = checkString(s, x, depth + 1); if (v) return v; x.reals = moved[1]; }
    x.at = moved; // the command itself runs before any cd of its here-string
    return checkCmd(w, x, depth);
  } finally { x.at = saved; }
}

// The helpers below only run while a delete permit is being checked: could this command reach a protected path?
function braces(p, out = []) {
  const m = out.length < 64 && /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(p);
  if (!m) out.push(p); else for (const a of m[2].split(",")) braces(m[1] + a + m[3], out);
  return out;
}
function nameMatches(pattern, name, dotfiles) {
  if (!dotfiles && name.startsWith(".") && !pattern.startsWith(".")) return false;
  let re = "";
  for (const t of pattern.match(/\[[^\]]+\]|[^]/g) || []) {
    if (t === "*") re += ".*";
    else if (t === "?") re += ".";
    else if (t.length > 1) re += t.replace(/^\[!/, "[^");
    else re += t.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  try { return new RegExp("^" + re + "$", "i").test(name); } catch { return true; }
}
// a wildcard matching the protected path, a folder above it or something inside it
function globReaches(arg, x, dotfiles) {
  if (!/[*?[{]/.test(arg)) return false;
  return uniq([...x.cwds, ...x.reals]).some((cwd) => braces(arg).some((alt) => {
    const segs = resolve(cwd, expand(alt)).split(sep);
    const k = segs.findIndex((s) => /[*?[]/.test(s));
    if (k < 0) return x.prot(alt) || x.containsProt(alt);
    const want = [...resolved(segs.slice(0, k).join(sep) || sep, cwd).split(sep), ...segs.slice(k)].filter(Boolean);
    return x.targets().some((t) => {
      const have = t.split(sep).filter(Boolean);
      return want.slice(0, have.length).every((s, i) => nameMatches(s, have[i], dotfiles));
    });
  }));
}
// protected paths that exist below a folder
function existingBelow(dir, x) {
  const ds = uniq([...x.cwds, ...x.reals]).map((c) => (resolved(dir, c) + sep).toLowerCase());
  return x.targets().filter((t) => ds.some((d) => t.toLowerCase().startsWith(d)) && existsSync(t));
}
function execDeletes(args, x, depth) {
  const saved = [x.allow, x.c.blockDelete];
  x.allow = undefined; x.c.blockDelete = true;
  try {
    return args.some((a, i) => {
      if (!["-exec", "-execdir", "-ok", "-okdir"].includes(a)) return false;
      const sub = []; for (let j = i + 1; j < args.length && args[j] !== ";" && args[j] !== "+"; j++) sub.push(args[j]);
      return checkArgv(sub, x, depth + 1)?.rule === "delete";
    });
  } finally { [x.allow, x.c.blockDelete] = saved; }
}
function permitReachesProtected(cmd, args, x, depth) {
  const reaches = (a) => x.prot(a) || x.containsProt(a) || globReaches(a, x);
  if (DELETERS.has(cmd)) return args.some(reaches);
  if (cmd === "zip") return args.some((a) => a === "--move" || /^-[a-zA-Z]*m[a-zA-Z]*$/.test(a)) && args.some(reaches);
  if (cmd === "rsync") return args.includes("--remove-source-files") && args.some(reaches);
  if (cmd === "find") {
    if (!args.includes("-delete") && !execDeletes(args, x, depth)) return false;
    if (args.some((a) => x.prot(a))) return true;
    let i = 0; while (/^-[HLPEXsdx]$/.test(args[i] ?? "")) i++;
    const roots = []; while (i < args.length && !/^[-(!]/.test(args[i])) roots.push(args[i++]);
    if (!roots.length) roots.push(".");
    // a plain "-name PATTERN" filter cannot reach a protected file it does not match
    const plain = /^(?:-type \S+ )?-i?name (\S+)(?: -type \S+)? (?:-delete|-exec (?:rm|unlink)(?: -f)? \{\} [;+])$/.exec(args.slice(i).join(" "));
    return roots.some((r) => globReaches(r, x) || (x.containsProt(r) && (!plain || existingBelow(r, x).some((t) => statSync(t).isDirectory() || nameMatches(plain[1], basename(t), true)))));
  }
  if (cmd === "git") {
    let i = 0, tree; const dirs = [];
    while (i < args.length && args[i].startsWith("-")) { if (args[i] === "-C") dirs.push(args[i + 1]); const t = /^--work-tree(?:=(.*))?$/.exec(args[i]); if (t) tree = t[1] ?? args[i + 1]; i += GIT_VALUE_OPTS.includes(args[i]) ? 2 : 1; }
    const sub = args[i], rest = args.slice(i + 1);
    if (sub !== "rm" && sub !== "clean") return false;
    if (sub === "clean" && rest.some((a) => a === "--dry-run" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a))) return false;
    const saved = x.at;
    for (const d of dirs) x.chdir(d);
    if (tree !== undefined) x.chdir(tree);
    try {
      const paths = rest.filter((a, j) => !a.startsWith("-") && !["-e", "--exclude"].includes(rest[j - 1]));
      if (paths.some((a) => a.startsWith(":") || x.prot(a) || globReaches(a, x, true))) return true;
      if (sub === "rm") return paths.some((a) => x.containsProt(a));
      return x.prot(".") || (paths.length ? paths : ["."]).some((a) => existingBelow(a, x).length > 0);
    } finally { x.at = saved; }
  }
  return false;
}

function checkCmd(w, x, depth) {
  const cmd = basename(w[0]);
  const args = w.slice(1);
  const c = x.c;
  if (x.allow !== "wildcard-command" && /[*?[{]/.test(w[0]) && w[0] !== "[" && w[0] !== "[[") return hit("wildcard-command", "a wildcard or brace in the command position cannot be inspected and is blocked");
  if (cmd === "cd" || cmd === "pushd") { const t = args.filter((a) => a !== "--" && !/^-[LPe@]+$/.test(a))[0]; x.chdir(t); return null; }
  if (cmd === "popd") { x.cwdUnknown = true; return null; }
  // OpenCode 2 keeps the variables of its background service with this command: the agent must not pick its own rules
  if (cmd === "opencode" && args.some((v) => v === "set" || v === "unset") && args.some((v) => /^OPENCODE_GUARDS_(CONFIG|PERMIT)$/.test(v))) return hit("protected-path", "changing the settings of the guards is blocked");
  const last = args.filter((a) => !a.startsWith("-")).slice(-1)[0];
  const flagVal = (names) => { const out = []; args.forEach((a, i) => { for (const n of names) { if (a === n && args[i + 1] !== undefined) out.push(args[i + 1]); else if (n.startsWith("--") && a.startsWith(n + "=")) out.push(a.slice(n.length + 1)); else if (!n.startsWith("--") && a.startsWith(n) && a.length > n.length) out.push(a.slice(n.length)); } }); return out; };
  if (cmd === "curl" && flagVal(["-o", "--output"]).some((a) => x.prot(a) || x.secret(a))) return hit("protected-path", "curl -o into a protected path is blocked");
  if (cmd === "wget" && flagVal(["-O", "--output-document"]).some((a) => x.prot(a) || x.secret(a))) return hit("protected-path", "wget -O into a protected path is blocked");
  let dests = [];
  if (["cp", "rsync", "ln", "install"].includes(cmd) && last) dests = [last];
  if (cmd === "mv") dests = args.filter((a) => !a.startsWith("-"));
  if (["cp", "mv", "ln", "install"].includes(cmd)) dests.push(...flagVal(["-t", "--target-directory"]));
  if (["cp", "mv", "ln", "install"].includes(cmd)) {
    args.forEach((a, i) => {
      const m = /^-([a-zA-Z]*?)t(.*)$/.exec(a);
      if (!m) return;
      if (m[2] === "") { if (args[i + 1] !== undefined) dests.push(args[i + 1]); } else dests.push(m[2]);
    });
  }
  if (cmd === "tar") {
    dests = flagVal(["-C", "--directory"]);
    const extract = args.some((a, i) => a === "--extract" || a === "--get" || /^-[a-zA-Z]*x/.test(a) || (i === 0 && /^[a-zA-Z]*x[a-zA-Z]*$/.test(a)));
    if (extract && !dests.length) dests = [...x.cwds, ...x.reals];
    if (extract && args.some((a) => !a.startsWith("-") && x.prot(a))) return hit("protected-path", "extracting a protected path is blocked");
  }
  if (cmd === "unzip") {
    dests = flagVal(["-d"]);
    const listing = args.some((a) => /^-[a-zA-Z]*[lptvZ]/.test(a) && !/^-[a-zA-Z]*[do]/.test(a) || a === "-l" || a === "-p" || a === "-t" || a === "-Z");
    if (!dests.length && !listing) dests = [...x.cwds, ...x.reals];
  }
  if ((cmd === "tar" || cmd === "unzip") && x.cwdUnknown && x.cwds.includes(dests[0])) return hit("protected-path", "extracting into an unknown directory is blocked");
  if (dests.some((d) => x.containsProt(d) || (["cp", "mv", "ln", "install"].includes(cmd) && x.prot(d)))) return hit("protected-path", "destination is, or moves, a folder that contains a protected path");

  if (SHELLS.has(cmd)) {
    for (let i = 0; i < args.length; i++) {
      if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(args[i])) {
        let j = i + 1;
        while (args[j] !== undefined && (args[j] === "--" || /^[-+]/.test(args[j]))) j++;
        if (args[j] !== undefined) { const v = checkString(args[j], x, depth + 1); if (v) return v; }
        break;
      }
    }
  }
  if (cmd === "eval") { const v = checkString(args.join(" "), x, depth + 1); if (v) return v; }
  // a permit never covers a protected path
  if (x.allow === "delete" && permitReachesProtected(cmd, args, x, depth)) return hit("protected-path", "deleting a protected path is blocked, even with a permit");
  if (x.allow === "wildcard-command" && /[*?[{]/.test(w[0]) && args.some((a) => x.prot(a))) return hit("protected-path", "a protected path was passed to a command that cannot be inspected");
  if (c.blockDelete && DELETERS.has(cmd)) return hit("delete", `deleting is blocked; use ${c.deleteAlternative} instead`);
  if (cmd === "find") {
    if (c.blockDelete && args.includes("-delete")) return hit("delete", `find -delete is blocked; use ${c.deleteAlternative} instead`);
    for (let i = 0; i < args.length; i++) {
      if (["-exec", "-execdir", "-ok", "-okdir"].includes(args[i])) {
        const sub = []; for (let j = i + 1; j < args.length && args[j] !== ";" && args[j] !== "+"; j++) sub.push(args[j]);
        const v = checkArgv(sub, x, depth + 1); if (v) return v;
      }
    }
  }
  let gitSub = null;
  if (cmd === "git") {
    let i = 0;
    while (i < args.length && args[i].startsWith("-")) i += GIT_VALUE_OPTS.includes(args[i]) ? 2 : 1;
    const sub = args[i]; const rest = args.slice(i + 1); gitSub = sub;
    if (sub === "push") {
      // git accepts any unambiguous prefix of a long option (--dele, --mirro, --force-w, --prun)
      const longOpt = (names) => rest.some((a) => { const m = /^--([a-z][a-z-]*)(=.*)?$/.exec(a); return !!m && names.some((n) => n.startsWith(m[1])); });
      const forced = longOpt(["force", "force-with-lease", "force-if-includes", "mirror", "prune"]) || rest.some((a) => a === "--force" || a === "--force-with-lease" || a.startsWith("--force-with-lease=") || a === "--force-if-includes" || /^-[a-np-zA-Z0-9]*f/.test(a) || a.startsWith("+") || a === "--mirror" || a === "--prune");
      if (forced && x.allow !== "force-push") return hit("force-push", "force push is blocked (any remote, any branch, including --force-with-lease)");
      const del = longOpt(["delete"]) || rest.includes("--delete") || rest.some((a) => /^-[a-np-zA-Z0-9]*d/.test(a)) || rest.some((a) => a.startsWith(":"));
      if (del && x.allow !== "force-push") return hit("force-push", "deleting remote refs (--delete, :branch) is blocked");
    }
    if (sub === "rm" && c.blockDelete && rest.some((a) => a === "--recursive" || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a))) return hit("delete", "git rm -r is blocked");
    if (sub === "clean" && c.blockDelete && !rest.some((a) => a === "-n" || a === "--dry-run" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a))) return hit("delete", "git clean deletes untracked files and is blocked");
  }
  if (cmd === "zip" && c.blockDelete && args.some((a) => a === "--move" || /^-[a-zA-Z]*m[a-zA-Z]*$/.test(a))) return hit("delete", `zip -m deletes the original files after archiving and is blocked; use ${c.deleteAlternative} instead`);
  if (cmd === "rsync" && c.blockDelete && args.some((a) => /^--del(ete(-[a-z-]+)?)?$/.test(a) || a === "--remove-source-files")) return hit("delete", "rsync --delete (and variants) is blocked");
  if (INTERPRETERS.has(cmd)) {
    const codes = [];
    for (let i = 0; i < args.length; i++) if (/^(-[a-zA-Z]*[cepEr]|--eval|--print)$/.test(args[i]) && args[i + 1] !== undefined) codes.push(args[i + 1]);
    if (cmd === "deno" && args[0] === "eval" && args[1] !== undefined) codes.push(args[1]);
    for (const code of codes) {
      if (c.blockDelete && CODE_DELETE.test(code)) return hit("delete", `inline code that deletes files is blocked; use ${c.deleteAlternative}`);
      if (x.codeTouchesProtected(code)) return hit("protected-path", "inline interpreter code that writes to a protected path is blocked");
    }
  }
  if (READERS.has(cmd) && args.some((a) => x.secret(a))) return hit("secrets", "reading, copying or sending a secret file is blocked");
  if (!SAFE_WITH_SECRETS.has(cmd) && !(cmd === "git" && gitSub === "check-ignore") && args.some((a) => x.secret(a))) return hit("secrets", "a secret file was passed to a command; only ls, stat, test, [ and git check-ignore may receive it");
  if (x.allow !== "secrets" && cmd === "security" && /find-generic-password|find-internet-password|dump-keychain/.test(args.join(" "))) return hit("secrets", "keychain reads are blocked");
  const inPlace = (cmd === "sed" || cmd === "perl") && args.some((a) => /^-[a-zA-Z]*i/.test(a) || /^--in-place(=.*)?$/.test(a));
  if ((WRITERS.has(cmd) || inPlace) && args.some((a) => x.prot(a))) return hit("protected-path", "modifying a protected path is blocked");
  return null;
}

// The path stops at the next pipe or heredoc mark, which starts a match of its own: the same answers, in time that grows with the length.
const TO_INTERPRETER = /(?:<<|\|)\s*(?:(?:sudo|env|nohup|time)\s+)*(?:(?:[^\s|<]|<(?!<))*\/)?(?:python[23]?|node(?:js)?|ruby|perl|php|deno|bun)\b/;
const INTERPRETER = /\b(?:python[23]?|node(?:js)?|ruby|perl|php|deno|bun)\b/;
function feedsInterpreter(str) {
  if (TO_INTERPRETER.test(str)) return true;
  return str.split(/[|;&\n]/).some((part) => {
    const m = INTERPRETER.exec(part);
    return m !== null && part.includes("<<", m.index + m[0].length);
  });
}

function stdinCode(code, x) {
  if (x.c.blockDelete && CODE_DELETE.test(code)) return hit("delete", "interpreter code from stdin that deletes files is blocked");
  return x.codeTouchesProtected(code) ? hit("protected-path", "interpreter code from stdin that writes to a protected path is blocked") : null;
}

function checkString(str, x, depth = 0) {
  if (depth > 8 && x.allow !== "depth") return hit("depth", "command nesting is too deep to inspect");
  // several readings of one command often hold the same inner string: from the same folder its answer is the same
  const key = JSON.stringify([depth, x.at, x.allow, x.c.blockDelete, str]);
  const end = x.checked.get(key);
  if (end) { x.at = end; return null; }
  // the work allowed grows with the command, far above what one with a single reading needs
  const size = String(str ?? "").length;
  if (depth === 0) x.limit = 200000 + 40 * size;
  x.work += size + 20;
  if (x.work > x.limit) return TOO_MUCH;
  const inCode = feedsInterpreter(String(str)) && stdinCode(str, x);
  if (inCode) return inCode;
  const text = String(str ?? ""), cuts = text.includes("<<") ? [cutHeredocs(text, false), cutHeredocs(text, true)] : [];
  if (cuts.includes(null)) return TOO_MUCH;
  cuts.unshift(cutByPattern(text));
  // each distinct cut and reading starts from the same folders, and what follows is checked from every folder one of them ends in
  const from = x.at, ends = [], done = new Set();
  for (const cut of cuts) {
    x.work += (cut.cost ?? 0) / 50;
    for (const code of cut.codes ?? []) {
      const v = stdinCode(code, x);
      if (v) return v;
    }
    const id = JSON.stringify([cut.src, cut.subs]);
    if (done.has(id)) continue;
    done.add(id);
    const reads = (/[<>]/.test(cut.src) ? [...OTHER_READINGS, MAIN_READING] : [MAIN_READING]).map((r) => lex(cut.src, r, cut));
    const keys = reads.map((r) => JSON.stringify(r));
    for (const [i, { subs, segs }] of reads.entries()) {
      if (keys.includes(keys[i], i + 1)) continue;
      x.at = from;
      for (const s of subs) { const v = checkString(s, x, depth + 1); if (v) return v; x.reals = from[1]; }
      for (const seg of segs) { const v = checkArgv(seg, x, depth); if (v) return v; }
      ends.push(x.at);
    }
  }
  x.at = [uniq(ends.flatMap((e) => e[0])), uniq(ends.flatMap((e) => e[1])), ends.some((e) => e[2])];
  if (x.cwds.length + x.reals.length > MAX_FOLDERS) return TOO_MUCH;
  x.checked.set(key, x.at);
  return null;
}

// a path as the system walks it: a link is followed before the ".." that comes after it
function walk(path, from) {
  let at = isAbsolute(path) ? resolve(sep) : resolved(from, from);
  for (const part of path.split(sep)) at = part === ".." ? dirname(at) : resolved(resolve(at, part), at);
  return at;
}
// The folders the "workdir" of a shell call may name, besides the project folder. OpenCode 1.2 hands it as it is to the system, which
// starts at the folder of the process; later versions resolve it from the project first. OpenCode 2 reads ~ as the home folder.
function workdirs(workdir, project) {
  if (typeof workdir !== "string" || !workdir) return [];
  return uniq([workdir, expand(workdir)].flatMap((w) => (isAbsolute(w) ? [project] : [process.cwd(), project]).flatMap((d) => [walk(w, d), resolved(resolve(d, w), d)]))).filter((d) => d !== project);
}

// The strict check stops a cp or mv that names a protected path or a folder above one, even when nothing protected changes.
// That answer is lifted only if every piece of the command is one of the few forms below: a single command, short options from
// the list, then plain paths. Never add an "ignore the rest" case: a quote, a redirection, a variable, a wildcard, another
// option or a second command must keep the strict answer.
function plainPath(word) {
  const names = word.split("/");
  if (names.length > 1 && names.at(-1) === "") names.pop();
  const first = names[0];
  if (["", ".", "..", "~"].includes(first)) names.shift();
  if (first === "." || first === "..") while (names[0] === "..") names.shift();
  // no ".." after a name: through a link it is not the folder it looks like
  return names.every((n) => /^\.?\w[\w.-]*$/.test(n) && !n.endsWith("."));
}
function plainCommand(command) {
  if (typeof command !== "string" || !/^[\w.\/~ -]+$/.test(command)) return null;
  const [cmd, ...args] = command.split(" ").filter(Boolean);
  if (cmd !== "cp" && cmd !== "mv") return null;
  const option = cmd === "cp" ? /^-[finpv]+$/ : /^-[finv]+$/;
  while (args.length && option.test(args[0])) args.shift();
  return args.length > 1 && args.every(plainPath) ? { cmd, args } : null;
}
// Would this plain command leave every protected path as it is? It looks at the place where each file lands.
function landsClear(input, x) {
  const plain = plainCommand(input.command);
  // another field, such as a working directory, may change what the command does
  if (!plain || Object.keys(input).some((k) => input[k] !== undefined && !["command", "description", "timeout"].includes(k))) return false;
  const { cmd, args } = plain;
  if (args.some((a) => x.secret(a))) return false;
  const here = resolved(".", x.cwd0), at = (p) => resolve(here, expand(p));
  const targets = x.protected.flatMap((e) => [x.cwd0, here].flatMap((d) => [resolved(e, d), resolve(d, expand(e))])).map((t) => t.toLowerCase());
  const under = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);
  // clear: not a link, not above, below or equal to a protected path, and without the name of one
  const clear = (p) => {
    const s = lstatSync(p, { throwIfNoEntry: false });
    if (s && !s.isDirectory() && !(s.isFile() && s.nlink === 1)) return false;
    return [p, resolved(p, here)].map((r) => r.toLowerCase()).every((r) => !targets.some((t) => under(r, t) || under(t, r) || basename(r) === basename(t)));
  };
  try {
    const dest = at(args.at(-1)), sources = args.slice(0, -1);
    if (sources.some((a) => ["", "~", ".", ".."].includes(basename(a)))) return false;
    if (cmd === "mv" && !sources.every((a) => clear(at(a)))) return false;
    const lands = statSync(dest, { throwIfNoEntry: false })?.isDirectory() ? sources.map((a) => join(dest, basename(a))) : [dest];
    // a secret pattern may name a folder too: look at the whole path of what is read and written, as written and in full
    const whole = [...sources.map(at), ...lands].flatMap((p) => [p, resolved(p, here)]);
    if ([...whole, ...sources.map((a) => join(args.at(-1), basename(a)))].some((p) => x.secret(p))) return false;
    return lands.every(clear);
  } catch { return false; }
}

export function evaluate(tool, input, cfg = DEFAULT_CONFIG, ctx = {}) {
  seen.clear();
  const x = new Ctx(cfg, ctx);
  const t = String(tool || "").toLowerCase();
  const fields = [input?.filePath, input?.file_path, input?.path, input?.file, input?.include, input?.glob, t === "glob" ? input?.pattern : undefined].filter((v) => typeof v === "string" && v);
  for (const k of ["filePaths", "file_paths", "paths", "files"]) {
    if (Array.isArray(input?.[k])) for (const e of input[k]) {
      if (typeof e === "string" && e) fields.push(e);
      else if (e && typeof e === "object") for (const v of [e.filePath, e.path, e.file]) if (typeof v === "string" && v) fields.push(v);
    }
  }
  const patchText = input?.patchText ?? input?.patch_text ?? input?.patch;
  if (typeof patchText === "string") {
    for (const m of patchText.matchAll(/^[^\S\n\r\u2028\u2029]*\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(\S(?:.*\S)?)/gm)) fields.push(m[1]);
  }
  if (["read", "write", "edit", "multiedit", "patch", "apply_patch", "grep", "glob", "list"].includes(t)) {
    for (const p of fields) {
      if (x.secret(p)) return hit("secrets", `access to a secret file is blocked: ${p}`);
      if (!["read", "grep", "glob", "list"].includes(t) && x.prot(p)) return hit("protected-path", `path is protected: ${p}`);
    }
  }
  if (t === "bash" || t === "shell") {
    // the whole command from the project folder and again from the workdir, each on its own: neither can hide a folder of the other
    const first = checkString(input?.command, x);
    if (first && !(first.rule === "protected-path" && landsClear(input, x))) return first;
    // no system in use takes a longer path, and walking one takes time that grows with the square of its length
    if (typeof input?.workdir === "string" && input.workdir.length > 4096) return TOO_MUCH;
    const extraProtected = x.protected.map((e) => resolve(x.cwd0, expand(e))); // what the project protects stays protected
    for (const cwd of workdirs(input?.workdir, x.cwd0)) {
      const v = checkString(input.command, new Ctx(cfg, { ...ctx, cwd, extraProtected }));
      if (v) return v;
    }
  }
  return { block: false };
}

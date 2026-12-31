English | [Español](README.es.md)

# opencode-guards

> **OpenCode 2 needs v0.3.0 or newer, and its own line in `opencode.json`** ([Install](#install)). It does not load v0.2.3 or older, so those block nothing there. Check your version with `opencode --version`.

A safety net for [OpenCode](https://opencode.ai) 1 and 2, not a sandbox: once added to `opencode.json`, it can block `rm`, forced `git push` and reads of `.env` before they run ([Limits](#limits)).

![Terminal: the rules answer BLOCKED to rm -rf ~/Documents, git push --force origin main and cat .env, and allowed to npm test](docs/demo.gif)

The recording asks the default rules about four commands, as text. Nothing is run. To repeat it, with Node 20 or newer:

```sh
git clone https://github.com/mateopinto56-go/opencode-guards.git && cd opencode-guards
node examples/ask.mjs 'rm -rf ~/Documents' 'git push --force origin main' 'cat .env' 'npm test'
```

## What it can block

- `rm`, `rmdir` and `unlink` (it suggests `safe-trash`, which is not included);
- forced `git push` (any remote, any branch, including `--force-with-lease`);
- reading or sending `.env`, `id_rsa`, `.pem`, `.p12` and `credentials.json`. Other keys, such as `id_ed25519`, are **not** covered unless you add them to `secretPatterns`, [keeping the default entries](#configuration);
- writes to protected paths. By default, common writes to its own folder and to OpenCode's configuration are blocked.

An agent can still get around this, for example with a script ([Limits](#limits)). A person can allow one blocked action, but never a protected path, with a [permit file](#configuration).

## Install

```sh
npm install --allow-git=root 'github:mateopinto56-go/opencode-guards#v0.3.1'
```

Run it in your project's root folder. It needs git, but no account. npm 12 needs `--allow-git=root` for this. Then add the plugin to your `opencode.json`; until you do and restart OpenCode, nothing is blocked.

OpenCode 2 (tested with 2.6.7) takes the folder, under `plugins`:

```json
{ "plugins": ["./node_modules/@mateopinto56-go/opencode-guards"] }
```

OpenCode 1 (1.18.29 or newer) takes the file, under `plugin`:

```json
{ "plugin": ["./node_modules/@mateopinto56-go/opencode-guards/src/index.js"] }
```

If you cloned the repository, use the path to that folder, or to its `src/index.js` in OpenCode 1. Requires Node 20+, no other dependencies.

Releases are also published to GitHub Packages. The registry asks you to log in even for public packages: use your GitHub username and a personal access token (classic) with `read:packages` as the password ([GitHub docs](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry)).

```sh
npm login --scope=@mateopinto56-go --auth-type=legacy --registry=https://npm.pkg.github.com
npm install --@mateopinto56-go:registry=https://npm.pkg.github.com @mateopinto56-go/opencode-guards
```

The paths in `opencode.json` are the same.

To remove it, take that line out of `opencode.json` yourself, because the plugin protects that file by default. Then restart OpenCode and run `npm uninstall @mateopinto56-go/opencode-guards`.

## Configuration

- Set `OPENCODE_GUARDS_CONFIG` to a JSON file (see `examples/guards.config.example.json`). A list in your file replaces the default list, it is not added to it: keep the entries you still want.
- Forced pushes are blocked on every branch; this is not configurable per branch.
- If `OPENCODE_GUARDS_CONFIG` points to a missing file, every tool call fails until it is fixed.
- For a one-time exception set `OPENCODE_GUARDS_PERMIT` to a file containing `{"rule":"delete","expires":TIME}`; it is renamed after its first use.
- Set both variables before starting OpenCode; the permit file can be created later.
- OpenCode 2 works from a background service. Once it is running, it [does not get the variables of your terminal](https://opencode.ai/docs/troubleshooting), and without them the default rules apply: set each one with `opencode service set env NAME VALUE`, then run `opencode service restart`. Whenever that service is not running, `opencode run` reads the variables of your terminal instead: set them there too.
- `TIME` is a number, Unix time in milliseconds: `node -p "Date.now() + 600000"` prints the one for ten minutes from now.

## Example

The import path below is relative: run the snippet from the root of the cloned repository.

```js
import { evaluate } from "./src/rules.js";
evaluate("bash", { command: "git push --force origin main" });
// { block: true, rule: "force-push", reason: "force push is blocked (any remote, any branch, including --force-with-lease)" }
```

## Limits

**Not a sandbox:** it reads the text of the command, not what a program does once it runs. Treat it as one layer: combine it with OpenCode's native permissions (ask/deny rules for tools and commands) and run untrusted work inside a sandbox (container, VM or restricted user).

What it covers:

- Wrapper prefixes: `sudo`, `doas`, `env`, `command`, `nice`, `ionice`, `chrt`, `xargs`, `time`, `nohup`, `timeout`, `stdbuf`, `caffeinate`, `flock`, `watch`, `parallel`.
- Shell reserved words (`if`, `then`, `do`, `while`, `{ }`, `!`, `case`...), so every command in a body is checked, and executable paths.
- Commands inside commands: `$( )`, backticks, `( )`, `bash -c`/`sh -c`/`zsh -c`/`dash -c` (also with `--`), `eval`, here-strings and heredocs fed to a shell.
- Deletes: `find -delete` and `-exec rm`, `git clean`, `git rm -r`, `rsync --delete` and its variants.
- Any forced or destructive `git push`: `--force`, `--force-with-lease`, `+ref`, `--mirror`, `--prune`, `--delete`, `:branch`; also `git -C x push`, any remote.
- Readers and copiers of secret files, plus any command that receives a secret file, except `ls`, `stat`, `test`, `[` and `git check-ignore`.
- Redirections (`>`, `>>`) and writers into protected paths (relative paths and `..` are resolved, symlinks followed).
- Inline `python`/`node`/`ruby`/`perl`/`php`/`deno` code that writes to a protected path.
- The agent's own read/grep/glob/write/edit/apply_patch tools (every path in a patch: Add, Update, Delete and Move to).

The permit file, the `OPENCODE_GUARDS_CONFIG` file, the plugin's folder, the `service.json` where OpenCode 2 keeps the variables of its service, `opencode.json`, `opencode.jsonc`, `.opencode` and `~/.config/opencode` are protected by default; setting `protectedPaths` in your config replaces those last four defaults (the permit, config and plugin stay protected). A permit never overrides a protected-path block.

Known bypasses that remain:
- Programs that read or delete on their own: scripts (`bash script.sh`, `make`, package scripts), `python script.py`, compiled binaries, editors, `git` aliases and hooks.
- **Wrappers and tools are unwrapped only if they are listed above.** Anything else (`strace`, `ssh host cmd`, `docker run`, `find ... -exec` variants not shown, custom runners) is not looked into.
- **Some options of a listed wrapper hide the command, and it is not blocked.** It happens with a long option that has its value in the next word (`sudo --user root rm x`, `timeout --signal KILL 5 rm x`) and with short options written together (`sudo -nu root rm x`, `xargs -0n 1 rm`). In GNU `parallel`, the values after `:::` and the lines of a heredoc are not checked: `parallel ::: 'rm x'` and `parallel cat ::: .env` pass. We are working on it.
- **A script saved to a file** can do anything the agent could write there, including editing the permit, the config or the plugin. Writing the file is not blocked unless its path is protected, and running it is opaque to this plugin.
- **Interpreter code** (`-c`, `-e` or stdin: heredoc, here-string, pipe) is matched only by keywords: a delete (`os.remove`, `rmSync`, ...), or a protected path next to a write-like word. Code assembled at runtime, or read from a file, is not seen. Only the usual ways to write the command are read; others pass, for example `| timeout 5 python3` or `python3 2>&1 <<< "code"`.
- Obfuscation the lexer cannot resolve: variables (`$CMD x`), `$'...'` escapes, string building, `echo 'rm x' | sh`, base64-decoded commands, command names from files.
- **Wildcards and braces beyond the command position** (`cat .en?`, `> perm*.json`) are not expanded; only a wildcard in the command position (`/bin/r? x`, `{r,}m x`) is blocked.
- **Writers that are not listed.** Only the listed tools are checked as writers (`tee`, `cp`, `mv`, `touch`, `truncate`, `install`, `ln`, `dd`, `rsync`, `chmod`, `chown`, `chgrp`, `sed -i`, `perl -i`, `curl -o`, `wget -O`). Others pass: `sed w`, `awk` with redirection, `ditto`, `patch`, `git apply`, `git checkout` or `git restore` over the plugin files.
- **Folder destinations are checked only for `cp`, `mv`, `rsync`, `ln`, `install`, `tar -C` and `unzip -d`** (last operand or option value).
- With a folder as destination, other tools, indirect paths and symlink tricks pass; renaming a parent folder is checked only for `mv`.
- A `cp` or `mv` written on its own, with only plain paths and the short options `-f -i -n -v` (and `-p` for `cp`), is judged by where each file lands, so `cp build/app.js .` and `cp opencode.json copy.json` pass; with anything else on the line (quotes, a variable, another option, a second command) or a `workdir` in the call the strict check stays and may stop a harmless one.
- The folders and links are read before the command runs; if something changes them in between, the answer may be wrong.
- **Loose cases:** aliases, shell functions that receive the command (`f(){ "$@"; }; f rm x`), the first command after `function f {` or `coproc f {` on the same line (`function f { rm x; }; f`), `git send-pack --force`, `git update-ref -d`, `rm$IFS./x`, other capitals on disks that ignore case, as macOS does by default (`GIT push --force`, `OPENCODE.JSON`), `osascript`, `xcrun`, and `apply_patch` paths containing spaces.
- **A command that would take too much work to inspect is blocked** with the rule `depth`, for example dozens of nested `find -exec` or many `cd` that shells read in different ways. A permit does not cover this block; split the command instead.
- **`cd`/`pushd` tracking is linear and approximate.** It follows literal targets in order, also inside `sh -c`; targets that are variables, globs, `cd -` or `popd` make later relative writes blocked. Branches and subshell scoping are not modelled (a `cd` inside `( )` is assumed to persist), and a shell function or script that changes directory is not seen.
- **List arguments of agent tools** are read only from the keys `filePaths`, `file_paths`, `paths` and `files`; other shapes are not inspected.
- **Patch headers** are matched per line (`*** Add/Update/Delete File:`, `*** Move to:`, indented or not); paths that contain a newline or are written in another form are not seen.
- **Any command, wrapper option or archive tool not listed here may change directory or write files without being detected; treat this plugin as a tripwire, not a sandbox.** Directory changes are understood only for `cd`, `pushd`, `env -C`/`--chdir` and `sudo -D`/`--chdir`, and for the `workdir` of the shell tool (a relative one is tried from the project folder and from the folder OpenCode runs in); extraction is understood only for `tar` and `unzip` (other archive tools such as `7z`, `cpio`, `ditto` or `bsdtar` are not).
  (Extraction without a target folder is also blocked in any folder when a relative protected name such as `opencode.json` is configured, because it may land there.)
- Moving or overwriting instead of deleting (`mv x /dev/null`, `> file` truncation of unprotected files), and `git reset --hard` or `git checkout -- .`, which are not blocked.
- Recursive search over a directory that happens to contain secrets (`grep -r KEY .`).
- Network exfiltration of non-secret-named files.

`.env.example` and any name starting with `.env.` are blocked **on purpose**: the pattern is deliberately broad. Narrow `secretPatterns` in your config if you need to read examples.

## Tests

```sh
bash tests/run.sh
```

## License

MIT, see [LICENSE](LICENSE).

---

Want it set up for you? → [We install it for you](https://github.com/mateopinto56-go/agent-ops-toolkit/blob/main/docs/lo-instalamos.md?utm_source=github&utm_medium=readme&utm_campaign=opencode-guards)

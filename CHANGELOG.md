# Changelog

What changed in each release, newest first. Versions follow [Semantic Versioning](https://semver.org).

## [v0.2.3](https://github.com/mateopinto56-go/opencode-guards/releases/tag/v0.2.3) - 2026-12-26

### Security fix: code from a heredoc written before the interpreter was not checked

**Affected.** v0.2.2 and earlier versions. **Please update.**

### What was wrong.

- `python3 <<EOF` was checked and `<<EOF python3` was not, although a shell runs both the same way. Code that deletes files, or writes to a protected path, could get through like that. The guard now also reads the most common redirections, variables and wrappers before the interpreter, such as `>out`, `A=1`, `sudo`, `env` and `timeout 5`.
- `python3 2>&1 <<EOF`, `python3 &>out <<EOF` and `python3 - "a;b" <<EOF` were not checked either, and now are.
- Some very long commands took seconds to check. One of 80 KB made of `<<` took more than 3 seconds and now takes less than 0.1, with the same answer.

### What still gets through.

Less common forms are still not seen: `<<EOF timeout -s KILL 5 python3`, `<<EOF >| out python3`, `<<EOF A=$(date) python3`, a here-string written before the interpreter (`<<< "code" python3`) and a heredoc after a group (`{ python3; } <<EOF`).

### You may also notice.

Some harmless commands are now blocked, as they already were with `python3 <<EOF`: a heredoc whose text mentions a delete call such as `os.remove`, or a protected file next to a word like `open`.

### What to do.

1. Update to v0.2.3. If you cloned the repository, run `git pull` in that folder. If you installed it with npm, run the install command in the README again.
2. Restart OpenCode so that it loads the new version.

These guards stop common mistakes; they are not a sandbox. See "Limits" in the README.

## [v0.2.2](https://github.com/mateopinto56-go/opencode-guards/releases/tag/v0.2.2) - 2026-12-23

### Security fix: some writes and commands that the guards should block could get through

**Affected.** Every version before this one, v0.2.1 included. **Please update.**

### What was wrong.

- **Redirections.** Some redirections, such as one written before the command, could hide the file that the command writes to. Shells do not all read them the same way, so the guard now checks each reading.
- **Working directory.** The `workdir` of the shell tool was ignored, so a relative path was checked from the wrong folder.
- **Heredocs.** With some delimiters, or a closing word with spaces before it, the commands after a heredoc could be read as part of its text.
- **Changes of folder** inside an inner command (`eval`, `sh -c`, `$( )`) could be lost.

### What to do.

1. Update to v0.2.2. If you cloned the repository, run `git pull` in that folder. From GitHub Packages: log in as described under Install in the README, then run `npm install --@mateopinto56-go:registry=https://npm.pkg.github.com @mateopinto56-go/opencode-guards@0.2.2`. The package is not on npmjs.com.
2. Restart OpenCode so that it loads the new version.
3. If you copied `examples/guards.config.example.json`, look at `secretPatterns` in your file. A list there replaces the default one, and the old example left out `id_rsa`, `\\.p12$` and `credentials\\.json$`, so those files were not protected. Add them back.

### You may also notice.

- A `cp` or `mv` on its own that lands on nothing protected now passes: `cp build/app.js .` and `cp opencode.json copy.json` were blocked before.
- A command that would take too much work to inspect is blocked with the rule `depth`. A permit does not cover it: split the command.
- Some harmless commands may now be blocked, for example one that writes after a `cd` to a variable, or that builds an unusual heredoc.

These guards stop common mistakes; they are not a sandbox. See "Limits" in the README. One limit is not listed there yet: on disks that ignore case, the default on macOS, a protected name or a command written in other capitals (OPENCODE.JSON, GIT push --force) is not recognised.

## [v0.2.1](https://github.com/mateopinto56-go/opencode-guards/releases/tag/v0.2.1) - 2026-12-22

### Security fix: some actions that the guards should block could get through

**Affected.** v0.1.0, v0.2.0 and `main` before this release. **Please update.**

### What was wrong.

- **Permits.** A one-use permit for one rule could also let through an action that broke another rule, or one that reached a protected path. A permit now covers only its own rule, and is refused when the guard can see that the command reaches a protected path.
- **Wrapped commands.** Some commands run through `command`, or after a change of folder inside another process, were not checked properly.
- **Git options.** With some global Git options, a forced push or the removal of a protected path was not recognized.

### What to do.

1. Update to v0.2.1. With npm: `npm install @mateopinto56-go/opencode-guards@0.2.1`. If you cloned the repository, run `git pull` in that folder.
2. Restart OpenCode so that it loads the new version.
3. Check that your OpenCode configuration, the guards configuration and the plugin folder are as you left them.

### You may also notice.

- If `OPENCODE_GUARDS_CONFIG` points to a missing or invalid file, every tool call now fails until you fix it, and the message names the file and the key.
- A permit is accepted only if `expires` is a number.
- The `protectedBranches` option, which had no effect, is gone: forced pushes are blocked on every branch.
- Some harmless commands that follow a change of folder in another process may now be blocked.

These guards stop common mistakes; they are not a sandbox. See "Limits" in the README.

## [v0.2.0](https://github.com/mateopinto56-go/opencode-guards/releases/tag/v0.2.0) - 2026-12-20

First release published to GitHub Packages.

## [v0.1.0](https://github.com/mateopinto56-go/opencode-guards/releases/tag/v0.1.0) - 2026-12-11

### What's Changed
- Enable Dependabot and fix test command on Node 22 ([#1](https://github.com/mateopinto56-go/opencode-guards/pull/1))
- Add CONTRIBUTING guide ([#4](https://github.com/mateopinto56-go/opencode-guards/pull/4))
- fix(rules): block zip -m / --move as a delete ([#23](https://github.com/mateopinto56-go/opencode-guards/pull/23))
- chore(deps): bump actions/setup-node from 4 to 7 by dependabot[bot] ([#3](https://github.com/mateopinto56-go/opencode-guards/pull/3))
- chore(deps): bump actions/checkout from 4 to 7 by dependabot[bot] ([#2](https://github.com/mateopinto56-go/opencode-guards/pull/2))
- fix(heredoc): check heredoc bodies fed to fish shell ([#26](https://github.com/mateopinto56-go/opencode-guards/pull/26))
- docs: add FUNDING.yml and an install-for-you link ([#27](https://github.com/mateopinto56-go/opencode-guards/pull/27))

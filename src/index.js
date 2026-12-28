import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate } from "./rules.js";
import { consumePermit } from "./permit.js";

export { evaluate, consumePermit };

// The whole package, not only src/: OpenCode 2 reads its package.json to know which file to load.
// With the files of src/ copied on their own into a project, only their folder.
const SRC = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = basename(SRC) === "src" ? dirname(SRC) : SRC;

function loadConfig() {
  const file = process.env.OPENCODE_GUARDS_CONFIG;
  if (!file) return;
  if (!existsSync(file)) throw new Error(`[guards] config file not found: ${file}`);
  const bad = (what) => { throw new Error(`[guards] invalid config ${file}: ${what}`); };
  let cfg;
  try { cfg = JSON.parse(readFileSync(file, "utf8")); } catch (e) { bad(`not valid JSON (${e.message})`); }
  if (cfg === null || typeof cfg !== "object" || Array.isArray(cfg)) bad("not a JSON object");
  for (const key of ["secretPatterns", "protectedPaths"]) {
    if (key in cfg && !(Array.isArray(cfg[key]) && cfg[key].every((v) => typeof v === "string"))) bad(`${key} must be a list of strings`);
  }
  for (const p of cfg.secretPatterns ?? []) {
    try { new RegExp(p, "i"); } catch { bad(`secretPatterns has an invalid pattern: ${JSON.stringify(p)}`); }
  }
  if ("blockDelete" in cfg && typeof cfg.blockDelete !== "boolean") bad("blockDelete must be true or false");
  if ("deleteAlternative" in cfg && typeof cfg.deleteAlternative !== "string") bad("deleteAlternative must be a string");
  return cfg;
}

// The agent must not be able to grant itself a permit, edit the rules or rewrite the plugin.
export function selfProtected() {
  // where `opencode service set env` writes: OpenCode 2 takes the two variables above from there
  const serviceConfig = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode", "service.json");
  return [process.env.OPENCODE_GUARDS_PERMIT, process.env.OPENCODE_GUARDS_CONFIG, process.env.OPENCODE_CONFIG, process.env.OPENCODE_CONFIG_DIR, serviceConfig, PLUGIN_DIR].filter(Boolean);
}

function guard(tool, args, cwd) {
  const check = (allow) => evaluate(tool, args, loadConfig(), { cwd, extraProtected: selfProtected(), allow });
  const verdict = check();
  if (!verdict.block) return;
  if (verdict.rule !== "protected-path" && !check(verdict.rule).block && consumePermit(process.env.OPENCODE_GUARDS_PERMIT, verdict.rule)) return;
  throw new Error(`[guards] ${verdict.reason}`);
}

// OpenCode 1 calls server(); OpenCode 2 calls setup() and ignores server().
export default {
  id: "opencode-guards",
  async server(v1) {
    return { "tool.execute.before": async (input, output) => guard(input.tool, output?.args, v1?.directory) };
  },
  async setup(ctx) {
    await ctx.tool.hook("execute.before", (event) => guard(event.tool, event.input, ctx.location?.directory));
  },
};

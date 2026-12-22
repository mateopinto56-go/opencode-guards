import { readFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate, DEFAULT_CONFIG } from "./rules.js";
import { consumePermit } from "./permit.js";

export { evaluate, consumePermit };

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));

function loadConfig() {
  const file = process.env.OPENCODE_GUARDS_CONFIG;
  if (!file) return DEFAULT_CONFIG;
  if (!existsSync(file)) throw new Error(`[guards] config file not found: ${file}`);
  return { ...DEFAULT_CONFIG, ...JSON.parse(readFileSync(file, "utf8")) };
}

// The agent must not be able to grant itself a permit, edit the rules or rewrite the plugin.
export function selfProtected() {
  return [process.env.OPENCODE_GUARDS_PERMIT, process.env.OPENCODE_GUARDS_CONFIG, process.env.OPENCODE_CONFIG, process.env.OPENCODE_CONFIG_DIR, PLUGIN_DIR].filter(Boolean);
}

export default {
  id: "opencode-guards",
  async server(v1) {
    return {
      "tool.execute.before": async (input, output) => {
        const verdict = evaluate(input.tool, output?.args, loadConfig(), { cwd: v1?.directory, extraProtected: selfProtected() });
        if (!verdict.block) return;
        if (verdict.rule !== "protected-path" && consumePermit(process.env.OPENCODE_GUARDS_PERMIT, verdict.rule)) return;
        throw new Error(`[guards] ${verdict.reason}`);
      },
    };
  },
};

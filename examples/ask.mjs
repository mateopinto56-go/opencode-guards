// Asks the default rules, not your config or the protection of the plugin's own files,
// about each command you pass, as text. Nothing is run.
//   node examples/ask.mjs 'rm -rf ~/Documents' 'npm test'
import { evaluate } from "../src/rules.js";

const commands = process.argv.slice(2);
if (!commands.length) {
  console.error("usage: node examples/ask.mjs 'COMMAND' ['COMMAND' ...]");
  process.exit(2);
}
for (const command of commands) {
  const { block, rule } = evaluate("bash", { command });
  console.log(`${block ? `BLOCKED (${rule}) ` : "allowed"}`.padEnd(24) + command);
}

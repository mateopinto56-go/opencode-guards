// Asks the default rules, not your config, about each command you pass, as text. Nothing is run.
//   node examples/ask.mjs 'rm -rf ~/Documents' 'npm test'
import { evaluate } from "../src/rules.js";

for (const command of process.argv.slice(2)) {
  const { block, rule } = evaluate("bash", { command });
  console.log(`${block ? `BLOCKED (${rule})` : "allowed"}`.padEnd(24) + command);
}

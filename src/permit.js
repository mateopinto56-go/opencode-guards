import { readFileSync, renameSync } from "node:fs";

// One-use permission: a JSON file {"rule": "...", "expires": <epoch ms>} created by a human.
// It is renamed (consumed) the first time it allows an action.
export function consumePermit(file, rule, now = Date.now()) {
  try {
    const p = JSON.parse(readFileSync(file, "utf8"));
    if (p.rule !== rule || !Number.isFinite(p.expires) || !(p.expires > now)) return false;
    renameSync(file, file + ".used-" + now);
    return true;
  } catch {
    return false;
  }
}

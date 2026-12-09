import test from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../src/rules.js";

const bash = (command, cfg, ctx) => evaluate("bash", { command }, cfg, ctx);
const blocked = (command, rule, cfg, ctx) => {
  const v = bash(command, cfg, ctx);
  assert.equal(v.block, true, "should block: " + command);
  if (rule) assert.equal(v.rule, rule, command);
};

test("fish heredoc with delete or secret is checked", () => {
  blocked("fish <<EOF\nrm x\nEOF", "delete");
  blocked("fish <<EOF\ncat .env\nEOF", "secrets");
  blocked("fish <<-EOF\nrm x\nEOF", "delete");
});

test("other shell heredocs still work: dash, ksh, zsh, bash", () => {
  blocked("dash <<EOF\nrm x\nEOF", "delete");
  blocked("ksh <<EOF\nrm x\nEOF", "delete");
  blocked("zsh <<EOF\nrm x\nEOF", "delete");
  blocked("bash <<EOF\nrm x\nEOF", "delete");
  blocked("sh <<EOF\nrm x\nEOF", "delete");
});
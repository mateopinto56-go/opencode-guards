// One temporary folder per test file, deleted when the file ends. Tests take tmpdir() from here, not from node:os.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(os.tmpdir(), "guards-tests-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

export const tmpdir = () => root;

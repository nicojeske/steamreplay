// Runs every `ui-check*.ts` one after the other (they share their ports) and ends with what failed.
// `pnpm check:ui` builds the app first. Arguments such as `--visible` go to each check.

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";

const self = basename(import.meta.filename);
const checks = readdirSync(import.meta.dirname).filter((f) => /^ui-check.*\.ts$/.test(f) && f !== self).sort();
const failed: string[] = [];
for (const check of checks) {
  console.log(`== ${check}`);
  const { status, signal } = spawnSync(process.execPath, [join(import.meta.dirname, check), ...process.argv.slice(2)], { stdio: "inherit" });
  if (signal || status === 130) process.exit(130); // Interrupted: don't start the next one.
  if (status !== 0) failed.push(check);
}
console.log(failed.length > 0 ? `FAILED: ${failed.join(", ")}` : `all ${checks.length} UI checks passed`);
process.exitCode = failed.length > 0 ? 1 : 0;

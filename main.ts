// Calm Crypto Trend — sandbox entrypoint (Node 22, offline, no secrets).
// Copies the bind receipt PREDICTED.json to /output/PREDICTED.json
// byte-identically. Optional args [src] [dst] exist only for local checks;
// the grader runs with no args and the defaults below apply.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function resolveSource(explicit: string | undefined): string {
  if (explicit) return explicit;
  const primary = "/bot/PREDICTED.json";
  if (existsSync(primary)) return primary;
  // Fallbacks for local layouts where the repo root is the working dir.
  const candidates = [
    join(process.cwd(), "PREDICTED.json"),
    join(here, "PREDICTED.json"),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  return primary; // let the hard failure name the canonical path
}

function main(): void {
  const src = resolveSource(process.argv[2]);
  const dst = process.argv[3] ?? "/output/PREDICTED.json";
  if (!existsSync(src)) {
    throw new Error(`PREDICTED.json not found at ${src}`);
  }
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}

main();

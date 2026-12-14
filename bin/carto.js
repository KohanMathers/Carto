#!/usr/bin/env node
import { existsSync } from "node:fs";

const dist = new URL("../dist/cli.js", import.meta.url);
const { main } = await import(existsSync(dist) ? dist.href : new URL("../src/cli.ts", import.meta.url).href);
main(process.argv.slice(2)).then(
  code => { if (code !== undefined) process.exitCode = code; },
  e => { console.error(`carto: ${e.message}`); process.exitCode = 1; },
);

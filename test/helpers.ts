import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compileProject, type CompileOutput } from "../src/compiler/project.ts";

export const HEADER = `pub type Say\n    text: Text\n\n`;

export function project(files: Record<string, string>, toml: Partial<{ entries: string[]; profile: string; targets: string[] }> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "carto-test-"));
  const entries = toml.entries ?? ["t.main"];
  writeFileSync(join(root, "carto.toml"), `[project]\nname = "t"\nversion = "1.0.0"\n[build]\nentries = ${JSON.stringify(entries)}\nprofile = "${toml.profile ?? "strict"}"\n[locales]\nsource = "en"\ntargets = ${JSON.stringify(toml.targets ?? [])}\n`);
  for (const [p, c] of Object.entries(files)) {
    const full = p.startsWith("tests/") || p.startsWith("locales/") ? join(root, p) : join(root, "src", p);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, c);
  }
  return root;
}

export function compile(src: string, more: Record<string, string> = {}, toml = {}): CompileOutput {
  return compileProject(project({ "t.carto": src, ...more }, toml), { includeTests: true });
}

export function codes(src: string, more: Record<string, string> = {}, toml = {}): string[] {
  return compile(src, more, toml).diagnostics.map(d => d.code);
}

import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { compileProject, findProjectRoot, readLocale, type CompileOutput } from "./compiler/project.ts";
import { formatDiag } from "./util.ts";
import { runTests } from "./tools/testrunner.ts";
import { format } from "./tools/fmt.ts";
import { renderGraph } from "./tools/graph.ts";
import { codegen } from "./tools/codegen.ts";
import { exportStrings, importStrings, pinStrings, stats, sourceLocaleJson } from "./tools/strings.ts";
import { explore } from "./tools/explore.ts";
import { play } from "./tools/play.ts";
import { replay, conformance } from "./tools/replay.ts";
import { startLsp } from "./tools/lsp.ts";
import type { IRProgram } from "./ir.ts";

const USAGE = `carto — the Carto language toolchain (spec v0.2)

usage: carto [-C DIR] COMMAND [options]

  new NAME                         create a new project
  check [--release] [--json]       run all analysis without writing the IR
  build [--release]                compile to IR (also writes carto.lock and the source locale file)
  test [--coverage] [--filter S]   run the tests in tests/
  explore MAP [--depth N]          bounded state-space exploration
  play MAP [--seed N] [--locale L] [--args JSON] [--step] [--log FILE]
                                   walk a map interactively
  fmt [--check] [FILES...]         canonical formatting
  graph MAP [--format dot|mermaid|svg] [--collapse-groups] [--highlight-unreached] [-o FILE]
  strings export [--format xliff|po|csv] [--locale L] [-o FILE]
  strings import FILE [--locale L]
  strings pin | stats
  codegen --lang ts|cs|rs|gd|lua [-o FILE]
  replay LOG                       replay a recorded session against the current IR
  conformance DIR [--generate]     run (or regenerate) the runtime conformance suite
  lsp                              language server over stdio
`;

interface Args { _: string[]; flags: Map<string, string | true> }
function parseArgs(argv: string[]): Args {
  const a: Args = { _: [], flags: new Map() };
  const valued = new Set(["format", "locale", "depth", "seed", "args", "lang", "o", "out", "filter", "C", "project", "log", "max-states"]);
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x.startsWith("--") || (x.startsWith("-") && x.length === 2)) {
      const [k, v] = x.replace(/^--?/, "").split("=", 2);
      if (v !== undefined) a.flags.set(k, v);
      else if (valued.has(k) && i + 1 < argv.length) a.flags.set(k, argv[++i]);
      else a.flags.set(k, true);
    } else a._.push(x);
  }
  return a;
}

function str(a: Args, k: string, d?: string): string | undefined { const v = a.flags.get(k); return typeof v === "string" ? v : d; }

function report(out: CompileOutput, json = false): boolean {
  if (json) { console.log(JSON.stringify(out.diagnostics, null, 1)); return out.ok; }
  for (const d of out.diagnostics) console.error(formatDiag(d, out.manifest.root));
  const e = out.diagnostics.filter(d => d.severity === "error").length, w = out.diagnostics.length - e;
  console.error(`${out.ok ? "ok" : "failed"}: ${e} error(s), ${w} warning(s)`);
  return out.ok;
}

function resolveMap(ir: IRProgram, name: string): string {
  if (ir.maps[name]) return name;
  const c = Object.keys(ir.maps).filter(m => m.endsWith("." + name));
  if (c.length === 1) return c[0];
  throw new Error(c.length ? `Ambiguous map '${name}': ${c.join(", ")}` : `Unknown map '${name}'`);
}

function emit(path: string | undefined, text: string) {
  if (!path) { process.stdout.write(text); return; }
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, text);
  console.error(`wrote ${path}`);
}

export async function main(argv: string[]): Promise<number> {
  const a = parseArgs(argv);
  const cmd = a._[0];
  if (!cmd || a.flags.has("help") || cmd === "help") { console.log(USAGE); return 0; }
  if (cmd === "version" || a.flags.has("version")) { console.log("carto 0.2.0 (spec v0.2, IR carto-ir/1)"); return 0; }
  if (cmd === "new") return newProject(a._[1]);
  if (cmd === "lsp") { startLsp(); return new Promise(() => { }); }
  if (cmd === "conformance") {
    const dir = a._[1] ?? "conformance";
    const r = conformance(dir, { generate: a.flags.has("generate") });
    for (const f of r.failed) console.log(`FAIL ${f.name}\n  ${f.detail.replace(/\n/g, "\n  ")}`);
    console.log(`${r.passed} passed, ${r.failed.length} failed`);
    return r.failed.length ? 1 : 0;
  }
  if (cmd === "fmt" && a._.length > 1) return fmtFiles(a._.slice(1), a.flags.has("check"));

  const root = findProjectRoot(str(a, "C") ?? str(a, "project") ?? process.cwd());
  switch (cmd) {
    case "check": {
      const out = compileProject(root, { release: a.flags.has("release"), includeTests: true });
      return report(out, a.flags.has("json")) ? 0 : 1;
    }
    case "build": {
      const out = compileProject(root, { release: a.flags.has("release") });
      if (!report(out) || !out.ir) return 1;
      const m = out.manifest;
      const outPath = join(root, str(a, "out") ?? str(a, "o") ?? m.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, JSON.stringify(out.ir, null, 1) + "\n");
      writeFileSync(join(root, "carto.lock"), JSON.stringify(out.lock, null, 1) + "\n");
      mkdirSync(join(root, m.locales.dir), { recursive: true });
      writeFileSync(join(root, m.locales.dir, `${m.locales.source}.json`), sourceLocaleJson(out.ir, m.locales.source));
      console.error(`wrote ${outPath} (${Object.keys(out.ir.maps).length} maps, ${Object.keys(out.ir.strings).length} strings, ${out.ir.hash.slice(0, 19)}…)`);
      return 0;
    }
    case "test": {
      const out = compileProject(root, { includeTests: true });
      if (!report(out) || !out.ir) return 1;
      const { results, coverage } = runTests(out.ir, out.tests, str(a, "filter"));
      let failed = 0;
      for (const r of results) {
        if (r.ok) console.log(`  \x1b[32m✓\x1b[0m ${r.name}`);
        else {
          failed++;
          const where = r.failPos ? `${r.failPos.file.replace(root + "/", "")}:${r.failPos.line}` : r.file.replace(root + "/", "");
          console.log(`  \x1b[31m✗ ${r.name}\x1b[0m\n      ${where}: ${r.message}`);
        }
      }
      console.log(`\n${results.length - failed} passed, ${failed} failed`);
      if (a.flags.has("coverage")) printCoverage(out.ir, coverage);
      return failed ? 1 : 0;
    }
    case "explore": {
      const out = compileProject(root);
      if (!out.ir) { report(out); return 1; }
      const mq = resolveMap(out.ir, a._[1] ?? out.ir.entries[0]);
      const r = explore(out.ir, mq, { depth: Number(str(a, "depth") ?? 6), maxStates: Number(str(a, "max-states") ?? 20000), args: str(a, "args") ? JSON.parse(str(a, "args")!) : undefined });
      console.log(`explored ${r.states} states in ${r.worlds} query world(s)${r.truncated ? " (truncated)" : ""}`);
      for (const f of r.findings) console.log(`  ${f.kind === "stuck" ? "STUCK" : f.code}: ${f.message}\n    after: ${f.path.length ? f.path.join(" → ") : "start"}`);
      const un = r.unvisited.filter(n => n.startsWith(mq + "."));
      if (un.length) console.log(`  not reached within depth: ${un.map(n => n.slice(mq.length + 1)).join(", ")}`);
      if (!r.findings.length) console.log("  no runtime errors or stuck states found");
      return r.findings.length ? 1 : 0;
    }
    case "play": {
      const out = compileProject(root);
      if (!out.ir) { report(out); return 1; }
      const mq = resolveMap(out.ir, a._[1] ?? out.ir.entries[0]);
      const loc = str(a, "locale");
      await play(out.ir, mq, {
        seed: Number(str(a, "seed") ?? 0), locale: loc, strings: loc ? readLocale(out.manifest, loc) ?? undefined : undefined,
        args: str(a, "args") ? JSON.parse(str(a, "args")!) : undefined, manual: a.flags.has("step"), log: str(a, "log"),
      });
      return 0;
    }
    case "fmt": {
      const out = compileProject(root, { includeTests: true });
      return fmtFiles([...out.mods.values()].map(m => m.file), a.flags.has("check"));
    }
    case "graph": {
      const out = compileProject(root, { includeTests: a.flags.has("highlight-unreached") });
      if (!out.ir) { report(out); return 1; }
      const mq = resolveMap(out.ir, a._[1] ?? out.ir.entries[0]);
      let unreached: Set<string> | undefined;
      if (a.flags.has("highlight-unreached")) {
        const { coverage } = runTests(out.ir, out.tests);
        unreached = new Set(out.ir.maps[mq].order.map(n => `${mq}.${n}`).filter(n => !coverage.nodes.has(n)));
      }
      emit(str(a, "o"), renderGraph(out.ir, mq, str(a, "format") ?? "dot", { collapseGroups: a.flags.has("collapse-groups"), unreached }));
      return 0;
    }
    case "strings": {
      const sub = a._[1];
      const out = compileProject(root);
      if (!out.ir) { report(out); return 1; }
      const m = out.manifest;
      if (sub === "export") {
        const loc = str(a, "locale") ?? m.locales.targets[0];
        if (!loc) throw new Error("No target locale: pass --locale or set [locales] targets");
        emit(str(a, "o"), exportStrings(out.ir, m, loc, str(a, "format") ?? "xliff"));
        return 0;
      }
      if (sub === "import") {
        const r = importStrings(out.ir, m, a._[2], str(a, "locale"));
        console.log(`imported ${r.updated} translation(s) into ${m.locales.dir}/${r.locale}.json`);
        if (r.unknown.length) console.log(`ignored ${r.unknown.length} unknown ID(s): ${r.unknown.slice(0, 5).join(", ")}${r.unknown.length > 5 ? ", …" : ""}`);
        return 0;
      }
      if (sub === "pin") { console.log(`pinned ${pinStrings(out)} string(s)`); return 0; }
      if (sub === "stats") { console.log(stats(out.ir, m)); return 0; }
      throw new Error("usage: carto strings export|import|pin|stats");
    }
    case "codegen": {
      const out = compileProject(root);
      if (!out.ir) { report(out); return 1; }
      emit(str(a, "o"), codegen(out.ir, str(a, "lang") ?? "ts"));
      return 0;
    }
    case "replay": {
      const out = compileProject(root);
      if (!out.ir) { report(out); return 1; }
      const log = JSON.parse(readFileSync(a._[1], "utf8"));
      const r = replay(out.ir, log);
      for (const l of r.report) console.log(l);
      return r.ok ? 0 : 1;
    }
  }
  console.error(`unknown command '${cmd}'\n\n${USAGE}`);
  return 2;
}

function fmtFiles(files: string[], check: boolean): number {
  let changed = 0;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    let out: string;
    try { out = format(src, f); } catch (e) { console.error(`${f}: ${(e as Error).message}`); changed++; continue; }
    if (out !== src) {
      changed++;
      if (check) console.log(`would reformat ${f}`);
      else { writeFileSync(f, out); console.log(`formatted ${f}`); }
    }
  }
  if (!changed) console.error("all files are formatted");
  return check && changed ? 1 : 0;
}

function printCoverage(ir: IRProgram, cov: { nodes: Set<string>; handlers: Set<string>; options: Set<string> }) {
  const nodes: string[] = [], handlers: string[] = [], options: string[] = [];
  let tn = 0, th = 0, to = 0;
  for (const [mq, m] of Object.entries(ir.maps)) {
    for (const n of m.order) {
      tn++;
      if (!cov.nodes.has(`${mq}.${n}`)) nodes.push(`${mq}.${n}`);
      const node = m.nodes[n];
      for (const h of node.handlers) if (h.origin === "node") { th++; if (!cov.handlers.has(h.id)) handlers.push(`${mq}.${n}: ${h.on ? "on " + h.on.split(".").pop() : "when"}`); }
      const walk = (ops: IRProgram["maps"][string]["nodes"][string]["body"]) => {
        for (const op of ops) {
          if (op.op === "choice") for (const o of op.options) { to++; if (o.key && !cov.options.has(o.key)) options.push(`${o.key} "${ir.strings[(o.label as { text: string }).text]?.source ?? ""}"`); walk(o.body); }
          if (op.op === "if") { op.arms.forEach(x => walk(x.body)); if (op.else) walk(op.else); }
          if (op.op === "vary") op.branches.forEach(b => walk(b.body));
        }
      };
      walk(node.body);
    }
    const shared = new Map<string, string>();
    for (const n of m.order) for (const h of m.nodes[n].handlers) if (h.origin !== "node") shared.set(h.id, `${mq} (${h.origin}): ${h.on ? "on " + h.on.split(".").pop() : "when"}`);
    for (const [id, label] of shared) { th++; if (!cov.handlers.has(id)) handlers.push(label); }
  }
  const pct = (a: number, b: number) => (b ? Math.round(((b - a) / b) * 100) : 100);
  console.log(`\ncoverage: nodes ${pct(nodes.length, tn)}% · options ${pct(options.length, to)}% · handlers ${pct(handlers.length, th)}%`);
  if (nodes.length) console.log("  unreached nodes:\n    " + nodes.join("\n    "));
  if (options.length) console.log("  unchosen options:\n    " + options.join("\n    "));
  if (handlers.length) console.log("  unfired handlers:\n    " + handlers.join("\n    "));
}

function newProject(name?: string): number {
  if (!name) { console.error("usage: carto new NAME"); return 2; }
  if (existsSync(name)) { console.error(`'${name}' already exists`); return 1; }
  const dir = name;
  name = basename(dir);
  const files: Record<string, string> = {
    "carto.toml": `[project]\nname    = "${name}"\nversion = "0.1.0"\nsrc     = "src"\n\n[build]\nout     = "build/${name}.carto.json"\nentries = ["main.intro"]\nprofile = "strict"\n\n[locales]\nsource  = "en"\ntargets = []\ndir     = "locales"\n`,
    "src/cast.carto": `module cast\n\npub enum Mood = neutral | happy\n\n@display(name)\npub type Speaker\n    name: Text\n\n@say(speaker, text)\npub type Line\n    speaker: Speaker\n    text: Text\n    mood: Mood = neutral\n\npub data guide: Speaker = Speaker(name: "Guide")\n`,
    "src/main.carto": `module main\n\nimport cast.{Line, guide}\n\npub state\n    asked: Bool = false\n\npub map intro\n    node hello\n        guide: "Hello! Welcome to Carto."\n        -> menu\n\n    node menu\n        choice\n            > once "What is this?"\n                guide (happy): "A language for mapping flows."\n                set asked = true\n                -> menu\n            > "Bye." -> end\n`,
    "tests/main.carto": `import main.{intro, asked}\nimport cast.{Line, guide}\n\ntest "asking works"\n    start intro\n    expect beat Line(speaker: guide)\n    choose "What is this?"\n    expect asked\n    choose "Bye."\n    expect ended\n`,
    ".gitignore": "build/\n",
  };
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  console.log(`created ${dir}/ — try: cd ${dir} && carto test`);
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(code => { if (code !== undefined) process.exitCode = code; }, e => { console.error(`carto: ${(e as Error).message}`); process.exitCode = 1; });
}

import { readFileSync, readdirSync, existsSync, writeFileSync, mkdtempSync, rmSync, statSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IRProgram, Value } from "../ir.ts";
import { load, type Session, type StepResult } from "../runtime/session.ts";
import { canonicalJson } from "../util.ts";
import { compileProject } from "../compiler/project.ts";

interface ReplayLog { seed: string; root: string; args: Record<string, Value>; overrides: Record<string, Value>; inputs: Record<string, unknown>[]; queries: { name: string; args: Value[]; result: Value }[]; results: StepResult[] }

function applyInput(s: Session, inp: Record<string, unknown>): StepResult | null {
  switch (inp.op) {
    case "step": return s.step(inp.track as string | undefined);
    case "choose": return s.choose(inp.index as number, inp.track as string | undefined);
    case "send": return s.send(inp.event as string, (inp.payload ?? {}) as Record<string, Value>, inp.track as string | undefined);
    case "spawn": return s.spawn(inp.track as string, (inp.args ?? {}) as Record<string, Value>);
    case "stop": return s.stop(inp.track as string);
    case "set": s.set(inp.path as string, inp.value as Value); return null;
  }
  throw new Error(`Unknown input op '${String(inp.op)}'`);
}

export function replay(ir: IRProgram, log: ReplayLog): { ok: boolean; report: string[] } {
  const prog = load(ir);
  const queue = [...log.queries];
  const report: string[] = [];
  let diverged = false;
  const host = {
    query: (name: string, args: Value[]) => {
      const i = queue.findIndex(q => q.name === name && canonicalJson(q.args) === canonicalJson(args));
      if (i < 0) { report.push(`query ${name}(${JSON.stringify(args).slice(1, -1)}) was not recorded; using none`); diverged = true; return null; }
      return queue.splice(i, 1)[0].result;
    },
    action: () => { },
  };
  const s = prog.start(log.root, { host, seed: BigInt(log.seed), args: log.args, overrides: log.overrides });
  let ri = 0;
  for (const [k, inp] of log.inputs.entries()) {
    const r = applyInput(s, inp);
    if (!r) continue;
    const want = log.results[ri++];
    if (want && canonicalJson(want) !== canonicalJson(r)) {
      report.push(`input #${k + 1} ${JSON.stringify(inp)} diverged:`, `  recorded: ${canonicalJson(want).slice(0, 400)}`, `  now:      ${canonicalJson(r).slice(0, 400)}`);
      return { ok: false, report };
    }
  }
  if (!diverged) report.push(`replayed ${log.inputs.length} inputs with no divergence`);
  return { ok: !diverged, report };
}

export interface Script {
  root: string; seed: number | string; args?: Record<string, Value>;
  queries?: Record<string, [Value[], Value][]>;
  inputs: Record<string, unknown>[];
}

export function runScript(ir: IRProgram, script: Script): StepResult[] {
  const prog = load(ir);
  const host = {
    query: (name: string, args: Value[]) => {
      const rows = script.queries?.[name] ?? [];
      const hit = rows.find(([a]) => canonicalJson(a) === canonicalJson(args));
      if (!hit) throw new Error(`script has no result for query ${name}(${JSON.stringify(args)})`);
      return hit[1];
    },
    action: () => { },
  };
  let s = prog.start(script.root, { host, seed: BigInt(script.seed), args: script.args ?? {} });
  const results: StepResult[] = [{ pending: s.pending(), notices: [], ended: s.ended }];
  for (const inp of script.inputs) {
    if (inp.op === "save_restore") {
      const saved = s.save();
      s = prog.restore(saved, host).session;
      if (s.save() !== saved) throw new Error("save -> restore -> save is not stable");
      results.push({ pending: s.pending(), notices: [], ended: s.ended });
      continue;
    }
    const r = applyInput(s, inp);
    if (r) results.push(r);
  }
  return JSON.parse(canonicalJson(results));
}

export function conformance(dir: string, opts: { generate?: boolean } = {}): { passed: number; failed: { name: string; detail: string }[] } {
  const failed: { name: string; detail: string }[] = [];
  let passed = 0;
  for (const name of readdirSync(dir).sort()) {
    const c = join(dir, name);
    if (!statSync(c).isDirectory()) continue;
    try {
      if (opts.generate && existsSync(join(c, "src"))) {
        const tmp = mkdtempSync(join(tmpdir(), "carto-conf-"));
        cpSync(join(c, "src"), join(tmp, "src"), { recursive: true });
        const script0: Script = JSON.parse(readFileSync(join(c, "script.json"), "utf8"));
        writeFileSync(join(tmp, "carto.toml"), `[project]\nname = "${name}"\nversion = "1.0.0"\n[build]\nentries = ["${script0.root}"]\nprofile = "lenient"\n`);
        const out = compileProject(tmp);
        if (!out.ok || !out.ir) throw new Error("compile failed:\n" + out.diagnostics.map(d => `${d.code} ${d.message}`).join("\n"));
        writeFileSync(join(c, "ir.json"), JSON.stringify(out.ir, null, 1) + "\n");
        rmSync(tmp, { recursive: true, force: true });
      }
      const ir = JSON.parse(readFileSync(join(c, "ir.json"), "utf8"));
      const script: Script = JSON.parse(readFileSync(join(c, "script.json"), "utf8"));
      const got = runScript(ir, script);
      if (opts.generate) writeFileSync(join(c, "expected.json"), JSON.stringify(got, null, 1) + "\n");
      const want = JSON.parse(readFileSync(join(c, "expected.json"), "utf8"));
      if (canonicalJson(want) === canonicalJson(got)) passed++;
      else {
        const a = want as unknown[], b = got as unknown[];
        const i = a.findIndex((x, k) => canonicalJson(x) !== canonicalJson(b[k]));
        failed.push({ name, detail: `result #${i} differs:\n  expected ${canonicalJson(a[i]).slice(0, 300)}\n  got      ${canonicalJson(b[i]).slice(0, 300)}` });
      }
    } catch (e) {
      failed.push({ name, detail: (e as Error).message });
    }
  }
  return { passed, failed };
}

import type { IRProgram, Value } from "../ir.ts";
import { load, type Session, type Host } from "../runtime/session.ts";
import { RuntimeError, parseType, type RType } from "../runtime/values.ts";
import { defaultOfType } from "./testrunner.ts";
import { sha256 } from "../util.ts";

export interface Finding { kind: "runtime-error" | "stuck"; code?: string; message: string; path: string[] }
export interface ExploreResult { states: number; worlds: number; findings: Finding[]; unvisited: string[]; truncated: boolean }

function valuesForType(ir: IRProgram, t: RType): Value[] {
  switch (t.k) {
    case "opt": return [null, ...valuesForType(ir, t.inner)];
    case "prim":
      if (t.name === "Bool") return [false, true];
      if (t.name === "Int" || t.name === "Float") return [0];
      if (t.name === "String") return [""];
      return [null];
    case "named":
      if (ir.enums[t.name]) return ir.enums[t.name].variants.map(v => ({ $enum: t.name, v }));
      if (ir.tables) {
        const rows = Object.entries(ir.data).filter(([, d]) => d.type === t.name).map(([q]) => ({ $ref: q }));
        if (rows.length) return rows;
      }
      return [null];
    case "list": return [[]];
    case "map": return [{}];
  }
}

export function explore(ir: IRProgram, root: string, opts: { depth: number; maxStates?: number; args?: Record<string, Value>; maxWorlds?: number }): ExploreResult {
  const prog = load(ir);
  const maxStates = opts.maxStates ?? 20000;
  const queries = Object.entries(ir.externs).filter(([, x]) => x.kind === "query");
  let worlds: Record<string, Value>[] = [{}];
  for (const [q, x] of queries) {
    const vals = x.explore?.length ? x.explore : [defaultOfType(ir, x.returns!)];
    const next: Record<string, Value>[] = [];
    for (const w of worlds) for (const v of vals) next.push({ ...w, [q]: v });
    worlds = next.slice(0, opts.maxWorlds ?? 64);
  }
  const findings: Finding[] = [];
  const seenFinding = new Set<string>();
  const visited = new Set<string>();
  let states = 0;
  let truncated = false;
  const add = (f: Finding) => {
    const k = `${f.kind}|${f.code}|${f.message}`;
    if (seenFinding.has(k)) return;
    seenFinding.add(k);
    findings.push(f);
  };
  for (const world of worlds) {
    const host: Host = { query: n => world[n] ?? null, action: () => { } };
    const seen = new Set<string>();
    let s: Session;
    try {
      s = prog.start(root, { host, seed: 0, args: opts.args ?? {} });
    } catch (e) {
      if (e instanceof RuntimeError) { add({ kind: "runtime-error", code: e.code, message: e.message, path: ["start"] }); continue; }
      throw e;
    }
    const settle = (sess: Session) => {
      for (let g = 0; g < 10000; g++) {
        const p = sess.pending().find(o => o.kind === "node" || o.kind === "beat");
        if (!p) return;
        sess.step(p.track);
      }
    };
    const dfs = (save: string, path: string[], depth: number) => {
      if (states >= maxStates) { truncated = true; return; }
      const key = sha256(save.replace(/"rng":\{[^}]*\},/, ""));
      if (seen.has(key)) return;
      seen.add(key);
      states++;
      const sess = prog.restore(save, host).session;
      for (const n of Object.keys(sess.visitCount)) visited.add(n);
      if (sess.ended) return;
      const inputs: { label: string; run: (x: Session) => unknown }[] = [];
      for (const p of sess.pending()) {
        if (p.kind === "choices") p.options.forEach(o => { if (o.enabled) inputs.push({ label: `choose ${o.index} (${prog.render(o.label)}) in ${p.track}`, run: x => x.choose(o.index, p.track) }); });
        if (p.kind === "choices" || p.kind === "waiting") {
          for (const ev of p.kind === "waiting" ? p.events : sess.activeEvents(sess.track(p.track)!)) {
            const params = ir.events[ev].params;
            let payloads: Record<string, Value>[] = [{}];
            for (const prm of params) {
              const vals = valuesForType(ir, parseType(prm.type));
              const next: Record<string, Value>[] = [];
              for (const pl of payloads) for (const v of vals) next.push({ ...pl, [prm.name]: v });
              payloads = next.slice(0, 8);
            }
            for (const pl of payloads) inputs.push({ label: `send ${ev.split(".").pop()}${params.length ? JSON.stringify(pl) : ""} to ${p.track}`, run: x => x.send(ev, pl, p.track) });
          }
        }
      }
      const live = sess.pending();
      if (!inputs.length && live.some(p => p.kind === "waiting") && live.every(p => p.kind === "waiting" && !p.events.length && !p.until && !p.joining)) {
        add({ kind: "stuck", message: `No input can move the session: ${live.map(p => `${p.track} waiting at ${sess.tracks().find(t => t.id === p.track)?.node}`).join(", ")}`, path });
        return;
      }
      if (depth >= opts.depth) return;
      for (const inp of inputs) {
        const x = prog.restore(save, host).session;
        try {
          inp.run(x);
          settle(x);
        } catch (e) {
          if (e instanceof RuntimeError) { add({ kind: "runtime-error", code: e.code, message: e.message, path: [...path, inp.label] }); continue; }
          throw e;
        }
        dfs(x.save(), [...path, inp.label], depth + 1);
      }
    };
    try { settle(s); } catch (e) {
      if (e instanceof RuntimeError) { add({ kind: "runtime-error", code: e.code, message: e.message, path: [] }); continue; }
      throw e;
    }
    dfs(s.save(), [], 0);
  }
  const unvisited: string[] = [];
  for (const [mq, m] of Object.entries(ir.maps)) for (const n of m.order) if (!visited.has(`${mq}.${n}`)) unvisited.push(`${mq}.${n}`);
  return { states, worlds: worlds.length, findings, unvisited, truncated };
}

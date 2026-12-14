import type { IRExpr, IRProgram, Value } from "../ir.ts";
import type { TestIR, TestStep, Pattern } from "../compiler/check.ts";
import { load, type Program, type Session, type StepResult, type Notice } from "../runtime/session.ts";
import { evaluate, type EvalHost } from "../runtime/eval.ts";
import { deepEqual, isObj, isRef, deref, RuntimeError } from "../runtime/values.ts";
import { globToRegex } from "../util.ts";
import type { Pos } from "../util.ts";

export interface TestOutcome { name: string; file: string; pos: Pos; ok: boolean; message?: string; failPos?: Pos }
export interface Coverage { nodes: Set<string>; handlers: Set<string>; options: Set<string> }

class Fail extends Error { pos: Pos; constructor(msg: string, pos: Pos) { super(msg); this.pos = pos; } }

export function runTests(ir: IRProgram, tests: TestIR[], filter?: string): { results: TestOutcome[]; coverage: Coverage } {
  const prog = load(ir);
  const coverage: Coverage = { nodes: new Set(), handlers: new Set(), options: new Set() };
  const results: TestOutcome[] = [];
  for (const t of tests) {
    if (filter && !t.name.includes(filter)) continue;
    try {
      runOne(prog, t, coverage);
      results.push({ name: t.name, file: t.file, pos: t.pos, ok: true });
    } catch (e) {
      if (e instanceof Fail) results.push({ name: t.name, file: t.file, pos: t.pos, ok: false, message: e.message, failPos: e.pos });
      else if (e instanceof RuntimeError) results.push({ name: t.name, file: t.file, pos: t.pos, ok: false, message: `runtime error ${e.message}` });
      else results.push({ name: t.name, file: t.file, pos: t.pos, ok: false, message: String((e as Error).stack ?? e) });
    }
  }
  return { results, coverage };
}

interface Recorded { beats: { track: string; type: string; value: Record<string, Value> }[]; actions: { name: string; args: Value[] }[]; raised: Notice[]; rejected: boolean; ended: Value | undefined; hasEnded: boolean }

function runOne(prog: Program, t: TestIR, cov: Coverage) {
  const ir = prog.ir;
  const mocks: { query: string; patterns: Pattern[]; value: IRExpr }[] = [];
  let s: Session | null = null;
  let rec: Recorded = fresh();
  let current: TestStep = t.steps[0];
  const constHost: EvalHost = {
    prog: ir,
    getVar: n => { if (!s) throw new Fail("state is not available before 'start'", current.pos); return s.get(n); },
    getLocal: n => { throw new Fail(`'${n}' is not available in tests`, current.pos); },
    query: (n, a) => hostQuery(n, a),
    rng: () => { if (!s) throw new Fail("randomness is not available before 'start'", current.pos); return s.rng; },
    builtin: (n, a) => { if (!s) throw new Fail(`${n}() is not available before 'start'`, current.pos); return s.builtin(n, a, s.track("main") ?? null); },
  };
  const ev = (e: IRExpr) => evaluate(e, constHost);
  const hostQuery = (name: string, args: Value[]): Value => {
    for (let i = mocks.length - 1; i >= 0; i--) {
      const m = mocks[i];
      if (m.query !== name) continue;
      if (m.patterns.every((p, k) => p === "_" || deepEqual(ir, ev(p), args[k]))) return ev(m.value);
    }
    return defaultFor(ir, name);
  };
  const host = {
    query: hostQuery,
    action: (name: string, args: Value[]) => { rec.actions.push({ name, args }); },
  };
  const absorb = (r: StepResult) => {
    for (const n of r.notices) {
      if (n.kind === "rejected") rec.rejected = true;
      if (n.kind === "raised") rec.raised.push(n);
      if (n.kind === "trackEnded" && n.track === "main") { rec.hasEnded = true; rec.ended = n.value; }
    }
  };
  const advance = () => {
    for (let guard = 0; guard < 100000; guard++) {
      const p = s!.pending().find(o => o.kind === "node" || o.kind === "beat");
      if (!p) return;
      if (p.kind === "beat") rec.beats.push({ track: p.track, type: p.type, value: p.value });
      absorb(s!.step(p.track));
    }
    throw new Fail("The session never stopped advancing (infinite flow without input?)", current.pos);
  };
  const input = (f: () => StepResult) => {
    if (!s) throw new Fail("No session: use 'start' first", current.pos);
    rec = fresh();
    absorb(f());
    advance();
  };
  const render = (v: Value) => prog.render(v);
  const trackId = (tr: unknown): string => {
    if (!tr) return "main";
    const x = tr as { track: string; key: IRExpr | null | "*" };
    if (x.track === "main") return "main";
    if (x.key && x.key !== "*") return `${x.track}[${ev(x.key)}]`;
    return x.track;
  };
  const choices = (tr: unknown) => {
    const id = trackId(tr);
    const p = s!.pending().find(o => o.track === id);
    if (!p || p.kind !== "choices") throw new Fail(`Track '${id}' has no pending choice (it is at ${p ? p.kind : "nothing"})`, current.pos);
    return p.options;
  };
  const matchVal = (pat: Value, actual: Value): boolean => {
    if (isObj(pat) && ("$text" in pat || "$raw" in pat)) {
      const want = render(pat);
      const got = isObj(actual) || typeof actual === "string" ? render(actual) : String(actual);
      return globToRegex(want).test(got);
    }
    if (isRef(pat) && isObj(actual) && !isRef(actual)) return deepEqual(ir, deref(ir, pat), actual);
    return deepEqual(ir, pat, actual);
  };

  for (const st of t.steps) {
    current = st;
    switch (st.k) {
      case "mock": mocks.push({ query: st.query as string, patterns: st.patterns as Pattern[], value: st.value as IRExpr }); break;
      case "start": {
        const args: Record<string, Value> = {};
        for (const [k, e] of Object.entries(st.args as Record<string, IRExpr>)) args[k] = ev(e);
        const overrides: Record<string, Value> = {};
        for (const [k, e] of Object.entries(st.overrides as Record<string, IRExpr>)) overrides[k] = ev(e);
        const seed = st.seed ? ev(st.seed as IRExpr) as number : 0;
        rec = fresh();
        s = prog.start(st.map as string, { host, args, overrides, seed });
        s.onAction = (n, a) => { void n; void a; };
        s.onVisit = n => cov.nodes.add(n);
        s.onHandler = id => cov.handlers.add(id);
        s.onOption = k => cov.options.add(k);
        for (const n of Object.keys(s.visitCount)) cov.nodes.add(n);
        advance();
        break;
      }
      case "choose": {
        const id = trackId(st.track);
        const opts = choices(st.track);
        let idx: number;
        if (st.index !== undefined) idx = st.index as number;
        else {
          const re = globToRegex(st.label as string);
          idx = opts.findIndex(o => re.test(render(o.label)));
          if (idx < 0) throw new Fail(`No option matches "${st.label}" (options: ${opts.map(o => JSON.stringify(render(o.label))).join(", ")})`, st.pos);
        }
        const o = opts[idx];
        if (!o) throw new Fail(`Option ${idx} does not exist`, st.pos);
        if (!o.enabled) throw new Fail(`Option "${render(o.label)}" is disabled${o.reason ? ` (${render(o.reason)})` : ""}`, st.pos);
        input(() => s!.choose(idx, id));
        break;
      }
      case "send": {
        const args: Record<string, Value> = {};
        for (const [k, e] of Object.entries(st.args as Record<string, IRExpr>)) args[k] = ev(e);
        input(() => s!.send(st.event as string, args, st.track ? trackId(st.track) : undefined));
        if (rec.rejected) throw new Fail(`Event '${st.event}' was rejected`, st.pos);
        break;
      }
      case "spawn": {
        const args: Record<string, Value> = {};
        for (const [k, e] of Object.entries(st.args as Record<string, IRExpr>)) args[k] = ev(e);
        input(() => s!.spawn(trackId(st.track), args));
        if (rec.rejected) throw new Fail(`Spawning '${trackId(st.track)}' was rejected`, st.pos);
        break;
      }
      case "stop": {
        const x = st.track as { track: string; key: unknown };
        if (x.key === "*") { for (const tr of s!.tracks().filter(tr => tr.id.startsWith(x.track + "["))) input(() => s!.stop(tr.id)); }
        else input(() => s!.stop(trackId(st.track)));
        break;
      }
      case "step": input(() => s!.step(trackId(st.track))); break;
      case "expect_beat": {
        const tid = st.track ? trackId(st.track) : null;
        const fields = st.fields as Record<string, IRExpr>;
        const want: Record<string, Value> = {};
        for (const [k, e] of Object.entries(fields)) want[k] = ev(e);
        const found = rec.beats.some(b => b.type === st.type && (!tid || b.track === tid) && Object.entries(want).every(([k, v]) => matchVal(v, b.value[k])));
        if (!found) {
          const seen = rec.beats.map(b => `${b.type.split(".").pop()}(${Object.entries(b.value).filter(([k]) => k !== "$type").map(([k, v]) => `${k}: ${short(prog, v)}`).join(", ")})`);
          throw new Fail(`No matching ${String(st.type).split(".").pop()} beat since the last input. Beats: ${seen.length ? seen.join("; ") : "none"}`, st.pos);
        }
        break;
      }
      case "expect_choices": {
        const opts = choices(st.track);
        const labels = opts.map(o => render(o.label));
        const want = st.labels as string[];
        const ok = labels.length === want.length && want.every((w, i) => globToRegex(w).test(labels[i]));
        if (!ok) throw new Fail(`Expected choices ${JSON.stringify(want)}, found ${JSON.stringify(labels)}`, st.pos);
        break;
      }
      case "expect_choice": {
        const opts = choices(st.track);
        const re = globToRegex(st.label as string);
        const o = opts.find(o => re.test(render(o.label)));
        if (!o) throw new Fail(`No visible option matches "${st.label}" (options: ${opts.map(o => JSON.stringify(render(o.label))).join(", ")})`, st.pos);
        if (st.disabled && o.enabled) throw new Fail(`Option "${render(o.label)}" is enabled, expected disabled`, st.pos);
        if (!st.disabled && !o.enabled) throw new Fail(`Option "${render(o.label)}" is disabled`, st.pos);
        break;
      }
      case "expect_at": {
        const id = trackId(st.track);
        const tr = s!.tracks().find(x => x.id === id);
        if (!tr) throw new Fail(`Track '${id}' is not running`, st.pos);
        const want = st.node as string;
        const full = `${tr.map}.${tr.node}`;
        if (!(tr.node === want || full === want || full.endsWith("." + want))) throw new Fail(`Expected ${id} at '${want}', but it is at '${tr.node}'`, st.pos);
        break;
      }
      case "expect_action": {
        const pats = st.patterns as Pattern[];
        const ok = rec.actions.some(a => a.name === st.action && pats.every((p, k) => p === "_" || matchVal(ev(p), a.args[k])));
        if (!ok) throw new Fail(`Action ${String(st.action).split(".").pop()} was not called as expected since the last input (calls: ${rec.actions.map(a => `${a.name.split(".").pop()}(${a.args.map(x => short(prog, x)).join(", ")})`).join("; ") || "none"})`, st.pos);
        break;
      }
      case "expect_ended": {
        if (!s!.ended) throw new Fail("The session has not ended", st.pos);
        if (st.value) {
          const want = ev(st.value as IRExpr);
          if (!matchVal(want, rec.ended ?? null)) throw new Fail(`The session ended with ${short(prog, rec.ended ?? null)}, expected ${short(prog, want)}`, st.pos);
        }
        break;
      }
      case "expect_rejected": if (!rec.rejected) throw new Fail("The last input was not rejected", st.pos); break;
      case "expect_running": {
        const id = trackId(st.track);
        const x = st.track as { track: string; key: unknown };
        const running = x.key === null && ir.tracks[x.track]?.keyed ? s!.tracks().some(tr => tr.id.startsWith(x.track + "[")) : !!s!.tracks().find(tr => tr.id === id);
        if (running === !!st.not) throw new Fail(`Track '${id}' is ${running ? "" : "not "}running`, st.pos);
        break;
      }
      case "expect_raised": {
        const pats = st.patterns as Record<string, Pattern> | undefined;
        const ok = rec.raised.some(n => n.kind === "raised" && n.event === st.event && (!pats || Object.entries(pats).every(([k, p]) => p === "_" || matchVal(ev(p), n.args[k]))));
        if (!ok) throw new Fail(`Event ${String(st.event).split(".").pop()} was not raised since the last input`, st.pos);
        break;
      }
      case "expect_expr": {
        if (!s) throw new Fail("No session: use 'start' first", st.pos);
        const v = ev(st.expr as IRExpr);
        if (v !== true) throw new Fail(`Expectation failed: ${describeExpr(st.expr as IRExpr, ev, prog)}`, st.pos);
        break;
      }
    }
  }
}

export function defaultFor(ir: IRProgram, query: string): Value {
  const d = ir.externs[query];
  if (d?.explore?.length) return d.explore[0];
  return defaultOfType(ir, d?.returns ?? "Any");
}

export function defaultOfType(ir: IRProgram, type: string): Value {
  if (type.endsWith("?")) return null;
  if (type === "Bool") return false;
  if (type === "Int" || type === "Float") return 0;
  if (type === "String") return "";
  if (type.startsWith("List<")) return [];
  if (type.startsWith("Map<")) return {};
  if (ir.enums[type]) return { $enum: type, v: ir.enums[type].variants[0] };
  return null;
}

function fresh(): Recorded { return { beats: [], actions: [], raised: [], rejected: false, ended: undefined, hasEnded: false }; }

function short(prog: Program, v: Value): string {
  if (isObj(v) && ("$text" in v || "$raw" in v)) return JSON.stringify(prog.render(v));
  if (isRef(v)) return v.$ref.split(".").pop()!;
  if (isObj(v) && "$enum" in v) return String(v.v);
  return JSON.stringify(v);
}

function describeExpr(e: IRExpr, ev: (e: IRExpr) => Value, prog: Program): string {
  if ("op" in e && e.args.length === 2) {
    try { return `${short(prog, ev(e.args[0]))} ${e.op} ${short(prog, ev(e.args[1]))}`; } catch { /* fallthrough */ }
  }
  return "expression is false";
}

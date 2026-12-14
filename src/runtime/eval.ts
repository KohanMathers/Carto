import type { IRArg, IRExpr, IRProgram, Value } from "../ir.ts";
import type { Rng } from "./rng.ts";
import {
  RuntimeError, checkInt, conforms, deepEqual, deref, isEnum, isObj, isRecord, isRef, isText, type VObj,
} from "./values.ts";

export interface EvalHost {
  prog: IRProgram;
  getVar(name: string): Value;
  getLocal(name: string): Value;
  query(name: string, args: Value[]): Value;
  rng(): Rng;
  builtin(name: string, args: IRArg[]): Value;
  old?(name: string): Value;
}

export function evaluate(e: IRExpr, h: EvalHost): Value {
  if ("lit" in e) return e.lit;
  if ("var" in e) return h.getVar(e.var);
  if ("local" in e) return h.getLocal(e.local);
  if ("get" in e) {
    const o = evaluate(e.get[0], h);
    if (o === null) {
      if (e.opt) return null;
      throw new RuntimeError("R0403", `Field '${e.get[1]}' of none`);
    }
    return getField(h.prog, o, e.get[1]);
  }
  if ("idx" in e) {
    const o = evaluate(e.idx[0], h);
    const k = evaluate(e.idx[1], h);
    if (o === null && e.opt) return null;
    return index(h.prog, o, k);
  }
  if ("op" in e) return evalOp(e, h);
  if ("fn" in e) return evalFn(e.fn, e.args, h);
  if ("query" in e) return h.query(e.query, e.args.map(a => evaluate(a, h)));
  if ("text" in e) {
    const args: VObj = {};
    for (const [k, v] of Object.entries(e.args)) args[k] = evaluate(v, h);
    return { $text: e.text, args };
  }
  if ("strfmt" in e) return e.strfmt.map(p => displayPlain(h.prog, evaluate(p, h))).join("");
  if ("rec" in e) {
    const out: VObj = { $type: e.rec };
    const t = h.prog.types[e.rec];
    for (const [k, v] of Object.entries(e.fields)) out[k] = evaluate(v, h);
    if (t) {
      for (const f of t.fields) {
        if (!(f.name in out) && f.default !== undefined) out[f.name] = f.default;
        if (f.range && typeof out[f.name] === "number") out[f.name] = applyRange(out[f.name] as number, f.range, !!f.clamp, `${e.rec}.${f.name}`);
      }
    }
    return out;
  }
  if ("ref" in e) return { $ref: e.ref };
  if ("table" in e) {
    const t = h.prog.tables[e.table];
    if (!t) throw new RuntimeError("R0403", `Unknown table ${e.table}`);
    const out: VObj = {};
    for (const id of t.rows) out[id] = { $ref: `${e.table}.${id}` };
    return out;
  }
  if ("cond" in e) return evaluate(e.cond[0], h) === true ? evaluate(e.cond[1], h) : evaluate(e.cond[2], h);
  if ("list" in e) return e.list.map(x => evaluate(x, h));
  if ("map" in e) {
    const out: VObj = {};
    for (const [k, v] of e.map) out[String(evaluate(k, h))] = evaluate(v, h);
    return out;
  }
  if ("as" in e) {
    const v = evaluate(e.as, h);
    if (!conforms(h.prog, v, e.type)) throw new RuntimeError("R0403", `Value is not a ${e.type}`);
    return v;
  }
  if ("old" in e) {
    if (!h.old) throw new RuntimeError("R0403", "'old' is only available in migrate blocks");
    return h.old(e.old);
  }
  throw new RuntimeError("R0403", `Unknown expression ${JSON.stringify(e)}`);
}

export function applyRange(n: number, range: [number, number], clamp: boolean, what: string): number {
  if (n < range[0] || n > range[1]) {
    if (clamp) return Math.min(range[1], Math.max(range[0], n));
    throw new RuntimeError("R0402", `${what} = ${n} is outside ${range[0]}..${range[1]}`);
  }
  return n;
}

export function getField(prog: IRProgram, o: Value, name: string): Value {
  if (isRef(o)) o = deref(prog, o);
  if (isObj(o)) {
    if (name in o) return o[name];
    if (isRecord(o)) {
      const t = prog.types[String(o.$type)];
      const f = t?.fields.find(f => f.name === name);
      if (f && f.default !== undefined) return f.default;
    }
  }
  throw new RuntimeError("R0403", `No field '${name}'`);
}

function index(prog: IRProgram, o: Value, k: Value): Value {
  if (isRef(o)) o = deref(prog, o);
  if (Array.isArray(o)) {
    if (typeof k !== "number" || !Number.isInteger(k)) throw new RuntimeError("R0403", "List index must be an Int");
    const i = k < 0 ? o.length + k : k;
    if (i < 0 || i >= o.length) throw new RuntimeError("R0407", `List index ${k} out of range (length ${o.length})`);
    return o[i];
  }
  if (typeof o === "string") {
    if (typeof k !== "number") throw new RuntimeError("R0403", "String index must be an Int");
    const i = k < 0 ? o.length + k : k;
    if (i < 0 || i >= o.length) throw new RuntimeError("R0407", `String index ${k} out of range`);
    return o[i];
  }
  if (isObj(o)) {
    const key = String(k);
    if (!(key in o)) throw new RuntimeError("R0407", `Missing key ${JSON.stringify(key)}`);
    return o[key];
  }
  throw new RuntimeError("R0403", "Value cannot be indexed");
}

function num(v: Value): number {
  if (typeof v !== "number") throw new RuntimeError("R0403", `Expected a number, got ${JSON.stringify(v)}`);
  return v;
}

function evalOp(e: { op: string; args: IRExpr[]; t?: string }, h: EvalHost): Value {
  const { op, args } = e;
  if (op === "and") return evaluate(args[0], h) === true && evaluate(args[1], h) === true;
  if (op === "or") return evaluate(args[0], h) === true || evaluate(args[1], h) === true;
  if (op === "??") { const a = evaluate(args[0], h); return a === null ? evaluate(args[1], h) : a; }
  if (op === "not") return evaluate(args[0], h) !== true;
  if (op === "neg") {
    const a = num(evaluate(args[0], h));
    return e.t === "Int" ? checkInt(-a) : -a;
  }
  const a = evaluate(args[0], h);
  const b = evaluate(args[1], h);
  switch (op) {
    case "+":
      if (e.t === "String" || typeof a === "string") return String(a) + String(b);
      if (e.t === "List" || Array.isArray(a)) return [...(a as Value[]), ...(b as Value[])];
      return e.t === "Int" ? checkInt(num(a) + num(b)) : num(a) + num(b);
    case "-": return e.t === "Int" ? checkInt(num(a) - num(b)) : num(a) - num(b);
    case "*": return e.t === "Int" ? checkInt(num(a) * num(b)) : num(a) * num(b);
    case "/": {
      if (num(b) === 0) throw new RuntimeError("R0404", "Division by zero");
      return e.t === "Int" ? checkInt(Math.trunc(num(a) / num(b))) : num(a) / num(b);
    }
    case "%": {
      if (num(b) === 0) throw new RuntimeError("R0404", "Division by zero");
      return e.t === "Int" ? checkInt(num(a) % num(b)) : num(a) % num(b);
    }
    case "==": return deepEqual(h.prog, a, b);
    case "!=": return !deepEqual(h.prog, a, b);
    case "<": return (a as number) < (b as number);
    case "<=": return (a as number) <= (b as number);
    case ">": return (a as number) > (b as number);
    case ">=": return (a as number) >= (b as number);
    case "in": return contains(h.prog, b, a);
    case "not in": return !contains(h.prog, b, a);
  }
  throw new RuntimeError("R0403", `Unknown operator ${op}`);
}

function contains(prog: IRProgram, coll: Value, x: Value): boolean {
  if (isRef(coll)) coll = deref(prog, coll);
  if (Array.isArray(coll)) return coll.some(y => deepEqual(prog, x, y));
  if (typeof coll === "string") return typeof x === "string" && coll.includes(x);
  if (isObj(coll)) return typeof x === "string" && x in coll;
  return false;
}

function roundHalfAway(x: number) { return Math.sign(x) * Math.round(Math.abs(x)); }

function evalFn(name: string, rawArgs: IRArg[], h: EvalHost): Value {
  switch (name) {
    case "visits": case "visited": case "turns_since": case "depth": case "entered_via":
    case "running": case "running_keys": case "current_track":
      return h.builtin(name, rawArgs);
  }
  const args = rawArgs.map(a => evaluate(a as IRExpr, h));
  const a0 = args[0];
  switch (name) {
    case "len": {
      const v = isRef(a0) ? deref(h.prog, a0) : a0;
      if (typeof v === "string") return [...v].length;
      if (Array.isArray(v)) return v.length;
      if (isObj(v)) return Object.keys(v).length;
      throw new RuntimeError("R0403", "len() of a non-collection");
    }
    case "min": return Math.min(num(a0), num(args[1]));
    case "max": return Math.max(num(a0), num(args[1]));
    case "clamp": return Math.min(num(args[2]), Math.max(num(args[1]), num(a0)));
    case "abs": return Math.abs(num(a0));
    case "floor": return checkInt(Math.floor(num(a0)));
    case "ceil": return checkInt(Math.ceil(num(a0)));
    case "round": return checkInt(roundHalfAway(num(a0)));
    case "int": {
      if (typeof a0 === "number") return checkInt(Math.trunc(a0));
      if (typeof a0 === "boolean") return a0 ? 1 : 0;
      if (typeof a0 === "string") {
        const n = Number(a0.trim());
        if (a0.trim() === "" || !Number.isFinite(n)) throw new RuntimeError("R0403", `int(${JSON.stringify(a0)}) is not a number`);
        return checkInt(Math.trunc(n));
      }
      throw new RuntimeError("R0403", "int() of a non-number");
    }
    case "float": {
      if (typeof a0 === "number") return a0;
      if (typeof a0 === "string") {
        const n = Number(a0.trim());
        if (a0.trim() === "" || Number.isNaN(n)) throw new RuntimeError("R0403", `float(${JSON.stringify(a0)}) is not a number`);
        return n;
      }
      throw new RuntimeError("R0403", "float() of a non-number");
    }
    case "str": return displayPlain(h.prog, a0);
    case "contains": return contains(h.prog, a0, args[1]);
    case "keys": { const v = isRef(a0) ? deref(h.prog, a0) : a0; return isObj(v) ? Object.keys(v) : []; }
    case "values": { const v = isRef(a0) ? deref(h.prog, a0) : a0; return isObj(v) ? Object.values(v) : []; }
    case "any": return (a0 as Value[]).some(x => x === true);
    case "all": return (a0 as Value[]).every(x => x === true);
    case "random_int": return h.rng().randomInt(num(a0), num(args[1]));
    case "chance": return h.rng().chance(num(a0));
    case "pick": {
      const l = a0 as Value[];
      if (!l.length) throw new RuntimeError("R0406", "pick() from an empty list");
      return l[h.rng().bounded(l.length)];
    }
    case "raw": return { $raw: String(a0) };
  }
  throw new RuntimeError("R0403", `Unknown function ${name}`);
}

export function displayPlain(prog: IRProgram, v: Value): string {
  if (v === null) return "none";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return "[" + v.map(x => displayPlain(prog, x)).join(", ") + "]";
  if (isEnum(v)) return v.v;
  if (isRef(v)) return v.$ref;
  if (isText(v)) return isObj(v) && "$raw" in v ? String(v.$raw) : String((v as VObj).$text);
  if (isRecord(v)) {
    const t = prog.types[String(v.$type)];
    if (t?.attrs.display && t.attrs.display in v) return displayPlain(prog, v[t.attrs.display]);
    return String(v.$type);
  }
  return JSON.stringify(v);
}

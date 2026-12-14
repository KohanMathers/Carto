import type { IRProgram, Value } from "../ir.ts";

export class RuntimeError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export const INT_MAX = 2 ** 53 - 1;

export function checkInt(n: number): number {
  if (!Number.isFinite(n) || Math.abs(n) > INT_MAX) throw new RuntimeError("R0401", `Integer overflow (${n})`);
  return n === 0 ? 0 : n;
}

export type VObj = { [k: string]: Value };
export const isObj = (v: Value): v is VObj => typeof v === "object" && v !== null && !Array.isArray(v);
export const isRef = (v: Value): v is { $ref: string } => isObj(v) && typeof v.$ref === "string";
export const isText = (v: Value): boolean => isObj(v) && ("$text" in v || "$raw" in v);
export const isEnum = (v: Value): v is { $enum: string; v: string } => isObj(v) && typeof v.$enum === "string";
export const isRecord = (v: Value): v is VObj => isObj(v) && typeof v.$type === "string";

export function deref(prog: IRProgram, v: Value): Value {
  let guard = 0;
  while (isRef(v)) {
    const d = prog.data[v.$ref];
    if (!d) throw new RuntimeError("R0403", `Unknown data reference ${v.$ref}`);
    v = d.value;
    if (++guard > 64) throw new RuntimeError("R0403", "Reference cycle");
  }
  return v;
}

export function deepEqual(prog: IRProgram, a: Value, b: Value): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (isRef(a) && isRef(b)) return a.$ref === b.$ref;
  if (isRef(a)) a = deref(prog, a);
  if (isRef(b)) b = deref(prog, b);
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(prog, x, b[i]));
  }
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every(k => k in b && deepEqual(prog, a[k], b[k]));
  }
  return false;
}

export type RType =
  | { k: "prim"; name: "Bool" | "Int" | "Float" | "String" | "Text" | "Any" | "None" }
  | { k: "list"; el: RType }
  | { k: "map"; val: RType }
  | { k: "opt"; inner: RType }
  | { k: "named"; name: string; args: RType[] };

const typeCache = new Map<string, RType>();

export function parseType(s: string): RType {
  const c = typeCache.get(s);
  if (c) return c;
  let i = 0;
  const parse = (): RType => {
    let j = i;
    while (j < s.length && /[A-Za-z0-9_.]/.test(s[j])) j++;
    const name = s.slice(i, j);
    i = j;
    const args: RType[] = [];
    if (s[i] === "<") {
      i++;
      for (; ;) {
        args.push(parse());
        if (s[i] === ",") { i++; while (s[i] === " ") i++; continue; }
        break;
      }
      i++;
    }
    let t: RType;
    if (name === "List") t = { k: "list", el: args[0] };
    else if (name === "Map") t = { k: "map", val: args[1] };
    else if (["Bool", "Int", "Float", "String", "Text", "Any", "None"].includes(name)) t = { k: "prim", name: name as "Int" };
    else t = { k: "named", name, args };
    while (s[i] === "?") { i++; t = { k: "opt", inner: t }; }
    return t;
  };
  const t = parse();
  typeCache.set(s, t);
  return t;
}

export function conforms(prog: IRProgram, v: Value, type: string | RType): boolean {
  const t = typeof type === "string" ? parseType(type) : type;
  switch (t.k) {
    case "opt": return v === null || conforms(prog, v, t.inner);
    case "prim":
      switch (t.name) {
        case "Any": return true;
        case "None": return v === null;
        case "Bool": return typeof v === "boolean";
        case "Int": return typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= INT_MAX;
        case "Float": return typeof v === "number";
        case "String": return typeof v === "string";
        case "Text": return typeof v === "string" || isText(v);
      }
      return false;
    case "list": return Array.isArray(v) && v.every(x => conforms(prog, x, t.el));
    case "map": return isObj(v) && !isRecord(v) && !isRef(v) && (Object.values(v) as Value[]).every(x => conforms(prog, x, t.val));
    case "named": {
      if (prog.enums[t.name]) {
        if (isEnum(v)) return v.$enum === t.name && prog.enums[t.name].variants.includes(v.v);
        return typeof v === "string" && prog.enums[t.name].variants.includes(v);
      }
      const rt = prog.types[t.name];
      if (!rt) return false;
      if (isRef(v)) { const d = prog.data[v.$ref]; return !!d && d.type === t.name; }
      if (!isRecord(v) || v.$type !== t.name) return false;
      const sub = new Map<string, RType>();
      (rt.params ?? []).forEach((p, idx) => sub.set(p, t.args[idx] ?? { k: "prim", name: "Any" }));
      return rt.fields.every(f => {
        if (!(f.name in v)) return false;
        const ft = substType(parseType(f.type), sub);
        return conforms(prog, v[f.name], ft);
      });
    }
  }
}

function substType(t: RType, sub: Map<string, RType>): RType {
  switch (t.k) {
    case "named": return sub.get(t.name) ?? { ...t, args: t.args.map(a => substType(a, sub)) };
    case "list": return { k: "list", el: substType(t.el, sub) };
    case "map": return { k: "map", val: substType(t.val, sub) };
    case "opt": return { k: "opt", inner: substType(t.inner, sub) };
    default: return t;
  }
}

export function normalizeInput(prog: IRProgram, v: Value, type: string | RType): Value {
  const t = typeof type === "string" ? parseType(type) : type;
  if (v === null || v === undefined) return null;
  switch (t.k) {
    case "opt": return normalizeInput(prog, v, t.inner);
    case "list": return Array.isArray(v) ? v.map(x => normalizeInput(prog, x, t.el)) : v;
    case "map": return isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, normalizeInput(prog, x, t.val)])) : v;
    case "named": {
      if (prog.enums[t.name] && typeof v === "string") return { $enum: t.name, v };
      const rt = prog.types[t.name];
      if (rt && isObj(v) && !isRef(v)) {
        const out: VObj = { $type: t.name };
        for (const f of rt.fields) {
          if (f.name in v) out[f.name] = normalizeInput(prog, v[f.name], f.type);
          else if (f.default !== undefined) out[f.name] = f.default;
        }
        return out;
      }
      return v;
    }
    default: return v;
  }
}

export function typeOfValueName(v: Value): string {
  if (v === null) return "none";
  if (Array.isArray(v)) return "list";
  if (isRef(v)) return `ref ${v.$ref}`;
  if (isRecord(v)) return String(v.$type);
  if (isEnum(v)) return v.$enum;
  return typeof v;
}

import { CompileError, Diagnostics, canonicalJson, sha256, shortHash, type Pos } from "../util.ts";
import type * as A from "./ast.ts";
import type { IRExpr, IRHandler, IRMap, IRNode, IRPlace, IRProgram, IRTarget, Op, Value, IRChoiceOption, IRArg } from "../ir.ts";
import { T, type Ty, tyStr, tyShow, tyEq, assignable, isNumeric, unOpt, substTy, unify } from "./types.ts";
import { evaluate, type EvalHost } from "../runtime/eval.ts";
import { RuntimeError } from "../runtime/values.ts";
import { escapeMsg } from "../runtime/icu.ts";

export interface Mod {
  name: string; file: string; ast: A.FileAst; isTest: boolean;
  syms: Map<string, Sym>;
  imports: Map<string, { target: Sym | { kind: "module"; mod: Mod }; pos: Pos; used: boolean }>;
}

interface P { name: string; ty: Ty; def?: A.Expr; pos: Pos }
interface FieldInfo { name: string; ty: Ty; def?: Value; range?: [number, number]; clamp: boolean; pos: Pos }

type SymBase = { q: string; mod: Mod; pos: Pos; pub: boolean; name: string; deprecated?: string };
export type Sym =
  | SymBase & { kind: "type"; decl: Extract<A.Decl, { k: "type" }>; fields?: FieldInfo[]; params: string[]; attrs: { say?: [string, string]; choice?: string; display?: string }; busy?: boolean }
  | SymBase & { kind: "enum"; decl: Extract<A.Decl, { k: "enum" }>; variants: string[] }
  | SymBase & { kind: "data"; ty?: Ty; value?: Value; status: number; build: () => { ir: IRExpr; ty: Ty } }
  | SymBase & { kind: "table"; decl: Extract<A.Decl, { k: "table" }>; rowTy?: Ty; rows: Map<string, Sym & { kind: "data" }> }
  | SymBase & { kind: "state"; v: A.VarDecl; ty?: Ty; mut: boolean; shared: boolean; clamp: boolean; range?: [number, number]; init?: Value; status: number }
  | SymBase & { kind: "const"; decl: Extract<A.Decl, { k: "const" }>; ty?: Ty; value?: Value; status: number }
  | SymBase & { kind: "fn"; decl: Extract<A.Decl, { k: "fn" }>; params?: P[]; ret?: Ty; inlining: number }
  | SymBase & { kind: "extern"; decl: Extract<A.Decl, { k: "extern" }>; ext: "query" | "action"; params?: P[]; ret?: Ty }
  | SymBase & { kind: "event"; decl: Extract<A.Decl, { k: "event" }>; params?: P[]; exclusive: boolean }
  | SymBase & { kind: "track"; decl: Extract<A.Decl, { k: "track" }>; keyed: boolean; map?: Sym & { kind: "map" }; background: boolean; priority: number }
  | SymBase & { kind: "map"; decl: Extract<A.Decl, { k: "map" }>; params?: P[]; ret?: Ty | null; st?: MapStruct; compiling?: boolean }
  | SymBase & { kind: "template"; decl: Extract<A.Decl, { k: "template" }> };

type MapSym = Sym & { kind: "map" };
type TypeSym = Sym & { kind: "type" };
type StateSym = Sym & { kind: "state" };
type TrackSym = Sym & { kind: "track" };
type EventSym = Sym & { kind: "event" };

interface ExpCtx {
  tmpl: Sym & { kind: "template" };
  prefix: string;
  args: Map<string, TArg>;
  typeArgs: Map<string, Ty>;
  host: ExpCtx | null;
  locals: Set<string>;
  nodes: Set<string>;
}
type TArg =
  | { k: "expr"; expr: A.Expr; ty: Ty; host: ExpCtx | null }
  | { k: "target"; target: A.Target; host: ExpCtx | null }
  | { k: "fn"; lambda?: A.Expr & { k: "lambda" }; fnSym?: Sym & { kind: "fn" }; ty: Ty & { k: "Fn" }; host: ExpCtx | null };

interface GroupEntry { name: string; handlers: (A.Handler | A.When)[]; ctx: ExpCtx | null; textScope: string }
interface NodeEntry { name: string; decl: A.NodeDecl; groups: GroupEntry[]; ctx: ExpCtx | null; fromTemplate: boolean }
interface MapStruct {
  sym: MapSym;
  nodes: NodeEntry[];
  byName: Map<string, NodeEntry>;
  aliases: Map<string, string>;
  mapHandlers: (A.Handler | A.When)[];
  locals: { name: string; v: A.VarDecl; ctx: ExpCtx | null }[];
  entry: string;
  sequential: boolean; endless: boolean;
}

type Binding =
  | { k: "let"; ty: Ty; name: string; pos: Pos; used: boolean; warnUnused?: boolean }
  | { k: "inline"; ir: IRExpr; ty: Ty }
  | { k: "lambda"; arg: TArg & { k: "fn" } };

interface Env {
  mod: Mod;
  scopes: Map<string, Binding>[];
  map?: MapStruct;
  node?: NodeEntry;
  ctx: ExpCtx | null;
  tparams: Map<string, Ty>;
  allowState: boolean;
  ctxKind: "node" | "handler" | "when" | "option" | "const" | "fn" | "data" | "test" | "migrate" | "init";
  narrow: Map<string, Ty>;
  textScope: string;
  dataPath?: string;
  pin?: { id: string; n: number };
  notes?: string[];
  speaker?: string;
  tags?: string[];
  stateRead?: { v: boolean };
  fnStack: string[];
}

interface ExprRes { ir: IRExpr; ty: Ty; key?: string; place?: PlaceInfo }
interface PlaceInfo { root: IRPlace["root"]; path: IRPlace["path"]; ok: boolean; why?: string; code?: string; state?: StateSym }

type Resolved =
  | { k: "value"; r: ExprRes; table?: Sym & { kind: "table" } }
  | { k: "module"; mod: Mod }
  | { k: "pkg"; prefix: string }
  | { k: "sym"; sym: Sym }
  | { k: "builtin"; name: string }
  | { k: "targ"; arg: TArg }
  | { k: "outer" };

const BUILTINS = new Set(["len", "min", "max", "clamp", "abs", "floor", "ceil", "round", "int", "float", "str", "contains",
  "keys", "values", "any", "all", "random_int", "chance", "pick", "raw", "visits", "visited", "turns_since", "depth",
  "entered_via", "running", "running_keys", "current_track"]);
const PRIMS: Record<string, Ty> = { Bool: T.Bool, Int: T.Int, Float: T.Float, String: T.String, Text: T.Text, Target: T.Target, Any: T.Any };

export interface PendingString {
  handle: string; scope: string; ordinal: number; source: string; pinned?: string; fixed?: string; id?: string;
  placeholders: string[]; context: Record<string, unknown>; pos: Pos;
}

export type Pattern = IRExpr | "_";
export interface TestStep { k: string; pos: Pos;[x: string]: unknown }
export interface TestIR { name: string; module: string; file: string; pos: Pos; steps: TestStep[] }

export interface CheckOptions {
  project: { name: string; version: string };
  entries: string[];
  runtime: IRProgram["runtime"];
}

export interface Ref { key: string; pos: Pos; path: string[]; seg: number }

export interface CheckResult {
  ir: IRProgram;
  tests: TestIR[];
  strings: PendingString[];
  positions: { nodes: Map<string, Pos>; maps: Map<string, Pos>; state: Map<string, Pos>; tracks: Map<string, Pos>; choices: Map<string, Pos>; options: Map<string, Pos> };
  mods: Map<string, Mod>;
  symbols: Map<string, Sym>;
  refs: Ref[];
}

const CONST_HOST_ERR = "__const__";

export class Checker {
  mods: Map<string, Mod>;
  diags: Diagnostics;
  opts: CheckOptions;
  ir: IRProgram;
  strings: PendingString[] = [];
  stringByAst = new WeakMap<object, string>();
  scopeCounters = new Map<string, number>();
  varyCounters = new Map<string, number>();
  optCounters = new Map<string, number>();
  handlerIds = new WeakMap<object, string>();
  tests: TestIR[] = [];
  positions: CheckResult["positions"] = { nodes: new Map(), maps: new Map(), state: new Map(), tracks: new Map(), choices: new Map(), options: new Map() };
  allSyms = new Map<string, Sym>();
  templateStack: string[] = [];
  refs: Ref[] = [];

  ref(key: string, pos: Pos, path: string[], seg = path.length - 1) {
    if (pos && pos.file) this.refs.push({ key, pos, path, seg });
  }

  constructor(mods: Map<string, Mod>, opts: CheckOptions, diags: Diagnostics) {
    this.mods = mods; this.opts = opts; this.diags = diags;
    this.ir = {
      format: "carto-ir/1", project: opts.project, hash: "", types: {}, enums: {}, data: {}, tables: {}, state: [],
      externs: {}, events: {}, tracks: {}, maps: {}, strings: {}, entries: opts.entries, docs: {}, migrations: [], runtime: opts.runtime,
    };
  }

  err(code: string, msg: string, pos?: Pos) { this.diags.add(code, msg, pos); }

  run(): CheckResult {
    for (const m of this.mods.values()) this.declare(m);
    for (const m of this.mods.values()) this.resolveImports(m);
    for (const m of this.mods.values()) this.collectAllows(m);
    for (const s of this.allSyms.values()) this.guard(() => this.signature(s));
    for (const s of this.allSyms.values()) {
      if (s.kind === "type") this.guard(() => this.emitType(s));
      if (s.kind === "enum") this.guard(() => this.emitEnum(s));
    }
    for (const s of this.allSyms.values()) {
      if (s.kind === "data") this.guard(() => { this.dataValue(s); });
      if (s.kind === "table") this.guard(() => { for (const r of s.rows.values()) this.dataValue(r); this.ir.tables[s.q] = { type: tyStr(s.rowTy!), rows: [...s.rows.keys()] }; });
      if (s.kind === "const") this.guard(() => { this.constValue(s); });
      if (s.kind === "state") this.guard(() => this.emitState(s));
      if (s.kind === "extern") this.guard(() => this.emitExtern(s));
      if (s.kind === "event") this.guard(() => { this.ir.events[s.q] = { params: s.params!.map(p => ({ name: p.name, type: tyStr(p.ty) })), exclusive: s.exclusive }; });
      if (s.kind === "track") this.guard(() => { this.ir.tracks[s.q] = { map: s.map!.q, keyed: s.keyed, background: s.background, priority: s.priority }; this.positions.tracks.set(s.q, s.pos); });
      if (s.kind === "fn") this.guard(() => this.checkFnBody(s));
    }
    for (const s of this.allSyms.values()) if (s.kind === "map") this.guard(() => this.compileMap(s));
    for (const m of this.mods.values()) {
      for (const d of m.ast.decls) {
        if (d.k === "migrate") this.guard(() => this.compileMigrate(m, d));
        if (d.k === "test") this.guard(() => this.compileTest(m, d));
      }
    }
    for (const e of this.opts.entries) {
      const s = this.allSyms.get(e);
      if (!s || s.kind !== "map") this.err("E0010", `Build entry '${e}' is not a map`);
      else if (!s.pub) this.err("E0010", `Build entry '${e}' must be a pub map`, s.pos);
    }
    for (const m of this.mods.values()) {
      for (const [name, imp] of m.imports) if (!imp.used) this.err("W0102", `Unused import '${name}'`, imp.pos);
      this.lintNames(m);
    }
    for (const s of this.allSyms.values()) if ("decl" in s && (s as { decl: { doc?: string } }).decl.doc) this.ir.docs[s.q] = (s as { decl: { doc?: string } }).decl.doc!;
    return { ir: this.ir, tests: this.tests, strings: this.strings, positions: this.positions, mods: this.mods, symbols: this.allSyms, refs: this.refs };
  }

  guard(f: () => void) {
    try { f(); } catch (e) {
      if (e instanceof CompileError) this.diags.add(e.diag.code, e.diag.message, e.diag.pos);
      else throw e;
    }
  }

  collectAllows(m: Mod) {
    const visitAttrs = (attrs: A.Attr[], from: number, to: number) => {
      for (const a of attrs) if (a.name === "allow") for (const arg of a.args) {
        const code = arg.expr && arg.expr.k === "name" ? arg.expr.name : undefined;
        if (code) this.diags.allows.push({ file: m.file, from, to, code });
      }
    };
    const decls = m.ast.decls;
    decls.forEach((d, i) => {
      const end = i + 1 < decls.length ? decls[i + 1].pos.line - 1 : 1e9;
      visitAttrs(d.attrs, d.attrs[0]?.pos.line ?? d.pos.line, end);
      if (d.k === "map" || d.k === "template") {
        const walk = (items: A.MapItem[], endLine: number) => items.forEach((it, j) => {
          const e2 = j + 1 < items.length ? items[j + 1].pos.line - 1 : endLine;
          visitAttrs(it.attrs, it.attrs[0]?.pos.line ?? it.pos.line, e2);
          if (it.k === "group") walk(it.items, e2);
        });
        walk(d.items, end);
      }
    });
  }

  lintNames(m: Mod) {
    const snake = /^_?[a-z][a-z0-9_]*$/, pascal = /^[A-Z][A-Za-z0-9]*$/;
    for (const s of m.syms.values()) {
      const want = s.kind === "type" || s.kind === "enum" ? pascal : (s.kind === "const" ? /^[A-Z][A-Z0-9_]*$|^_?[a-z][a-z0-9_]*$/ : snake);
      if (!want.test(s.name)) this.err("W0901", `'${s.name}' should be ${want === pascal ? "PascalCase" : "snake_case"}`, s.pos);
    }
  }

  declare(m: Mod) {
    const add = (s: Sym) => {
      if (m.syms.has(s.name)) { this.err("E0011", `Duplicate declaration '${s.name}'`, s.pos); return; }
      m.syms.set(s.name, s);
      this.allSyms.set(s.q, s);
    };
    for (const d of m.ast.decls) {
      const q = `${m.name}.${d.name}`;
      const dep = d.attrs.find(a => a.name === "deprecated");
      const base = { q, mod: m, pos: d.pos, pub: d.pub, name: d.name, deprecated: dep ? (dep.args[0]?.expr && dep.args[0].expr.k === "str" ? dep.args[0].expr.raw : "deprecated") : undefined };
      switch (d.k) {
        case "type": {
          const attrs: TypeSym["attrs"] = {};
          for (const a of d.attrs) {
            const names = a.args.map(x => x.expr && x.expr.k === "name" ? x.expr.name : undefined);
            if (a.name === "say") { if (names.length !== 2 || names.some(n => !n)) this.err("E0001", "@say takes two field names", a.pos); else attrs.say = [names[0]!, names[1]!]; }
            if (a.name === "choice") { if (!names[0]) this.err("E0001", "@choice takes a field name", a.pos); else attrs.choice = names[0]; }
            if (a.name === "display") { if (!names[0]) this.err("E0001", "@display on a type takes a field name", a.pos); else attrs.display = names[0]; }
          }
          add({ ...base, kind: "type", decl: d, params: d.params, attrs });
          break;
        }
        case "enum": {
          const seen = new Set<string>();
          for (const v of d.variants) { if (seen.has(v.name)) this.err("E0011", `Duplicate variant '${v.name}'`, v.pos); seen.add(v.name); }
          add({ ...base, kind: "enum", decl: d, variants: d.variants.map(v => v.name) });
          break;
        }
        case "data": {
          const sym = { ...base, kind: "data" as const, status: 0, build: () => this.buildData(m, d) };
          add(sym);
          break;
        }
        case "table": {
          const rows = new Map<string, Sym & { kind: "data" }>();
          const tsym: Sym & { kind: "table" } = { ...base, kind: "table", decl: d, rows };
          for (const row of d.rows) {
            if (rows.has(row.id)) { this.err("E0011", `Duplicate table row '${row.id}'`, row.pos); continue; }
            const rq = `${q}.${row.id}`;
            const rs: Sym & { kind: "data" } = { q: rq, mod: m, pos: row.pos, pub: d.pub, name: row.id, kind: "data", status: 0, build: () => this.buildRow(m, tsym, row) };
            rows.set(row.id, rs);
            this.allSyms.set(rq, rs);
          }
          add(tsym);
          break;
        }
        case "state":
          for (const v of d.vars) {
            const clamp = v.attrs.some(a => a.name === "clamp");
            const shared = d.attrs.some(a => a.name === "shared") || v.attrs.some(a => a.name === "shared");
            add({ q: `${m.name}.${v.name}`, mod: m, pos: v.pos, pub: d.pub, name: v.name, kind: "state", v, mut: d.mut, shared, clamp, status: 0 });
          }
          break;
        case "const": add({ ...base, kind: "const", decl: d, status: 0 }); break;
        case "fn": add({ ...base, kind: "fn", decl: d, inlining: 0 }); break;
        case "extern": add({ ...base, kind: "extern", decl: d, ext: d.kind }); break;
        case "event": add({ ...base, kind: "event", decl: d, exclusive: d.exclusive }); break;
        case "track": {
          if (d.name === "main") this.err("E0011", "'main' is reserved for the root track", d.pos);
          const pr = d.attrs.find(a => a.name === "priority");
          const prio = pr?.args[0]?.expr && pr.args[0].expr.k === "int" ? pr.args[0].expr.v : 0;
          add({ ...base, kind: "track", decl: d, keyed: !!d.keyType, background: d.attrs.some(a => a.name === "background"), priority: prio });
          break;
        }
        case "map": add({ ...base, kind: "map", decl: d }); this.positions.maps.set(q, d.pos); break;
        case "template": add({ ...base, kind: "template", decl: d }); break;
      }
    }
  }

  resolveImports(m: Mod) {
    for (const imp of m.ast.imports) {
      const full = imp.path.join(".");
      const target = this.mods.get(full);
      const bind = (name: string, t: Sym | { kind: "module"; mod: Mod }, pos: Pos) => {
        if (m.imports.has(name) || m.syms.has(name)) { this.err("E0012", `Import '${name}' collides with another name`, pos); return; }
        m.imports.set(name, { target: t, pos, used: false });
      };
      if (target) {
        if (imp.items) {
          for (const it of imp.items) {
            const s = target.syms.get(it.name);
            if (!s) { this.err("E0010", `Module '${full}' has no declaration '${it.name}'`, it.pos); continue; }
            if (!s.pub && !m.isTest) { this.err("E0010", `'${it.name}' is not public in '${full}'`, it.pos); continue; }
            bind(it.as ?? it.name, s, it.pos);
            this.ref(s.q, it.pos, [it.name]);
          }
        } else {
          bind(imp.as ?? imp.path[imp.path.length - 1], { kind: "module", mod: target }, imp.pos);
        }
        continue;
      }
      const parent = this.mods.get(imp.path.slice(0, -1).join("."));
      const last = imp.path[imp.path.length - 1];
      if (parent && !imp.items) {
        const s = parent.syms.get(last);
        if (!s) { this.err("E0010", `Unresolved import '${full}'`, imp.pos); continue; }
        if (!s.pub && !m.isTest) { this.err("E0010", `'${last}' is not public in '${parent.name}'`, imp.pos); continue; }
        bind(imp.as ?? last, s, imp.pos);
        this.ref(s.q, imp.pos, imp.path);
        continue;
      }
      this.err("E0010", `Unresolved import '${full}'`, imp.pos);
    }
  }

  resolveType(te: A.TypeExpr, mod: Mod, tparams: Map<string, Ty>, markUsed = true): Ty {
    let t: Ty;
    if (te.k === "fn") {
      t = { k: "Fn", params: te.params.map(p => this.resolveType(p, mod, tparams, markUsed)), ret: this.resolveType(te.ret, mod, tparams, markUsed) };
    } else {
      const name = te.name.join(".");
      const args = te.args.map(a => this.resolveType(a, mod, tparams, markUsed));
      if (te.name.length === 1 && tparams.has(name)) t = tparams.get(name)!;
      else if (name === "List") {
        if (args.length !== 1) throw new CompileError("E0020", "List takes one type argument", te.pos);
        t = T.List(args[0]);
      } else if (name === "Map") {
        if (args.length !== 2) throw new CompileError("E0020", "Map takes two type arguments", te.pos);
        if (args[0].k !== "String") throw new CompileError("E0020", "Only String keys are allowed in Map", te.pos);
        t = T.Map(args[1]);
      } else if (PRIMS[name] && te.name.length === 1) t = PRIMS[name];
      else {
        const s = this.lookupSymPath(te.name, mod, te.pos, markUsed);
        if (s.kind === "type") {
          if (args.length !== s.params.length) throw new CompileError("E0020", `${s.name} takes ${s.params.length} type argument(s)`, te.pos);
          t = { k: "Record", name: s.q, args };
        } else if (s.kind === "enum") t = { k: "Enum", name: s.q };
        else throw new CompileError("E0020", `'${name}' is not a type`, te.pos);
      }
    }
    return te.opt ? T.Opt(t) : t;
  }

  lookupSymPath(path: string[], mod: Mod, pos: Pos, markUsed = true): Sym {
    const r = this.lookupModuleLevel(path[0], mod, markUsed);
    let cur: Sym | { kind: "module"; mod: Mod } | { kind: "pkg"; prefix: string } | undefined = r;
    for (let i = 1; i < path.length && cur; i++) {
      cur = this.member(cur, path[i], mod, pos);
    }
    if (!cur || cur.kind === "module" || cur.kind === "pkg") throw new CompileError("E0010", `Unresolved name '${path.join(".")}'`, pos);
    if (cur.name === path[path.length - 1]) this.ref(cur.q, pos, path);
    return cur;
  }

  lookupModuleLevel(name: string, mod: Mod, markUsed = true): Sym | { kind: "module"; mod: Mod } | { kind: "pkg"; prefix: string } | undefined {
    const own = mod.syms.get(name);
    if (own) return own;
    const imp = mod.imports.get(name);
    if (imp) { if (markUsed) imp.used = true; return imp.target; }
    if (this.mods.has(name)) return { kind: "module", mod: this.mods.get(name)! };
    for (const k of this.mods.keys()) if (k.startsWith(name + ".")) return { kind: "pkg", prefix: name };
    return undefined;
  }

  member(cur: Sym | { kind: "module"; mod: Mod } | { kind: "pkg"; prefix: string }, name: string, from: Mod, pos: Pos): Sym | { kind: "module"; mod: Mod } | { kind: "pkg"; prefix: string } | undefined {
    if (cur.kind === "module") {
      const s = cur.mod.syms.get(name);
      if (s) {
        if (!s.pub && cur.mod !== from && !from.isTest) throw new CompileError("E0010", `'${name}' is not public in '${cur.mod.name}'`, pos);
        return s;
      }
      const sub = `${cur.mod.name}.${name}`;
      if (this.mods.has(sub)) return { kind: "module", mod: this.mods.get(sub)! };
      for (const k of this.mods.keys()) if (k.startsWith(sub + ".")) return { kind: "pkg", prefix: sub };
      return undefined;
    }
    if (cur.kind === "pkg") {
      const full = `${cur.prefix}.${name}`;
      if (this.mods.has(full)) return { kind: "module", mod: this.mods.get(full)! };
      for (const k of this.mods.keys()) if (k.startsWith(full + ".")) return { kind: "pkg", prefix: full };
      return undefined;
    }
    if (cur.kind === "table") return cur.rows.get(name);
    return undefined;
  }

  typeFields(s: TypeSym): FieldInfo[] {
    if (s.fields) return s.fields;
    if (s.busy) throw new CompileError("E0103", `Cyclic field defaults in type '${s.name}'`, s.pos);
    s.busy = true;
    const tp = new Map<string, Ty>(s.params.map(p => [p, { k: "Param", name: p } as Ty]));
    const out: FieldInfo[] = [];
    for (const f of s.decl.fields) {
      if (out.some(o => o.name === f.name)) { this.err("E0011", `Duplicate field '${f.name}'`, f.pos); continue; }
      out.push({ name: f.name, ty: this.resolveType(f.type, s.mod, tp), clamp: f.attrs.some(a => a.name === "clamp"), pos: f.pos });
    }
    s.fields = out;
    for (const f of s.decl.fields) {
      const fi = out.find(o => o.name === f.name)!;
      if (f.range) fi.range = this.constRange(f.range, s.mod);
      if (f.default) {
        const env = this.constEnv(s.mod, `${s.q}.${f.name}`);
        env.dataPath = `${s.q}.${f.name}`;
        const r = this.ex(f.default, env, fi.ty);
        this.expectAssign(r.ty, fi.ty, f.default.pos);
        fi.def = this.constEval(r.ir, f.default.pos);
      }
    }
    if (s.attrs.say) for (const n of s.attrs.say) if (!out.some(f => f.name === n)) this.err("E0022", `@say names unknown field '${n}'`, s.pos);
    if (s.attrs.choice && !out.some(f => f.name === s.attrs.choice)) this.err("E0022", `@choice names unknown field '${s.attrs.choice}'`, s.pos);
    if (s.attrs.display && !out.some(f => f.name === s.attrs.display)) this.err("E0022", `@display names unknown field '${s.attrs.display}'`, s.pos);
    s.busy = false;
    return out;
  }

  constRange(r: [A.Expr, A.Expr], mod: Mod): [number, number] {
    const env = this.constEnv(mod, `${mod.name}`);
    const lo = this.ex(r[0], env, T.Float), hi = this.ex(r[1], env, T.Float);
    if (!isNumeric(lo.ty) || !isNumeric(hi.ty)) throw new CompileError("E0020", "Range bounds must be numbers", r[0].pos);
    return [this.constEval(lo.ir, r[0].pos) as number, this.constEval(hi.ir, r[1].pos) as number];
  }

  signature(s: Sym) {
    const tp = new Map<string, Ty>();
    const params = (ps: A.Param[], mod: Mod): P[] => {
      const seen = new Set<string>();
      return ps.map(p => {
        if (seen.has(p.name)) this.err("E0011", `Duplicate parameter '${p.name}'`, p.pos);
        seen.add(p.name);
        return { name: p.name, ty: this.resolveType(p.type, mod, tp), def: p.default, pos: p.pos };
      });
    };
    switch (s.kind) {
      case "type": this.typeFields(s); break;
      case "fn": s.params = params(s.decl.params, s.mod); s.ret = this.resolveType(s.decl.ret, s.mod, tp); break;
      case "extern": {
        s.params = params(s.decl.params, s.mod);
        s.ret = s.decl.ret ? this.resolveType(s.decl.ret, s.mod, tp) : undefined;
        if (s.ext === "query" && !s.ret) this.err("E0020", "An extern query needs a return type", s.pos);
        if (s.ext === "action" && s.ret) this.err("E0020", "An extern action cannot return a value", s.pos);
        break;
      }
      case "event": s.params = params(s.decl.params, s.mod); break;
      case "map": s.params = params(s.decl.params, s.mod); s.ret = s.decl.ret ? this.resolveType(s.decl.ret, s.mod, tp) : null; break;
      case "track": {
        const m = this.lookupSymPath(s.decl.map, s.mod, s.pos);
        if (m.kind !== "map") throw new CompileError("E0020", `Track '${s.name}' must name a map`, s.pos);
        s.map = m;
        if (s.decl.keyType) {
          const kt = this.resolveType(s.decl.keyType, s.mod, tp);
          if (kt.k !== "String") this.err("E0020", "Track keys must be String", s.decl.keyType.pos);
        }
        break;
      }
      case "state": {
        s.ty = this.resolveType(s.v.type, s.mod, tp);
        if (s.v.range) s.range = this.constRange(s.v.range, s.mod);
        break;
      }
    }
  }

  emitType(s: TypeSym) {
    const fields = this.typeFields(s);
    this.ir.types[s.q] = {
      kind: "record", ...(s.params.length ? { params: s.params } : {}),
      fields: fields.map(f => ({ name: f.name, type: tyStr(f.ty), ...(f.def !== undefined ? { default: f.def } : {}), ...(f.range ? { range: f.range } : {}), ...(f.clamp ? { clamp: true } : {}) })),
      attrs: s.attrs,
    };
  }

  emitEnum(s: Sym & { kind: "enum" }) {
    const display: Record<string, Value> = {};
    for (const v of s.decl.variants) {
      const a = v.attrs.find(a => a.name === "display");
      if (a && a.args[0]?.expr?.k === "str") {
        const env = this.constEnv(s.mod, `${s.q}.${v.name}`);
        env.dataPath = `${s.q}.${v.name}`;
        const r = this.ex(a.args[0].expr, env, T.Text);
        display[v.name] = this.constEval(r.ir, a.pos);
      }
    }
    this.ir.enums[s.q] = { variants: s.variants, ...(Object.keys(display).length ? { display } : {}) };
  }

  emitState(s: StateSym) {
    const init = this.stateInit(s);
    const ren = s.v.attrs.find(a => a.name === "renamed");
    this.ir.state.push({
      name: s.q, type: tyStr(s.ty!), init, ...(s.range ? { range: s.range } : {}), ...(s.clamp ? { clamp: true } : {}),
      ...(s.shared ? { shared: true } : {}), ...(s.pub ? { pub: true } : {}), ...(s.mut ? { mut: true } : {}),
      ...(ren ? { renamed: ren.args.map(a => a.expr && a.expr.k === "str" ? qualifyRename(s.mod.name, a.expr.raw) : "") } : {}),
    });
    this.positions.state.set(s.q, s.pos);
  }

  stateInit(s: StateSym): Value {
    if (s.status === 2) return s.init!;
    if (s.status === 1) throw new CompileError("E0103", `Cyclic initialization of '${s.name}'`, s.pos);
    s.status = 1;
    if (!s.ty) this.signature(s);
    const env = this.constEnv(s.mod, `${s.q}`);
    env.dataPath = s.q;
    const r = this.ex(s.v.init, env, s.ty);
    this.expectAssign(r.ty, s.ty!, s.v.init.pos);
    let v = this.constEval(r.ir, s.v.init.pos);
    if (s.range && typeof v === "number" && (v < s.range[0] || v > s.range[1])) {
      if (s.clamp) v = Math.min(s.range[1], Math.max(s.range[0], v));
      else this.err("E0020", `Initial value ${v} is outside ${s.range[0]}..${s.range[1]}`, s.v.init.pos);
    }
    s.init = v; s.status = 2;
    return v;
  }

  emitExtern(s: Sym & { kind: "extern" }) {
    const ex = s.decl.attrs.find(a => a.name === "explore");
    let explore: Value[] | undefined;
    if (ex && s.ret) {
      const env = this.constEnv(s.mod, s.q);
      explore = ex.args.map(a => this.constEval(this.ex(a.expr!, env, s.ret).ir, a.pos));
    }
    this.ir.externs[s.q] = {
      kind: s.ext, params: s.params!.map(p => ({ name: p.name, type: tyStr(p.ty) })),
      ...(s.ret ? { returns: tyStr(s.ret) } : {}), ...(explore ? { explore } : {}),
    };
  }

  constEnv(mod: Mod, textScope: string): Env {
    return { mod, scopes: [new Map()], ctx: null, tparams: new Map(), allowState: false, ctxKind: "const", narrow: new Map(), textScope, fnStack: [] };
  }

  constHost(pos: Pos): EvalHost {
    const fail = (what: string): never => { throw new CompileError("E0040", `Not compile-time evaluable: ${what}`, pos); };
    return {
      prog: this.ir,
      getVar: n => fail(`reads state '${n}'`),
      getLocal: n => fail(`reads '${n}'`),
      query: n => fail(`calls query '${n}'`),
      rng: () => fail("uses randomness"),
      builtin: n => fail(`calls ${n}()`),
    };
  }

  constEval(ir: IRExpr, pos: Pos): Value {
    try { return evaluate(ir, this.constHost(pos)); } catch (e) {
      if (e instanceof RuntimeError) throw new CompileError(e.code === "R0403" ? "E0040" : "E0020", `Constant evaluation failed: ${e.message}`, pos);
      throw e;
    }
  }

  tryConst(ir: IRExpr): Value | undefined {
    try { return evaluate(ir, this.constHost({ file: "", line: 0, col: 0 })); } catch { return undefined; }
  }

  constValue(s: Sym & { kind: "const" }): { ty: Ty; value: Value } {
    if (s.status === 2) return { ty: s.ty!, value: s.value! };
    if (s.status === 1) throw new CompileError("E0103", `Cyclic constant initialization of '${s.name}'`, s.pos);
    s.status = 1;
    const env = this.constEnv(s.mod, s.q);
    env.dataPath = s.q;
    const want = s.decl.type ? this.resolveType(s.decl.type, s.mod, new Map()) : undefined;
    if (s.decl.value.k === "lambda") {
      s.ty = T.Unknown; s.value = null; s.status = 2;
      return { ty: s.ty, value: null };
    }
    const r = this.ex(s.decl.value, env, want);
    if (want) this.expectAssign(r.ty, want, s.decl.value.pos);
    s.ty = want ?? r.ty;
    s.value = this.constEval(r.ir, s.decl.value.pos);
    s.status = 2;
    return { ty: s.ty, value: s.value };
  }

  dataValue(s: Sym & { kind: "data" }): { ty: Ty; value: Value } {
    if (s.status === 2) return { ty: s.ty!, value: s.value! };
    if (s.status === 1) throw new CompileError("E0103", `Cyclic data initialization of '${s.name}'`, s.pos);
    s.status = 1;
    const { ir, ty } = s.build();
    s.ty = ty;
    const v = this.constEval(ir, s.pos);
    s.value = v;
    s.status = 2;
    this.ir.data[s.q] = { type: tyStr(ty), value: v };
    return { ty, value: v };
  }

  dataType(s: Sym & { kind: "data" }): Ty {
    if (s.ty) return s.ty;
    const tableSym = [...this.allSyms.values()].find(t => t.kind === "table" && t.rows.get(s.name) === s) as (Sym & { kind: "table" }) | undefined;
    if (tableSym) return this.tableRowTy(tableSym);
    const d = s.mod.ast.decls.find(d => d.k === "data" && d.name === s.name) as Extract<A.Decl, { k: "data" }>;
    return this.resolveType(d.type, s.mod, new Map());
  }

  tableRowTy(t: Sym & { kind: "table" }): Ty {
    if (!t.rowTy) t.rowTy = this.resolveType(t.decl.type, t.mod, new Map());
    return t.rowTy;
  }

  buildData(m: Mod, d: Extract<A.Decl, { k: "data" }>): { ir: IRExpr; ty: Ty } {
    const ty = this.resolveType(d.type, m, new Map());
    const env = this.constEnv(m, `${m.name}.${d.name}`);
    env.ctxKind = "data";
    env.dataPath = `${m.name}.${d.name}`;
    if (d.value) {
      const r = this.ex(d.value, env, ty);
      this.expectAssign(r.ty, ty, d.value.pos);
      return { ir: r.ir, ty };
    }
    if (ty.k !== "Record") throw new CompileError("E0020", "A data block needs a record type", d.pos);
    const args: A.Arg[] = (d.assigns ?? []).map(a => ({ name: a.name, expr: a.value, pos: a.pos }));
    const sym = this.allSyms.get(ty.name) as TypeSym;
    return this.construct(sym, args, env, d.pos, ty);
  }

  buildRow(m: Mod, t: Sym & { kind: "table" }, row: { id: string; cells: (A.Expr | undefined)[]; pos: Pos }): { ir: IRExpr; ty: Ty } {
    const ty = this.tableRowTy(t);
    if (ty.k !== "Record") throw new CompileError("E0020", "A table needs a record type", t.pos);
    const sym = this.allSyms.get(ty.name) as TypeSym;
    const fields = this.typeFields(sym);
    const env = this.constEnv(m, `${t.q}.${row.id}`);
    env.ctxKind = "data";
    env.dataPath = `${t.q}.${row.id}`;
    const args: A.Arg[] = [];
    t.decl.columns.forEach((c, i) => {
      if (i === 0) return;
      if (!fields.some(f => f.name === c)) { if (row === t.decl.rows[0]) this.err("E0022", `Unknown column '${c}'`, t.pos); return; }
      const cell = row.cells[i];
      if (cell) args.push({ name: c, expr: cell, pos: cell.pos });
    });
    if (row.cells.length !== t.decl.columns.length) this.err("E0001", `Row has ${row.cells.length} cells, expected ${t.decl.columns.length}`, row.pos);
    if (fields.some(f => f.name === "id" && f.ty.k === "String") && !t.decl.columns.slice(1).includes("id")) {
      args.push({ name: "id", expr: { k: "str", raw: row.id, parts: [row.id], pos: row.pos }, pos: row.pos });
    }
    return this.construct(sym, args, env, row.pos, ty);
  }

  checkFnBody(s: Sym & { kind: "fn" }) {
    const env: Env = { ...this.constEnv(s.mod, s.q), allowState: true, ctxKind: "fn" };
    for (const p of s.params!) env.scopes[0].set(p.name, { k: "inline", ir: { local: `$${p.name}` }, ty: p.ty });
    env.fnStack = [s.q];
    s.inlining++;
    try {
      const r = this.ex(s.decl.body, env, s.ret);
      this.expectAssign(r.ty, s.ret!, s.decl.body.pos);
    } finally { s.inlining--; }
  }

  lookupScopes(env: Env, name: string): Binding | undefined {
    for (let i = env.scopes.length - 1; i >= 0; i--) {
      const b = env.scopes[i].get(name);
      if (b) return b;
    }
    return undefined;
  }

  frameLocal(env: Env, ctx: ExpCtx | null, name: string): ExprRes | undefined {
    if (!env.map) return undefined;
    const prefix = ctx ? ctx.prefix : "";
    if (ctx && !ctx.locals.has(name)) return undefined;
    const l = env.map.locals.find(l => l.name === prefix + name);
    if (l) {
      const ty = this.localTy(env.map, l);
      return { ir: { local: l.name }, ty, key: `local:${l.name}`, place: { root: { local: l.name }, path: [], ok: true } };
    }
    if (!ctx) {
      const p = env.map.sym.params!.find(p => p.name === name);
      if (p) return { ir: { local: p.name }, ty: p.ty, key: `local:${p.name}`, place: { root: { local: p.name }, path: [], ok: false, why: "map parameters are read-only", code: "E0030" } };
    }
    return undefined;
  }

  localTypes = new WeakMap<object, Ty>();
  localTy(st: MapStruct, l: { name: string; v: A.VarDecl; ctx: ExpCtx | null }): Ty {
    let t = this.localTypes.get(l);
    if (!t) {
      const mod = l.ctx ? l.ctx.tmpl.mod : st.sym.mod;
      t = this.resolveType(l.v.type, mod, l.ctx ? l.ctx.typeArgs : new Map());
      this.localTypes.set(l, t);
    }
    return t;
  }

  resolveName(name: string, env: Env, pos: Pos): Resolved {
    const b = this.lookupScopes(env, name);
    if (b) {
      if (b.k === "let") { b.used = true; return { k: "value", r: { ir: { local: b.name }, ty: b.ty, key: `local:${b.name}`, place: { root: { local: b.name }, path: [], ok: false, why: `'${name}' is an immutable let binding`, code: "E0030" } } }; }
      if (b.k === "inline") return { k: "value", r: { ir: b.ir, ty: b.ty } };
      return { k: "targ", arg: b.arg };
    }
    if (env.ctx) {
      const a = env.ctx.args.get(name);
      if (a) return { k: "targ", arg: a };
      const l = this.frameLocal(env, env.ctx, name);
      if (l) return { k: "value", r: l };
      if (name === "outer") return { k: "outer" };
    } else {
      const l = this.frameLocal(env, null, name);
      if (l) return { k: "value", r: l };
    }
    const s = this.lookupModuleLevel(name, env.mod);
    if (s && "q" in s && s.name === name) this.ref(s.q, pos, [name]);
    if (s) return this.symResolved(s, env, pos);
    if (BUILTINS.has(name)) return { k: "builtin", name };
    throw new CompileError("E0010", `Unresolved name '${name}'`, pos);
  }

  symResolved(s: Sym | { kind: "module"; mod: Mod } | { kind: "pkg"; prefix: string }, env: Env, pos: Pos): Resolved {
    if (s.kind === "module") return { k: "module", mod: s.mod };
    if (s.kind === "pkg") return { k: "pkg", prefix: s.prefix };
    if (s.deprecated) this.err("W0902", `'${s.name}' is deprecated: ${s.deprecated}`, pos);
    switch (s.kind) {
      case "data": return { k: "value", r: { ir: { ref: s.q }, ty: this.dataType(s) } };
      case "table": return { k: "value", r: { ir: { table: s.q }, ty: T.Map(this.tableRowTy(s)) }, table: s };
      case "const": {
        if (s.decl.value.k === "lambda") return { k: "sym", sym: s };
        const c = this.constValue(s);
        return { k: "value", r: { ir: { lit: c.value }, ty: c.ty } };
      }
      case "state": {
        if (!env.allowState) {
          if (env.ctxKind === "const" || env.ctxKind === "data") throw new CompileError("E0040", `Constant initializers cannot read state ('${s.name}')`, pos);
        }
        if (env.stateRead) env.stateRead.v = true;
        if (!s.ty) this.signature(s);
        let why: string | undefined, code: string | undefined;
        let ok = true;
        if (s.mod !== env.mod && !s.mut && !env.mod.isTest) { ok = false; why = `'${s.name}' belongs to module '${s.mod.name}' and is not 'pub mut'`; code = "E0031"; }
        return { k: "value", r: { ir: { var: s.q }, ty: s.ty!, key: `var:${s.q}`, place: { root: { var: s.q }, path: [], ok, why, code, state: s } } };
      }
      default: return { k: "sym", sym: s };
    }
  }

  resolvePath(e: A.Expr, env: Env): Resolved {
    if (e.k === "name") return this.resolveName(e.name, env, e.pos);
    if (e.k === "field" && !e.opt) {
      if (env.ctxKind === "migrate" && e.obj.k === "name" && e.obj.name === "old") {
        return { k: "value", r: { ir: { old: e.name.includes(".") ? e.name : `${env.mod.name}.${e.name}` }, ty: T.Unknown } };
      }
      const base = this.resolvePath(e.obj, env);
      return this.resolveMember(base, e, env);
    }
    return { k: "value", r: this.ex(e, env) };
  }

  resolveMember(base: Resolved, e: A.Expr & { k: "field" }, env: Env): Resolved {
    const name = e.name;
    switch (base.k) {
      case "module": case "pkg": {
        const m = this.member(base.k === "module" ? { kind: "module", mod: base.mod } : { kind: "pkg", prefix: base.prefix }, name, env.mod, e.pos);
        if (!m) throw new CompileError("E0010", `Unresolved name '${name}' in '${base.k === "module" ? base.mod.name : base.prefix}'`, e.pos);
        if ("q" in m) this.ref(m.q, e.pos, [name]);
        return this.symResolved(m, env, e.pos);
      }
      case "sym": {
        const s = base.sym;
        if (s.kind === "enum") {
          if (!s.variants.includes(name)) throw new CompileError("E0010", `Enum '${s.name}' has no variant '${name}'`, e.pos);
          return { k: "value", r: { ir: { lit: { $enum: s.q, v: name } }, ty: { k: "Enum", name: s.q } } };
        }
        throw new CompileError("E0020", `'${s.name}' has no member '${name}'`, e.pos);
      }
      case "outer": {
        const l = this.frameLocal(env, env.ctx!.host, name);
        if (!l) throw new CompileError("E0010", `The host map has no local '${name}'`, e.pos);
        return { k: "value", r: l };
      }
      case "builtin": throw new CompileError("E0020", `'${base.name}' is a function`, e.pos);
      case "targ": {
        const v = this.targValue(base.arg, env, e.pos);
        return this.resolveMember({ k: "value", r: v }, e, env);
      }
      case "value": {
        if (base.table) {
          const row = base.table.rows.get(name);
          if (row) this.ref(row.q, e.pos, [name]);
          if (!row) throw new CompileError("E0010", `Table '${base.table.name}' has no row '${name}'`, e.pos);
          return { k: "value", r: { ir: { ref: row.q }, ty: this.tableRowTy(base.table) } };
        }
        return { k: "value", r: this.fieldAccess(base.r, name, false, env, e.pos) };
      }
    }
  }

  targValue(arg: TArg, env: Env, pos: Pos): ExprRes {
    if (arg.k === "expr") {
      const henv = this.hostEnv(env, arg.host);
      const r = this.ex(arg.expr, henv, arg.ty);
      this.expectAssign(r.ty, arg.ty, arg.expr.pos);
      return { ir: r.ir, ty: arg.ty };
    }
    throw new CompileError("E0020", "A Target or fn parameter cannot be used as a value", pos);
  }

  hostEnv(env: Env, host: ExpCtx | null): Env {
    const mod = host ? host.tmpl.mod : env.map!.sym.mod;
    return { ...env, mod, ctx: host, scopes: [new Map()], tparams: host ? host.typeArgs : new Map(), narrow: new Map() };
  }

  fieldAccess(base: ExprRes, name: string, opt: boolean, env: Env, pos: Pos): ExprRes {
    let t = base.ty;
    if (t.k === "Opt" || t.k === "None") {
      if (!opt) throw new CompileError("E0027", `Optional value used without narrowing (use '?.', '??' or 'if x != none')`, pos);
      t = unOpt(t);
    }
    if (t.k === "Unknown" || t.k === "Any") return { ir: { get: [base.ir, name], ...(opt ? { opt: true } : {}) }, ty: T.Unknown };
    if (t.k !== "Record") throw new CompileError("E0020", `${tyShow(t)} has no field '${name}'`, pos);
    const s = this.allSyms.get(t.name) as TypeSym;
    const f = this.typeFields(s).find(f => f.name === name);
    if (!f) throw new CompileError("E0022", `${s.name} has no field '${name}'`, pos);
    const sub = new Map(s.params.map((p, i) => [p, t.args[i]] as [string, Ty]));
    let ty = substTy(f.ty, sub);
    if (opt) ty = T.Opt(ty);
    const key = base.key ? `${base.key}.${name}` : undefined;
    if (key && env.narrow.has(key)) ty = env.narrow.get(key)!;
    const place = base.place ? { ...base.place, path: [...base.place.path, { field: name }] } : undefined;
    return { ir: { get: [base.ir, name], ...(opt ? { opt: true } : {}) }, ty, key, place };
  }

  expectAssign(from: Ty, to: Ty, pos: Pos, env?: Env) {
    if (assignable(from, to, { anyOk: env?.ctxKind === "migrate" })) return;
    if ((from.k === "Opt" || from.k === "None") && to.k !== "Opt" && assignable(unOpt(from), to)) {
      throw new CompileError("E0027", `Optional ${tyShow(from)} used where ${tyShow(to)} is expected; narrow it first`, pos);
    }
    if (from.k === "String" && to.k === "Text") throw new CompileError("E0020", "A String does not convert to Text implicitly; use raw(s)", pos);
    if (from.k === "Text" && to.k === "String") throw new CompileError("E0020", "Text never converts to String", pos);
    throw new CompileError("E0020", `Expected ${tyShow(to)}, found ${tyShow(from)}`, pos);
  }

  cond(e: A.Expr, env: Env, code: "W0703" | "W0803" = "W0703"): ExprRes {
    const r = this.ex(e, env, T.Bool);
    if (r.ty.k !== "Bool" && r.ty.k !== "Unknown") throw new CompileError("E0026", `Guard is not Bool (found ${tyShow(r.ty)})`, e.pos);
    const c = this.tryConst(r.ir);
    if (typeof c === "boolean") this.err(code, code === "W0703" ? `Condition is always ${c}` : "Condition reads only constants", e.pos);
    return r;
  }

  ex(e: A.Expr, env: Env, expected?: Ty): ExprRes {
    switch (e.k) {
      case "int": return expected && unOpt(expected).k === "Float" ? { ir: { lit: e.v }, ty: T.Float } : { ir: { lit: e.v }, ty: T.Int };
      case "float": return { ir: { lit: e.v }, ty: T.Float };
      case "bool": return { ir: { lit: e.v }, ty: T.Bool };
      case "none": return { ir: { lit: null }, ty: T.None };
      case "str": {
        if (expected && unOpt(expected).k === "Text") return { ir: this.textLit(e, env), ty: T.Text };
        return this.stringLit(e, env);
      }
      case "name": {
        if (expected && unOpt(expected).k === "Enum") {
          const en = this.allSyms.get((unOpt(expected) as { name: string }).name) as Sym & { kind: "enum" };
          if (en.variants.includes(e.name) && !this.lookupScopes(env, e.name)) return { ir: { lit: { $enum: en.q, v: e.name } }, ty: unOpt(expected) };
        }
        let r: Resolved;
        try { r = this.resolveName(e.name, env, e.pos); } catch (err) {
          if (err instanceof CompileError && err.diag.code === "E0010") {
            const enums = [...this.allSyms.values()].filter(s => s.kind === "enum" && s.variants.includes(e.name));
            if (enums.length) throw new CompileError("E0024", `Ambiguous bare enum variant '${e.name}' (write ${enums.map(s => `${s.name}.${e.name}`).join(" or ")})`, e.pos);
          }
          throw err;
        }
        return this.resolvedValue(r, env, e.pos, expected);
      }
      case "field": {
        if (e.opt) {
          const base = this.ex(e.obj, env);
          return this.fieldAccess(base, e.name, true, env, e.pos);
        }
        return this.resolvedValue(this.resolvePath(e, env), env, e.pos, expected);
      }
      case "index": {
        const o = this.ex(e.obj, env);
        let t = o.ty;
        if (t.k === "Opt") throw new CompileError("E0027", "Optional value indexed without narrowing", e.pos);
        if (t.k === "Unknown" || t.k === "Any") return { ir: { idx: [o.ir, this.ex(e.index, env).ir] }, ty: T.Unknown };
        let elTy: Ty, keyTy: Ty;
        if (t.k === "List") { elTy = t.el; keyTy = T.Int; }
        else if (t.k === "Map") { elTy = t.val; keyTy = T.String; }
        else if (t.k === "String") { elTy = T.String; keyTy = T.Int; }
        else throw new CompileError("E0020", `${tyShow(t)} cannot be indexed`, e.pos);
        const k = this.ex(e.index, env, keyTy);
        this.expectAssign(k.ty, keyTy, e.index.pos);
        const place = o.place ? { ...o.place, path: [...o.place.path, { idx: k.ir }] } : undefined;
        void t;
        return { ir: { idx: [o.ir, k.ir] }, ty: elTy, place };
      }
      case "call": return this.call(e, env, expected);
      case "unary": {
        if (e.op === "not") {
          const r = this.ex(e.e, env, T.Bool);
          this.expectAssign(r.ty, T.Bool, e.e.pos);
          return { ir: { op: "not", args: [r.ir] }, ty: T.Bool };
        }
        const r = this.ex(e.e, env, expected);
        if (!isNumeric(r.ty) && r.ty.k !== "Unknown") throw new CompileError("E0020", `Cannot negate ${tyShow(r.ty)}`, e.pos);
        return { ir: { op: "neg", args: [r.ir], t: r.ty.k }, ty: r.ty };
      }
      case "bin": return this.binary(e, env, expected);
      case "cond": {
        const c = this.cond(e.c, env);
        const facts = this.narrowFacts(e.c, env, true);
        const a = this.withNarrow(env, facts.whenTrue, () => this.ex(e.a, env, expected));
        const b = this.withNarrow(env, facts.whenFalse, () => this.ex(e.b, env, expected ?? a.ty));
        return { ir: { cond: [c.ir, a.ir, b.ir] }, ty: this.join(a.ty, b.ty, e.pos) };
      }
      case "as": {
        const r = this.ex(e.e, env);
        const t = this.resolveType(e.type, env.mod, env.tparams);
        return { ir: { as: r.ir, type: tyStr(t) }, ty: t };
      }
      case "list": {
        let el: Ty | undefined = expected && unOpt(expected).k === "List" ? (unOpt(expected) as { el: Ty }).el : undefined;
        const items: IRExpr[] = [];
        for (const it of e.items) {
          const r = this.ex(it, env, el);
          if (!el) el = r.ty.k === "None" ? T.Opt(T.Unknown) : r.ty;
          else if (!assignable(r.ty, el)) {
            if (assignable(el, r.ty)) el = r.ty; else this.expectAssign(r.ty, el, it.pos);
          }
          items.push(r.ir);
        }
        return { ir: { list: items }, ty: T.List(el ?? T.Unknown) };
      }
      case "map": {
        let val: Ty | undefined = expected && unOpt(expected).k === "Map" ? (unOpt(expected) as { val: Ty }).val : undefined;
        const entries: [IRExpr, IRExpr][] = [];
        for (const [k, v] of e.entries) {
          const kr = this.ex(k, env, T.String);
          this.expectAssign(kr.ty, T.String, k.pos);
          const vr = this.ex(v, env, val);
          if (!val) val = vr.ty; else this.expectAssign(vr.ty, val, v.pos);
          entries.push([kr.ir, vr.ir]);
        }
        return { ir: { map: entries }, ty: T.Map(val ?? T.Unknown) };
      }
      case "lambda": throw new CompileError("E0020", "Lambdas are only allowed as template fn arguments", e.pos);
    }
  }

  resolvedValue(r: Resolved, env: Env, pos: Pos, expected?: Ty): ExprRes {
    switch (r.k) {
      case "value": return r.r.key && env.narrow.has(r.r.key) ? { ...r.r, ty: env.narrow.get(r.r.key)! } : r.r;
      case "targ": return this.targValue(r.arg, env, pos);
      case "sym": {
        if (r.sym.kind === "map" || r.sym.kind === "track") throw new CompileError("E0020", `'${r.sym.name}' is a ${r.sym.kind}, not a value`, pos);
        throw new CompileError("E0020", `'${r.sym.name}' is a ${r.sym.kind}, not a value`, pos);
      }
      default: void expected; throw new CompileError("E0020", "Not a value", pos);
    }
  }

  join(a: Ty, b: Ty, pos: Pos): Ty {
    if (a.k === "Unknown") return b;
    if (b.k === "Unknown") return a;
    if (a.k === "None" && b.k === "None") return T.None;
    if (a.k === "None") return T.Opt(b);
    if (b.k === "None") return T.Opt(a);
    if (assignable(b, a)) return a;
    if (assignable(a, b)) return b;
    throw new CompileError("E0020", `Branches have different types: ${tyShow(a)} and ${tyShow(b)}`, pos);
  }

  withNarrow<R>(env: Env, facts: Map<string, Ty>, f: () => R): R {
    if (!facts.size) return f();
    const saved = env.narrow;
    env.narrow = new Map([...saved, ...facts]);
    try { return f(); } finally { env.narrow = saved; }
  }

  narrowFacts(e: A.Expr, env: Env, _top: boolean): { whenTrue: Map<string, Ty>; whenFalse: Map<string, Ty> } {
    const empty = { whenTrue: new Map<string, Ty>(), whenFalse: new Map<string, Ty>() };
    if (e.k === "bin" && (e.op === "!=" || e.op === "==")) {
      const [x, other] = e.r.k === "none" ? [e.l, e.r] : e.l.k === "none" ? [e.r, e.l] : [null, null];
      if (!x || !other) return empty;
      let r: ExprRes;
      try { r = this.quiet(() => this.ex(x, env)); } catch { return empty; }
      if (!r.key || (r.ty.k !== "Opt")) return empty;
      const m = new Map([[r.key, r.ty.inner]]);
      return e.op === "!=" ? { whenTrue: m, whenFalse: new Map() } : { whenTrue: new Map(), whenFalse: m };
    }
    if (e.k === "bin" && e.op === "and") {
      const a = this.narrowFacts(e.l, env, false);
      const b = this.withNarrow(env, a.whenTrue, () => this.narrowFacts(e.r, env, false));
      return { whenTrue: new Map([...a.whenTrue, ...b.whenTrue]), whenFalse: new Map() };
    }
    if (e.k === "bin" && e.op === "or") {
      const a = this.narrowFacts(e.l, env, false);
      const b = this.withNarrow(env, a.whenFalse, () => this.narrowFacts(e.r, env, false));
      return { whenTrue: new Map(), whenFalse: new Map([...a.whenFalse, ...b.whenFalse]) };
    }
    if (e.k === "unary" && e.op === "not") {
      const a = this.narrowFacts(e.e, env, false);
      return { whenTrue: a.whenFalse, whenFalse: a.whenTrue };
    }
    return empty;
  }

  quiet<R>(f: () => R): R {
    const n = this.diags.list.length;
    try { return f(); } finally { this.diags.list.length = n; }
  }

  binary(e: A.Expr & { k: "bin" }, env: Env, expected?: Ty): ExprRes {
    const op = e.op;
    if (op === "and" || op === "or") {
      const l = this.ex(e.l, env, T.Bool);
      this.expectAssign(l.ty, T.Bool, e.l.pos);
      const facts = this.narrowFacts(e.l, env, false);
      const r = this.withNarrow(env, op === "and" ? facts.whenTrue : facts.whenFalse, () => this.ex(e.r, env, T.Bool));
      this.expectAssign(r.ty, T.Bool, e.r.pos);
      return { ir: { op, args: [l.ir, r.ir] }, ty: T.Bool };
    }
    if (op === "??") {
      const l = this.ex(e.l, env);
      if (l.ty.k !== "Opt" && l.ty.k !== "None" && l.ty.k !== "Unknown") throw new CompileError("E0020", `Left side of '??' is not optional (${tyShow(l.ty)})`, e.pos);
      const inner = unOpt(l.ty);
      const r = this.ex(e.r, env, inner.k === "None" ? expected : inner);
      const ty = inner.k === "None" ? r.ty : (assignable(r.ty, inner) ? inner : this.join(inner, r.ty, e.pos));
      return { ir: { op: "??", args: [l.ir, r.ir] }, ty };
    }
    if (op === "==" || op === "!=") {
      let l: ExprRes, r: ExprRes;
      try { l = this.ex(e.l, env); r = this.ex(e.r, env, l.ty.k === "None" ? undefined : l.ty); }
      catch (err) {
        if (err instanceof CompileError && err.diag.code === "E0024") { r = this.ex(e.r, env); l = this.ex(e.l, env, r.ty); }
        else throw err;
      }
      if (!assignable(l.ty, r.ty) && !assignable(r.ty, l.ty) && !(isOptOf(l.ty, r.ty) || isOptOf(r.ty, l.ty)))
        throw new CompileError("E0020", `Cannot compare ${tyShow(l.ty)} with ${tyShow(r.ty)}`, e.pos);
      return { ir: { op, args: [l.ir, r.ir] }, ty: T.Bool };
    }
    if (op === "<" || op === "<=" || op === ">" || op === ">=") {
      const l = this.ex(e.l, env), r = this.ex(e.r, env);
      const ok = (isNumeric(l.ty) && isNumeric(r.ty)) || (l.ty.k === "String" && r.ty.k === "String") || l.ty.k === "Unknown" || r.ty.k === "Unknown";
      if (!ok) {
        if (l.ty.k === "Opt" || r.ty.k === "Opt") throw new CompileError("E0027", "Optional value compared without narrowing", e.pos);
        throw new CompileError("E0020", `Cannot order ${tyShow(l.ty)} and ${tyShow(r.ty)}`, e.pos);
      }
      return { ir: { op, args: [l.ir, r.ir] }, ty: T.Bool };
    }
    if (op === "in" || op === "not in") {
      const r = this.ex(e.r, env);
      let want: Ty | undefined;
      if (r.ty.k === "List") want = r.ty.el; else if (r.ty.k === "Map" || r.ty.k === "String") want = T.String;
      else if (r.ty.k !== "Unknown") throw new CompileError("E0020", `'in' needs a List, Map or String (found ${tyShow(r.ty)})`, e.r.pos);
      const l = this.ex(e.l, env, want);
      if (want) this.expectAssign(l.ty, want, e.l.pos);
      return { ir: { op, args: [l.ir, r.ir] }, ty: T.Bool };
    }
    const l = this.ex(e.l, env, expected);
    const r = this.ex(e.r, env, op === "+" && (l.ty.k === "List" || l.ty.k === "String") ? l.ty : (expected ?? (l.ty.k === "Float" ? T.Float : undefined)));
    const bad = () => {
      if (l.ty.k === "Opt" || r.ty.k === "Opt") return new CompileError("E0027", "Optional value used in arithmetic without narrowing", e.pos);
      if (l.ty.k === "Text" || r.ty.k === "Text") return new CompileError("E0020", "Text cannot be concatenated; use interpolation", e.pos);
      return new CompileError("E0020", `Operator '${op}' cannot be applied to ${tyShow(l.ty)} and ${tyShow(r.ty)}`, e.pos);
    };
    if (l.ty.k === "Unknown" || r.ty.k === "Unknown") return { ir: { op, args: [l.ir, r.ir] }, ty: T.Unknown };
    if (op === "+" && l.ty.k === "String" && r.ty.k === "String") return { ir: { op, args: [l.ir, r.ir], t: "String" }, ty: T.String };
    if (op === "+" && l.ty.k === "List" && r.ty.k === "List") {
      if (!assignable(r.ty, l.ty)) throw bad();
      return { ir: { op, args: [l.ir, r.ir], t: "List" }, ty: l.ty };
    }
    if (!isNumeric(l.ty) || !isNumeric(r.ty)) throw bad();
    const t = l.ty.k === "Float" || r.ty.k === "Float" ? T.Float : T.Int;
    return { ir: { op, args: [l.ir, r.ir], t: t.k }, ty: t };
  }

  stringLit(e: A.StrExpr, env: Env): ExprRes {
    if (e.parts.every(p => typeof p === "string")) return { ir: { lit: e.parts.join("") }, ty: T.String };
    const parts: IRExpr[] = [];
    for (const p of e.parts) {
      if (typeof p === "string") { parts.push({ lit: p }); continue; }
      if ("hash" in p) { parts.push({ lit: "#" }); continue; }
      if (p.icu) throw new CompileError("E0020", "plural/select is only allowed in Text", p.pos);
      const r = this.ex(p.expr, env);
      const t = unOpt(r.ty);
      if (!["Int", "Float", "String", "Bool", "Enum", "Unknown"].includes(t.k)) throw new CompileError("E0020", `${tyShow(r.ty)} cannot be interpolated into a String`, p.pos);
      parts.push(r.ir);
    }
    return { ir: { strfmt: parts }, ty: T.String };
  }

  isDisplayable(t: Ty): boolean {
    switch (t.k) {
      case "Int": case "Float": case "String": case "Text": case "Enum": case "Unknown": return true;
      case "Record": { const s = this.allSyms.get(t.name) as TypeSym; return !!s.attrs.display; }
      default: return false;
    }
  }

  textLit(e: A.StrExpr, env: Env): IRExpr {
    const args: Record<string, IRExpr> = {};
    const argSrc = new Map<string, string>();
    const build = (parts: A.StrPart[], inPlural: boolean): string => {
      let out = "";
      for (const p of parts) {
        if (typeof p === "string") { out += escapeMsg(p, inPlural); continue; }
        if ("hash" in p) { out += "#"; continue; }
        const r = this.ex(p.expr, env);
        let name = p.name;
        if (!name) {
          if (p.expr.k === "name") name = p.expr.name;
          else if (p.expr.k === "field") name = p.expr.name;
          else throw new CompileError("E0001", `A complex interpolation must be named: {name = ${p.src}}`, p.pos);
        }
        if (argSrc.has(name) && argSrc.get(name) !== p.src) throw new CompileError("E0001", `Placeholder '${name}' is used for two different values; name one explicitly`, p.pos);
        argSrc.set(name, p.src);
        if (p.icu?.kind === "plural") {
          if (!isNumeric(r.ty) && r.ty.k !== "Unknown") throw new CompileError("E0020", `plural needs a number (found ${tyShow(r.ty)})`, p.pos);
        } else if (p.icu?.kind === "select") {
          if (!["Enum", "String", "Bool", "Int", "Unknown"].includes(r.ty.k)) throw new CompileError("E0020", `select needs an enum, String or Bool (found ${tyShow(r.ty)})`, p.pos);
        } else if (!this.isDisplayable(r.ty)) {
          throw new CompileError("E0602", `Interpolated value of type ${tyShow(r.ty)} is not displayable`, p.pos);
        }
        args[name] = r.ir;
        if (p.icu) out += `{${name}, ${p.icu.kind}, ${p.icu.cases.map(c => `${c.key} {${build(c.parts, p.icu!.kind === "plural")}}`).join(" ")}}`;
        else out += `{${name}}`;
      }
      return out;
    };
    const source = build(e.parts, false);
    let handle = this.stringByAst.get(e);
    if (!handle) {
      handle = `@@S${this.strings.length}`;
      this.stringByAst.set(e, handle);
      const ps: PendingString = {
        handle, scope: env.textScope, ordinal: 0, source, placeholders: Object.keys(args).sort(), pos: e.pos,
        context: {
          ...(e.notes?.length || env.notes?.length ? { note: (e.notes ?? env.notes)!.join("\n") } : {}),
          ...(env.speaker ? { speaker: env.speaker } : {}),
          ...(env.tags?.length ? { tags: env.tags } : {}),
          ...(env.node ? { node: env.node.name } : {}),
          file: e.pos.file, line: e.pos.line,
        },
      };
      if (env.pin) {
        ps.pinned = env.pin.n === 0 ? env.pin.id : `${env.pin.id}.${env.pin.n + 1}`;
        env.pin.n++;
      } else if (e.pin) ps.pinned = e.pin;
      else if (env.dataPath) ps.fixed = env.dataPath;
      else {
        const n = (this.scopeCounters.get(env.textScope) ?? 0) + 1;
        this.scopeCounters.set(env.textScope, n);
        ps.ordinal = n;
      }
      this.strings.push(ps);
    }
    return { text: handle, args };
  }

  matchArgs(params: { name: string; hasDefault: boolean }[], args: A.Arg[], what: string, pos: Pos, allowTags = false): { byName: Map<string, A.Arg>; tags: A.Tag[] } {
    const byName = new Map<string, A.Arg>();
    const tags: A.Tag[] = [];
    let posIdx = 0;
    let named = false;
    for (const a of args) {
      if (a.tag) { if (!allowTags) throw new CompileError("E0020", "Tags are not allowed here", a.pos); tags.push(a.tag); continue; }
      if (a.name) {
        named = true;
        if (!params.some(p => p.name === a.name)) throw new CompileError("E0022", `${what} has no parameter or field '${a.name}'`, a.pos);
        if (byName.has(a.name)) throw new CompileError("E0011", `'${a.name}' given twice`, a.pos);
        byName.set(a.name, a);
      } else {
        if (named) throw new CompileError("E0001", "Positional arguments must come before named ones", a.pos);
        while (posIdx < params.length && byName.has(params[posIdx].name)) posIdx++;
        if (posIdx >= params.length) throw new CompileError("E0020", `Too many arguments for ${what}`, a.pos);
        byName.set(params[posIdx++].name, a);
      }
    }
    return { byName, tags };
  }

  callArgs(params: P[], args: A.Arg[], env: Env, what: string, pos: Pos, defMod: Mod): Record<string, IRExpr> {
    const { byName } = this.matchArgs(params.map(p => ({ name: p.name, hasDefault: !!p.def })), args, what, pos);
    const out: Record<string, IRExpr> = {};
    for (const p of params) {
      const a = byName.get(p.name);
      if (a) {
        if (!a.expr) throw new CompileError("E0020", `Argument '${p.name}' must be a value`, a.pos);
        const r = this.ex(a.expr, env, p.ty);
        this.expectAssign(r.ty, p.ty, a.expr.pos, env);
        out[p.name] = r.ir;
      } else if (p.def) {
        const denv: Env = { ...this.constEnv(defMod, `${defMod.name}`), allowState: true, ctxKind: "fn" };
        const r = this.ex(p.def, denv, p.ty);
        this.expectAssign(r.ty, p.ty, p.def.pos);
        out[p.name] = r.ir;
      } else throw new CompileError("E0021", `Missing argument '${p.name}' for ${what}`, pos);
    }
    return out;
  }

  call(e: A.Expr & { k: "call" }, env: Env, expected?: Ty): ExprRes {
    let r: Resolved;
    if (e.callee.k === "name" || e.callee.k === "field") r = this.resolvePath(e.callee, env);
    else throw new CompileError("E0020", "This expression cannot be called", e.pos);
    if (r.k === "builtin") return this.builtinCall(r.name, e, env, expected);
    if (r.k === "targ" && r.arg.k === "fn") return this.callFnArg(r.arg, e, env);
    if (r.k !== "sym") throw new CompileError("E0020", "This value cannot be called", e.pos);
    const s = r.sym;
    switch (s.kind) {
      case "type": return this.construct(s, e.args, env, e.pos, expected && unOpt(expected).k === "Record" ? unOpt(expected) : undefined);
      case "fn": {
        if (env.fnStack.includes(s.q) || s.inlining > 0 && env.fnStack.includes(s.q)) throw new CompileError("E0041", `Recursive fn '${s.name}'`, e.pos);
        const args = this.callArgs(s.params!, e.args, env, `fn ${s.name}`, e.pos, s.mod);
        return this.inlineFn(s, args, env, e.pos);
      }
      case "const": {
        if (s.decl.value.k === "lambda") return this.callFnArg({ k: "fn", lambda: s.decl.value, ty: { k: "Fn", params: [], ret: T.Unknown }, host: null }, e, env, s.mod);
        break;
      }
      case "extern": {
        if (s.ext === "action") throw new CompileError("E0020", `Action '${s.name}' can only be called with 'do'`, e.pos);
        if (env.ctxKind === "const" || env.ctxKind === "data") throw new CompileError("E0040", `Constant initializers cannot call query '${s.name}'`, e.pos);
        if (env.stateRead) env.stateRead.v = true;
        const args = this.callArgs(s.params!, e.args, env, `query ${s.name}`, e.pos, s.mod);
        return { ir: { query: s.q, args: s.params!.map(p => args[p.name]) }, ty: s.ret! };
      }
      case "map": throw new CompileError("E0020", `Map '${s.name}' must be entered with 'call' or '->'`, e.pos);
    }
    throw new CompileError("E0020", `'${s.name}' cannot be called`, e.pos);
  }

  callFnArg(arg: TArg & { k: "fn" }, e: A.Expr & { k: "call" }, env: Env, lambdaMod?: Mod): ExprRes {
    if (arg.fnSym) {
      const fs = arg.fnSym;
      if (!fs.params) this.signature(fs);
      const args = this.callArgs(fs.params!, e.args, env, `fn ${fs.name}`, e.pos, fs.mod);
      return this.inlineFn(fs, args, env, e.pos);
    }
    const lam = arg.lambda!;
    if (e.args.length !== lam.params.length) throw new CompileError("E0020", `Expected ${lam.params.length} argument(s)`, e.pos);
    const henv = lambdaMod ? { ...this.constEnv(lambdaMod, env.textScope), allowState: true, ctxKind: "fn" as const } : this.hostEnv(env, arg.host);
    henv.scopes = [new Map()];
    lam.params.forEach((p, i) => {
      const r = this.ex(e.args[i].expr!, env, arg.ty.params[i]);
      henv.scopes[0].set(p, { k: "inline", ir: r.ir, ty: arg.ty.params[i] ?? r.ty });
    });
    const body = this.ex(lam.body, henv, arg.ty.ret);
    if (arg.ty.ret.k !== "Unknown") this.expectAssign(body.ty, arg.ty.ret, lam.body.pos);
    return { ir: body.ir, ty: arg.ty.ret.k === "Unknown" ? body.ty : arg.ty.ret };
  }

  inlineFn(s: Sym & { kind: "fn" }, args: Record<string, IRExpr>, env: Env, pos: Pos): ExprRes {
    if (env.fnStack.includes(s.q)) throw new CompileError("E0041", `Recursive fn '${s.name}'`, pos);
    const fenv: Env = { ...this.constEnv(s.mod, s.q), allowState: env.allowState || env.ctxKind === "fn", ctxKind: env.ctxKind === "const" || env.ctxKind === "data" ? env.ctxKind : "fn", fnStack: [...env.fnStack, s.q], stateRead: env.stateRead };
    for (const p of s.params!) fenv.scopes[0].set(p.name, { k: "inline", ir: args[p.name], ty: p.ty });
    s.inlining++;
    try {
      const body = this.ex(s.decl.body, fenv, s.ret);
      return { ir: body.ir, ty: s.ret! };
    } finally { s.inlining--; }
  }

  construct(s: TypeSym, args: A.Arg[], env: Env, pos: Pos, expected?: Ty, opts: { partial?: boolean; skip?: Set<string>; preset?: Record<string, IRExpr> } = {}): ExprRes & { tags: A.Tag[]; fields: Record<string, IRExpr> } {
    const fields = this.typeFields(s);
    const avail = fields.filter(f => !opts.skip?.has(f.name));
    const { byName, tags } = this.matchArgs(avail.map(f => ({ name: f.name, hasDefault: f.def !== undefined })), args, s.name, pos, true);
    const sub = new Map<string, Ty>();
    if (expected && expected.k === "Record" && expected.name === s.q) s.params.forEach((p, i) => sub.set(p, expected.args[i]));
    const out: Record<string, IRExpr> = { ...(opts.preset ?? {}) };
    const savedPath = env.dataPath;
    for (const f of fields) {
      if (opts.skip?.has(f.name)) continue;
      const a = byName.get(f.name);
      if (!a) {
        if (f.def === undefined && !opts.partial) {
          if (unOpt(f.ty) !== f.ty) { out[f.name] = { lit: null }; continue; }
          throw new CompileError("E0021", `Missing required field '${f.name}' of ${s.name}`, pos);
        }
        if (f.def !== undefined && !opts.partial) out[f.name] = { lit: f.def };
        continue;
      }
      if (!a.expr) throw new CompileError("E0020", `Field '${f.name}' needs a value`, a.pos);
      if (opts.partial && a.expr.k === "name" && a.expr.name === "_") continue;
      const want = substTy(f.ty, sub);
      if (savedPath) env.dataPath = `${savedPath}.${f.name}`;
      const r = this.ex(a.expr, env, want.k === "Param" ? undefined : want);
      env.dataPath = savedPath;
      if (!unify(f.ty, r.ty, sub)) this.expectAssign(r.ty, substTy(f.ty, sub), a.expr.pos, env);
      if (f.range) {
        const c = this.tryConst(r.ir);
        if (typeof c === "number" && (c < f.range[0] || c > f.range[1]) && !f.clamp) this.err("E0020", `${c} is outside ${f.range[0]}..${f.range[1]}`, a.expr.pos);
      }
      out[f.name] = r.ir;
    }
    env.dataPath = savedPath;
    const targs = s.params.map(p => sub.get(p) ?? T.Unknown);
    return { ir: { rec: s.q, fields: out }, ty: { k: "Record", name: s.q, args: targs }, tags, fields: out };
  }

  builtinCall(name: string, e: A.Expr & { k: "call" }, env: Env, expected?: Ty): ExprRes {
    const pos = e.pos;
    const n = e.args.length;
    const want = (k: number) => { if (n !== k) throw new CompileError("E0020", `${name}() takes ${k} argument(s)`, pos); };
    const arg = (i: number, exp?: Ty) => {
      const a = e.args[i];
      if (!a.expr) throw new CompileError("E0020", `Argument ${i + 1} of ${name}() must be a value`, a.pos);
      return this.ex(a.expr, env, exp);
    };
    const fn = (ty: Ty, args: IRArg[]) => ({ ir: { fn: name, args } as IRExpr, ty });
    const random = () => { if (env.ctxKind === "const" || env.ctxKind === "data") throw new CompileError("E0040", `${name}() uses randomness`, pos); };
    const stateFn = () => {
      if (env.ctxKind === "const" || env.ctxKind === "data") throw new CompileError("E0040", `${name}() reads session state`, pos);
      if (env.stateRead) env.stateRead.v = true;
    };
    switch (name) {
      case "len": {
        want(1); const a = arg(0);
        if (!["List", "Map", "String", "Unknown"].includes(a.ty.k)) throw new CompileError("E0020", `len() needs a List, Map or String (found ${tyShow(a.ty)})`, pos);
        return fn(T.Int, [a.ir]);
      }
      case "min": case "max": {
        want(2); const a = arg(0, expected), b = arg(1, expected);
        if (!isNumeric(a.ty) || !isNumeric(b.ty)) throw new CompileError("E0020", `${name}() needs numbers`, pos);
        return fn(a.ty.k === "Float" || b.ty.k === "Float" ? T.Float : T.Int, [a.ir, b.ir]);
      }
      case "clamp": {
        want(3); const a = arg(0, expected), b = arg(1, expected), c = arg(2, expected);
        if (![a, b, c].every(x => isNumeric(x.ty))) throw new CompileError("E0020", "clamp() needs numbers", pos);
        return fn([a, b, c].some(x => x.ty.k === "Float") ? T.Float : T.Int, [a.ir, b.ir, c.ir]);
      }
      case "abs": { want(1); const a = arg(0, expected); if (!isNumeric(a.ty)) throw new CompileError("E0020", "abs() needs a number", pos); return fn(a.ty, [a.ir]); }
      case "floor": case "ceil": case "round": { want(1); const a = arg(0); if (!isNumeric(a.ty)) throw new CompileError("E0020", `${name}() needs a number`, pos); return fn(T.Int, [a.ir]); }
      case "int": { want(1); const a = arg(0); if (!["Int", "Float", "String", "Bool", "Unknown"].includes(a.ty.k)) throw new CompileError("E0020", `int() cannot convert ${tyShow(a.ty)}`, pos); return fn(T.Int, [a.ir]); }
      case "float": { want(1); const a = arg(0); if (!["Int", "Float", "String", "Unknown"].includes(a.ty.k)) throw new CompileError("E0020", `float() cannot convert ${tyShow(a.ty)}`, pos); return fn(T.Float, [a.ir]); }
      case "str": {
        want(1); const a = arg(0);
        if (a.ty.k === "Text") throw new CompileError("E0020", "Text never converts to String", pos);
        if (a.ty.k === "Opt") throw new CompileError("E0027", "Optional value passed to str() without narrowing", pos);
        return fn(T.String, [a.ir]);
      }
      case "contains": {
        want(2); const c = arg(0);
        const el = c.ty.k === "List" ? c.ty.el : (c.ty.k === "Map" || c.ty.k === "String") ? T.String : T.Unknown;
        if (el.k === "Unknown" && c.ty.k !== "Unknown") throw new CompileError("E0020", "contains() needs a List, Map or String", pos);
        const x = arg(1, el); this.expectAssign(x.ty, el, pos);
        return fn(T.Bool, [c.ir, x.ir]);
      }
      case "keys": { want(1); const a = arg(0); if (a.ty.k !== "Map" && a.ty.k !== "Unknown") throw new CompileError("E0020", "keys() needs a Map", pos); return fn(T.List(T.String), [a.ir]); }
      case "values": { want(1); const a = arg(0); if (a.ty.k !== "Map" && a.ty.k !== "Unknown") throw new CompileError("E0020", "values() needs a Map", pos); return fn(T.List(a.ty.k === "Map" ? a.ty.val : T.Unknown), [a.ir]); }
      case "any": case "all": { want(1); const a = arg(0, T.List(T.Bool)); this.expectAssign(a.ty, T.List(T.Bool), pos); return fn(T.Bool, [a.ir]); }
      case "random_int": { want(2); random(); const a = arg(0, T.Int), b = arg(1, T.Int); this.expectAssign(a.ty, T.Int, pos); this.expectAssign(b.ty, T.Int, pos); return fn(T.Int, [a.ir, b.ir]); }
      case "chance": { want(1); random(); const a = arg(0, T.Float); this.expectAssign(a.ty, T.Float, pos); return fn(T.Bool, [a.ir]); }
      case "pick": { want(1); random(); const a = arg(0, expected ? T.List(expected) : undefined); if (a.ty.k !== "List" && a.ty.k !== "Unknown") throw new CompileError("E0020", "pick() needs a List", pos); return fn(a.ty.k === "List" ? a.ty.el : T.Unknown, [a.ir]); }
      case "raw": { want(1); const a = arg(0, T.String); this.expectAssign(a.ty, T.String, pos); return fn(T.Text, [a.ir]); }
      case "depth": want(0); stateFn(); return fn(T.Int, []);
      case "entered_via": want(0); stateFn(); return fn(T.Opt(T.String), []);
      case "current_track": want(0); stateFn(); return fn(T.String, []);
      case "visits": case "visited": case "turns_since": {
        want(1); stateFn();
        const node = this.nodeRef(e.args[0].expr!, env);
        return fn(name === "visits" ? T.Int : name === "visited" ? T.Bool : T.Opt(T.Int), [{ node }]);
      }
      case "running": case "running_keys": {
        want(1); stateFn();
        const tr = this.trackRefExpr(e.args[0].expr!, env, name === "running" ? "optional" : "forbidden");
        return fn(name === "running" ? T.Bool : T.List(T.String), [{ track: tr.track.q, key: tr.key ?? null }]);
      }
    }
    throw new CompileError("E0010", `Unknown function ${name}`, pos);
  }

  nodeRef(e: A.Expr, env: Env): string {
    const path = exprPath(e);
    if (!path) throw new CompileError("E0020", "Expected a node name", e.pos);
    if (env.map) {
      const prefix = env.ctx ? env.ctx.prefix : "";
      const local = prefix + path.join(".");
      const n = env.map.byName.get(local) ?? env.map.byName.get(env.map.aliases.get(local) ?? "");
      if (n) { if (!env.ctx && n.name === local) this.ref(`node:${env.map.sym.q}.${n.name}`, e.pos, path); return `${env.map.sym.q}.${n.name}`; }
    }
    for (let i = path.length - 1; i >= 1; i--) {
      let s: Sym;
      try { s = this.lookupSymPath(path.slice(0, i), env.mod, e.pos); } catch { continue; }
      if (s.kind === "map") {
        const st = this.mapStruct(s);
        const nn = path.slice(i).join(".");
        const n = st.byName.get(nn) ?? st.byName.get(st.aliases.get(nn) ?? "");
        if (!n) throw new CompileError("E0303", `Map '${s.name}' has no node '${nn}'`, e.pos);
        if (n.name === nn) this.ref(`node:${s.q}.${n.name}`, e.pos, path);
        return `${s.q}.${n.name}`;
      }
    }
    throw new CompileError("E0303", `Unknown node '${path.join(".")}'`, e.pos);
  }

  trackRefExpr(e: A.Expr, env: Env, key: "required" | "optional" | "forbidden"): { track: TrackSym; key?: IRExpr } {
    let base = e, keyE: A.Expr | undefined;
    if (e.k === "index") { base = e.obj; keyE = e.index; }
    return this.trackRef({ name: exprPath(base) ?? [], key: keyE, pos: e.pos }, env, key);
  }

  trackRef(r: A.TrackRef, env: Env, keyMode: "required" | "optional" | "forbidden" | "star"): { track: TrackSym; key?: IRExpr; star?: boolean } {
    let s: Sym;
    try { s = this.lookupSymPath(r.name, env.mod, r.pos); } catch { throw new CompileError("E0801", `Unknown track '${r.name.join(".")}'`, r.pos); }
    if (s.kind !== "track") throw new CompileError("E0801", `'${r.name.join(".")}' is not a track`, r.pos);
    if (r.key === "*") {
      if (!s.keyed) throw new CompileError("E0805", `Track '${s.name}' is not keyed`, r.pos);
      if (keyMode !== "star") throw new CompileError("E0001", "[*] is only allowed with stop", r.pos);
      return { track: s, star: true };
    }
    if (r.key && !s.keyed) throw new CompileError("E0805", `Track '${s.name}' is not keyed, so it takes no key`, r.pos);
    if (!r.key && s.keyed && (keyMode === "required" || keyMode === "star")) throw new CompileError("E0805", `Keyed track '${s.name}' needs a key`, r.pos);
    if (r.key && keyMode === "forbidden") throw new CompileError("E0805", "running_keys() takes the track family, not an instance", r.pos);
    let key: IRExpr | undefined;
    if (r.key) { const k = this.ex(r.key, env, T.String); this.expectAssign(k.ty, T.String, r.key.pos); key = k.ir; }
    return { track: s, key };
  }

  mapStruct(s: MapSym): MapStruct {
    if (s.st) return s.st;
    if (!s.params) this.signature(s);
    const st: MapStruct = {
      sym: s, nodes: [], byName: new Map(), aliases: new Map(), mapHandlers: [], locals: [], entry: "",
      sequential: s.decl.attrs.some(a => a.name === "sequential"), endless: s.decl.attrs.some(a => a.name === "endless"),
    };
    s.st = st;
    const names = new Set<string>();
    const claim = (n: string, pos: Pos) => {
      if (names.has(n)) this.err("E0011", `Duplicate node name '${n}' in map '${s.name}'`, pos);
      names.add(n);
    };
    const walk = (items: A.MapItem[], groups: GroupEntry[], ctx: ExpCtx | null, prefix: string): string | undefined => {
      let first: string | undefined;
      for (const it of items) {
        switch (it.k) {
          case "local":
            for (const v of it.vars) {
              if (st.locals.some(l => l.name === prefix + v.name)) this.err("E0011", `Duplicate local '${v.name}'`, v.pos);
              if (!ctx && s.params!.some(p => p.name === v.name)) this.err("E0012", `Local '${v.name}' shadows a parameter`, v.pos);
              st.locals.push({ name: prefix + v.name, v, ctx });
              ctx?.locals.add(v.name);
            }
            break;
          case "on": case "when":
            if (groups.length) groups[0].handlers.push(it);
            else st.mapHandlers.push(it);
            break;
          case "node": {
            const name = prefix + it.name;
            claim(name, it.pos);
            ctx?.nodes.add(it.name);
            const ne: NodeEntry = { name, decl: it, groups: [...groups], ctx, fromTemplate: !!ctx };
            st.nodes.push(ne);
            st.byName.set(name, ne);
            first ??= name;
            this.positions.nodes.set(`${s.q}.${name}`, it.pos);
            break;
          }
          case "group": {
            const name = prefix + it.name;
            claim(name, it.pos);
            ctx?.nodes.add(it.name);
            const g: GroupEntry = { name, handlers: [], ctx, textScope: `${s.q}.${name}` };
            const f = walk(it.items, [g, ...groups], ctx, prefix);
            if (f) { st.aliases.set(name, f); first ??= f; }
            else this.err("E0303", `Group '${it.name}' has no nodes`, it.pos);
            break;
          }
          case "use": {
            const name = prefix + it.as;
            claim(name, it.pos);
            ctx?.nodes.add(it.as);
            const modForLookup = ctx ? ctx.tmpl.mod : s.mod;
            const t = this.lookupSymPath(it.template, modForLookup, it.pos);
            if (t.kind !== "template") throw new CompileError("E0020", `'${it.template.join(".")}' is not a template`, it.pos);
            if (this.templateStack.includes(t.q)) throw new CompileError("E0401", `Recursive template expansion of '${t.name}'`, it.pos);
            const nctx = this.makeExpCtx(t, it, ctx, name + ".", modForLookup);
            const g: GroupEntry = { name, handlers: [], ctx: nctx, textScope: `${s.q}.${name}` };
            this.templateStack.push(t.q);
            let f: string | undefined;
            try { f = walk(t.decl.items, [g, ...groups], nctx, name + "."); } finally { this.templateStack.pop(); }
            if (f) { st.aliases.set(name, f); first ??= f; }
            break;
          }
        }
      }
      return first;
    };
    walk(s.decl.items, [], null, "");
    const direct = st.nodes.find(n => !n.fromTemplate) ?? st.nodes[0];
    if (!direct) throw new CompileError("E0303", `Map '${s.name}' has no nodes`, s.pos);
    st.entry = direct.name;
    return st;
  }

  makeExpCtx(t: Sym & { kind: "template" }, use: A.UseDecl, host: ExpCtx | null, prefix: string, hostMod: Mod): ExpCtx {
    const d = t.decl;
    if (use.typeArgs.length && use.typeArgs.length !== d.typeParams.length) throw new CompileError("E0020", `Template '${t.name}' takes ${d.typeParams.length} type argument(s)`, use.pos);
    const typeArgs = new Map<string, Ty>();
    d.typeParams.forEach((p, i) => { if (use.typeArgs[i]) typeArgs.set(p, this.resolveType(use.typeArgs[i], hostMod, host ? host.typeArgs : new Map())); });
    const ctx: ExpCtx = { tmpl: t, prefix, args: new Map(), typeArgs, host, locals: new Set(), nodes: new Set() };
    const tp = new Map<string, Ty>(d.typeParams.map(p => [p, { k: "Param", name: p } as Ty]));
    const { byName } = this.matchArgs(d.params.map(p => ({ name: p.name, hasDefault: !!p.default })), use.args, `template ${t.name}`, use.pos);
    for (const p of d.params) {
      const declTy = this.resolveType(p.type, t.mod, tp);
      const a = byName.get(p.name);
      if (!a) {
        if (p.default) { ctx.args.set(p.name, { k: "expr", expr: p.default, ty: declTy, host: null }); continue; }
        throw new CompileError("E0021", `Missing template argument '${p.name}'`, use.pos);
      }
      if (declTy.k === "Target") {
        let target = a.target;
        if (!target && a.expr) target = exprToTarget(a.expr);
        if (!target) throw new CompileError("E0020", `Argument '${p.name}' must be a target`, a.pos);
        ctx.args.set(p.name, { k: "target", target, host });
      } else if (declTy.k === "Fn") {
        if (a.expr?.k === "lambda") ctx.args.set(p.name, { k: "fn", lambda: a.expr, ty: declTy, host });
        else {
          const path = a.expr ? exprPath(a.expr) : undefined;
          const fs = path ? this.lookupSymPath(path, hostMod, a.pos) : undefined;
          if (fs?.kind === "fn") ctx.args.set(p.name, { k: "fn", fnSym: fs, ty: declTy, host });
          else if (fs?.kind === "const" && fs.decl.value.k === "lambda") ctx.args.set(p.name, { k: "fn", lambda: fs.decl.value, ty: declTy, host });
          else throw new CompileError("E0020", `Argument '${p.name}' must be a named fn or a lambda`, a.pos);
        }
      } else {
        if (!a.expr) throw new CompileError("E0020", `Argument '${p.name}' must be a value`, a.pos);
        const henv: Env = { mod: hostMod, scopes: [new Map()], ctx: host, tparams: host ? host.typeArgs : new Map(), allowState: true, ctxKind: "node", narrow: new Map(), textScope: `${prefix.slice(0, -1)}`, fnStack: [] };
        const sub = new Map(typeArgs);
        let ty = substTy(declTy, sub);
        if (containsParam(ty)) {
          const r = this.quiet(() => this.ex(a.expr!, { ...henv, map: undefined }, undefined));
          unify(declTy, r.ty, sub);
          for (const [k, v] of sub) if (!typeArgs.has(k)) typeArgs.set(k, v);
          ty = substTy(declTy, sub);
        }
        ctx.args.set(p.name, { k: "expr", expr: a.expr, ty, host });
      }
    }
    for (const [k, v] of ctx.args) if (v.k === "fn") ctx.args.set(k, { ...v, ty: substTy(v.ty, typeArgs) as Ty & { k: "Fn" } });
    return ctx;
  }

  compileMap(s: MapSym) {
    const st = this.mapStruct(s);
    const order = st.nodes.map(n => n.name);
    const baseEnv = (ctx: ExpCtx | null, textScope: string): Env => ({
      mod: ctx ? ctx.tmpl.mod : s.mod, scopes: [new Map()], map: st, ctx, tparams: ctx ? ctx.typeArgs : new Map(),
      allowState: true, ctxKind: "node", narrow: new Map(), textScope, fnStack: [],
    });
    const locals: IRMap["locals"] = [];
    for (const l of st.locals) {
      this.guard(() => {
        const ty = this.localTy(st, l);
        const env = baseEnv(l.ctx, `${s.q}`);
        env.ctxKind = "init";
        const r = this.ex(l.v.init, env, ty);
        this.expectAssign(r.ty, ty, l.v.init.pos);
        const range = l.v.range ? this.constRange(l.v.range, env.mod) : undefined;
        locals.push({ name: l.name, type: tyStr(ty), init: r.ir, ...(range ? { range } : {}), ...(l.v.attrs.some(a => a.name === "clamp") ? { clamp: true } : {}) });
      });
    }
    const map: IRMap = {
      params: s.params!.map(p => ({ name: p.name, type: tyStr(p.ty), ...(p.def ? { default: this.callArgs([p], [], { ...this.constEnv(s.mod, s.q), allowState: true }, s.name, p.pos, s.mod)[p.name] } : {}) })),
      returns: s.ret ? tyStr(s.ret) : null, locals, entry: st.entry, order, nodes: {}, bubble: [],
      ...(st.sequential ? { sequential: true } : {}), ...(st.endless ? { endless: true } : {}),
    };
    const ren = s.decl.attrs.find(a => a.name === "renamed");
    if (ren) map.renamed = ren.args.map(a => a.expr && a.expr.k === "str" ? qualifyRename(s.mod.name, a.expr.raw) : "");
    this.ir.maps[s.q] = map;
    for (const h of st.mapHandlers) {
      if (!h.attrs.some(a => a.name === "bubble")) continue;
      if (h.k === "when") { this.err("E0001", "@bubble applies to 'on' handlers only", h.pos); continue; }
      this.guard(() => {
        const env = baseEnv(null, `${s.q}`);
        map.bubble.push(this.compileHandler(h, env, "bubble", null, s, `${s.q}`));
      });
    }
    for (const ne of st.nodes) this.guard(() => { map.nodes[ne.name] = this.compileNode(st, ne, baseEnv); });
  }

  handlerId(h: object, mapQ: string): string {
    let id = this.handlerIds.get(h);
    if (!id) {
      const n = (this.optCounters.get(`h:${mapQ}`) ?? 0) + 1;
      this.optCounters.set(`h:${mapQ}`, n);
      id = `${mapQ}.h${n}`;
      this.handlerIds.set(h, id);
    }
    return id;
  }

  compileNode(st: MapStruct, ne: NodeEntry, baseEnv: (ctx: ExpCtx | null, scope: string) => Env): IRNode {
    const s = st.sym;
    const d = ne.decl;
    const env = baseEnv(ne.ctx, `${s.q}.${ne.name}`);
    env.node = ne;
    const node: IRNode = { kind: null, payload: {}, tags: [], meta: {}, handlers: [], body: [], op_hash: "" };
    if (d.attrs.some(a => a.name === "entry")) node.entry = true;
    if (d.attrs.some(a => a.name === "recover")) node.recover = true;
    for (const a of d.attrs) {
      if (a.name === "meta") Object.assign(node.meta, this.metaArgs(a, env));
      if (a.name === "tags" || a.name === "tag") for (const x of a.args) if (x.tag) node.tags.push(tagStr(x.tag));
      if (a.name === "renamed") (node as IRNode & { renamed?: string[] }).renamed = a.args.map(x => x.expr && x.expr.k === "str" ? x.expr.raw : "");
    }
    if (ne.groups.length) node.group = ne.groups.map(g => g.name);
    if (d.kind) {
      const ks = this.lookupSymPath(d.kind, env.mod, d.pos);
      if (ks.kind !== "type") throw new CompileError("E0020", `Node kind '${d.kind.join(".")}' is not a record type`, d.pos);
      node.kind = ks.q;
      const fields = this.typeFields(ks);
      for (const p of d.payload) {
        const f = fields.find(f => f.name === p.field);
        if (!f) { this.err("E0022", `${ks.name} has no field '${p.field}'`, p.pos); continue; }
        if (node.payload[p.field]) { this.err("E0011", `Field '${p.field}' assigned twice`, p.pos); continue; }
        this.guard(() => {
          const r = this.ex(p.value, env, f.ty);
          this.expectAssign(r.ty, f.ty, p.value.pos);
          node.payload[p.field] = r.ir;
        });
      }
      for (const f of fields) {
        if (node.payload[f.name] || d.payload.some(p => p.field === f.name)) continue;
        if (f.def !== undefined) node.payload[f.name] = { lit: f.def };
        else if (f.ty.k === "Opt") node.payload[f.name] = { lit: null };
        else this.err("E0021", `Node '${ne.name}' does not assign required field '${f.name}' of ${ks.name}`, d.pos);
      }
    } else if (d.payload.length) {
      this.err("E0022", `Node '${ne.name}' has no kind, so it cannot assign '${d.payload[0].field}'`, d.payload[0].pos);
    }
    const own: (A.Handler | A.When)[] = [];
    const stmts: A.Stmt[] = [];
    for (const x of d.body) (x.k === "on" || x.k === "when" ? own : stmts).push(x as never);
    const res = this.lowerBlock(stmts, env);
    node.body = res.ops;
    node.ownHandlers = own.length > 0;
    if (!res.term && !own.length && !st.sequential) this.err("E0301", `Control can fall off the end of node '${ne.name}' (add a transition, choice or await)`, d.pos);
    const chain: { h: A.Handler | A.When; ctx: ExpCtx | null; origin: IRHandler["origin"]; scope: string }[] = [];
    for (const h of own) chain.push({ h, ctx: ne.ctx, origin: "node", scope: `${s.q}.${ne.name}` });
    for (const g of ne.groups) for (const h of g.handlers) chain.push({ h, ctx: g.ctx, origin: "group", scope: g.textScope });
    for (const h of st.mapHandlers) chain.push({ h, ctx: null, origin: "map", scope: `${s.q}` });
    const shadowed = new Set<string>();
    for (const c of chain) {
      this.guard(() => {
        const henv = baseEnv(c.ctx, c.scope);
        henv.node = ne;
        if (c.h.k === "on") {
          const ev = this.lookupSymPath(c.h.event, henv.mod, c.h.pos) as EventSym;
          if (ev.kind !== "event") throw new CompileError("E0020", `'${c.h.event.join(".")}' is not an event`, c.h.pos);
          if (shadowed.has(ev.q)) return;
          node.handlers.push(this.compileHandler(c.h, henv, c.origin, ne, s, c.scope));
          if (!c.h.guard) shadowed.add(ev.q);
        } else {
          node.handlers.push(this.compileHandler(c.h, henv, c.origin, ne, s, c.scope));
        }
      });
    }
    node.op_hash = shortHash(canonicalJson({ body: node.body, payload: node.payload, handlers: node.handlers.map(h => ({ ...h, id: undefined })) }), 16);
    return node;
  }

  compileHandler(h: A.Handler | A.When, env: Env, origin: IRHandler["origin"], ne: NodeEntry | null, s: MapSym, _scope: string): IRHandler {
    const id = this.handlerId(h, s.q);
    if (h.k === "on") {
      const ev = this.lookupSymPath(h.event, env.mod, h.pos) as EventSym;
      if (ev.kind !== "event") throw new CompileError("E0020", `'${h.event.join(".")}' is not an event`, h.pos);
      if (h.binds.length > ev.params!.length) throw new CompileError("E0020", `Event '${ev.name}' has ${ev.params!.length} parameter(s)`, h.pos);
      env.ctxKind = "handler";
      const scope = new Map<string, Binding>();
      h.binds.forEach((b, i) => {
        this.checkShadow(b, env, h.pos);
        scope.set(b, { k: "let", ty: ev.params![i].ty, name: b, pos: h.pos, used: false });
      });
      env.scopes = [scope];
      const guard = h.guard ? this.cond(h.guard, env).ir : null;
      const facts = h.guard ? this.narrowFacts(h.guard, env, true).whenTrue : new Map<string, Ty>();
      const body = this.withNarrow(env, facts, () => this.lowerBlock(h.body, env));
      if (!body.term) this.err("E0301", `Handler for '${ev.name}' must end in a transition`, h.pos);
      void ne;
      return { on: ev.q, bind: h.binds.length ? h.binds : null, guard, body: body.ops, origin, id };
    }
    env.ctxKind = "when";
    const c = this.cond(h.cond, env, "W0803");
    const body = this.lowerBlock(h.body, env);
    if (!body.term) this.err("E0301", "when handler must end in a transition", h.pos);
    return { when: c.ir, body: body.ops, origin, id };
  }

  checkShadow(name: string, env: Env, pos: Pos) {
    if (this.lookupScopes(env, name) || (env.map && !env.ctx && (env.map.locals.some(l => l.name === name) || env.map.sym.params!.some(p => p.name === name))) || env.mod.syms.has(name) || env.mod.imports.has(name)) {
      throw new CompileError("E0012", `'${name}' shadows an outer or imported name`, pos);
    }
  }

  metaArgs(a: A.Attr, env: Env): Record<string, Value> {
    const out: Record<string, Value> = {};
    for (const x of a.args) {
      if (!x.name || !x.expr) { this.err("E0001", "@meta takes named arguments: @meta(k: v)", x.pos); continue; }
      const r = this.ex(x.expr, { ...env, ctxKind: "const", allowState: false, dataPath: undefined });
      out[x.name] = this.constEval(r.ir, x.pos);
    }
    return out;
  }

  lowerBlock(stmts: A.Stmt[], env: Env): { ops: Op[]; term: boolean } {
    const ops: Op[] = [];
    let term = false;
    env.scopes = [...env.scopes, new Map()];
    const savedNarrow = env.narrow;
    try {
      for (const st of stmts) {
        if (term) { this.err("W0302", "Unreachable statement after a transition", st.pos); break; }
        let done = false;
        this.guard(() => {
          const r = this.lowerStmt(st, env);
          ops.push(...r.ops);
          if (r.term) term = true;
          done = true;
        });
        if (!done && (st.k === "goto" || st.k === "branch" || st.k === "choice" || (st.k === "await" && !st.until))) term = true;
      }
      for (const b of env.scopes[env.scopes.length - 1].values()) {
        if (b.k === "let" && b.warnUnused && !b.used) this.err("W0704", `The result of the call bound to '${b.name}' is never used`, b.pos);
      }
    } finally {
      env.scopes = env.scopes.slice(0, -1);
      env.narrow = savedNarrow;
    }
    return { ops, term };
  }

  lowerStmt(st: A.Stmt, env: Env): { ops: Op[]; term: boolean } {
    const nodeQ = env.map && env.node ? `${env.map.sym.q}.${env.node.name}` : `${env.mod.name}`;
    switch (st.k) {
      case "beat": {
        const ts = this.lookupSymPath(st.type, env.mod, st.pos);
        if (ts.kind !== "type") throw new CompileError("E0020", `'${st.type.join(".")}' is not a record type`, st.pos);
        this.beatCtx(env, st.suffix, st.notes);
        try {
          const r = this.construct(ts, st.args, env, st.pos);
          const guard = st.suffix.guard ? this.cond(st.suffix.guard, env).ir : undefined;
          return { ops: [{ op: "beat", type: ts.q, fields: r.fields, ...(guard ? { guard } : {}), tags: [...r.tags.map(tagStr), ...st.suffix.tags.map(tagStr)], meta: this.suffixMeta(st.suffix, env) }], term: false };
        } finally { this.clearBeatCtx(env); }
      }
      case "say": {
        const say = this.visibleAttrType(env, "say", st.pos);
        const [spk, txt] = say.attrs.say!;
        const fields = this.typeFields(say);
        const spkF = fields.find(f => f.name === spk)!;
        const who = this.ex(pathToExpr(st.who, st.pos), env, spkF.ty);
        this.expectAssign(who.ty, spkF.ty, st.pos);
        this.beatCtx(env, st.suffix, st.notes);
        env.speaker = st.who.join(".");
        try {
          const textF = fields.find(f => f.name === txt)!;
          const text = this.ex(st.text, env, textF.ty);
          this.expectAssign(text.ty, textF.ty, st.text.pos);
          const r = this.construct(say, st.args, env, st.pos, undefined, { skip: new Set([spk, txt]), preset: { [spk]: who.ir, [txt]: text.ir } });
          const guard = st.suffix.guard ? this.cond(st.suffix.guard, env).ir : undefined;
          const ordered: Record<string, IRExpr> = {};
          for (const f of fields) if (r.fields[f.name]) ordered[f.name] = r.fields[f.name];
          return { ops: [{ op: "beat", type: say.q, fields: ordered, ...(guard ? { guard } : {}), tags: [...r.tags.map(tagStr), ...st.suffix.tags.map(tagStr)], meta: this.suffixMeta(st.suffix, env) }], term: false };
        } finally { this.clearBeatCtx(env); env.speaker = undefined; }
      }
      case "set": {
        const target = this.ex(st.place, env);
        const pl = target.place;
        if (!pl) throw new CompileError("E0030", "set target is not a mutable place", st.place.pos);
        if (!pl.ok) throw new CompileError(pl.code ?? "E0030", pl.why ?? "set target is not mutable", st.place.pos);
        if (env.ctxKind === "fn" || env.ctxKind === "const") throw new CompileError("E0030", "Functions cannot write state", st.pos);
        let pty = target.ty;
        if (target.key && env.narrow.has(target.key)) pty = this.quiet(() => { const n = env.narrow; env.narrow = new Map(); try { return this.ex(st.place, env).ty; } finally { env.narrow = n; } });
        let t: string | undefined;
        const v = this.ex(st.value, env, pty);
        if (st.op === "=") this.expectAssign(v.ty, pty, st.value.pos, env);
        else if (st.op === "+=" && (pty.k === "List" || pty.k === "String")) { this.expectAssign(v.ty, pty, st.value.pos, env); t = pty.k; }
        else {
          if (!isNumeric(pty)) throw new CompileError("E0020", `'${st.op}' needs a numeric target (found ${tyShow(pty)})`, st.pos);
          if (!isNumeric(v.ty) && !(env.ctxKind === "migrate" && v.ty.k === "Any")) throw new CompileError("E0020", `'${st.op}' needs a number (found ${tyShow(v.ty)})`, st.value.pos);
          if (pty.k === "Int" && v.ty.k === "Float") throw new CompileError("E0020", "Cannot assign a Float to an Int; use int(x)", st.value.pos);
          t = pty.k;
        }
        const guard = st.guard ? this.cond(st.guard, env).ir : undefined;
        if (target.key) { const n = new Map(env.narrow); for (const k of n.keys()) if (k === target.key || k.startsWith(target.key + ".")) n.delete(k); env.narrow = n; }
        return { ops: [{ op: "set", place: { root: pl.root, path: pl.path }, operator: st.op, value: v.ir, ...(guard ? { guard } : {}), ...(t ? { t } : {}) }], term: false };
      }
      case "do": {
        const s = this.lookupSymPath(st.action, env.mod, st.pos);
        if (s.kind !== "extern" || s.ext !== "action") throw new CompileError("E0020", `'${st.action.join(".")}' is not an extern action`, st.pos);
        const args = this.callArgs(s.params!, st.args, env, `action ${s.name}`, st.pos, s.mod);
        const guard = st.guard ? this.cond(st.guard, env).ir : undefined;
        return { ops: [{ op: "do", action: s.q, args: s.params!.map(p => args[p.name]), ...(guard ? { guard } : {}) }], term: false };
      }
      case "let": {
        this.checkShadow(st.name, env, st.pos);
        const want = st.type ? this.resolveType(st.type, env.mod, env.tparams) : undefined;
        let op: Op, ty: Ty, warnUnused = false;
        if (st.call) {
          const { op: c, ret } = this.callOp(st.call.map, st.call.args, env, st.pos);
          ty = ret ?? T.None;
          c.bind = st.name;
          op = c;
          warnUnused = true;
        } else if (st.join) {
          const tr = this.trackRef(st.join, env, "required");
          this.checkJoin(tr.track, env, st.pos);
          const ret = tr.track.map!.ret;
          ty = T.Opt(ret ?? T.None);
          op = { op: "join", track: tr.track.q, ...(tr.key ? { key: tr.key } : {}), bind: st.name };
        } else {
          const r = this.ex(st.value!, env, want);
          ty = r.ty;
          op = { op: "let", name: st.name, value: r.ir };
        }
        if (want) { this.expectAssign(ty, want, st.pos); ty = want; }
        env.scopes[env.scopes.length - 1].set(st.name, { k: "let", ty, name: st.name, pos: st.pos, used: false, warnUnused });
        return { ops: [op], term: false };
      }
      case "if": {
        const arms: { cond: IRExpr; body: Op[] }[] = [];
        let allTerm = true;
        const negFacts = new Map<string, Ty>();
        for (const a of st.arms) {
          const c = this.withNarrow(env, negFacts, () => this.cond(a.cond, env));
          const facts = this.withNarrow(env, negFacts, () => this.narrowFacts(a.cond, env, true));
          const b = this.withNarrow(env, new Map([...negFacts, ...facts.whenTrue]), () => this.lowerBlock(a.body, env));
          for (const [k, v] of facts.whenFalse) negFacts.set(k, v);
          arms.push({ cond: c.ir, body: b.ops });
          allTerm &&= b.term;
        }
        let els: Op[] | undefined;
        if (st.else) { const b = this.withNarrow(env, negFacts, () => this.lowerBlock(st.else!, env)); els = b.ops; allTerm &&= b.term; }
        else allTerm = false;
        return { ops: [{ op: "if", arms, ...(els ? { else: els } : {}) }], term: allTerm };
      }
      case "branch": {
        const arms: { cond: IRExpr; body: Op[] }[] = [];
        let els: Op[] = [];
        for (const a of st.arms) {
          const g: Op = { op: "goto", target: this.lowerTarget(a.target, env) };
          if (a.cond) arms.push({ cond: this.cond(a.cond, env).ir, body: [g] });
          else { els = [g]; break; }
        }
        return { ops: [{ op: "if", arms, else: els }], term: true };
      }
      case "vary": {
        const n = this.varyCounters.get(nodeQ) ?? 0;
        this.varyCounters.set(nodeQ, n + 1);
        const key = st.pin ? `${env.map?.sym.mod.name ?? env.mod.name}.${st.pin}` : `${nodeQ}.v${n}`;
        let allTerm = st.mode !== "once";
        const branches = st.branches.map(b => {
          const r = this.lowerBlock(b.body, env);
          allTerm &&= r.term;
          if (b.weight !== undefined && b.weight < 1) this.err("E0020", "Weights must be positive integers", b.pos);
          return { weight: b.weight ?? 1, body: r.ops };
        });
        return { ops: [{ op: "vary", key, mode: st.mode, branches }], term: allTerm && branches.length > 0 };
      }
      case "call": {
        const { op } = this.callOp(st.map, st.args, env, st.pos);
        return { ops: [op], term: false };
      }
      case "goto": {
        const target = this.lowerTarget(st.target, env);
        return { ops: [{ op: "goto", target }], term: true };
      }
      case "choice": return { ops: [this.lowerChoice(st, env)], term: true };
      case "on": case "when": throw new CompileError("E0001", "Handlers must be declared at the top level of a node, group or map", st.pos);
      case "spawn": {
        const tr = this.trackRef(st.track, env, "required");
        const ms = tr.track.map!;
        if (!ms.params) this.signature(ms);
        const args = this.callArgs(ms.params!, st.args ?? [], env, `track ${tr.track.name}`, st.pos, ms.mod);
        const guard = st.guard ? this.cond(st.guard, env).ir : undefined;
        return { ops: [{ op: "spawn", track: tr.track.q, ...(tr.key ? { key: tr.key } : {}), args, ...(guard ? { guard } : {}) }], term: false };
      }
      case "stop": {
        const tr = this.trackRef(st.track, env, "star");
        if (env.map && tr.track.map === env.map.sym && !tr.track.keyed) throw new CompileError("E0803", `Track '${tr.track.name}' cannot stop itself; use '-> end'`, st.pos);
        const guard = st.guard ? this.cond(st.guard, env).ir : undefined;
        return { ops: [{ op: "stop", track: tr.track.q, ...(tr.star ? { key: "*" as const } : tr.key ? { key: tr.key } : {}), ...(guard ? { guard } : {}) }], term: false };
      }
      case "join": {
        const tr = this.trackRef(st.track, env, "required");
        this.checkJoin(tr.track, env, st.pos);
        return { ops: [{ op: "join", track: tr.track.q, ...(tr.key ? { key: tr.key } : {}) }], term: false };
      }
      case "raise": {
        const ev = this.lookupSymPath(st.event, env.mod, st.pos);
        if (ev.kind !== "event") throw new CompileError("E0020", `'${st.event.join(".")}' is not an event`, st.pos);
        const args = this.callArgs(ev.params!, st.args, env, `event ${ev.name}`, st.pos, ev.mod);
        const guard = st.guard ? this.cond(st.guard, env).ir : undefined;
        return { ops: [{ op: "raise", event: ev.q, args, ...(guard ? { guard } : {}) }], term: false };
      }
      case "await": {
        if (st.until) {
          const c = this.cond(st.until, env, "W0803");
          return { ops: [{ op: "await", until: c.ir }], term: false };
        }
        if (env.ctxKind !== "node") throw new CompileError("E0001", "await is only allowed in a node body", st.pos);
        return { ops: [{ op: "await" }], term: true };
      }
    }
  }

  checkJoin(t: TrackSym, env: Env, pos: Pos) {
    if (env.map && t.map === env.map.sym) throw new CompileError("E0802", `Map '${env.map.sym.name}' joins track '${t.name}', which runs that same map`, pos);
  }

  beatCtx(env: Env, suffix: A.Suffix, notes?: string[]) {
    env.notes = notes;
    env.tags = suffix.tags.map(tagStr);
    if (suffix.pin) env.pin = { id: suffix.pin, n: 0 };
  }
  clearBeatCtx(env: Env) { env.notes = undefined; env.tags = undefined; env.pin = undefined; }

  suffixMeta(s: A.Suffix, env: Env): Record<string, Value> {
    const out: Record<string, Value> = {};
    for (const a of s.attrs) if (a.name === "meta") Object.assign(out, this.metaArgs(a, env));
    return out;
  }

  visibleAttrType(env: Env, attr: "say" | "choice", pos: Pos, required = true): TypeSym {
    const found = new Map<string, TypeSym>();
    for (const s of env.mod.syms.values()) if (s.kind === "type" && s.attrs[attr]) found.set(s.q, s);
    for (const [, imp] of env.mod.imports) {
      const t = imp.target;
      if (t.kind === "type" && t.attrs[attr]) { found.set(t.q, t); imp.used = true; }
    }
    if (found.size > 1) throw new CompileError("E0025", `More than one @${attr} type in scope: ${[...found.values()].map(s => s.name).join(", ")}`, pos);
    if (!found.size) {
      if (!required) return undefined as unknown as TypeSym;
      throw new CompileError("E0010", attr === "say" ? "No @say line type is in scope for 'speaker: \"text\"' lines (import one)" : "No @choice type is in scope", pos);
    }
    return [...found.values()][0];
  }

  callOp(mapPath: A.QName, args: A.Arg[], env: Env, pos: Pos): { op: Op & { op: "call" }; ret: Ty | null } {
    const s = this.lookupSymPath(mapPath, env.mod, pos);
    if (s.kind !== "map") throw new CompileError("E0020", `'${mapPath.join(".")}' is not a map`, pos);
    if (!s.params) this.signature(s);
    const a = this.callArgs(s.params!, args, env, `map ${s.name}`, pos, s.mod);
    return { op: { op: "call", map: s.q, args: a }, ret: s.ret ?? null };
  }

  lowerTarget(t: A.Target, env: Env): IRTarget {
    const st = env.map;
    switch (t.k) {
      case "end": {
        if (!st) throw new CompileError("E0303", "'end' is only valid inside a map", t.pos);
        const ret = st.sym.ret;
        if (t.value) {
          if (!ret) throw new CompileError("E0020", `Map '${st.sym.name}' does not return a value`, t.pos);
          const r = this.ex(t.value, env, ret);
          this.expectAssign(r.ty, ret, t.value.pos);
          return { end: r.ir };
        }
        if (ret && ret.k !== "Opt") throw new CompileError("E0020", `Map '${st.sym.name}' must return a ${tyShow(ret)}: use 'end(value)'`, t.pos);
        return { end: null };
      }
      case "back": return { back: true };
      case "self": return { self: true };
      case "stay":
        if (env.ctxKind !== "handler") throw new CompileError("E0307", env.ctxKind === "when" ? "A when handler may not end in '-> stay'" : "'-> stay' is only valid inside an 'on' handler body", t.pos);
        return { stay: true };
      case "next": {
        if (!st || !env.node) throw new CompileError("E0305", "'-> next' outside a node", t.pos);
        const i = st.nodes.indexOf(env.node);
        if (i + 1 < st.nodes.length) return { node: st.nodes[i + 1].name };
        if (st.sequential) return { end: null };
        throw new CompileError("E0305", `'-> next' on the last node '${env.node.name}' of map '${st.sym.name}'`, t.pos);
      }
      case "name": {
        if (env.ctx && t.name.length === 1 && !t.args) {
          const a = env.ctx.args.get(t.name[0]);
          if (a) {
            if (a.k !== "target") throw new CompileError("E0020", `'${t.name[0]}' is not a Target parameter`, t.pos);
            const henv: Env = { ...env, ...this.hostEnv(env, a.host), node: env.node, ctxKind: env.ctxKind };
            return this.lowerTarget(a.target, henv);
          }
        }
        if (st && !t.args) {
          const prefix = env.ctx ? env.ctx.prefix : "";
          const local = prefix + t.name.join(".");
          const nn = st.byName.has(local) ? local : st.aliases.get(local);
          if (nn) {
            if (!env.ctx && nn === local) this.ref(`node:${st.sym.q}.${nn}`, t.pos, t.name);
            return { node: nn };
          }
        }
        for (let i = t.name.length; i >= 1; i--) {
          let s: Sym;
          try { s = this.lookupSymPath(t.name.slice(0, i), env.mod, t.pos); } catch { continue; }
          if (s.kind !== "map") {
            if (i === t.name.length) throw new CompileError("E0303", `'${t.name.join(".")}' is not a node or map`, t.pos);
            continue;
          }
          if (!s.params) this.signature(s);
          const args = this.callArgs(s.params!, t.args ?? [], env, `map ${s.name}`, t.pos, s.mod);
          if (st && st.sym.ret && s.ret !== undefined) {
            const r = s.ret;
            if (r && !assignable(r, st.sym.ret)) throw new CompileError("E0020", `Jumping to '${s.name}' returns ${tyShow(r)}, but '${st.sym.name}' returns ${tyShow(st.sym.ret)}`, t.pos);
            if (!r && st.sym.ret.k !== "Opt") throw new CompileError("E0020", `'${s.name}' returns nothing, but '${st.sym.name}' must return ${tyShow(st.sym.ret)}`, t.pos);
          }
          if (i < t.name.length) {
            const target = this.mapStruct(s);
            const nn = t.name.slice(i).join(".");
            const node = target.byName.get(nn);
            if (!node) throw new CompileError("E0303", `Map '${s.name}' has no node '${nn}'`, t.pos);
            if (!node.decl.attrs.some(a => a.name === "entry") && s !== st?.sym) throw new CompileError("E0304", `Node '${nn}' of map '${s.name}' is not marked @entry`, t.pos);
            if (node.name === nn) this.ref(`node:${s.q}.${nn}`, t.pos, t.name);
            return { map: s.q, node: nn, args };
          }
          return { map: s.q, args };
        }
        throw new CompileError("E0303", `Unknown transition target '${t.name.join(".")}'`, t.pos);
      }
    }
  }

  lowerChoice(st: A.Stmt & { k: "choice" }, env: Env): Op {
    const nodeQ = env.map && env.node ? `${env.map.sym.q}.${env.node.name}` : env.mod.name;
    const choiceType = this.visibleAttrType(env, "choice", st.pos, false);
    const options: IRChoiceOption[] = [];
    let anyAlways = false;
    this.positions.choices.set(nodeQ, st.pos);
    for (const o of st.options) {
      this.guard(() => {
        const n = (this.optCounters.get(nodeQ) ?? 0) + 1;
        this.optCounters.set(nodeQ, n);
        env.notes = o.notes;
        env.tags = o.tags.map(tagStr);
        if (o.pin) env.pin = { id: o.pin, n: 0 };
        let label: IRExpr, payload: IRExpr | undefined, reason: IRExpr | undefined;
        try {
          label = this.ex(o.label, env, T.Text).ir;
          if (choiceType) {
            const lf = choiceType.attrs.choice!;
            const r = this.construct(choiceType, o.args ?? [], env, o.pos, undefined, { skip: new Set([lf]), preset: { [lf]: label } });
            payload = r.ir;
          } else if (o.args?.length) throw new CompileError("E0010", "Option arguments need a @choice type in scope", o.pos);
          reason = o.reason ? this.ex(o.reason, env, T.Text).ir : undefined;
        } finally { this.clearBeatCtx(env); }
        const visible = o.visible ? this.cond(o.visible, env).ir : undefined;
        const enabled = o.requires ? this.cond(o.requires, env).ir : undefined;
        const vc = visible ? this.tryConst(visible) : true;
        if (!o.once && vc === true) anyAlways = true;
        const saved = env.ctxKind;
        env.ctxKind = "option";
        let body: { ops: Op[]; term: boolean };
        try { body = this.lowerBlock(o.body, env); } finally { env.ctxKind = saved; }
        if (!body.term) this.err("E0301", "Option body must end in a transition", o.pos);
        const key = `${nodeQ}.opt.${n}`;
        this.positions.options.set(key, o.pos);
        for (const op of body.ops) if (op.op === "goto") op.via = key;
        const meta: Record<string, Value> = {};
        for (const a of o.attrs) if (a.name === "meta") Object.assign(meta, this.metaArgs(a, env));
        options.push({
          label, ...(payload ? { payload } : {}), ...(o.once ? { once_key: key } : {}), ...(visible ? { visible } : {}),
          ...(enabled ? { enabled } : {}), ...(reason ? { reason } : {}), tags: o.tags.map(tagStr), meta, body: body.ops,
          key,
        });
      });
    }
    let fallback: Op[] | undefined;
    if (st.fallback) {
      const saved = env.ctxKind;
      env.ctxKind = "option";
      try { fallback = [{ op: "goto", target: this.lowerTarget(st.fallback, env) }]; } finally { env.ctxKind = saved; }
    }
    if (!anyAlways && !fallback) this.err("W0203", "Choice may have no visible options, and there is no '> else'", st.pos);
    return { op: "choice", options, ...(fallback ? { fallback } : {}) };
  }

  compileMigrate(m: Mod, d: Extract<A.Decl, { k: "migrate" }>) {
    const env: Env = { mod: m, scopes: [new Map()], ctx: null, tparams: new Map(), allowState: true, ctxKind: "migrate", narrow: new Map(), textScope: `${m.name}.migrate`, fnStack: [] };
    const body = this.lowerBlock(d.body, env);
    this.ir.migrations.push({ from: d.from, body: body.ops });
  }

  compileTest(m: Mod, d: Extract<A.Decl, { k: "test" }>) {
    const env: Env = { mod: m, scopes: [new Map()], ctx: null, tparams: new Map(), allowState: true, ctxKind: "test", narrow: new Map(), textScope: `${m.name}.test`, fnStack: [] };
    const test: TestIR = { name: d.name, module: m.name, file: m.file, pos: d.pos, steps: [] };
    let startMap: MapSym | undefined;
    const pat = (a: A.Arg, ty?: Ty): Pattern => {
      if (a.expr?.k === "name" && a.expr.name === "_") return "_";
      if (!a.expr) throw new CompileError("E0020", "Expected a value", a.pos);
      return this.ex(a.expr, env, ty).ir;
    };
    const params = (ps: P[], args: A.Arg[], what: string, pos: Pos) => {
      const { byName } = this.matchArgs(ps.map(p => ({ name: p.name, hasDefault: true })), args, what, pos);
      const out: Record<string, Pattern> = {};
      for (const p of ps) { const a = byName.get(p.name); if (a) out[p.name] = pat(a, p.ty); }
      return out;
    };
    const track = (r?: A.TrackRef, mode: "required" | "star" = "required") => {
      if (!r) return undefined;
      if (r.name.length === 1 && r.name[0] === "main" && !r.key) return { track: "main" };
      const t = this.trackRef(r, env, mode);
      return { track: t.track.q, key: t.star ? "*" : t.key ?? null };
    };
    for (const s of d.body) {
      this.guard(() => {
        switch (s.k) {
          case "start": {
            const ms = this.lookupSymPath(s.map, m, s.pos);
            if (ms.kind !== "map") throw new CompileError("E0020", `'${s.map.join(".")}' is not a map`, s.pos);
            startMap = ms;
            if (!ms.params) this.signature(ms);
            const args = this.callArgs(ms.params!, s.args, env, `map ${ms.name}`, s.pos, ms.mod);
            const overrides: Record<string, IRExpr> = {};
            let seed: IRExpr | undefined;
            for (const w of s.with) {
              if (w.name.length === 1 && w.name[0] === "seed") { seed = this.ex(w.value, env, T.Int).ir; continue; }
              const sv = this.lookupSymPath(w.name, m, w.pos);
              if (sv.kind !== "state") throw new CompileError("E0020", `'${w.name.join(".")}' is not a state variable`, w.pos);
              if (!sv.ty) this.signature(sv);
              const r = this.ex(w.value, env, sv.ty);
              this.expectAssign(r.ty, sv.ty!, w.value.pos);
              overrides[sv.q] = r.ir;
            }
            test.steps.push({ k: "start", pos: s.pos, map: ms.q, args, overrides, seed });
            break;
          }
          case "mock": {
            const q = this.lookupSymPath(s.query, m, s.pos);
            if (q.kind !== "extern" || q.ext !== "query") throw new CompileError("E0020", `'${s.query.join(".")}' is not a query`, s.pos);
            const pats = s.patterns.map((a, i) => pat(a, q.params![i]?.ty));
            const v = this.ex(s.value, env, q.ret);
            this.expectAssign(v.ty, q.ret!, s.value.pos);
            test.steps.push({ k: "mock", pos: s.pos, query: q.q, patterns: pats, value: v.ir });
            break;
          }
          case "choose": test.steps.push({ k: "choose", pos: s.pos, label: s.label, index: s.index, track: track(s.track) }); break;
          case "send": {
            const ev = this.lookupSymPath(s.event, m, s.pos);
            if (ev.kind !== "event") throw new CompileError("E0020", `'${s.event.join(".")}' is not an event`, s.pos);
            const args = this.callArgs(ev.params!, s.args, env, `event ${ev.name}`, s.pos, ev.mod);
            test.steps.push({ k: "send", pos: s.pos, event: ev.q, args, track: track(s.track) });
            break;
          }
          case "hspawn": {
            const t = this.trackRef(s.track, env, "required");
            const ms = t.track.map!;
            const args = this.callArgs(ms.params!, s.args, env, `track ${t.track.name}`, s.pos, ms.mod);
            test.steps.push({ k: "spawn", pos: s.pos, track: { track: t.track.q, key: t.key ?? null }, args });
            break;
          }
          case "hstop": test.steps.push({ k: "stop", pos: s.pos, track: track(s.track, "star") }); break;
          case "step": test.steps.push({ k: "step", pos: s.pos, track: track(s.track) }); break;
          case "expect_beat": {
            const p = s.pattern;
            if (p.k !== "call") throw new CompileError("E0001", "expect beat needs a record pattern like Line(speaker: greta)", p.pos);
            const ts = this.lookupSymPath(exprPath(p.callee) ?? [], m, p.pos);
            if (ts.kind !== "type") throw new CompileError("E0020", "expect beat needs a record type", p.pos);
            const r = this.construct(ts, p.args, env, p.pos, undefined, { partial: true });
            test.steps.push({ k: "expect_beat", pos: s.pos, type: ts.q, fields: r.fields, track: track(s.track) });
            break;
          }
          case "expect_choices": test.steps.push({ k: "expect_choices", pos: s.pos, labels: s.labels, track: track(s.track) }); break;
          case "expect_choice": test.steps.push({ k: "expect_choice", pos: s.pos, label: s.label, disabled: s.disabled, track: track(s.track) }); break;
          case "expect_at": {
            const tm = s.track ? (() => { try { const t = this.lookupSymPath(s.track!.name, m, s.track!.pos); return t.kind === "track" ? t.map : undefined; } catch { return undefined; } })() : startMap;
            const nn = s.node.join(".");
            if (tm && this.mapStruct(tm).byName.has(nn)) this.ref(`node:${tm.q}.${nn}`, s.pos, s.node);
          }
            test.steps.push({ k: "expect_at", pos: s.pos, node: s.node.join("."), track: track(s.track) }); break;
          case "expect_action": {
            const a = this.lookupSymPath(s.action, m, s.pos);
            if (a.kind !== "extern" || a.ext !== "action") throw new CompileError("E0020", `'${s.action.join(".")}' is not an action`, s.pos);
            const { byName } = this.matchArgs(a.params!.map(p => ({ name: p.name, hasDefault: true })), s.patterns, `action ${a.name}`, s.pos);
            const pats = a.params!.map(p => byName.get(p.name) ? pat(byName.get(p.name)!, p.ty) : "_");
            test.steps.push({ k: "expect_action", pos: s.pos, action: a.q, patterns: pats });
            break;
          }
          case "expect_ended": test.steps.push({ k: "expect_ended", pos: s.pos, value: s.value ? this.ex(s.value, env).ir : undefined }); break;
          case "expect_rejected": test.steps.push({ k: "expect_rejected", pos: s.pos }); break;
          case "expect_running": test.steps.push({ k: "expect_running", pos: s.pos, track: track(s.track), not: s.not }); break;
          case "expect_raised": {
            const ev = this.lookupSymPath(s.event, m, s.pos);
            if (ev.kind !== "event") throw new CompileError("E0020", `'${s.event.join(".")}' is not an event`, s.pos);
            test.steps.push({ k: "expect_raised", pos: s.pos, event: ev.q, patterns: s.patterns ? params(ev.params!, s.patterns, `event ${ev.name}`, s.pos) : undefined });
            break;
          }
          case "expect_expr": {
            const r = this.ex(s.expr, env, T.Bool);
            this.expectAssign(r.ty, T.Bool, s.expr.pos);
            test.steps.push({ k: "expect_expr", pos: s.pos, expr: r.ir, src: s.expr });
            break;
          }
        }
      });
    }
    this.tests.push(test);
  }
}

function isOptOf(a: Ty, b: Ty) { return a.k === "Opt" && (tyEq(a.inner, b) || assignable(b, a)); }

function containsParam(t: Ty): boolean {
  switch (t.k) {
    case "Param": return true;
    case "List": return containsParam(t.el);
    case "Map": return containsParam(t.val);
    case "Opt": return containsParam(t.inner);
    case "Record": return t.args.some(containsParam);
    case "Fn": return t.params.some(containsParam) || containsParam(t.ret);
    default: return false;
  }
}

export function exprPath(e: A.Expr): string[] | undefined {
  if (e.k === "name") return [e.name];
  if (e.k === "field" && !e.opt) { const p = exprPath(e.obj); return p ? [...p, e.name] : undefined; }
  return undefined;
}

function pathToExpr(path: string[], pos: Pos): A.Expr {
  let e: A.Expr = { k: "name", name: path[0], pos };
  for (const n of path.slice(1)) e = { k: "field", obj: e, name: n, opt: false, pos };
  return e;
}

function exprToTarget(e: A.Expr): A.Target | undefined {
  const p = exprPath(e);
  if (p) return { k: "name", name: p, pos: e.pos };
  if (e.k === "call") { const cp = exprPath(e.callee); if (cp) return { k: "name", name: cp, args: e.args, pos: e.pos }; }
  return undefined;
}

export function tagStr(t: A.Tag): string { return t.value === undefined ? t.name : `${t.name}=${t.value}`; }

function qualifyRename(mod: string, old: string): string { return old.includes(".") ? old : `${mod}.${old}`; }

export function hashIr(ir: IRProgram): string { return "sha256:" + sha256(canonicalJson({ ...ir, hash: "" })); }

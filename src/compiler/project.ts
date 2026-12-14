import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { CompileError, Diagnostics, shortHash, type Diagnostic } from "../util.ts";
import { parseFile } from "./parser.ts";
import { Checker, hashIr, type Mod, type PendingString, type TestIR, type CheckResult } from "./check.ts";
import { analyze } from "./analysis.ts";
import type { IRProgram, Value } from "../ir.ts";
import { placeholders } from "../runtime/icu.ts";

export type Toml = Record<string, Record<string, unknown>>;

export function parseToml(src: string): Toml {
  const out: Toml = { "": {} };
  let cur = out[""];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    let line = stripComment(lines[i]).trim();
    if (!line) continue;
    const sec = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (sec) { cur = out[sec[1]] ??= {}; continue; }
    const m = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!m) throw new Error(`carto.toml:${i + 1}: cannot parse '${line}'`);
    let v = m[2];
    while (v.startsWith("[") && !balanced(v) && i + 1 < lines.length) v += " " + stripComment(lines[++i]).trim();
    cur[m[1]] = tomlValue(v.trim(), i + 1);
    line = "";
  }
  return out;
}

function stripComment(l: string): string {
  let inStr = false;
  for (let i = 0; i < l.length; i++) {
    if (l[i] === '"' && l[i - 1] !== "\\") inStr = !inStr;
    if (l[i] === "#" && !inStr) return l.slice(0, i);
  }
  return l;
}
function balanced(v: string) { let d = 0; for (const c of v) { if (c === "[") d++; if (c === "]") d--; } return d === 0; }
function tomlValue(v: string, line: number): unknown {
  if (v.startsWith('"')) return JSON.parse(v);
  if (v.startsWith("'")) return v.slice(1, -1);
  if (v === "true" || v === "false") return v === "true";
  if (/^[+-]?[0-9_]+$/.test(v)) return Number(v.replace(/_/g, ""));
  if (/^[+-]?[0-9.eE_+-]+$/.test(v)) return Number(v.replace(/_/g, ""));
  if (v.startsWith("[")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    const items: string[] = [];
    let d = 0, inStr = false, last = 0;
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (c === '"' && inner[i - 1] !== "\\") inStr = !inStr;
      if (inStr) continue;
      if (c === "[") d++; else if (c === "]") d--;
      else if (c === "," && d === 0) { items.push(inner.slice(last, i)); last = i + 1; }
    }
    items.push(inner.slice(last));
    return items.map(s => s.trim()).filter(Boolean).map(s => tomlValue(s, line));
  }
  throw new Error(`carto.toml:${line}: unsupported value '${v}'`);
}

export interface Manifest {
  root: string;
  name: string; version: string; src: string;
  out: string; entries: string[]; profile: "strict" | "lenient";
  locales: { source: string; targets: string[]; dir: string };
  runtime: IRProgram["runtime"];
  tests: string;
}

export function findProjectRoot(start: string): string {
  let d = resolve(start);
  for (; ;) {
    if (existsSync(join(d, "carto.toml"))) return d;
    const p = resolve(d, "..");
    if (p === d) throw new Error(`No carto.toml found in ${start} or any parent directory`);
    d = p;
  }
}

export function readManifest(root: string): Manifest {
  const t = parseToml(readFileSync(join(root, "carto.toml"), "utf8"));
  const p = t.project ?? {}, b = t.build ?? {}, l = t.locales ?? {}, r = t.runtime ?? {};
  return {
    root,
    name: String(p.name ?? "carto-project"), version: String(p.version ?? "0.0.0"), src: String(p.src ?? "src"),
    out: String(b.out ?? `build/${p.name ?? "out"}.carto.json`), entries: (b.entries as string[]) ?? [],
    profile: b.profile === "lenient" ? "lenient" : "strict",
    locales: { source: String(l.source ?? "en"), targets: (l.targets as string[]) ?? [], dir: String(l.dir ?? "locales") },
    runtime: {
      max_call_depth: Number(r.max_call_depth ?? 64), step_budget: Number(r.step_budget ?? 10000),
      settle_rounds: Number(r.settle_rounds ?? 32), max_tracks: Number(r.max_tracks ?? 256),
    },
    tests: String(t.test?.dir ?? "tests"),
  };
}

function walkCarto(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir).sort()) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walkCarto(p));
    else if (e.endsWith(".carto")) out.push(p);
  }
  return out;
}

export function moduleNameFor(file: string, base: string): string {
  return relative(base, file).replace(/\.carto$/, "").split(sep).join(".");
}

export interface LockFile {
  version: 1;
  scopes: Record<string, { next: number; strings: { id: string; ordinal: number; hash: string }[] }>;
  retired: string[];
}

export function readLock(root: string): LockFile | null {
  const p = join(root, "carto.lock");
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8"));
}

export function assignStringIds(pending: PendingString[], lock: LockFile | null, diags: Diagnostics): { ids: Map<string, string>; lock: LockFile } {
  const ids = new Map<string, string>();
  const newLock: LockFile = { version: 1, scopes: {}, retired: [...(lock?.retired ?? [])] };
  const taken = new Map<string, PendingString>();
  const claim = (id: string, p: PendingString) => {
    const prev = taken.get(id);
    if (prev) diags.add("E0601", `Duplicate string ID '${id}' (also used at ${prev.pos.file}:${prev.pos.line})`, p.pos);
    taken.set(id, p);
    ids.set(p.handle, id);
  };
  const byScope = new Map<string, PendingString[]>();
  for (const p of pending) {
    if (p.pinned) { claim(p.pinned, p); continue; }
    if (p.fixed) { claim(p.fixed, p); continue; }
    (byScope.get(p.scope) ?? byScope.set(p.scope, []).get(p.scope)!).push(p);
  }
  const retired = new Set(newLock.retired);
  for (const [scope, list] of byScope) {
    list.sort((a, b) => a.ordinal - b.ordinal);
    const old = lock?.scopes[scope];
    let next = old?.next ?? 1;
    const remaining = [...(old?.strings ?? [])];
    const result: { id: string; ordinal: number; hash: string }[] = [];
    const assigned = new Map<PendingString, string>();
    for (const p of list) {
      const h = shortHash(p.source);
      const i = remaining.findIndex(r => r.hash === h);
      if (i >= 0) { assigned.set(p, remaining[i].id); remaining.splice(i, 1); }
    }
    for (const p of list) {
      if (assigned.has(p)) continue;
      const i = remaining.findIndex(r => r.ordinal === p.ordinal);
      if (i >= 0) { assigned.set(p, remaining[i].id); remaining.splice(i, 1); }
    }
    for (const p of list) {
      if (assigned.has(p)) continue;
      let id: string;
      if (!old) { id = `${scope}.${p.ordinal}`; next = Math.max(next, p.ordinal + 1); }
      else { do id = `${scope}.${next++}`; while (retired.has(id) || taken.has(id)); }
      assigned.set(p, id);
    }
    for (const p of list) {
      const id = assigned.get(p)!;
      claim(id, p);
      const n = Number(id.slice(scope.length + 1));
      if (Number.isFinite(n)) next = Math.max(next, n + 1);
      result.push({ id, ordinal: p.ordinal, hash: shortHash(p.source) });
    }
    for (const r of remaining) if (!retired.has(r.id)) { retired.add(r.id); newLock.retired.push(r.id); }
    newLock.scopes[scope] = { next, strings: result };
  }
  if (lock) for (const [scope, s] of Object.entries(lock.scopes)) {
    if (byScope.has(scope)) continue;
    for (const r of s.strings) if (!retired.has(r.id)) { retired.add(r.id); newLock.retired.push(r.id); }
    newLock.scopes[scope] = { next: s.next, strings: [] };
  }
  newLock.retired.sort();
  return { ids, lock: newLock };
}

function rewriteHandles(v: unknown, ids: Map<string, string>): void {
  if (Array.isArray(v)) { for (const x of v) rewriteHandles(x, ids); return; }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    for (const k of ["text", "$text"]) if (typeof o[k] === "string" && (o[k] as string).startsWith("@@S")) o[k] = ids.get(o[k] as string) ?? o[k];
    for (const x of Object.values(o)) rewriteHandles(x, ids);
  }
}

export interface LocaleFile { locale: string; strings: Record<string, { text: string; source_hash: string; status: string }> }

export function readLocale(m: Manifest, locale: string): LocaleFile | null {
  const p = join(m.root, m.locales.dir, `${locale}.json`);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8"));
}

export function sourceLocale(ir: IRProgram, locale: string): LocaleFile {
  const strings: LocaleFile["strings"] = {};
  for (const id of Object.keys(ir.strings).sort()) strings[id] = { text: ir.strings[id].source, source_hash: ir.strings[id].hash, status: "source" };
  return { locale, strings };
}

function checkLocales(m: Manifest, ir: IRProgram, diags: Diagnostics, release: boolean, testFiles: Set<string>) {
  for (const loc of m.locales.targets) {
    const f = readLocale(m, loc);
    const missing: string[] = [], stale: string[] = [];
    for (const [id, s] of Object.entries(ir.strings)) {
      if (s.context.file && testFiles.has(join(m.root, s.context.file))) continue;
      const t = f?.strings[id];
      if (!t || !t.text || t.status === "missing") { missing.push(id); continue; }
      if (t.source_hash !== s.hash) stale.push(id);
      let ph: string[];
      try { ph = placeholders(t.text); } catch { ph = ["<malformed>"]; }
      if (ph.join(",") !== s.placeholders.join(",")) diags.add("E0605", `Translation '${id}' in ${loc} has placeholders {${ph.join(", ")}}, the source has {${s.placeholders.join(", ")}}`, { file: join(m.root, m.locales.dir, `${loc}.json`), line: 1, col: 1 });
    }
    const file = { file: join(m.root, m.locales.dir, `${loc}.json`), line: 1, col: 1 };
    if (missing.length) {
      const msg = `${missing.length} missing translation(s) in '${loc}': ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ", …" : ""}`;
      if (release) diags.list.push({ code: "W0603", severity: "error", message: msg, pos: file });
      else diags.add("W0603", msg, file);
    }
    if (stale.length) diags.add("W0604", `${stale.length} stale translation(s) in '${loc}': ${stale.slice(0, 3).join(", ")}${stale.length > 3 ? ", …" : ""}`, file);
  }
}

export interface CompileOptions {
  release?: boolean;
  includeTests?: boolean;
  overlay?: Map<string, string>;
  profile?: "strict" | "lenient";
}

export interface CompileOutput {
  manifest: Manifest;
  ir: IRProgram | null;
  diagnostics: Diagnostic[];
  ok: boolean;
  tests: TestIR[];
  lock: LockFile | null;
  check: CheckResult | null;
  mods: Map<string, Mod>;
}

export function compileProject(root: string, opts: CompileOptions = {}): CompileOutput {
  const m = readManifest(root);
  const diags = new Diagnostics();
  const mods = new Map<string, Mod>();
  const srcDir = join(root, m.src);
  const files: { file: string; base: string; isTest: boolean }[] = walkCarto(srcDir).map(f => ({ file: f, base: srcDir, isTest: false }));
  if (opts.includeTests) files.push(...walkCarto(join(root, m.tests)).map(f => ({ file: f, base: root, isTest: true })));
  for (const { file, base, isTest } of files) {
    const name = moduleNameFor(file, base);
    try {
      const src = opts.overlay?.get(file) ?? readFileSync(file, "utf8");
      const ast = parseFile(src, file);
      if (ast.module && ast.module.join(".") !== name) diags.add("E0101", `module '${ast.module.join(".")}' does not match the file path (expected '${name}')`, ast.modulePos);
      mods.set(name, { name, file, ast, isTest, syms: new Map(), imports: new Map() });
    } catch (e) {
      if (e instanceof CompileError) diags.add(e.diag.code, e.diag.message, e.diag.pos);
      else throw e;
    }
  }
  const checker = new Checker(mods, { project: { name: m.name, version: m.version }, entries: m.entries, runtime: m.runtime }, diags);
  let res: CheckResult | null = null;
  try { res = checker.run(); } catch (e) {
    if (e instanceof CompileError) diags.add(e.diag.code, e.diag.message, e.diag.pos);
    else throw e;
  }
  let ir: IRProgram | null = null;
  let lock: LockFile | null = null;
  if (res) {
    ir = res.ir;
    const assigned = assignStringIds(res.strings, readLock(root), diags);
    lock = assigned.lock;
    rewriteHandles(ir, assigned.ids);
    for (const t of res.tests) rewriteHandles(t.steps, assigned.ids);
    for (const p of res.strings) {
      const id = assigned.ids.get(p.handle)!;
      p.id = id;
      const context = { ...p.context } as IRProgram["strings"][string]["context"];
      if (context.file) context.file = relative(root, context.file).split(sep).join("/");
      ir.strings[id] = { source: p.source, placeholders: p.placeholders, context, hash: shortHash(p.source) };
    }
    ir.strings = Object.fromEntries(Object.entries(ir.strings).sort(([a], [b]) => a.localeCompare(b)));
    try { analyze(ir, res, diags, m); } catch (e) {
      if (e instanceof CompileError) diags.add(e.diag.code, e.diag.message, e.diag.pos); else throw e;
    }
    checkLocales(m, ir, diags, !!opts.release, new Set([...mods.values()].filter(x => x.isTest).map(x => x.file)));
    sortIr(ir);
    ir.hash = hashIr(ir);
  }
  const list = diags.finalize(opts.profile ?? m.profile);
  const ok = !list.some(d => d.severity === "error");
  return { manifest: m, ir, diagnostics: list, ok, tests: res?.tests ?? [], lock, check: res, mods };
}

function sortIr(ir: IRProgram) {
  const sortObj = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  ir.types = sortObj(ir.types); ir.enums = sortObj(ir.enums); ir.data = sortObj(ir.data); ir.tables = sortObj(ir.tables);
  ir.externs = sortObj(ir.externs); ir.events = sortObj(ir.events); ir.tracks = sortObj(ir.tracks); ir.maps = sortObj(ir.maps);
  ir.docs = sortObj(ir.docs);
  ir.state.sort((a, b) => a.name.localeCompare(b.name));
}

export type { Value };

import { readFileSync } from "node:fs";
import type { CompileOutput } from "../compiler/project.ts";

export interface Span { file: string; line: number; col: number; endCol: number }
export interface Occurrence { key: string; span: Span; decl: boolean }
export interface TextEdit { line: number; col: number; endLine: number; endCol: number; text: string }
export interface RenameResult { edits: Map<string, TextEdit[]>; error?: string }

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED = new Set(["and", "or", "not", "in", "if", "else", "true", "false", "none", "requires", "end", "back", "next", "self", "stay"]);

type Reader = (file: string) => string;
const diskReader: Reader = f => readFileSync(f, "utf8");

function lineOf(read: Reader, file: string, line: number): string {
  return read(file).replace(/\r\n?/g, "\n").split("\n")[line - 1] ?? "";
}

function findPath(text: string, col: number, path: string[], seg: number): [number, number] | null {
  const re = new RegExp(`(?<![A-Za-z0-9_])${path.map(p => p.replace(/[^A-Za-z0-9_]/g, "")).join("\\s*\\.\\s*")}(?![A-Za-z0-9_])`, "g");
  re.lastIndex = Math.max(0, col - 1);
  const m = re.exec(text);
  if (!m) return null;
  let off = m.index;
  for (let i = 0; i <= seg; i++) {
    const at = text.indexOf(path[i], off);
    if (i === seg) return [at + 1, at + 1 + path[i].length];
    off = at + path[i].length;
  }
  return null;
}

export function occurrences(out: CompileOutput, read: Reader = diskReader): Occurrence[] {
  const res: Occurrence[] = [];
  const seen = new Set<string>();
  const add = (key: string, file: string, line: number, col: number, path: string[], seg: number, decl: boolean) => {
    let text: string;
    try { text = lineOf(read, file, line); } catch { return; }
    const r = findPath(text, col, path, seg);
    if (!r) return;
    const id = `${file}:${line}:${r[0]}`;
    if (seen.has(id)) return;
    seen.add(id);
    res.push({ key, span: { file, line, col: r[0], endCol: r[1] }, decl });
  };
  const chk = out.check;
  if (!chk) return res;
  for (const s of chk.symbols.values()) add(s.q, s.pos.file, s.pos.line, s.pos.col, [s.name], 0, true);
  for (const [q, pos] of chk.positions.nodes) {
    const mq = [...chk.symbols.values()].find(s => s.kind === "map" && q.startsWith(s.q + ".") && !q.slice(s.q.length + 1).includes("."));
    if (!mq) continue;
    add(`node:${q}`, pos.file, pos.line, pos.col, [q.slice(mq.q.length + 1)], 0, true);
  }
  for (const r of chk.refs) add(r.key, r.pos.file, r.pos.line, r.pos.col, r.path, r.seg, false);
  return res;
}

export function keyAt(occ: Occurrence[], file: string, line: number, col: number): Occurrence | undefined {
  return occ.find(o => o.span.file === file && o.span.line === line && col >= o.span.col && col <= o.span.endCol);
}

export function rename(out: CompileOutput, file: string, line: number, col: number, newName: string, read: Reader = diskReader): RenameResult {
  const edits = new Map<string, TextEdit[]>();
  const occ = occurrences(out, read);
  const hit = keyAt(occ, file, line, col);
  if (!hit) return { edits, error: "Nothing to rename here" };
  if (!IDENT.test(newName) || RESERVED.has(newName)) return { edits, error: `'${newName}' is not a valid name` };
  const key = hit.key;
  const chk = out.check!;
  let oldName: string;
  let renamedAttr: { file: string; line: number } | null = null;
  if (key.startsWith("node:")) {
    const q = key.slice(5);
    const map = [...chk.symbols.values()].find(s => s.kind === "map" && q.startsWith(s.q + "."))!;
    oldName = q.slice(map.q.length + 1);
    if (out.ir?.maps[map.q]?.nodes[newName] || chk.positions.nodes.has(`${map.q}.${newName}`)) return { edits, error: `Map '${map.name}' already has a node '${newName}'` };
    const decl = chk.positions.nodes.get(q)!;
    renamedAttr = { file: decl.file, line: decl.line };
  } else {
    const s = chk.symbols.get(key);
    if (!s) return { edits, error: "Nothing to rename here" };
    oldName = s.name;
    const table = [...chk.symbols.values()].find(t => t.kind === "table" && t.rows.get(s.name) === s);
    if (table) {
      if (chk.symbols.has(`${table.q}.${newName}`)) return { edits, error: `Table already has a row '${newName}'` };
    } else if (s.mod.syms.has(newName) || s.mod.imports.has(newName)) return { edits, error: `'${newName}' is already declared in module '${s.mod.name}'` };
    if (s.kind === "map" || s.kind === "state") renamedAttr = { file: s.pos.file, line: s.pos.line };
  }
  if (newName === oldName) return { edits };
  const push = (f: string, e: TextEdit) => (edits.get(f) ?? edits.set(f, []).get(f)!).push(e);
  for (const o of occ) if (o.key === key) push(o.span.file, { line: o.span.line, col: o.span.col, endLine: o.span.line, endCol: o.span.endCol, text: newName });
  if (!key.startsWith("node:") && chk.symbols.get(key)?.kind === "map") {
    const toml = `${out.manifest.root}/carto.toml`;
    const newQ = key.slice(0, key.length - oldName.length) + newName;
    read(toml).replace(/\r\n?/g, "\n").split("\n").forEach((l, i) => {
      const at = l.indexOf(`"${key}"`);
      if (at >= 0) push(toml, { line: i + 1, col: at + 2, endLine: i + 1, endCol: at + 2 + key.length, text: newQ });
    });
  }
  if (renamedAttr) {
    const text = lineOf(read, renamedAttr.file, renamedAttr.line);
    const indent = /^\s*/.exec(text)![0];
    const prevLine = renamedAttr.line > 1 ? lineOf(read, renamedAttr.file, renamedAttr.line - 1) : "";
    const m = /^(\s*)@renamed\((.*)\)\s*$/.exec(prevLine);
    if (m) {
      const already = [...m[2].matchAll(/"([^"]*)"/g)].map(x => x[1]);
      if (!already.includes(oldName)) push(renamedAttr.file, { line: renamedAttr.line - 1, col: 1, endLine: renamedAttr.line - 1, endCol: prevLine.length + 1, text: `${m[1]}@renamed(${m[2]}, "${oldName}")` });
    } else {
      push(renamedAttr.file, { line: renamedAttr.line, col: 1, endLine: renamedAttr.line, endCol: 1, text: `${indent}@renamed("${oldName}")\n` });
    }
  }
  return { edits };
}

export function applyEdits(text: string, edits: TextEdit[]): string {
  const lines = text.split("\n");
  const sorted = [...edits].sort((a, b) => b.line - a.line || b.col - a.col);
  for (const e of sorted) {
    const l = lines[e.line - 1] ?? "";
    if (e.endLine === e.line) lines[e.line - 1] = l.slice(0, e.col - 1) + e.text + l.slice(e.endCol - 1);
  }
  return lines.join("\n");
}

import { lex, type LexInfo, type Token } from "../compiler/lexer.ts";

export function format(src: string, file = "<fmt>"): string {
  src = src.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const info: LexInfo = { blockComments: [] };
  const toks = lex(src, file, info);
  const lines = src.split("\n");
  const n = lines.length;
  const level = new Map<number, number>();
  const verbatim = new Set<number>();
  const contOf = new Map<number, number>();
  let depth = 0;
  let curStart = 0;
  for (const t of toks) {
    if (t.t === "indent") depth++;
    else if (t.t === "dedent") depth--;
    if (t.line0) { level.set(t.pos.line, depth); curStart = t.pos.line; }
    else if (t.t !== "nl" && t.t !== "indent" && t.t !== "dedent" && t.t !== "eof" && t.pos.line !== curStart && !level.has(t.pos.line) && !contOf.has(t.pos.line)) contOf.set(t.pos.line, curStart);
    if (t.t === "str" && t.end && t.end.line > t.pos.line) for (let l = t.pos.line + 1; l <= t.end.line; l++) verbatim.add(l);
  }
  for (const [a, b] of info.blockComments) for (let l = a + 1; l <= b; l++) verbatim.add(l);
  const hasComment = new Set<number>();
  for (const [a, b] of info.blockComments) for (let l = a; l <= b; l++) hasComment.add(l);
  const contStarts = new Set(contOf.values());
  const byLine = new Map<number, Token[]>();
  for (const t of toks) {
    if (t.t === "nl" || t.t === "indent" || t.t === "dedent" || t.t === "eof") continue;
    (byLine.get(t.pos.line) ?? byLine.set(t.pos.line, []).get(t.pos.line)!).push(t);
  }
  const out: string[] = [];
  const shift = new Map<number, number>();
  let blank = 0;
  for (let ln = 1; ln <= n; ln++) {
    const raw = lines[ln - 1];
    if (verbatim.has(ln)) { out.push(raw); blank = 0; continue; }
    const text = raw.trimEnd();
    if (!text.trim()) { blank++; if (blank <= 1 && out.length) out.push(""); continue; }
    blank = 0;
    const lead = text.length - text.trimStart().length;
    if (level.has(ln)) {
      const want = level.get(ln)! * 4;
      shift.set(ln, want - lead);
      let body = text.trimStart();
      if (!contStarts.has(ln) && !hasComment.has(ln) && !body.startsWith("|") && byLine.has(ln)) body = respaceLine(text, byLine.get(ln)!) ?? body;
      out.push(" ".repeat(want) + body);
    } else if (contOf.has(ln)) {
      const d = shift.get(contOf.get(ln)!) ?? 0;
      out.push(" ".repeat(Math.max(0, lead + d)) + text.trimStart());
    } else {
      let next = ln + 1;
      while (next <= n && !level.has(next)) next++;
      const want = (level.get(next) ?? 0) * 4;
      out.push(" ".repeat(want) + text.trimStart());
    }
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return alignBranches(alignTables(out)).join("\n") + "\n";
}

function alignBranches(lines: string[]): string[] {
  const out = [...lines];
  for (let i = 0; i < out.length; i++) {
    if (out[i].trim() !== "branch") continue;
    const ind = out[i].length - out[i].trimStart().length;
    const arms: number[] = [];
    for (let j = i + 1; j < out.length; j++) {
      const l = out[j];
      if (!l.trim()) break;
      if (l.length - l.trimStart().length <= ind) break;
      arms.push(j);
    }
    const split = arms.map(j => { const k = arrowAt(out[j]); return k < 0 ? null : [out[j].slice(0, k).trimEnd(), out[j].slice(k)] as const; });
    if (split.some(x => !x)) continue;
    const w = Math.max(...split.map(x => x![0].length));
    arms.forEach((j, n) => { out[j] = split[n]![0].padEnd(w) + " " + split[n]![1]; });
  }
  return out;
}

function arrowAt(line: string): number {
  let d = 0, inStr = false;
  for (let i = 0; i < line.length - 1; i++) {
    const c = line[i];
    if (c === '"' && line[i - 1] !== "\\") inStr = !inStr;
    if (inStr) continue;
    if (c === "/" && line[i + 1] === "/") return -1;
    if ("([{".includes(c)) d++;
    else if (")]}".includes(c)) d--;
    else if (d === 0 && c === "-" && line[i + 1] === ">") return i;
  }
  return -1;
}

function splitCells(line: string): string[] | null {
  const t = line.trim();
  if (!t.startsWith("|") || !t.endsWith("|")) return null;
  const cells: string[] = [];
  let cur = "", inStr = false;
  for (let i = 1; i < t.length; i++) {
    const c = t[i];
    if (c === '"' && t[i - 1] !== "\\") inStr = !inStr;
    if (c === "|" && !inStr) { cells.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  return cells;
}

function alignTables(lines: string[]): string[] {
  const out = [...lines];
  let i = 0;
  while (i < out.length) {
    if (!splitCells(out[i])) { i++; continue; }
    const indent = out[i].length - out[i].trimStart().length;
    let j = i;
    const rows: string[][] = [];
    while (j < out.length && splitCells(out[j]) && out[j].length - out[j].trimStart().length === indent) { rows.push(splitCells(out[j])!); j++; }
    const cols = Math.max(...rows.map(r => r.length));
    const w = Array.from({ length: cols }, (_, c) => Math.max(...rows.map(r => [...(r[c] ?? "")].length)));
    rows.forEach((r, k) => {
      out[i + k] = " ".repeat(indent) + "| " + Array.from({ length: cols }, (_, c) => (r[c] ?? "") + " ".repeat(w[c] - [...(r[c] ?? "")].length)).join(" | ") + " |";
    });
    i = j;
  }
  return out;
}

const KW = new Set(["if", "elif", "else", "and", "or", "not", "in", "requires", "until", "when", "as", "with", "from", "to", "once", "return",
  "expect", "choices", "choice", "choose", "send", "start", "mock", "beat", "raised", "ended"]);
const CLOSERS = new Set([")", "]", "}"]);

function rawText(line: string, t: Token): string | null {
  if (t.t === "str") {
    const q = t.triple ? 3 : 1;
    if (!t.end || t.end.line !== t.pos.line) return null;
    return line.slice(t.pos.col - 1 - q, t.end.col - 1);
  }
  const len = t.t === "tag" || t.t === "pin" ? t.v.length + 1 : t.v.length;
  return line.slice(t.pos.col - 1, t.pos.col - 1 + len);
}

function genericBrackets(ts: Token[]): Set<number> {
  const out = new Set<number>();
  const isOp = (i: number, v: string) => ts[i]?.t === "op" && ts[i].v === v;
  const type = (i: number, marks: number[]): number => {
    if (ts[i]?.t === "word" && ts[i].v === "fn" && isOp(i + 1, "(")) {
      let j = i + 2;
      if (!isOp(j, ")")) { j = list(j, marks, ")"); if (j < 0) return -1; }
      if (!isOp(j, ")") || !isOp(j + 1, "->")) return -1;
      return type(j + 2, marks);
    }
    if (ts[i]?.t !== "word") return -1;
    let j = i + 1;
    while (isOp(j, ".") && ts[j + 1]?.t === "word") j += 2;
    if (isOp(j, "<")) {
      const m: number[] = [j];
      const k = list(j + 1, m, ">");
      if (k < 0 || !isOp(k, ">")) return -1;
      marks.push(...m, k);
      j = k + 1;
    }
    if (isOp(j, "?")) j++;
    return j;
  };
  const list = (i: number, marks: number[], close: string): number => {
    let j = type(i, marks);
    while (j >= 0 && isOp(j, ",")) j = type(j + 1, marks);
    return j >= 0 && isOp(j, close) ? j : -1;
  };
  for (let i = 1; i < ts.length; i++) {
    if (!isOp(i, "<") || out.has(i) || ts[i - 1].t !== "word") continue;
    const first = ts[i + 1];
    if (!first || first.t !== "word" || !(/^[A-Z]/.test(first.v) || first.v === "fn")) continue;
    const marks: number[] = [i];
    const k = list(i + 1, marks, ">");
    if (k >= 0) { marks.push(k); for (const m of marks) out.add(m); }
  }
  return out;
}

export function respaceLine(line: string, ts: Token[]): string | null {
  const raws = ts.map(t => rawText(line, t));
  if (raws.some(r => r === null)) return null;
  const last = ts[ts.length - 1];
  const lastEnd = last.t === "str" ? last.end!.col - 1 : last.pos.col - 1 + raws[raws.length - 1]!.length;
  const rest = line.slice(lastEnd);
  const trailing = rest.trim();
  if (trailing && !trailing.startsWith("//")) return null;
  const gen = genericBrackets(ts);
  const isOp = (t: Token | undefined, ...v: string[]) => !!t && t.t === "op" && v.includes(t.v);
  let sayParen = -1;
  let s0 = 0;
  if (isOp(ts[0], "-")) { s0 = 1; if (isOp(ts[1], "(") && ts[2]?.t === "int" && isOp(ts[3], ")")) s0 = 4; }
  if (ts[s0]?.t === "word") {
    let d = 0;
    for (let i = s0; i < ts.length; i++) {
      if (isOp(ts[i], "(", "[", "{")) { if (d === 0 && ts[i].v === "(" && sayParen < 0) sayParen = i; d++; }
      else if (isOp(ts[i], ")", "]", "}")) d--;
      else if (d === 0 && isOp(ts[i], ":")) { if (ts[i + 1]?.t !== "str") sayParen = -1; break; }
      if (i === ts.length - 1) sayParen = -1;
    }
  }
  const unary = new Set<number>();
  let pipeOpen = false;
  const pipeKind = new Map<number, "open" | "close">();
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i], p = ts[i - 1];
    if (isOp(t, "-") && i > 0) {
      const prevValue = p.t === "word" ? !KW.has(p.v) : p.t !== "op" || CLOSERS.has(p.v) || (p.v === ">" && gen.has(i - 1)) || p.v === "?";
      if (!prevValue) unary.add(i);
    }
    if (isOp(t, "|")) {
      if (pipeOpen) { pipeKind.set(i, "close"); pipeOpen = false; }
      else if (i > 0 && isOp(p, "(", ",", ":", "=", "[", "{")) { pipeKind.set(i, "open"); pipeOpen = true; }
    }
  }
  const tagEq = new Set<number>();
  for (let i = 1; i < ts.length; i++) if (ts[i - 1].t === "tag" && isOp(ts[i], "=")) { tagEq.add(i); tagEq.add(i + 1); }
  const space = (i: number): boolean => {
    const t = ts[i], p = ts[i - 1];
    if (i === 1 && isOp(p, "-", ">")) return true;
    if (tagEq.has(i)) return false;
    if (isOp(t, ",", ")", "]", "}", ":", ".", "?.", "..", "?")) return false;
    if (isOp(p, "(", "[", "{", ".", "?.", "..", "@")) return false;
    if (unary.has(i - 1)) return false;
    if (gen.has(i) && t.v === "<") return false;
    if (gen.has(i - 1) && p.v === "<") return false;
    if (gen.has(i) && t.v === ">") return false;
    if (gen.has(i - 1) && p.v === ">") return !isOp(t, "(", "?");
    if (pipeKind.get(i - 1) === "open") return false;
    if (pipeKind.get(i) === "close") return false;
    if (isOp(t, "(")) {
      if (i === sayParen) return true;
      if (p.t === "word") return KW.has(p.v) && !isOp(ts[i - 2], "@", ".");
      if (p.t === "str" || p.t === "int" || p.t === "float") return true;
      return !isOp(p, ")", "]");
    }
    if (isOp(t, "[")) {
      if (p.t === "word") return KW.has(p.v);
      return !isOp(p, ")", "]") && p.t !== "str";
    }
    return true;
  };
  let out = raws[0]!;
  for (let i = 1; i < ts.length; i++) out += (space(i) ? " " : "") + raws[i];
  if (trailing) out += rest.slice(0, rest.length - rest.trimStart().length).replace(/^$/, " ") + trailing;
  try {
    const a = lex(line.trim(), "<fmt>").filter(x => x.t !== "nl" && x.t !== "eof" && x.t !== "indent" && x.t !== "dedent");
    const b = lex(out, "<fmt>").filter(x => x.t !== "nl" && x.t !== "eof" && x.t !== "indent" && x.t !== "dedent");
    if (a.length !== b.length || a.some((x, k) => x.t !== b[k].t || x.v !== b[k].v)) return null;
  } catch { return null; }
  return out;
}

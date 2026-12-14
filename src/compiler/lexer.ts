import { CompileError, type Pos } from "../util.ts";

export type TokType = "word" | "int" | "float" | "str" | "op" | "tag" | "pin" | "nl" | "indent" | "dedent" | "eof";

export interface Token {
  t: TokType;
  v: string;
  pos: Pos;
  num?: number;
  triple?: boolean;
  doc?: string;
  notes?: string[];
  end?: Pos;
  line0?: boolean;
}

const OPS = ["->", "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "??", "?.", "..",
  "<", ">", "+", "-", "*", "/", "%", "=", ":", ",", ".", "(", ")", "[", "]", "{", "}", "|", "?", "@"];

export interface LexResult { tokens: Token[] }

export interface LexInfo { blockComments: [number, number][] }

export function lex(src: string, file: string, info?: LexInfo): Token[] {
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  src = src.replace(/\r\n?/g, "\n");
  const toks: Token[] = [];
  const indents = [0];
  let i = 0, line = 1, col = 1;
  let depth = 0;
  let lineHasTokens = false;
  let pendingDoc: string[] = [];
  let pendingNotes: string[] = [];


  const pos = (): Pos => ({ file, line, col });
  const adv = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === "\n") { line++; col = 1; } else col++;
      i++;
    }
  };

  const push = (tok: Token) => {
    if (depth === 0 && !lineHasTokens && tok.t !== "nl") {
      const physicalLead = src.slice(lineStartOf(tok), indexOfPos(tok));
      if (/\t/.test(physicalLead)) throw new CompileError("E0002", "Tab in indentation", tok.pos);
      const ind = tok.pos.col - 1;
      const top = indents[indents.length - 1];
      if (ind > top) {
        indents.push(ind);
        toks.push({ t: "indent", v: "", pos: tok.pos });
      } else if (ind < top) {
        while (indents.length > 1 && indents[indents.length - 1] > ind) {
          indents.pop();
          toks.push({ t: "dedent", v: "", pos: tok.pos });
        }
        if (indents[indents.length - 1] !== ind) throw new CompileError("E0003", "Inconsistent dedent", tok.pos);
      }
      lineHasTokens = true;
      tok.line0 = true;
      if (pendingDoc.length) { tok.doc = pendingDoc.join("\n"); pendingDoc = []; }
      if (pendingNotes.length) { tok.notes = pendingNotes; pendingNotes = []; }
    }
    toks.push(tok);
  };
  let tokStartIndex = 0;
  const lineStartOf = (_t: Token) => { let k = tokStartIndex; while (k > 0 && src[k - 1] !== "\n") k--; return k; };
  const indexOfPos = (_t: Token) => tokStartIndex;

  while (i < src.length) {
    const c = src[i];
    if (c === "\n") {
      if (depth === 0 && lineHasTokens) {
        toks.push({ t: "nl", v: "", pos: pos() });
        lineHasTokens = false;
      }
      adv();
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { adv(); continue; }
    if (c === "/" && src[i + 1] === "/") {
      let j = i; while (j < src.length && src[j] !== "\n") j++;
      const text = src.slice(i, j);
      if (text.startsWith("///")) pendingDoc.push(text.slice(3).replace(/^ /, ""));
      else if (text.startsWith("//!")) pendingNotes.push(text.slice(3).trim());
      adv(j - i);
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const j = src.indexOf("*/", i + 2);
      if (j < 0) throw new CompileError("E0001", "Unterminated block comment", pos());
      const startLine = line;
      adv(j + 2 - i);
      info?.blockComments.push([startLine, line]);
      continue;
    }
    const start = pos();
    tokStartIndex = i;
    if (c === '"') {
      const triple = src.startsWith('"""', i);
      const q = triple ? 3 : 1;
      adv(q);
      const contentStart = pos();
      const s0 = i;
      let bdepth = 0;
      for (; ;) {
        if (i >= src.length) throw new CompileError("E0001", "Unterminated string", start);
        const ch = src[i];
        if (!triple && ch === "\n") throw new CompileError("E0001", "Unterminated string", start);
        if (ch === "\\") { adv(2); continue; }
        if (ch === "{") {
          if (bdepth === 0 && src[i + 1] === "{") { adv(2); continue; }
          bdepth++; adv(); continue;
        }
        if (ch === "}") {
          if (bdepth === 0 && src[i + 1] === "}") { adv(2); continue; }
          if (bdepth > 0) bdepth--;
          adv(); continue;
        }
        if (ch === '"') {
          if (bdepth > 0) {
            adv();
            while (i < src.length && src[i] !== '"' && src[i] !== "\n") { if (src[i] === "\\") adv(); adv(); }
            adv();
            continue;
          }
          if (!triple || src.startsWith('"""', i)) break;
        }
        adv();
      }
      const raw = src.slice(s0, i);
      adv(q);
      push({ t: "str", v: raw, pos: contentStart, triple, end: pos() });
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      let isFloat = false;
      let value: number;
      if (c === "0" && (src[i + 1] === "x" || src[i + 1] === "X")) {
        j = i + 2; while (/[0-9a-fA-F_]/.test(src[j] ?? "")) j++;
        value = parseInt(src.slice(i + 2, j).replace(/_/g, ""), 16);
      } else {
        while (/[0-9_]/.test(src[j] ?? "")) j++;
        if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) { isFloat = true; j++; while (/[0-9_]/.test(src[j] ?? "")) j++; }
        if ((src[j] === "e" || src[j] === "E") && /[0-9+-]/.test(src[j + 1] ?? "")) {
          isFloat = true; j++; if (src[j] === "+" || src[j] === "-") j++; while (/[0-9]/.test(src[j] ?? "")) j++;
        }
        value = Number(src.slice(i, j).replace(/_/g, ""));
      }
      const text = src.slice(i, j);
      adv(j - i);
      push({ t: isFloat ? "float" : "int", v: text, num: value, pos: start });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i; while (/[A-Za-z0-9_]/.test(src[j] ?? "")) j++;
      const w = src.slice(i, j);
      adv(j - i);
      push({ t: "word", v: w, pos: start });
      continue;
    }
    if (c === "#") {
      let j = i + 1; while (/[A-Za-z0-9_]/.test(src[j] ?? "")) j++;
      if (j === i + 1) throw new CompileError("E0001", "Expected a tag name after #", start);
      const w = src.slice(i + 1, j);
      adv(j - i);
      push({ t: "tag", v: w, pos: start });
      continue;
    }
    if (c === "~") {
      let j = i + 1; while (/[A-Za-z0-9_.]/.test(src[j] ?? "")) j++;
      if (j === i + 1) throw new CompileError("E0001", "Expected an ID after ~", start);
      const w = src.slice(i + 1, j);
      adv(j - i);
      push({ t: "pin", v: w, pos: start });
      continue;
    }
    const op = OPS.find(o => src.startsWith(o, i));
    if (!op) throw new CompileError("E0001", `Unexpected character '${c}'`, start);
    adv(op.length);
    if (op === "(" || op === "[" || op === "{") { push({ t: "op", v: op, pos: start }); depth++; continue; }
    if (op === ")" || op === "]" || op === "}") { depth = Math.max(0, depth - 1); push({ t: "op", v: op, pos: start }); continue; }
    push({ t: "op", v: op, pos: start });
  }
  const p = pos();
  if (lineHasTokens) toks.push({ t: "nl", v: "", pos: p });
  while (indents.length > 1) { indents.pop(); toks.push({ t: "dedent", v: "", pos: p }); }
  toks.push({ t: "eof", v: "", pos: p });
  return toks;
}


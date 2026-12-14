import { CompileError, type Pos } from "../util.ts";
import { lex, type Token } from "./lexer.ts";
import type * as A from "./ast.ts";

const RESERVED_EXPR = new Set(["and", "or", "not", "in", "if", "else", "true", "false", "none", "requires"]);
const TARGET_WORDS = new Set(["end", "back", "next", "self", "stay"]);

export function parseFile(src: string, file: string): A.FileAst {
  const p = new Parser(lex(src, file), file);
  return p.parseFileAst();
}

export function parseExprString(src: string, file: string, base?: Pos): A.Expr {
  const lead = /^\s*/.exec(src)![0];
  if (base && !lead.includes("\n")) base = { ...base, col: base.col + lead.length };
  src = src.slice(lead.length).replace(/\n/g, " ");
  const toks = lex(src, file);
  if (base) {
    for (const t of toks) {
      if (t.pos.line === 1) t.pos = { file, line: base.line, col: base.col + t.pos.col - 1 };
      else t.pos = { file, line: base.line + t.pos.line - 1, col: t.pos.col };
    }
  }
  const p = new Parser(toks, file);
  const e = p.expr();
  p.skipNl();
  if (p.peek().t !== "eof") p.fail("Unexpected token in expression");
  return e;
}

export class Parser {
  toks: Token[];
  i = 0;
  file: string;
  constructor(toks: Token[], file: string) { this.toks = toks; this.file = file; }

  peek(o = 0): Token { return this.toks[Math.min(this.i + o, this.toks.length - 1)]; }
  next(): Token { return this.toks[this.i++]; }
  fail(msg: string, pos?: Pos): never {
    const t = this.peek();
    throw new CompileError("E0001", `${msg} (found ${describe(t)})`, pos ?? t.pos);
  }
  isOp(v: string, o = 0) { const t = this.peek(o); return t.t === "op" && t.v === v; }
  isWord(v?: string, o = 0) { const t = this.peek(o); return t.t === "word" && (v === undefined || t.v === v); }
  eatOp(v: string) { if (this.isOp(v)) { this.i++; return true; } return false; }
  eatWord(v: string) { if (this.isWord(v)) { this.i++; return true; } return false; }
  expectOp(v: string) { if (!this.eatOp(v)) this.fail(`Expected '${v}'`); }
  expectWord(v: string) { if (!this.eatWord(v)) this.fail(`Expected '${v}'`); }
  ident(): string {
    const t = this.peek();
    if (t.t !== "word") this.fail("Expected an identifier");
    this.i++;
    return t.v;
  }
  nl() {
    const t = this.peek();
    if (t.t === "nl") { this.i++; return; }
    if (t.t === "eof" || t.t === "dedent") return;
    this.fail("Expected end of line");
  }
  skipNl() { while (this.peek().t === "nl") this.i++; }
  atBlock() { return this.peek().t === "indent"; }
  block<T>(item: () => T | T[] | null): T[] {
    if (this.peek().t !== "indent") this.fail("Expected an indented block");
    this.i++;
    const out: T[] = [];
    while (this.peek().t !== "dedent" && this.peek().t !== "eof") {
      if (this.peek().t === "nl") { this.i++; continue; }
      const r = item();
      if (Array.isArray(r)) out.push(...r); else if (r !== null) out.push(r);
    }
    if (this.peek().t === "dedent") this.i++;
    return out;
  }

  qname(): A.QName {
    const parts = [this.ident()];
    while (this.isOp(".") && this.peek(1).t === "word") { this.i++; parts.push(this.ident()); }
    return parts;
  }

  parseFileAst(): A.FileAst {
    const f: A.FileAst = { imports: [], decls: [], file: this.file };
    this.skipNl();
    if (this.isWord("module")) {
      f.modulePos = this.next().pos;
      f.module = this.qname();
      this.nl();
    }
    this.skipNl();
    while (this.isWord("import")) { f.imports.push(this.importDecl()); this.skipNl(); }
    while (this.peek().t !== "eof") {
      if (this.peek().t === "nl") { this.i++; continue; }
      if (this.peek().t === "indent") this.fail("Unexpected indentation");
      f.decls.push(this.topDecl());
    }
    return f;
  }

  importDecl(): A.Import {
    const pos = this.next().pos;
    const path = [this.ident()];
    let items: A.Import["items"];
    while (this.isOp(".")) {
      this.i++;
      if (this.isOp("{")) {
        this.i++;
        items = [];
        do {
          if (this.isOp("}")) break;
          const ip = this.peek().pos;
          const name = this.ident();
          let as: string | undefined;
          if (this.eatWord("as")) as = this.ident();
          items.push({ name, as, pos: ip });
        } while (this.eatOp(","));
        this.expectOp("}");
        break;
      }
      path.push(this.ident());
    }
    let as: string | undefined;
    if (this.eatWord("as")) as = this.ident();
    this.nl();
    return { path, items, as, pos };
  }

  attributes(): A.Attr[] {
    const attrs: A.Attr[] = [];
    while (this.isOp("@")) {
      attrs.push(this.attribute());
      this.skipNl();
    }
    return attrs;
  }
  attribute(): A.Attr {
    const pos = this.next().pos;
    const name = this.ident();
    let args: A.Arg[] = [];
    if (this.isOp("(")) { this.i++; args = this.argList(")"); }
    return { name, args, pos };
  }

  topDecl(): A.Decl {
    const first = this.peek();
    let doc = first.doc;
    const attrs = this.attributes();
    if (!doc) doc = this.peek().doc;
    let pub = false, mut = false;
    if (this.eatWord("pub")) { pub = true; if (this.eatWord("mut")) mut = true; }
    const kw = this.peek();
    if (kw.t !== "word") this.fail("Expected a declaration");
    const base = { pub, mut, attrs, doc, pos: kw.pos };
    switch (kw.v) {
      case "type": {
        this.i++;
        const name = this.ident();
        const params: string[] = [];
        if (this.eatOp("<")) { do params.push(this.ident()); while (this.eatOp(",")); this.expectOp(">"); }
        this.nl();
        const fields = this.atBlock() ? this.block(() => this.fieldDecl()) : [];
        return { ...base, k: "type", name, params, fields };
      }
      case "enum": {
        this.i++;
        const name = this.ident();
        const variants: { name: string; attrs: A.Attr[]; pos: Pos }[] = [];
        if (this.eatOp("=")) {
          do { const p = this.peek().pos; variants.push({ name: this.ident(), attrs: [], pos: p }); } while (this.eatOp("|"));
          this.nl();
        } else {
          this.nl();
          variants.push(...this.block(() => {
            const a = this.attributes();
            const p = this.peek().pos;
            const n = this.ident();
            this.nl();
            return { name: n, attrs: a, pos: p };
          }));
        }
        return { ...base, k: "enum", name, variants };
      }
      case "data": {
        this.i++;
        const name = this.ident();
        this.expectOp(":");
        const type = this.type();
        if (this.eatOp("=")) {
          const value = this.expr();
          this.nl();
          return { ...base, k: "data", name, type, value };
        }
        this.nl();
        const assigns = this.atBlock() ? this.block(() => {
          const p = this.peek().pos;
          const n = this.ident();
          this.expectOp("=");
          const v = this.expr();
          this.nl();
          return { name: n, value: v, pos: p };
        }) : [];
        return { ...base, k: "data", name, type, assigns };
      }
      case "table": {
        this.i++;
        const name = this.ident();
        this.expectOp(":");
        const type = this.type();
        this.nl();
        let columns: string[] | null = null;
        const rows: { id: string; cells: (A.Expr | undefined)[]; pos: Pos }[] = [];
        this.block(() => {
          const p = this.peek().pos;
          this.expectOp("|");
          if (columns === null) {
            columns = [];
            while (this.peek().t === "word") { columns.push(this.ident()); this.expectOp("|"); }
            this.nl();
            return null;
          }
          const cells: (A.Expr | undefined)[] = [];
          while (this.peek().t !== "nl" && this.peek().t !== "eof" && this.peek().t !== "dedent") {
            if (this.isOp("|")) { cells.push(undefined); this.i++; continue; }
            cells.push(this.expr());
            this.expectOp("|");
          }
          this.nl();
          const idCell = cells[0];
          if (!idCell || idCell.k !== "name") throw new CompileError("E0001", "The first cell of a table row must be an identifier", p);
          rows.push({ id: idCell.name, cells, pos: p });
          return null;
        });
        const cols: string[] = columns ?? [];
        if (cols[0] !== "id") throw new CompileError("E0001", "The first column of a table must be named 'id'", kw.pos);
        return { ...base, k: "table", name, type, columns: cols, rows };
      }
      case "state": {
        this.i++;
        this.nl();
        const vars = this.atBlock() ? this.block(() => this.varDecl()) : [];
        return { ...base, k: "state", name: "", vars };
      }
      case "const": {
        this.i++;
        const name = this.ident();
        let type: A.TypeExpr | undefined;
        if (this.eatOp(":")) type = this.type();
        this.expectOp("=");
        const value = this.exprMaybeBlock();
        this.nl();
        return { ...base, k: "const", name, type, value };
      }
      case "fn": {
        this.i++;
        const name = this.ident();
        this.expectOp("(");
        const params = this.params(")");
        this.expectOp("->");
        const ret = this.type();
        this.expectOp("=");
        const body = this.exprMaybeBlock();
        this.nl();
        return { ...base, k: "fn", name, params, ret, body };
      }
      case "extern": {
        this.i++;
        const kind = this.ident();
        if (kind !== "query" && kind !== "action") this.fail("Expected 'query' or 'action'");
        const name = this.ident();
        this.expectOp("(");
        const params = this.params(")");
        let ret: A.TypeExpr | undefined;
        if (this.eatOp("->")) ret = this.type();
        this.nl();
        return { ...base, k: "extern", kind, name, params, ret };
      }
      case "exclusive":
      case "event": {
        let exclusive = false;
        if (kw.v === "exclusive") { this.i++; exclusive = true; }
        this.expectWord("event");
        const name = this.ident();
        let params: A.Param[] = [];
        if (this.eatOp("(")) params = this.params(")");
        this.nl();
        return { ...base, k: "event", name, params, exclusive };
      }
      case "track": {
        this.i++;
        const name = this.ident();
        let keyType: A.TypeExpr | undefined;
        if (this.eatOp("[")) { keyType = this.type(); this.expectOp("]"); }
        this.expectOp(":");
        const map = this.qname();
        this.nl();
        return { ...base, k: "track", name, keyType, map };
      }
      case "map": {
        this.i++;
        const name = this.ident();
        let params: A.Param[] = [];
        if (this.eatOp("(")) params = this.params(")");
        let ret: A.TypeExpr | undefined;
        if (this.eatOp("->")) ret = this.type();
        this.nl();
        const items = this.atBlock() ? this.block(() => this.mapItem()) : [];
        return { ...base, k: "map", name, params, ret, items };
      }
      case "template": {
        this.i++;
        const name = this.ident();
        const typeParams: string[] = [];
        if (this.eatOp("<")) { do typeParams.push(this.ident()); while (this.eatOp(",")); this.expectOp(">"); }
        this.expectOp("(");
        const params = this.params(")");
        this.nl();
        const items = this.atBlock() ? this.block(() => this.mapItem()) : [];
        return { ...base, k: "template", name, typeParams, params, items };
      }
      case "migrate": {
        this.i++;
        this.expectWord("from");
        const t = this.next();
        if (t.t !== "str") this.fail("Expected a version pattern string", t.pos);
        this.nl();
        const body = this.stmtBlock("handler");
        return { ...base, k: "migrate", name: t.v, from: t.v, body };
      }
      case "test": {
        this.i++;
        const t = this.next();
        if (t.t !== "str") this.fail("Expected a test name string", t.pos);
        this.nl();
        const body = this.atBlock() ? this.block(() => this.testStmt()) : [];
        return { ...base, k: "test", name: t.v, body };
      }
    }
    this.fail("Expected a declaration");
  }

  exprMaybeBlock(): A.Expr {
    if (this.peek().t === "nl" && this.peek(1).t === "indent") {
      this.i += 2;
      const e = this.expr();
      this.skipNl();
      if (this.peek().t !== "dedent") this.fail("Expected end of expression block");
      this.i++;
      this.i--; this.toks[this.i] = { t: "nl", v: "", pos: this.toks[this.i].pos };
      return e;
    }
    return this.expr();
  }

  fieldDecl(): A.FieldDecl {
    const doc = this.peek().doc;
    const attrs = this.attributes();
    const pos = this.peek().pos;
    const name = this.ident();
    this.expectOp(":");
    const type = this.type();
    let range: [A.Expr, A.Expr] | undefined;
    if (this.eatWord("in")) range = this.range();
    let def: A.Expr | undefined;
    if (this.eatOp("=")) def = this.expr();
    this.nl();
    return { name, type, range, default: def, attrs, pos, doc };
  }
  varDecl(): A.VarDecl {
    const doc = this.peek().doc;
    const attrs = this.attributes();
    const pos = this.peek().pos;
    const name = this.ident();
    this.expectOp(":");
    const type = this.type();
    let range: [A.Expr, A.Expr] | undefined;
    if (this.eatWord("in")) range = this.range();
    this.expectOp("=");
    const init = this.expr();
    this.nl();
    return { name, type, range, init, attrs, pos, doc };
  }
  range(): [A.Expr, A.Expr] {
    const lo = this.addExpr();
    this.expectOp("..");
    const hi = this.addExpr();
    return [lo, hi];
  }
  params(close: string): A.Param[] {
    const out: A.Param[] = [];
    while (!this.isOp(close)) {
      const pos = this.peek().pos;
      const name = this.ident();
      this.expectOp(":");
      const type = this.type();
      let def: A.Expr | undefined;
      if (this.eatOp("=")) def = this.expr();
      out.push({ name, type, default: def, pos });
      if (!this.eatOp(",")) break;
    }
    this.expectOp(close);
    return out;
  }

  type(): A.TypeExpr {
    const pos = this.peek().pos;
    let t: A.TypeExpr;
    if (this.isWord("fn") && this.isOp("(", 1)) {
      this.i += 2;
      const params: A.TypeExpr[] = [];
      while (!this.isOp(")")) { params.push(this.type()); if (!this.eatOp(",")) break; }
      this.expectOp(")");
      this.expectOp("->");
      const ret = this.type();
      t = { k: "fn", params, ret, opt: false, pos };
    } else {
      const name = this.qname();
      const args: A.TypeExpr[] = [];
      if (this.isOp("<")) {
        this.i++;
        do args.push(this.type()); while (this.eatOp(","));
        this.expectOp(">");
      }
      t = { k: "name", name, args, opt: false, pos };
    }
    if (this.eatOp("?")) t.opt = true;
    return t;
  }

  mapItem(): A.MapItem {
    const doc = this.peek().doc;
    const attrs = this.attributes();
    const t = this.peek();
    if (t.t !== "word") this.fail("Expected a node, group, handler, use or local block");
    switch (t.v) {
      case "local": {
        this.i++;
        this.nl();
        const vars = this.atBlock() ? this.block(() => this.varDecl()) : [];
        return { k: "local", vars, attrs, pos: t.pos };
      }
      case "node": {
        this.i++;
        const name = this.ident();
        let kind: A.QName | undefined;
        if (this.eatOp(":")) kind = this.qname();
        this.nl();
        const payload: { field: string; value: A.Expr; pos: Pos }[] = [];
        const body: A.Stmt[] = [];
        if (this.atBlock()) {
          this.block(() => {
            if (this.peek().t === "word" && this.isOp("=", 1)) {
              const p = this.peek().pos;
              if (body.length) throw new CompileError("E0051", "Payload assignment after a statement", p);
              const f = this.ident();
              this.i++;
              const v = this.expr();
              this.nl();
              payload.push({ field: f, value: v, pos: p });
              return null;
            }
            body.push(this.stmt("node"));
            return null;
          });
        }
        return { k: "node", name, kind, payload, body, attrs, doc, pos: t.pos };
      }
      case "group": {
        this.i++;
        const name = this.ident();
        this.nl();
        const items = this.atBlock() ? this.block(() => this.mapItem()) : [];
        return { k: "group", name, items, attrs, pos: t.pos };
      }
      case "use": {
        this.i++;
        const template = this.qname();
        const typeArgs: A.TypeExpr[] = [];
        if (this.eatOp("<")) { do typeArgs.push(this.type()); while (this.eatOp(",")); this.expectOp(">"); }
        this.expectWord("as");
        const as = this.ident();
        let args: A.Arg[] = [];
        if (this.eatOp("(")) args = this.argList(")");
        this.nl();
        return { k: "use", template, typeArgs, as, args, attrs, pos: t.pos };
      }
      case "on": return this.handler(attrs);
      case "when": return this.whenHandler(attrs);
    }
    this.fail("Expected a node, group, handler, use or local block");
  }

  handler(attrs: A.Attr[]): A.Handler {
    const pos = this.next().pos;
    const event = this.qname();
    const binds: string[] = [];
    if (this.eatOp("(")) {
      while (!this.isOp(")")) { binds.push(this.ident()); if (!this.eatOp(",")) break; }
      this.expectOp(")");
    }
    let guard: A.Expr | undefined;
    if (this.eatWord("if")) guard = this.expr();
    const body = this.targetOrBlock("handler");
    return { k: "on", event, binds, guard, body, attrs, pos };
  }
  whenHandler(attrs: A.Attr[]): A.When {
    const pos = this.next().pos;
    const cond = this.expr();
    const body = this.targetOrBlock("when");
    return { k: "when", cond, body, attrs, pos };
  }
  targetOrBlock(ctx: string): A.Stmt[] {
    if (this.isOp("->")) {
      const pos = this.next().pos;
      const target = this.target();
      this.nl();
      return [{ k: "goto", target, pos }];
    }
    this.nl();
    return this.stmtBlock(ctx);
  }
  stmtBlock(ctx: string): A.Stmt[] {
    return this.block(() => this.stmt(ctx));
  }

  target(): A.Target {
    const t = this.peek();
    if (t.t === "word" && TARGET_WORDS.has(t.v)) {
      this.i++;
      if (t.v === "end") {
        let value: A.Expr | undefined;
        if (this.isOp("(")) { this.i++; value = this.expr(); this.expectOp(")"); }
        return { k: "end", value, pos: t.pos };
      }
      return { k: t.v as "back", pos: t.pos };
    }
    const name = this.qname();
    let args: A.Arg[] | undefined;
    if (this.isOp("(")) { this.i++; args = this.argList(")"); }
    return { k: "name", name, args, pos: t.pos };
  }

  stmt(ctx: string): A.Stmt {
    const t = this.peek();
    const notes = t.notes;
    if (t.t === "op" && t.v === "->") {
      this.i++;
      const target = this.target();
      this.nl();
      return { k: "goto", target, pos: t.pos };
    }
    if (t.t === "op" && t.v === "@") {
      const attrs = this.attributes();
      if (this.isWord("on")) return this.handler(attrs);
      if (this.isWord("when")) return this.whenHandler(attrs);
      this.fail("Attributes in a node body must precede an 'on' or 'when' handler");
    }
    if (t.t !== "word") this.fail("Expected a statement");
    switch (t.v) {
      case "set": {
        this.i++;
        const place = this.postfix();
        const opTok = this.next();
        if (opTok.t !== "op" || !["=", "+=", "-=", "*=", "/="].includes(opTok.v)) this.fail("Expected an assignment operator", opTok.pos);
        const value = this.expr();
        const guard = this.guard();
        this.nl();
        return { k: "set", place, op: opTok.v, value, guard, pos: t.pos };
      }
      case "do": {
        this.i++;
        const action = this.qname();
        this.expectOp("(");
        const args = this.argList(")");
        const guard = this.guard();
        this.nl();
        return { k: "do", action, args, guard, pos: t.pos };
      }
      case "let": {
        this.i++;
        const name = this.ident();
        let type: A.TypeExpr | undefined;
        if (this.eatOp(":")) type = this.type();
        this.expectOp("=");
        if (this.eatWord("call")) {
          const map = this.qname();
          this.expectOp("(");
          const args = this.argList(")");
          this.nl();
          return { k: "let", name, type, call: { map, args }, pos: t.pos };
        }
        if (this.eatWord("join")) {
          const track = this.trackRef();
          this.nl();
          return { k: "let", name, type, join: track, pos: t.pos };
        }
        const value = this.expr();
        if (this.isWord("if")) this.fail("let cannot take a guard");
        this.nl();
        return { k: "let", name, type, value, pos: t.pos };
      }
      case "if": {
        this.i++;
        const arms: { cond: A.Expr; body: A.Stmt[] }[] = [];
        const cond = this.expr();
        this.nl();
        arms.push({ cond, body: this.stmtBlock(ctx) });
        let els: A.Stmt[] | undefined;
        for (; ;) {
          if (this.isWord("elif")) {
            this.i++;
            const c = this.expr();
            this.nl();
            arms.push({ cond: c, body: this.stmtBlock(ctx) });
            continue;
          }
          if (this.isWord("else")) {
            this.i++;
            this.nl();
            els = this.stmtBlock(ctx);
          }
          break;
        }
        return { k: "if", arms, else: els, pos: t.pos };
      }
      case "branch": {
        this.i++;
        this.nl();
        const arms = this.block(() => {
          const p = this.peek().pos;
          let cond: A.Expr | undefined;
          if (!this.eatWord("else")) cond = this.expr();
          this.expectOp("->");
          const target = this.target();
          this.nl();
          return { cond, target, pos: p };
        });
        if (!arms.some(a => !a.cond)) throw new CompileError("E0306", "branch without else", t.pos);
        return { k: "branch", arms, pos: t.pos };
      }
      case "vary": {
        this.i++;
        let mode = "sequence";
        if (this.peek().t === "word" && ["sequence", "cycle", "once", "shuffle", "random"].includes(this.peek().v)) mode = this.next().v;
        let pin: string | undefined;
        if (this.peek().t === "pin") pin = this.next().v;
        this.nl();
        const branches = this.block(() => {
          const p = this.peek().pos;
          this.expectOp("-");
          let weight: number | undefined;
          if (this.isOp("(") && this.peek(1).t === "int" && this.isOp(")", 2)) {
            this.i++; weight = this.next().num; this.i++;
          }
          let body: A.Stmt[];
          if (this.peek().t === "nl") { this.i++; body = this.stmtBlock(ctx); }
          else {
            body = [this.stmt(ctx)];
            if (this.atBlock()) body.push(...this.stmtBlock(ctx));
          }
          return { weight, body, pos: p };
        });
        if (mode !== "random" && branches.some(b => b.weight !== undefined)) throw new CompileError("E0001", "Branch weights are only allowed in 'vary random'", t.pos);
        return { k: "vary", mode, pin, branches, pos: t.pos };
      }
      case "call": {
        this.i++;
        const map = this.qname();
        this.expectOp("(");
        const args = this.argList(")");
        this.nl();
        return { k: "call", map, args, pos: t.pos };
      }
      case "choice": {
        this.i++;
        this.nl();
        const options: A.ChoiceOption[] = [];
        let fallback: A.Target | undefined;
        this.block(() => {
          const ot = this.peek();
          this.expectOp(">");
          if (this.isWord("else")) {
            this.i++;
            this.expectOp("->");
            fallback = this.target();
            this.nl();
            return null;
          }
          if (fallback) this.fail("Options may not follow '> else'");
          options.push(this.option(ot));
          return null;
        });
        return { k: "choice", options, fallback, pos: t.pos };
      }
      case "on": return this.handler([]);
      case "when": return this.whenHandler([]);
      case "spawn": {
        this.i++;
        const track = this.trackRef();
        let args: A.Arg[] | undefined;
        if (this.isOp("(")) { this.i++; args = this.argList(")"); }
        const guard = this.guard();
        this.nl();
        return { k: "spawn", track, args, guard, pos: t.pos };
      }
      case "stop": {
        this.i++;
        const track = this.trackRef(true);
        const guard = this.guard();
        this.nl();
        return { k: "stop", track, guard, pos: t.pos };
      }
      case "join": {
        this.i++;
        const track = this.trackRef();
        this.nl();
        return { k: "join", track, pos: t.pos };
      }
      case "raise": {
        this.i++;
        const event = this.qname();
        let args: A.Arg[] = [];
        if (this.isOp("(")) { this.i++; args = this.argList(")"); }
        const guard = this.guard();
        this.nl();
        return { k: "raise", event, args, guard, pos: t.pos };
      }
      case "await": {
        this.i++;
        let until: A.Expr | undefined;
        if (this.eatWord("until")) until = this.expr();
        this.nl();
        return { k: "await", until, pos: t.pos };
      }
    }
    if (this.lineIsSay()) {
      const who = this.qname();
      let args: A.Arg[] = [];
      if (this.isOp("(")) { this.i++; args = this.argList(")"); }
      this.expectOp(":");
      const text = this.strLit();
      const suffix = this.suffix();
      this.nl();
      return { k: "say", who, args, text, suffix, pos: t.pos, notes };
    }
    const type = this.qname();
    if (!this.isOp("(")) this.fail("Expected a statement");
    this.i++;
    const args = this.argList(")");
    const suffix = this.suffix();
    this.nl();
    return { k: "beat", type, args, suffix, pos: t.pos, notes };
  }

  lineIsSay(): boolean {
    let d = 0;
    for (let k = this.i; k < this.toks.length; k++) {
      const t = this.toks[k];
      if (t.t === "nl" || t.t === "eof" || t.t === "indent" || t.t === "dedent") return false;
      if (t.t === "op") {
        if (t.v === "(" || t.v === "[" || t.v === "{") d++;
        else if (t.v === ")" || t.v === "]" || t.v === "}") d--;
        else if (t.v === ":" && d === 0) return this.toks[k + 1]?.t === "str";
      }
    }
    return false;
  }

  option(ot: Token): A.ChoiceOption {
    const once = this.eatWord("once");
    let args: A.Arg[] | undefined;
    if (this.isOp("(")) { this.i++; args = this.argList(")"); }
    const label = this.strLit();
    label.notes = ot.notes;
    let visible: A.Expr | undefined, requires: A.Expr | undefined, reason: A.StrExpr | undefined;
    if (this.eatWord("if")) visible = this.expr();
    if (this.eatWord("requires")) {
      requires = this.expr();
      if (this.eatWord("else")) reason = this.strLit();
    }
    const tags: A.Tag[] = [];
    const attrs: A.Attr[] = [];
    for (; ;) {
      if (this.peek().t === "tag") { tags.push(this.tag()); continue; }
      if (this.isOp("@")) { attrs.push(this.attribute()); continue; }
      break;
    }
    let pin: string | undefined;
    if (this.peek().t === "pin") pin = this.next().v;
    const body = this.targetOrBlock("option");
    return { once, args, label, visible, requires, reason, tags, attrs, pin, body, pos: ot.pos, notes: ot.notes };
  }

  trackRef(allowStar = false): A.TrackRef {
    const pos = this.peek().pos;
    const name = this.qname();
    let key: A.Expr | "*" | undefined;
    if (this.isOp("[")) {
      this.i++;
      if (allowStar && this.isOp("*")) { this.i++; key = "*"; }
      else key = this.expr();
      this.expectOp("]");
    }
    return { name, key, pos };
  }

  guard(): A.Expr | undefined {
    if (this.eatWord("if")) return this.expr();
    return undefined;
  }

  suffix(): A.Suffix {
    const s: A.Suffix = { tags: [], attrs: [] };
    if (this.eatWord("if")) s.guard = this.expr();
    for (; ;) {
      if (this.peek().t === "tag") { s.tags.push(this.tag()); continue; }
      if (this.isOp("@")) { s.attrs.push(this.attribute()); continue; }
      break;
    }
    if (this.peek().t === "pin") s.pin = this.next().v;
    return s;
  }

  tag(): A.Tag {
    const t = this.next();
    const tag: A.Tag = { name: t.v, pos: t.pos };
    if (this.isOp("=")) {
      this.i++;
      const v = this.next();
      if (v.t === "word" || v.t === "str") tag.value = v.v;
      else if (v.t === "int" || v.t === "float") tag.value = v.num;
      else this.fail("Expected a tag value", v.pos);
    }
    return tag;
  }

  strLit(): A.StrExpr {
    const t = this.next();
    if (t.t !== "str") this.fail("Expected a string", t.pos);
    return makeStr(t, this.file);
  }

  testStmt(): A.TestStmt {
    const t = this.peek();
    if (t.t !== "word") this.fail("Expected a test statement");
    const pos = t.pos;
    switch (t.v) {
      case "start": {
        this.i++;
        const map = this.qname();
        let args: A.Arg[] = [];
        if (this.isOp("(")) { this.i++; args = this.argList(")"); }
        const w: { name: A.QName; value: A.Expr; pos: Pos }[] = [];
        if (this.eatWord("with")) {
          do {
            const p = this.peek().pos;
            const name = this.qname();
            this.expectOp("=");
            w.push({ name, value: this.expr(), pos: p });
          } while (this.eatOp(","));
        }
        this.nl();
        return { k: "start", map, args, with: w, pos };
      }
      case "mock": {
        this.i++;
        this.expectWord("query");
        const query = this.qname();
        this.expectOp("(");
        const patterns = this.argList(")");
        this.expectOp("=");
        const value = this.expr();
        this.nl();
        return { k: "mock", query, patterns, value, pos };
      }
      case "choose": {
        this.i++;
        const v = this.next();
        let label: string | undefined, index: number | undefined;
        if (v.t === "str") label = unescapeSimple(v.v);
        else if (v.t === "int") index = v.num;
        else this.fail("Expected an option label or index", v.pos);
        let track: A.TrackRef | undefined;
        if (this.eatWord("in")) track = this.trackRef();
        this.nl();
        return { k: "choose", label, index, track, pos };
      }
      case "send": {
        this.i++;
        const event = this.qname();
        let args: A.Arg[] = [];
        if (this.isOp("(")) { this.i++; args = this.argList(")"); }
        let track: A.TrackRef | undefined;
        if (this.eatWord("to")) track = this.trackRef();
        this.nl();
        return { k: "send", event, args, track, pos };
      }
      case "spawn": {
        this.i++;
        const track = this.trackRef();
        let args: A.Arg[] = [];
        if (this.isOp("(")) { this.i++; args = this.argList(")"); }
        this.nl();
        return { k: "hspawn", track, args, pos };
      }
      case "stop": {
        this.i++;
        const track = this.trackRef(true);
        this.nl();
        return { k: "hstop", track, pos };
      }
      case "step": {
        this.i++;
        let track: A.TrackRef | undefined;
        if (this.peek().t === "word") track = this.trackRef();
        this.nl();
        return { k: "step", track, pos };
      }
      case "expect": {
        this.i++;
        return this.expectStmt(pos);
      }
    }
    this.fail("Expected a test statement");
  }

  optTrackIn(): A.TrackRef | undefined {
    if (this.eatWord("in")) return this.trackRef();
    return undefined;
  }

  expectStmt(pos: Pos): A.TestStmt {
    const t = this.peek();
    if (t.t === "word") {
      switch (t.v) {
        case "beat": {
          this.i++;
          const pattern = this.postfix();
          const track = this.optTrackIn();
          this.nl();
          return { k: "expect_beat", pattern, track, pos };
        }
        case "choices": {
          this.i++;
          this.expectOp("[");
          const labels: string[] = [];
          while (!this.isOp("]")) {
            const s = this.next();
            if (s.t !== "str") this.fail("Expected a label string", s.pos);
            labels.push(unescapeSimple(s.v));
            if (!this.eatOp(",")) break;
          }
          this.expectOp("]");
          const track = this.optTrackIn();
          this.nl();
          return { k: "expect_choices", labels, track, pos };
        }
        case "choice": {
          if (this.peek(1).t !== "str") break;
          this.i++;
          const label = unescapeSimple(this.next().v);
          const disabled = this.eatWord("disabled");
          const track = this.optTrackIn();
          this.nl();
          return { k: "expect_choice", label, disabled, track, pos };
        }
        case "at": {
          this.i++;
          const node = this.qname();
          this.nl();
          return { k: "expect_at", node, pos };
        }
        case "action": {
          this.i++;
          const action = this.qname();
          let patterns: A.Arg[] = [];
          if (this.isOp("(")) { this.i++; patterns = this.argList(")"); }
          this.nl();
          return { k: "expect_action", action, patterns, pos };
        }
        case "ended": {
          this.i++;
          let value: A.Expr | undefined;
          if (this.peek().t !== "nl" && this.peek().t !== "eof") value = this.expr();
          this.nl();
          return { k: "expect_ended", value, pos };
        }
        case "rejected": {
          this.i++;
          this.nl();
          return { k: "expect_rejected", pos };
        }
        case "raised": {
          this.i++;
          const event = this.qname();
          let patterns: A.Arg[] | undefined;
          if (this.isOp("(")) { this.i++; patterns = this.argList(")"); }
          this.nl();
          return { k: "expect_raised", event, patterns, pos };
        }
        case "running": {
          if (this.isOp("(", 1)) break;
          this.i++;
          const track = this.trackRef();
          this.nl();
          return { k: "expect_running", track, not: false, pos };
        }
        case "not": {
          if (!this.isWord("running", 1) || this.isOp("(", 2)) break;
          this.i += 2;
          const track = this.trackRef();
          this.nl();
          return { k: "expect_running", track, not: true, pos };
        }
      }
      let k = this.i, d = 0;
      for (; k < this.toks.length; k++) {
        const tk = this.toks[k];
        if (tk.t === "nl" || tk.t === "eof") break;
        if (tk.t === "op" && (tk.v === "(" || tk.v === "[")) d++;
        if (tk.t === "op" && (tk.v === ")" || tk.v === "]")) d--;
        if (d === 0 && tk.t === "word" && tk.v === "at") {
          const track = this.trackRef();
          this.expectWord("at");
          const node = this.qname();
          this.nl();
          return { k: "expect_at", node, track, pos };
        }
      }
    }
    const expr = this.expr();
    this.nl();
    return { k: "expect_expr", expr, pos };
  }

  argList(close: string): A.Arg[] {
    const out: A.Arg[] = [];
    while (!this.isOp(close)) {
      const pos = this.peek().pos;
      if (this.peek().t === "tag") { out.push({ tag: this.tag(), pos }); }
      else {
        let name: string | undefined;
        if (this.peek().t === "word" && this.isOp(":", 1)) { name = this.ident(); this.i++; }
        const w = this.peek();
        if (w.t === "word" && TARGET_WORDS.has(w.v) && !this.isOp(".", 1)) {
          out.push({ name, target: this.target(), pos });
        } else {
          out.push({ name, expr: this.expr(), pos });
        }
      }
      if (!this.eatOp(",")) break;
    }
    this.expectOp(close);
    return out;
  }

  expr(): A.Expr { return this.condExpr(); }

  condExpr(): A.Expr {
    const a = this.orExpr();
    if (this.isWord("if")) {
      const save = this.i;
      this.i++;
      const c = this.orExpr();
      if (this.eatWord("else")) {
        const b = this.condExpr();
        return { k: "cond", c, a, b, pos: a.pos };
      }
      this.i = save;
    }
    return a;
  }
  orExpr(): A.Expr {
    let l = this.andExpr();
    while (this.isWord("or")) { const p = this.next().pos; l = { k: "bin", op: "or", l, r: this.andExpr(), pos: p }; }
    return l;
  }
  andExpr(): A.Expr {
    let l = this.cmpExpr();
    while (this.isWord("and")) { const p = this.next().pos; l = { k: "bin", op: "and", l, r: this.cmpExpr(), pos: p }; }
    return l;
  }
  cmpExpr(): A.Expr {
    const l = this.inExpr();
    const t = this.peek();
    if (t.t === "op" && ["==", "!=", "<", "<=", ">", ">="].includes(t.v)) {
      this.i++;
      const r = this.inExpr();
      const t2 = this.peek();
      if (t2.t === "op" && ["==", "!=", "<", "<=", ">", ">="].includes(t2.v)) this.fail("Comparisons cannot be chained");
      return { k: "bin", op: t.v, l, r, pos: t.pos };
    }
    return l;
  }
  inExpr(): A.Expr {
    const l = this.coalesce();
    if (this.isWord("in")) { const p = this.next().pos; return { k: "bin", op: "in", l, r: this.coalesce(), pos: p }; }
    if (this.isWord("not") && this.isWord("in", 1)) { const p = this.next().pos; this.i++; return { k: "bin", op: "not in", l, r: this.coalesce(), pos: p }; }
    return l;
  }
  coalesce(): A.Expr {
    const l = this.addExpr();
    if (this.isOp("??")) { const p = this.next().pos; return { k: "bin", op: "??", l, r: this.coalesce(), pos: p }; }
    return l;
  }
  addExpr(): A.Expr {
    let l = this.mulExpr();
    while (this.isOp("+") || this.isOp("-")) { const t = this.next(); l = { k: "bin", op: t.v, l, r: this.mulExpr(), pos: t.pos }; }
    return l;
  }
  mulExpr(): A.Expr {
    let l = this.unary();
    while (this.isOp("*") || this.isOp("/") || this.isOp("%")) { const t = this.next(); l = { k: "bin", op: t.v, l, r: this.unary(), pos: t.pos }; }
    return l;
  }
  unary(): A.Expr {
    const t = this.peek();
    if (t.t === "op" && t.v === "-") {
      this.i++;
      const e = this.unary();
      if (e.k === "int" || e.k === "float") return { ...e, v: -e.v, pos: t.pos };
      return { k: "unary", op: "-", e, pos: t.pos };
    }
    if (t.t === "word" && t.v === "not") { this.i++; return { k: "unary", op: "not", e: this.unary(), pos: t.pos }; }
    return this.postfix();
  }
  postfix(): A.Expr {
    let e = this.primary();
    for (; ;) {
      const t = this.peek();
      if (t.t === "op" && (t.v === "." || t.v === "?.")) {
        this.i++;
        const n = this.next();
        if (n.t !== "word" && n.t !== "int") this.fail("Expected a field name", n.pos);
        e = { k: "field", obj: e, name: n.v, opt: t.v === "?.", pos: t.pos };
        continue;
      }
      if (t.t === "op" && t.v === "[") {
        this.i++;
        const index = this.expr();
        this.expectOp("]");
        e = { k: "index", obj: e, index, pos: t.pos };
        continue;
      }
      if (t.t === "op" && t.v === "(") {
        this.i++;
        const args = this.argList(")");
        e = { k: "call", callee: e, args, pos: e.pos };
        continue;
      }
      if (t.t === "word" && t.v === "as") {
        this.i++;
        e = { k: "as", e, type: this.type(), pos: t.pos };
        continue;
      }
      return e;
    }
  }
  primary(): A.Expr {
    const t = this.peek();
    switch (t.t) {
      case "int": this.i++; return { k: "int", v: t.num!, pos: t.pos };
      case "float": this.i++; return { k: "float", v: t.num!, pos: t.pos };
      case "str": this.i++; return makeStr(t, this.file);
      case "word": {
        if (t.v === "true" || t.v === "false") { this.i++; return { k: "bool", v: t.v === "true", pos: t.pos }; }
        if (t.v === "none") { this.i++; return { k: "none", pos: t.pos }; }
        if (RESERVED_EXPR.has(t.v)) this.fail("Expected an expression");
        this.i++;
        return { k: "name", name: t.v, pos: t.pos };
      }
      case "op": {
        if (t.v === "(") {
          this.i++;
          const e = this.expr();
          this.expectOp(")");
          return e;
        }
        if (t.v === "[") {
          this.i++;
          const items: A.Expr[] = [];
          while (!this.isOp("]")) { items.push(this.expr()); if (!this.eatOp(",")) break; }
          this.expectOp("]");
          return { k: "list", items, pos: t.pos };
        }
        if (t.v === "{") {
          this.i++;
          const entries: [A.Expr, A.Expr][] = [];
          while (!this.isOp("}")) {
            const k = this.expr();
            this.expectOp(":");
            entries.push([k, this.expr()]);
            if (!this.eatOp(",")) break;
          }
          this.expectOp("}");
          return { k: "map", entries, pos: t.pos };
        }
        if (t.v === "|") {
          this.i++;
          const params: string[] = [];
          while (!this.isOp("|")) { params.push(this.ident()); if (!this.eatOp(",")) break; }
          this.expectOp("|");
          return { k: "lambda", params, body: this.expr(), pos: t.pos };
        }
      }
    }
    this.fail("Expected an expression");
  }
}

function describe(t: Token): string {
  switch (t.t) {
    case "nl": return "end of line";
    case "eof": return "end of file";
    case "indent": return "indentation";
    case "dedent": return "dedent";
    case "str": return "a string";
    default: return `'${t.v}'`;
  }
}

export function unescapeSimple(raw: string): string {
  return parseStrParts(raw, "<str>", { file: "<str>", line: 1, col: 1 }, false)
    .map(p => typeof p === "string" ? p : "").join("");
}

function makeStr(t: Token, file: string): A.StrExpr {
  return { k: "str", raw: t.v, parts: parseStrParts(t.v, file, t.pos, false), pos: t.pos, notes: t.notes };
}

export function parseStrParts(raw: string, file: string, base: Pos, inPlural: boolean): A.StrPart[] {
  const parts: A.StrPart[] = [];
  let buf = "";
  let i = 0;
  const posAt = (k: number): Pos => {
    let line = base.line, col = base.col;
    for (let j = 0; j < k; j++) { if (raw[j] === "\n") { line++; col = 1; } else col++; }
    return { file, line, col };
  };
  while (i < raw.length) {
    const c = raw[i];
    if (c === "\\") {
      const n = raw[i + 1];
      switch (n) {
        case "n": buf += "\n"; i += 2; continue;
        case "t": buf += "\t"; i += 2; continue;
        case "\\": buf += "\\"; i += 2; continue;
        case '"': buf += '"'; i += 2; continue;
        case "{": buf += "{"; i += 2; continue;
        case "}": buf += "}"; i += 2; continue;
        case "#": buf += "#"; i += 2; continue;
        case "u": {
          const m = /^\\u\{([0-9a-fA-F]+)\}/.exec(raw.slice(i));
          if (!m) throw new CompileError("E0001", "Invalid \\u escape", posAt(i));
          buf += String.fromCodePoint(parseInt(m[1], 16));
          i += m[0].length;
          continue;
        }
        default: throw new CompileError("E0001", `Invalid escape '\\${n}'`, posAt(i));
      }
    }
    if (c === "{" && raw[i + 1] === "{") { buf += "{"; i += 2; continue; }
    if (c === "}" && raw[i + 1] === "}") { buf += "}"; i += 2; continue; }
    if (c === "#" && inPlural) {
      if (buf) parts.push(buf); buf = "";
      parts.push({ hash: true });
      i++;
      continue;
    }
    if (c === "{") {
      const close = matchBrace(raw, i);
      if (close < 0) throw new CompileError("E0001", "Unclosed '{' in string", posAt(i));
      if (buf) parts.push(buf); buf = "";
      const inner = raw.slice(i + 1, close);
      parts.push(parseInterp(inner, file, posAt(i + 1)));
      i = close + 1;
      continue;
    }
    if (c === "}") throw new CompileError("E0001", "Unmatched '}' in string (write '}}' or '\\}')", posAt(i));
    buf += c;
    i++;
  }
  if (buf) parts.push(buf);
  return parts;
}

function matchBrace(s: string, open: number): number {
  let d = 0;
  for (let k = open; k < s.length; k++) {
    const c = s[k];
    if (c === "\\") { k++; continue; }
    if (c === '"') { k++; while (k < s.length && s[k] !== '"') { if (s[k] === "\\") k++; k++; } continue; }
    if (c === "{") d++;
    else if (c === "}") { d--; if (d === 0) return k; }
  }
  return -1;
}

function splitTopLevel(s: string, sep: string, max: number): string[] {
  const out: string[] = [];
  let d = 0, last = 0;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (c === '"') { k++; while (k < s.length && s[k] !== '"') { if (s[k] === "\\") k++; k++; } continue; }
    if (c === "(" || c === "[" || c === "{") d++;
    else if (c === ")" || c === "]" || c === "}") d--;
    else if (c === sep && d === 0 && out.length < max - 1) { out.push(s.slice(last, k)); last = k + 1; }
  }
  out.push(s.slice(last));
  return out;
}

function parseInterp(inner: string, file: string, pos: Pos): A.StrPart {
  const segs = splitTopLevel(inner, ",", 3);
  let exprSrc = segs[0];
  let name: string | undefined;
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/.exec(exprSrc);
  let exprPos = pos;
  if (m) {
    name = m[1];
    exprPos = { ...pos, col: pos.col + m[0].length };
    exprSrc = exprSrc.slice(m[0].length);
  }
  const expr = parseExprString(exprSrc, file, exprPos);
  const part: A.StrPart = { expr, name, src: exprSrc.trim(), pos };
  if (segs.length > 1) {
    const kind = segs[1].trim();
    if (kind !== "plural" && kind !== "select") throw new CompileError("E0001", `Unknown message format '${kind}' (expected plural or select)`, pos);
    const body = segs[2] ?? "";
    const cases: A.IcuCase[] = [];
    let k = 0;
    while (k < body.length) {
      while (k < body.length && /\s/.test(body[k])) k++;
      if (k >= body.length) break;
      let j = k;
      while (j < body.length && !/[\s{]/.test(body[j])) j++;
      const key = body.slice(k, j);
      while (j < body.length && /\s/.test(body[j])) j++;
      if (body[j] !== "{") throw new CompileError("E0001", `Expected '{' after case '${key}'`, pos);
      const close = matchBrace(body, j);
      if (close < 0) throw new CompileError("E0001", "Unclosed case message", pos);
      cases.push({ key, parts: parseStrParts(body.slice(j + 1, close), file, pos, kind === "plural") });
      k = close + 1;
    }
    if (!cases.some(c => c.key === "other")) throw new CompileError("E0001", `A ${kind} needs an 'other' case`, pos);
    part.icu = { kind, cases };
  }
  return part;
}

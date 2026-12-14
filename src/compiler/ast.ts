import type { Pos } from "../util.ts";

export type QName = string[];

export type TypeExpr =
  | { k: "name"; name: QName; args: TypeExpr[]; opt: boolean; pos: Pos }
  | { k: "fn"; params: TypeExpr[]; ret: TypeExpr; opt: boolean; pos: Pos };

export interface Tag { name: string; value?: string | number; pos: Pos }
export interface Attr { name: string; args: Arg[]; pos: Pos }
export interface Arg { name?: string; expr?: Expr; tag?: Tag; target?: Target; pos: Pos }

export interface IcuCase { key: string; parts: StrPart[] }
export type StrPart =
  | string
  | { hash: true }
  | { expr: Expr; name?: string; src: string; icu?: { kind: "plural" | "select"; cases: IcuCase[] }; pos: Pos };

export type Expr =
  | { k: "int"; v: number; pos: Pos }
  | { k: "float"; v: number; pos: Pos }
  | { k: "bool"; v: boolean; pos: Pos }
  | { k: "none"; pos: Pos }
  | StrExpr
  | { k: "name"; name: string; pos: Pos }
  | { k: "field"; obj: Expr; name: string; opt: boolean; pos: Pos }
  | { k: "index"; obj: Expr; index: Expr; pos: Pos }
  | { k: "call"; callee: Expr; args: Arg[]; pos: Pos }
  | { k: "unary"; op: "-" | "not"; e: Expr; pos: Pos }
  | { k: "bin"; op: string; l: Expr; r: Expr; pos: Pos }
  | { k: "cond"; c: Expr; a: Expr; b: Expr; pos: Pos }
  | { k: "as"; e: Expr; type: TypeExpr; pos: Pos }
  | { k: "list"; items: Expr[]; pos: Pos }
  | { k: "map"; entries: [Expr, Expr][]; pos: Pos }
  | { k: "lambda"; params: string[]; body: Expr; pos: Pos };

export interface StrExpr { k: "str"; raw: string; parts: StrPart[]; pos: Pos; notes?: string[]; pin?: string }

export type Target =
  | { k: "end"; value?: Expr; pos: Pos }
  | { k: "back" | "next" | "self" | "stay"; pos: Pos }
  | { k: "name"; name: QName; args?: Arg[]; pos: Pos };

export interface Suffix { guard?: Expr; tags: Tag[]; attrs: Attr[]; pin?: string }
export interface TrackRef { name: QName; key?: Expr | "*"; pos: Pos }

export interface ChoiceOption {
  once: boolean; args?: Arg[]; label: StrExpr; visible?: Expr; requires?: Expr; reason?: StrExpr;
  tags: Tag[]; attrs: Attr[]; pin?: string; body: Stmt[]; pos: Pos; notes?: string[];
}

export interface Handler { k: "on"; event: QName; binds: string[]; guard?: Expr; body: Stmt[]; attrs: Attr[]; pos: Pos }
export interface When { k: "when"; cond: Expr; body: Stmt[]; attrs: Attr[]; pos: Pos }

export type Stmt =
  | { k: "beat"; type: QName; args: Arg[]; suffix: Suffix; pos: Pos; notes?: string[] }
  | { k: "say"; who: QName; args: Arg[]; text: StrExpr; suffix: Suffix; pos: Pos; notes?: string[] }
  | { k: "set"; place: Expr; op: string; value: Expr; guard?: Expr; pos: Pos }
  | { k: "do"; action: QName; args: Arg[]; guard?: Expr; pos: Pos }
  | { k: "let"; name: string; type?: TypeExpr; value?: Expr; call?: { map: QName; args: Arg[] }; join?: TrackRef; pos: Pos }
  | { k: "if"; arms: { cond: Expr; body: Stmt[] }[]; else?: Stmt[]; pos: Pos }
  | { k: "branch"; arms: { cond?: Expr; target: Target; pos: Pos }[]; pos: Pos }
  | { k: "vary"; mode: string; pin?: string; branches: { weight?: number; body: Stmt[]; pos: Pos }[]; pos: Pos }
  | { k: "call"; map: QName; args: Arg[]; pos: Pos }
  | { k: "goto"; target: Target; pos: Pos }
  | { k: "choice"; options: ChoiceOption[]; fallback?: Target; pos: Pos }
  | Handler
  | When
  | { k: "spawn"; track: TrackRef; args?: Arg[]; guard?: Expr; pos: Pos }
  | { k: "stop"; track: TrackRef; guard?: Expr; pos: Pos }
  | { k: "join"; track: TrackRef; pos: Pos }
  | { k: "raise"; event: QName; args: Arg[]; guard?: Expr; pos: Pos }
  | { k: "await"; until?: Expr; pos: Pos };

export interface Param { name: string; type: TypeExpr; default?: Expr; pos: Pos }
export interface FieldDecl { name: string; type: TypeExpr; range?: [Expr, Expr]; default?: Expr; attrs: Attr[]; pos: Pos; doc?: string }
export interface VarDecl { name: string; type: TypeExpr; range?: [Expr, Expr]; init: Expr; attrs: Attr[]; pos: Pos; doc?: string }

export interface DeclBase { name: string; pub: boolean; mut: boolean; attrs: Attr[]; doc?: string; pos: Pos }

export interface NodeDecl { k: "node"; name: string; kind?: QName; payload: { field: string; value: Expr; pos: Pos }[]; body: Stmt[]; attrs: Attr[]; doc?: string; pos: Pos }
export interface GroupDecl { k: "group"; name: string; items: MapItem[]; attrs: Attr[]; pos: Pos }
export interface UseDecl { k: "use"; template: QName; typeArgs: TypeExpr[]; as: string; args: Arg[]; attrs: Attr[]; pos: Pos }
export interface LocalDecl { k: "local"; vars: VarDecl[]; attrs: Attr[]; pos: Pos }
export type MapItem = NodeDecl | GroupDecl | UseDecl | LocalDecl | Handler | When;

export type TestStmt =
  | { k: "start"; map: QName; args: Arg[]; with: { name: QName; value: Expr; pos: Pos }[]; pos: Pos }
  | { k: "mock"; query: QName; patterns: Arg[]; value: Expr; pos: Pos }
  | { k: "choose"; label?: string; index?: number; track?: TrackRef; pos: Pos }
  | { k: "send"; event: QName; args: Arg[]; track?: TrackRef; pos: Pos }
  | { k: "hspawn"; track: TrackRef; args: Arg[]; pos: Pos }
  | { k: "hstop"; track: TrackRef; pos: Pos }
  | { k: "step"; track?: TrackRef; pos: Pos }
  | { k: "expect_beat"; pattern: Expr; track?: TrackRef; pos: Pos }
  | { k: "expect_choices"; labels: string[]; track?: TrackRef; pos: Pos }
  | { k: "expect_choice"; label: string; disabled: boolean; track?: TrackRef; pos: Pos }
  | { k: "expect_at"; node: QName; track?: TrackRef; pos: Pos }
  | { k: "expect_action"; action: QName; patterns: Arg[]; pos: Pos }
  | { k: "expect_ended"; value?: Expr; pos: Pos }
  | { k: "expect_rejected"; pos: Pos }
  | { k: "expect_running"; track: TrackRef; not: boolean; pos: Pos }
  | { k: "expect_raised"; event: QName; patterns?: Arg[]; pos: Pos }
  | { k: "expect_expr"; expr: Expr; pos: Pos };

export type Decl =
  | (DeclBase & { k: "type"; params: string[]; fields: FieldDecl[] })
  | (DeclBase & { k: "enum"; variants: { name: string; attrs: Attr[]; pos: Pos }[] })
  | (DeclBase & { k: "data"; type: TypeExpr; value?: Expr; assigns?: { name: string; value: Expr; pos: Pos }[] })
  | (DeclBase & { k: "table"; type: TypeExpr; columns: string[]; rows: { id: string; cells: (Expr | undefined)[]; pos: Pos }[] })
  | (DeclBase & { k: "state"; vars: VarDecl[] })
  | (DeclBase & { k: "const"; type?: TypeExpr; value: Expr })
  | (DeclBase & { k: "fn"; params: Param[]; ret: TypeExpr; body: Expr })
  | (DeclBase & { k: "extern"; kind: "query" | "action"; params: Param[]; ret?: TypeExpr })
  | (DeclBase & { k: "event"; params: Param[]; exclusive: boolean })
  | (DeclBase & { k: "track"; keyType?: TypeExpr; map: QName })
  | (DeclBase & { k: "map"; params: Param[]; ret?: TypeExpr; items: MapItem[] })
  | (DeclBase & { k: "template"; typeParams: string[]; params: Param[]; items: MapItem[] })
  | (DeclBase & { k: "migrate"; from: string; body: Stmt[] })
  | (DeclBase & { k: "test"; body: TestStmt[] });

export interface Import { path: QName; items?: { name: string; as?: string; pos: Pos }[]; as?: string; pos: Pos }

export interface FileAst { module?: QName; modulePos?: Pos; imports: Import[]; decls: Decl[]; file: string }

export type Value = null | boolean | number | string | Value[] | { [k: string]: Value };

export type IRExpr =
  | { lit: Value }
  | { var: string }
  | { local: string }
  | { get: [IRExpr, string]; opt?: boolean }
  | { idx: [IRExpr, IRExpr]; opt?: boolean }
  | { op: string; args: IRExpr[]; t?: string }
  | { fn: string; args: IRArg[] }
  | { query: string; args: IRExpr[] }
  | { text: string; args: Record<string, IRExpr> }
  | { strfmt: IRExpr[] }
  | { rec: string; fields: Record<string, IRExpr> }
  | { ref: string }
  | { table: string }
  | { cond: [IRExpr, IRExpr, IRExpr] }
  | { list: IRExpr[] }
  | { map: [IRExpr, IRExpr][] }
  | { as: IRExpr; type: string }
  | { old: string };

export type IRArg = IRExpr | { node: string } | { track: string; key: IRExpr | null };

export type IRTarget =
  | { node: string }
  | { map: string; node?: string; args: Record<string, IRExpr> }
  | { end: IRExpr | null }
  | { back: true }
  | { self: true }
  | { stay: true };

export interface IRPlace { root: { var: string } | { local: string }; path: ({ field: string } | { idx: IRExpr })[] }

export interface IRChoiceOption {
  label: IRExpr;
  payload?: IRExpr;
  once_key?: string;
  visible?: IRExpr;
  enabled?: IRExpr;
  reason?: IRExpr;
  tags: string[];
  meta: Record<string, Value>;
  body: Op[];
  key?: string;
}

export type Op =
  | { op: "beat"; type: string; fields: Record<string, IRExpr>; guard?: IRExpr; tags: string[]; meta: Record<string, Value> }
  | { op: "set"; place: IRPlace; operator: string; value: IRExpr; guard?: IRExpr; t?: string }
  | { op: "do"; action: string; args: IRExpr[]; guard?: IRExpr }
  | { op: "let"; name: string; value: IRExpr }
  | { op: "if"; arms: { cond: IRExpr; body: Op[] }[]; else?: Op[] }
  | { op: "vary"; key: string; mode: string; branches: { weight: number; body: Op[] }[] }
  | { op: "call"; map: string; args: Record<string, IRExpr>; bind?: string }
  | { op: "goto"; target: IRTarget; via?: string }
  | { op: "choice"; options: IRChoiceOption[]; fallback?: Op[] }
  | { op: "await"; until?: IRExpr }
  | { op: "spawn"; track: string; key?: IRExpr; args: Record<string, IRExpr>; guard?: IRExpr }
  | { op: "stop"; track: string; key?: IRExpr | "*"; guard?: IRExpr }
  | { op: "join"; track: string; key?: IRExpr; bind?: string }
  | { op: "raise"; event: string; args: Record<string, IRExpr>; guard?: IRExpr };

export interface IRHandler {
  on?: string;
  bind?: string[] | null;
  when?: IRExpr;
  guard?: IRExpr | null;
  body: Op[];
  origin: "node" | "group" | "map" | "bubble";
  id: string;
}

export interface IRNode {
  kind: string | null;
  payload: Record<string, IRExpr>;
  tags: string[];
  meta: Record<string, Value>;
  handlers: IRHandler[];
  body: Op[];
  op_hash: string;
  entry?: boolean;
  recover?: boolean;
  ownHandlers?: boolean;
  group?: string[];
}

export interface IRMap {
  params: { name: string; type: string; default?: IRExpr }[];
  returns: string | null;
  locals: { name: string; type: string; init: IRExpr; range?: [number, number]; clamp?: boolean }[];
  entry: string;
  order: string[];
  nodes: Record<string, IRNode>;
  bubble: IRHandler[];
  sequential?: boolean;
  endless?: boolean;
  renamed?: string[];
}

export interface IRField { name: string; type: string; default?: Value; range?: [number, number]; clamp?: boolean }

export interface IRType {
  kind: "record";
  params?: string[];
  fields: IRField[];
  attrs: { say?: [string, string]; choice?: string; display?: string };
}

export interface IRStateVar {
  name: string; type: string; init: Value; range?: [number, number]; clamp?: boolean;
  shared?: boolean; pub?: boolean; mut?: boolean; renamed?: string[];
}

export interface IRString {
  source: string;
  placeholders: string[];
  context: { note?: string; speaker?: string; tags?: string[]; node?: string; file?: string; line?: number };
  hash: string;
}

export interface IRProgram {
  format: "carto-ir/1";
  project: { name: string; version: string };
  hash: string;
  types: Record<string, IRType>;
  enums: Record<string, { variants: string[]; display?: Record<string, Value> }>;
  data: Record<string, { type: string; value: Value }>;
  tables: Record<string, { type: string; rows: string[] }>;
  state: IRStateVar[];
  externs: Record<string, { kind: "query" | "action"; params: { name: string; type: string }[]; returns?: string; explore?: Value[] }>;
  events: Record<string, { params: { name: string; type: string }[]; exclusive: boolean }>;
  tracks: Record<string, { map: string; keyed: boolean; background: boolean; priority: number }>;
  maps: Record<string, IRMap>;
  strings: Record<string, IRString>;
  entries: string[];
  docs: Record<string, string>;
  migrations: { from: string; body: Op[] }[];
  runtime: { max_call_depth: number; step_budget: number; settle_rounds: number; max_tracks: number };
}

import { createHash } from "node:crypto";

export interface Pos { file: string; line: number; col: number }

export type Severity = "error" | "warning";

export interface Diagnostic {
  code: string;
  severity: Severity;
  message: string;
  pos?: Pos;
}

export const STRICT_CODES = new Set([
  "E0310", "E0311", "E0312", "W0102", "W0203", "W0302", "W0701", "W0703", "W0801", "W0802",
]);

export const MESSAGES: Record<string, string> = {
  E0001: "Syntax error", E0002: "Tab in indentation", E0003: "Inconsistent dedent",
  E0010: "Unresolved name", E0011: "Duplicate declaration", E0012: "Name shadows an outer or imported name",
  E0020: "Type mismatch", E0021: "Missing required field", E0022: "Unknown field",
  E0024: "Ambiguous bare enum variant", E0025: "More than one @say type in scope",
  E0026: "Guard is not Bool", E0027: "Optional used without narrowing",
  E0030: "set target is not mutable", E0031: "Write to another module's non-mut state",
  E0040: "const is not compile-time evaluable", E0041: "Recursive fn",
  E0051: "Payload assignment after a statement", E0101: "module line does not match the file path",
  E0103: "Cyclic constant initialization across modules",
  E0301: "Control can fall off the end of a node or option body", E0303: "Unknown transition target",
  E0304: "Jump into a non-@entry node of another map", E0305: "-> next with no following node",
  E0306: "branch without else", E0307: "-> stay outside an on handler body",
  E0310: "Unreachable node", E0311: "Unreachable map", E0312: "Trap: end is unreachable from this node",
  E0313: "Livelock: an unconditional cycle with no wait", E0401: "Recursive template expansion",
  E0801: "Unknown track", E0802: "A map joins the track that runs it (deadlock)", E0803: "A track stops itself",
  E0804: "choice reachable from a @background track", E0805: "Keyed track used without a key, or a single track with one",
  E0601: "Duplicate pinned string ID", E0602: "Interpolated value is not displayable",
  E0605: "Translation placeholders do not match the source",
  W0102: "Unused import", W0203: "Choice may have no visible options, and there is no else",
  W0204: "once option in a node that is visited at most once", W0302: "Unreachable statement after a transition",
  W0314: "Possible livelock (conditional cycle with no wait)", W0603: "Missing translation", W0604: "Stale translation",
  W0701: "State is written but never read", W0702: "State is never written (could be a const)",
  W0703: "Condition is always true or always false", W0704: "Bound call result is never used",
  W0801: "State written from several tracks is not @shared", W0802: "Track declared but never spawned",
  W0803: "when / await until condition reads only constants", W0901: "Naming style", W0902: "Use of a @deprecated declaration (extension)",
};

export class CompileError extends Error {
  diag: Diagnostic;
  constructor(code: string, message: string, pos?: Pos) {
    super(message);
    this.diag = { code, severity: "error", message, pos };
  }
}

export class Diagnostics {
  list: Diagnostic[] = [];
  allows: { file: string; from: number; to: number; code: string }[] = [];
  add(code: string, message: string, pos?: Pos) {
    const severity: Severity = code.startsWith("W") ? "warning" : "error";
    if (severity === "warning" && pos && this.allows.some(a => a.code === code && a.file === pos.file && pos.line >= a.from && pos.line <= a.to)) return;
    const key = `${code}|${message}|${pos?.file}:${pos?.line}:${pos?.col}`;
    if (this.list.some(d => `${d.code}|${d.message}|${d.pos?.file}:${d.pos?.line}:${d.pos?.col}` === key)) return;
    this.list.push({ code, severity, message, pos });
  }
  finalize(profile: "strict" | "lenient") {
    for (const d of this.list) {
      if (STRICT_CODES.has(d.code)) d.severity = profile === "strict" ? "error" : "warning";
    }
    this.list.sort((a, b) => (a.pos?.file ?? "").localeCompare(b.pos?.file ?? "") || (a.pos?.line ?? 0) - (b.pos?.line ?? 0) || (a.pos?.col ?? 0) - (b.pos?.col ?? 0));
    return this.list;
  }
  get hasErrors() { return this.list.some(d => d.severity === "error" || (d.code.startsWith("E"))); }
}

export function formatDiag(d: Diagnostic, root?: string): string {
  let file = d.pos?.file ?? "";
  if (root && file.startsWith(root + "/")) file = file.slice(root.length + 1);
  const loc = d.pos ? `${file}:${d.pos.line}:${d.pos.col}: ` : "";
  return `${loc}${d.severity} ${d.code}: ${d.message}`;
}

export function canonicalJson(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Number.isFinite(v) ? JSON.stringify(v) : "null";
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter(k => o[k] !== undefined).sort();
    return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}";
  }
  return "null";
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function shortHash(s: string, n = 6): string {
  return sha256(s).slice(0, n);
}

export function deepClone<T>(v: T): T {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

export function globToRegex(glob: string): RegExp {
  const esc = glob.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp("^" + esc + "$", "s");
}

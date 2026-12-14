import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import type { IRProgram } from "../ir.ts";
import type { CompileOutput, LocaleFile, Manifest } from "../compiler/project.ts";
import { readLocale } from "../compiler/project.ts";
import { canonicalJson } from "../util.ts";

interface Entry { id: string; source: string; target: string; status: string; note: string; context: string; placeholders: string[] }

function entries(ir: IRProgram, loc: LocaleFile | null): Entry[] {
  return Object.entries(ir.strings).map(([id, s]) => {
    const t = loc?.strings[id];
    const status = !t || !t.text ? "missing" : t.source_hash !== s.hash ? "stale" : t.status;
    const c = s.context;
    const ctx = [c.speaker && `speaker: ${c.speaker}`, c.node && `node: ${c.node}`, c.tags?.length && `tags: ${c.tags.join(" ")}`, c.file && `${c.file}:${c.line}`].filter(Boolean).join("; ");
    return { id, source: s.source, target: t?.text ?? "", status, note: c.note ?? "", context: ctx, placeholders: s.placeholders };
  });
}

const xmlEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const xmlUnesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const poEsc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const poUnesc = (s: string) => s.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
const csvEsc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function exportStrings(ir: IRProgram, m: Manifest, locale: string, format: string): string {
  const es = entries(ir, readLocale(m, locale));
  switch (format) {
    case "xliff": {
      const o = [`<?xml version="1.0" encoding="UTF-8"?>`, `<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">`,
        `  <file source-language="${m.locales.source}" target-language="${locale}" datatype="plaintext" original="${xmlEsc(m.name)}">`, "    <body>"];
      for (const e of es) {
        o.push(`      <trans-unit id="${xmlEsc(e.id)}">`, `        <source>${xmlEsc(e.source)}</source>`,
          `        <target state="${e.status === "translated" ? "translated" : e.status === "stale" ? "needs-review-translation" : "new"}">${xmlEsc(e.target)}</target>`);
        if (e.note) o.push(`        <note from="writer">${xmlEsc(e.note)}</note>`);
        if (e.context) o.push(`        <note from="context">${xmlEsc(e.context)}</note>`);
        if (e.placeholders.length) o.push(`        <note from="placeholders">${xmlEsc(e.placeholders.join(", "))}</note>`);
        o.push("      </trans-unit>");
      }
      o.push("    </body>", "  </file>", "</xliff>");
      return o.join("\n") + "\n";
    }
    case "po": {
      const o = [`msgid ""`, `msgstr ""`, `"Language: ${locale}\\n"`, `"Content-Type: text/plain; charset=UTF-8\\n"`, ""];
      for (const e of es) {
        if (e.note) o.push(`#. ${e.note.replace(/\n/g, "\n#. ")}`);
        if (e.context) o.push(`#: ${e.context}`);
        if (e.placeholders.length) o.push(`#. placeholders: ${e.placeholders.join(", ")}`);
        if (e.status === "stale") o.push("#, fuzzy");
        o.push(`msgctxt "${poEsc(e.id)}"`, `msgid "${poEsc(e.source)}"`, `msgstr "${poEsc(e.target)}"`, "");
      }
      return o.join("\n");
    }
    case "csv": {
      const o = ["id,source,target,status,note,context"];
      for (const e of es) o.push([e.id, e.source, e.target, e.status, e.note, e.context].map(csvEsc).join(","));
      return o.join("\n") + "\n";
    }
  }
  throw new Error(`Unknown format '${format}' (use xliff, po or csv)`);
}

function parseCsv(src: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
      continue;
    }
    if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
    else if (c !== "\r") cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

export function parseTranslations(file: string): { locale?: string; items: Map<string, string> } {
  const src = readFileSync(file, "utf8");
  const items = new Map<string, string>();
  const ext = extname(file).toLowerCase();
  if (ext === ".xliff" || ext === ".xlf" || ext === ".xml") {
    const locale = /target-language="([^"]+)"/.exec(src)?.[1];
    for (const m of src.matchAll(/<trans-unit id="([^"]*)">([\s\S]*?)<\/trans-unit>/g)) {
      const t = /<target[^>]*>([\s\S]*?)<\/target>/.exec(m[2]);
      if (t && t[1]) items.set(xmlUnesc(m[1]), xmlUnesc(t[1]));
    }
    return { locale, items };
  }
  if (ext === ".po") {
    const locale = /"Language: ([^\\"]+)/.exec(src)?.[1];
    for (const m of src.matchAll(/msgctxt "((?:[^"\\]|\\.)*)"\s*\nmsgid "(?:[^"\\]|\\.)*"\s*\nmsgstr "((?:[^"\\]|\\.)*)"/g)) if (m[2]) items.set(poUnesc(m[1]), poUnesc(m[2]));
    return { locale, items };
  }
  if (ext === ".csv") {
    const rows = parseCsv(src);
    const h = rows[0];
    const ii = h.indexOf("id"), ti = h.indexOf("target");
    for (const r of rows.slice(1)) if (r[ii] && r[ti]) items.set(r[ii], r[ti]);
    return { items };
  }
  throw new Error(`Cannot import '${file}': use .xliff, .po or .csv`);
}

export function importStrings(ir: IRProgram, m: Manifest, file: string, localeArg?: string): { locale: string; updated: number; unknown: string[] } {
  const { locale: fileLocale, items } = parseTranslations(file);
  const locale = localeArg ?? fileLocale;
  if (!locale) throw new Error("Cannot tell the locale of the file; pass --locale");
  const cur: LocaleFile = readLocale(m, locale) ?? { locale, strings: {} };
  let updated = 0;
  const unknown: string[] = [];
  for (const [id, text] of items) {
    const s = ir.strings[id];
    if (!s) { unknown.push(id); continue; }
    cur.strings[id] = { text, source_hash: s.hash, status: "translated" };
    updated++;
  }
  writeLocale(m, cur);
  return { locale, updated, unknown };
}

export function writeLocale(m: Manifest, f: LocaleFile) {
  const p = join(m.root, m.locales.dir, `${f.locale}.json`);
  mkdirSync(dirname(p), { recursive: true });
  const sorted: LocaleFile = { locale: f.locale, strings: Object.fromEntries(Object.entries(f.strings).sort(([a], [b]) => a.localeCompare(b))) };
  writeFileSync(p, JSON.stringify(sorted, null, 2) + "\n");
}

export function stats(ir: IRProgram, m: Manifest): string {
  const total = Object.keys(ir.strings).length;
  const lines = [`${total} strings (source locale: ${m.locales.source})`];
  for (const loc of m.locales.targets) {
    const es = entries(ir, readLocale(m, loc));
    const c = (s: string) => es.filter(e => e.status === s).length;
    const tr = c("translated");
    lines.push(`  ${loc.padEnd(6)} ${String(tr).padStart(5)} translated  ${String(c("stale")).padStart(4)} stale  ${String(c("missing")).padStart(4)} missing  (${total ? Math.round((tr / total) * 100) : 100}%)`);
  }
  return lines.join("\n");
}

export function pinStrings(out: CompileOutput): number {
  const byFile = new Map<string, Map<number, string[]>>();
  for (const p of out.check?.strings ?? []) {
    if (p.pinned || p.fixed || !p.id) continue;
    const f = byFile.get(p.pos.file) ?? byFile.set(p.pos.file, new Map()).get(p.pos.file)!;
    (f.get(p.pos.line) ?? f.set(p.pos.line, []).get(p.pos.line)!).push(p.id);
  }
  let n = 0;
  for (const [file, lines] of byFile) {
    if (!existsSync(file)) continue;
    const src = readFileSync(file, "utf8").split("\n");
    for (const [line, ids] of lines) {
      if (ids.length !== 1) continue;
      const text = src[line - 1];
      const code = stripLineComment(text);
      const t = code.trim();
      if (/(^|\s)~[A-Za-z0-9_.]+/.test(code)) continue;
      const isOption = t.startsWith(">");
      const isBeat = /^[A-Za-z_][\w.]*\s*(\(.*\))?\s*:\s*"/.test(t) || /^[A-Z][\w.]*\(/.test(t);
      if (!isOption && !isBeat) continue;
      const arrow = isOption ? code.lastIndexOf(" ->") : -1;
      const pin = ` ~${ids[0]}`;
      const newCode = arrow >= 0 ? code.slice(0, arrow) + pin + code.slice(arrow) : code.trimEnd() + pin;
      src[line - 1] = newCode + text.slice(code.length);
      n++;
    }
    writeFileSync(file, src.join("\n"));
  }
  return n;
}

function stripLineComment(line: string): string {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"' && line[i - 1] !== "\\") inStr = !inStr;
    if (!inStr && line[i] === "/" && line[i + 1] === "/") return line.slice(0, i);
  }
  return line;
}

export function sourceLocaleJson(ir: IRProgram, locale: string): string {
  const strings: LocaleFile["strings"] = {};
  for (const id of Object.keys(ir.strings).sort()) strings[id] = { text: ir.strings[id].source, source_hash: ir.strings[id].hash, status: "source" };
  return JSON.stringify({ locale, strings }, null, 2) + "\n";
}

export { canonicalJson };

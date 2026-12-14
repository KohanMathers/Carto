import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { compileProject, findProjectRoot, type CompileOutput } from "../compiler/project.ts";
import type { Mod, Sym } from "../compiler/check.ts";
import { writeFileSync, mkdirSync } from "node:fs";
import { occurrences, keyAt, rename, type TextEdit } from "./rename.ts";
import { renderGraph } from "./graph.ts";

const KEYWORDS = `module import as pub type enum data table state local const fn extern query action event map node group template use on choice once requires if elif else set do call let end back next self vary random test start with expect send choose and or not in true false none await stay branch migrate track spawn stop join raise when until exclusive mut`.split(" ");

interface Msg { id?: number | string; method?: string; params?: Record<string, unknown> }

export function startLsp() {
  const docs = new Map<string, string>();
  let last: CompileOutput | null = null;
  let root: string | null = null;
  let published = new Set<string>();

  const send = (m: object) => {
    const s = JSON.stringify({ jsonrpc: "2.0", ...m });
    process.stdout.write(`Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`);
  };
  const recompile = () => {
    if (!root) return;
    try { last = compileProject(root, { includeTests: true, overlay: docs }); } catch (e) { last = null; void e; return; }
    const byFile = new Map<string, object[]>();
    for (const d of last.diagnostics) {
      const f = d.pos?.file ?? `${root}/carto.toml`;
      (byFile.get(f) ?? byFile.set(f, []).get(f)!).push({
        range: { start: { line: (d.pos?.line ?? 1) - 1, character: (d.pos?.col ?? 1) - 1 }, end: { line: (d.pos?.line ?? 1) - 1, character: (d.pos?.col ?? 1) + 5 } },
        severity: d.severity === "error" ? 1 : 2, code: d.code, source: "carto", message: d.message,
      });
    }
    const now = new Set(byFile.keys());
    for (const f of published) if (!now.has(f)) byFile.set(f, []);
    for (const [f, diagnostics] of byFile) send({ method: "textDocument/publishDiagnostics", params: { uri: pathToFileURL(f).href, diagnostics } });
    published = now;
  };
  const wordAt = (path: string, line: number, ch: number): string | null => {
    const text = docs.get(path) ?? readFileSync(path, "utf8");
    const l = text.split("\n")[line] ?? "";
    let a = ch, b = ch;
    while (a > 0 && /[\w.~]/.test(l[a - 1])) a--;
    while (b < l.length && /[\w.]/.test(l[b])) b++;
    const w = l.slice(a, b);
    return w || null;
  };
  const modFor = (path: string): Mod | undefined => [...(last?.mods.values() ?? [])].find(m => m.file === path);
  const symFor = (path: string, word: string): Sym | undefined => {
    const m = modFor(path);
    if (!m || !last?.check) return undefined;
    const parts = word.replace(/^~/, "").split(".");
    let cur: unknown = m.syms.get(parts[0]) ?? m.imports.get(parts[0])?.target;
    if (!cur) cur = last.check.symbols.get(word);
    for (const p of parts.slice(1)) {
      const c = cur as { kind?: string; mod?: Mod; rows?: Map<string, Sym> } | undefined;
      if (c?.kind === "module") cur = c.mod!.syms.get(p);
      else if (c?.kind === "table") cur = c.rows!.get(p);
      else break;
    }
    const s = cur as Sym | undefined;
    return s && "q" in s ? s : undefined;
  };

  const reader = (f: string) => docs.get(f) ?? readFileSync(f, "utf8");
  const lspEdits = (edits: Map<string, TextEdit[]>) => {
    const changes: Record<string, object[]> = {};
    for (const [f, es] of edits) changes[pathToFileURL(f).href] = es.map(e => ({ range: { start: { line: e.line - 1, character: e.col - 1 }, end: { line: e.endLine - 1, character: e.endCol - 1 } }, newText: e.text }));
    return { changes };
  };
  const mapAt = (path: string, line: number, ch: number): string | undefined => {
    if (!last) return undefined;
    const o = keyAt(occurrences(last, reader), path, line + 1, ch + 1);
    const s = o ? last.check?.symbols.get(o.key) : undefined;
    return s?.kind === "map" ? s.q : undefined;
  };
  const graphFor = (q: string) => {
    if (!last?.ir || !root) return null;
    const dir = join(root, "build", "graphs");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${q}.svg`);
    writeFileSync(file, renderGraph(last.ir, q, "svg"));
    return { uri: pathToFileURL(file).href, mermaid: renderGraph(last.ir, q, "mermaid") };
  };
  let nextServerId = 1000;

  const handle = (m: Msg) => {
    const p = m.params ?? {};
    switch (m.method) {
      case "initialize": {
        const rootUri = (p.rootUri as string | null) ?? (p.rootPath ? pathToFileURL(p.rootPath as string).href : null);
        try { root = rootUri ? findProjectRoot(fileURLToPath(rootUri)) : findProjectRoot(process.cwd()); } catch { root = null; }
        send({
          id: m.id, result: {
            capabilities: {
              textDocumentSync: 1, hoverProvider: true, definitionProvider: true, referencesProvider: true,
              renameProvider: { prepareProvider: true }, codeLensProvider: { resolveProvider: false },
              executeCommandProvider: { commands: ["carto.showGraph"] },
              completionProvider: { triggerCharacters: [".", ">"] },
            }, serverInfo: { name: "carto-lsp", version: "0.2.0" }
          }
        });
        return;
      }
      case "initialized": recompile(); return;
      case "textDocument/didOpen": case "textDocument/didChange": {
        const td = p.textDocument as { uri: string; text?: string };
        const path = fileURLToPath(td.uri);
        const text = td.text ?? (p.contentChanges as { text: string }[])?.slice(-1)[0]?.text;
        if (text !== undefined) docs.set(path, text);
        if (!root) { try { root = findProjectRoot(path); } catch { /* no project */ } }
        recompile();
        return;
      }
      case "textDocument/didSave": recompile(); return;
      case "textDocument/didClose": docs.delete(fileURLToPath((p.textDocument as { uri: string }).uri)); recompile(); return;
      case "textDocument/hover": {
        const path = fileURLToPath((p.textDocument as { uri: string }).uri);
        const pos = p.position as { line: number; character: number };
        const w = wordAt(path, pos.line, pos.character);
        let contents: string | null = null;
        if (w?.startsWith("~") || (w && last?.ir?.strings[w])) {
          const s = last?.ir?.strings[w.replace(/^~/, "")];
          if (s) contents = `**string** \`${w.replace(/^~/, "")}\`\n\n${s.source}`;
        }
        const s = w ? symFor(path, w) : undefined;
        if (s && !contents) {
          const doc = last?.ir?.docs[s.q];
          const sig = s.kind === "state" ? `state ${s.name}: ${s.v.type.k === "name" ? s.v.type.name.join(".") : "fn"}` : `${s.kind} ${s.q}`;
          contents = "```carto\n" + sig + "\n```" + (doc ? `\n\n${doc}` : "");
        }
        const mq = mapAt(path, pos.line, pos.character);
        if (mq) {
          const g = graphFor(mq);
          if (g) contents = (contents ? contents + "\n\n" : "") + "```mermaid\n" + g.mermaid + "```\n\n[Open graph](" + g.uri + ")";
        }
        send({ id: m.id, result: contents ? { contents: { kind: "markdown", value: contents } } : null });
        return;
      }
      case "textDocument/definition": {
        const path = fileURLToPath((p.textDocument as { uri: string }).uri);
        const pos = p.position as { line: number; character: number };
        const w = wordAt(path, pos.line, pos.character);
        let loc: object | null = null;
        const str = w ? last?.ir?.strings[w.replace(/^~/, "")] : undefined;
        if (str?.context.file && root) loc = { uri: pathToFileURL(join(root, str.context.file)).href, range: rng(str.context.line ?? 1, 1) };
        const s = w ? symFor(path, w) : undefined;
        if (!loc && s) loc = { uri: pathToFileURL(s.pos.file).href, range: rng(s.pos.line, s.pos.col) };
        if (!loc && w && last?.check) {
          for (const [q, np] of last.check.positions.nodes) if (np.file === path && (q.endsWith("." + w))) { loc = { uri: pathToFileURL(np.file).href, range: rng(np.line, np.col) }; break; }
        }
        send({ id: m.id, result: loc });
        return;
      }
      case "textDocument/completion": {
        const path = fileURLToPath((p.textDocument as { uri: string }).uri);
        const items: object[] = KEYWORDS.map(k => ({ label: k, kind: 14 }));
        const mod = modFor(path);
        if (mod) {
          for (const [n, s] of mod.syms) items.push({ label: n, kind: s.kind === "type" ? 22 : s.kind === "enum" ? 13 : s.kind === "map" ? 9 : 6, detail: s.kind });
          for (const n of mod.imports.keys()) items.push({ label: n, kind: 9, detail: "import" });
          for (const [q, np] of last?.check?.positions.nodes ?? []) if (np.file === path) items.push({ label: q.split(".").slice(-1)[0], kind: 18, detail: "node" });
        }
        send({ id: m.id, result: items });
        return;
      }
      case "textDocument/references": {
        const path = fileURLToPath((p.textDocument as { uri: string }).uri);
        const pos = p.position as { line: number; character: number };
        if (!last) { send({ id: m.id, result: [] }); return; }
        const occ = occurrences(last, reader);
        const hit = keyAt(occ, path, pos.line + 1, pos.character + 1);
        const incl = (p.context as { includeDeclaration?: boolean } | undefined)?.includeDeclaration ?? true;
        send({ id: m.id, result: hit ? occ.filter(o => o.key === hit.key && (incl || !o.decl)).map(o => ({ uri: pathToFileURL(o.span.file).href, range: { start: { line: o.span.line - 1, character: o.span.col - 1 }, end: { line: o.span.line - 1, character: o.span.endCol - 1 } } })) : [] });
        return;
      }
      case "textDocument/prepareRename": {
        const path = fileURLToPath((p.textDocument as { uri: string }).uri);
        const pos = p.position as { line: number; character: number };
        const hit = last ? keyAt(occurrences(last, reader), path, pos.line + 1, pos.character + 1) : undefined;
        send({ id: m.id, result: hit ? { range: { start: { line: hit.span.line - 1, character: hit.span.col - 1 }, end: { line: hit.span.line - 1, character: hit.span.endCol - 1 } }, placeholder: reader(path).split("\n")[hit.span.line - 1].slice(hit.span.col - 1, hit.span.endCol - 1) } : null });
        return;
      }
      case "textDocument/rename": {
        const path = fileURLToPath((p.textDocument as { uri: string }).uri);
        const pos = p.position as { line: number; character: number };
        if (!last) { send({ id: m.id, error: { code: -32803, message: "The project has not compiled yet" } }); return; }
        const r = rename(last, path, pos.line + 1, pos.character + 1, String(p.newName), reader);
        if (r.error) send({ id: m.id, error: { code: -32803, message: r.error } });
        else send({ id: m.id, result: lspEdits(r.edits) });
        return;
      }
      case "textDocument/codeLens": {
        const path = fileURLToPath((p.textDocument as { uri: string }).uri);
        const lenses: object[] = [];
        for (const s of last?.check?.symbols.values() ?? []) {
          if (s.kind !== "map" || s.pos.file !== path) continue;
          lenses.push({ range: { start: { line: s.pos.line - 1, character: 0 }, end: { line: s.pos.line - 1, character: 0 } }, command: { title: "◇ Show graph", command: "carto.showGraph", arguments: [s.q] } });
        }
        send({ id: m.id, result: lenses });
        return;
      }
      case "workspace/executeCommand": {
        if (p.command === "carto.showGraph") {
          const q = String((p.arguments as unknown[])?.[0] ?? "");
          const g = graphFor(q);
          if (!g) { send({ id: m.id, error: { code: -32602, message: `Unknown map '${q}'` } }); return; }
          send({ id: nextServerId++, method: "window/showDocument", params: { uri: g.uri, takeFocus: false } });
          send({ id: m.id, result: g });
          return;
        }
        break;
      }
      case "carto/graph": {
        const q = String(p.map ?? "");
        try { send({ id: m.id, result: last?.ir ? renderGraph(last.ir, q, String(p.format ?? "mermaid")) : null }); }
        catch (e) { send({ id: m.id, error: { code: -32602, message: (e as Error).message } }); }
        return;
      }
      case "shutdown": send({ id: m.id, result: null }); return;
      case "exit": process.exit(0);
    }
    if (m.id !== undefined && m.method) send({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
  };

  let buf = Buffer.alloc(0);
  process.stdin.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (; ;) {
      const sep = buf.indexOf("\r\n\r\n");
      if (sep < 0) return;
      const header = buf.subarray(0, sep).toString();
      const len = Number(/Content-Length: (\d+)/i.exec(header)?.[1] ?? 0);
      if (buf.length < sep + 4 + len) return;
      const body = buf.subarray(sep + 4, sep + 4 + len).toString();
      buf = buf.subarray(sep + 4 + len);
      try { handle(JSON.parse(body)); } catch (e) { process.stderr.write(`carto-lsp: ${(e as Error).stack}\n`); }
    }
  });
}

function rng(line: number, col: number) { return { start: { line: line - 1, character: col - 1 }, end: { line: line - 1, character: col - 1 } }; }

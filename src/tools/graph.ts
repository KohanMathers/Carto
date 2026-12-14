import type { IRMap, IRProgram, Op, IRTarget } from "../ir.ts";

export interface GraphEdge { from: string; to: string; label: string; kind: "goto" | "option" | "handler" | "fall" | "call"; hid?: string; origin?: string; scope?: string }
export interface GraphOptions { collapseGroups?: boolean; unreached?: Set<string> }

function short(s: string, n = 28) { return s.length > n ? s.slice(0, n - 1) + "…" : s; }

export interface MapGraph { nodes: string[]; edges: GraphEdge[]; entry: string; groups: Map<string, string[]>; shared: GraphEdge[] }

export function mapGraph(ir: IRProgram, mq: string): MapGraph {
  const map: IRMap = ir.maps[mq];
  const edges: GraphEdge[] = [];
  const label = (e: unknown): string => {
    const t = e as { text?: string };
    return t && typeof t.text === "string" ? (ir.strings[t.text]?.source ?? t.text) : "";
  };
  const target = (t: IRTarget, cur: string): string | null => {
    if ("map" in t) return `⇒ ${t.map.split(".").pop()}${t.node ? "." + t.node : ""}`;
    if ("node" in t) return t.node;
    if ("self" in t) return cur;
    if ("end" in t) return "(end)";
    if ("back" in t) return "(back)";
    return null;
  };
  const walk = (ops: Op[], from: string, lbl: string, kind: GraphEdge["kind"], extra: Partial<GraphEdge> = {}) => {
    for (const op of ops) {
      if (op.op === "goto") { const to = target(op.target, from); if (to) edges.push({ from, to, label: lbl, kind, ...extra }); }
      if (op.op === "call") edges.push({ from, to: `⇒ ${op.map.split(".").pop()}`, label: "call", kind: "call" });
      if (op.op === "if") { op.arms.forEach(a => walk(a.body, from, lbl, kind)); if (op.else) walk(op.else, from, lbl, kind); }
      if (op.op === "vary") op.branches.forEach(b => walk(b.body, from, lbl, kind));
      if (op.op === "choice") {
        op.options.forEach(o => walk(o.body, from, short(label(o.label)), "option"));
        if (op.fallback) walk(op.fallback, from, "else", "option");
      }
    }
  };
  const groups = new Map<string, string[]>();
  const groupHas = (g: string, hid: string) => map.order.filter(n => map.nodes[n].group?.includes(g)).every(n => map.nodes[n].handlers.some(h => h.id === hid));
  for (const n of map.order) {
    const node = map.nodes[n];
    walk(node.body, n, "", "goto");
    for (const h of node.handlers) walk(h.body, n, h.on ? `on ${h.on.split(".").pop()}` : "when", "handler", { hid: h.id, origin: h.origin, scope: h.origin === "group" ? node.group?.find(g => groupHas(g, h.id)) ?? node.group?.[0] : undefined });
    if (map.sequential && !node.ownHandlers) {
      const i = map.order.indexOf(n);
      edges.push({ from: n, to: i + 1 < map.order.length ? map.order[i + 1] : "(end)", label: "", kind: "fall" });
    }
    const g = node.group?.[node.group.length - 1];
    if (g) (groups.get(g) ?? groups.set(g, []).get(g)!).push(n);
  }
  const shared: GraphEdge[] = [];
  const byHandler = new Map<string, GraphEdge[]>();
  for (const e of edges) if (e.hid && e.origin !== "node") (byHandler.get(e.hid) ?? byHandler.set(e.hid, []).get(e.hid)!).push(e);
  const drop = new Set<GraphEdge>();
  for (const es of byHandler.values()) {
    const tos = new Set(es.map(e => e.to));
    const fromSelf = es.every(e => e.to === e.from);
    if ((tos.size === 1 && es.length > 1) || fromSelf) {
      for (const e of es) drop.add(e);
      const e0 = es[0];
      const scope = e0.origin === "map" ? "(any node)" : `[${e0.scope ?? "group"}]`;
      shared.push({ ...e0, from: scope, to: fromSelf ? "(same node)" : e0.to });
    }
  }
  const seen = new Set<string>();
  const uniq = edges.filter(e => { if (drop.has(e)) return false; const k = `${e.from}|${e.to}|${e.label}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const seenS = new Set<string>();
  const sharedU = shared.filter(e => { const k = `${e.from}|${e.to}|${e.label}`; if (seenS.has(k)) return false; seenS.add(k); return true; });
  return { nodes: map.order, edges: uniq, entry: map.entry, groups, shared: sharedU };
}

function collapse(g: MapGraph): MapGraph {
  const owner = new Map<string, string>();
  for (const [grp, ns] of g.groups) for (const n of ns) owner.set(n, `[${grp}]`);
  const rn = (n: string) => owner.get(n) ?? n;
  const nodes = [...new Set(g.nodes.map(rn))];
  const seen = new Set<string>();
  const edges = g.edges.map(e => ({ ...e, from: rn(e.from), to: rn(e.to) })).filter(e => {
    const k = `${e.from}|${e.to}|${e.label}`;
    if (seen.has(k) || (e.from === e.to && owner.has(e.from))) return false;
    seen.add(k); return true;
  });
  return { ...g, nodes, edges, entry: rn(g.entry), groups: new Map<string, string[]>(), shared: g.shared.map(e => ({ ...e, to: rn(e.to) })) };
}

export function renderGraph(ir: IRProgram, mq: string, format: string, opts: GraphOptions = {}): string {
  let g = mapGraph(ir, mq);
  if (opts.collapseGroups) g = collapse(g);
  const unreached = (n: string) => opts.unreached?.has(`${mq}.${n}`) ?? false;
  const pseudo = new Set(g.edges.map(e => e.to).filter(t => !g.nodes.includes(t)));
  const sharedPseudo = new Set(g.shared.flatMap(e => [e.from, e.to]).filter(t => !g.nodes.includes(t) && !t.startsWith("[")));
  if (format === "dot") {
    const id = (s: string) => JSON.stringify(s);
    const lines = [`digraph ${id(mq)} {`, "  rankdir=LR;", "  compound=true;", "  node [shape=box, style=rounded, fontname=Helvetica];", "  edge [fontname=Helvetica, fontsize=10];"];
    const inGroup = new Set<string>();
    let gi = 0;
    for (const [grp, ns] of g.groups) {
      lines.push(`  subgraph cluster_${gi++} { label=${id(grp)}; style=dashed;`);
      for (const n of ns) { lines.push(`    ${id(n)}${nodeAttrs(n)};`); inGroup.add(n); }
      lines.push("  }");
    }
    function nodeAttrs(n: string) {
      const a: string[] = [];
      if (n === g.entry) a.push("penwidth=2");
      if (unreached(n)) a.push("color=red", "fontcolor=red");
      return a.length ? ` [${a.join(", ")}]` : "";
    }
    for (const n of g.nodes) if (!inGroup.has(n)) lines.push(`  ${id(n)}${nodeAttrs(n)};`);
    for (const p of pseudo) lines.push(`  ${id(p)} [shape=plaintext];`);
    for (const e of g.edges) lines.push(`  ${id(e.from)} -> ${id(e.to)}${e.label ? ` [label=${id(e.label)}${e.kind === "handler" ? ", style=dashed" : ""}]` : e.kind === "fall" ? " [style=dotted]" : ""};`);
    for (const p of sharedPseudo) if (!pseudo.has(p)) lines.push(`  ${id(p)} [shape=plaintext];`);
    const clusterOf = new Map<string, number>([...g.groups.keys()].map((k, i): [string, number] => [`[${k}]`, i]));
    for (const e of g.shared) {
      const ci = clusterOf.get(e.from);
      if (ci !== undefined) {
        const tail = [...g.groups.values()][ci][0];
        lines.push(`  ${id(tail)} -> ${id(e.to)} [label=${id(e.label)}, style=dashed, ltail=cluster_${ci}];`);
      } else lines.push(`  ${id(e.from)} -> ${id(e.to)} [label=${id(e.label)}, style=dashed];`);
    }
    lines.push("}");
    return lines.join("\n") + "\n";
  }
  if (format === "mermaid") {
    const ids = new Map<string, string>();
    const id = (s: string) => { if (!ids.has(s)) ids.set(s, `n${ids.size}`); return ids.get(s)!; };
    const esc = (s: string) => s.replace(/"/g, "#quot;");
    const lines = ["flowchart LR"];
    const inGroup = new Set<string>();
    for (const [grp, ns] of g.groups) {
      lines.push(`  subgraph ${id("grp:" + grp)}["${esc(grp)}"]`);
      for (const n of ns) { lines.push(`    ${id(n)}["${esc(n)}"]`); inGroup.add(n); }
      lines.push("  end");
    }
    for (const n of g.nodes) if (!inGroup.has(n)) lines.push(`  ${id(n)}["${esc(n)}"]`);
    for (const p of pseudo) lines.push(`  ${id(p)}(["${esc(p)}"])`);
    for (const e of g.edges) lines.push(`  ${id(e.from)} ${e.kind === "handler" ? "-.->" : "-->"}${e.label ? `|"${esc(e.label)}"|` : ""} ${id(e.to)}`);
    for (const p of sharedPseudo) if (!pseudo.has(p)) lines.push(`  ${id(p)}(["${esc(p)}"])`);
    for (const e of g.shared) {
      const from = e.from.startsWith("[") ? id("grp:" + e.from.slice(1, -1)) : id(e.from);
      lines.push(`  ${from} -.->|"${esc(e.label)}"| ${id(e.to)}`);
    }
    lines.push(`  style ${id(g.entry)} stroke-width:3px`);
    for (const n of g.nodes) if (unreached(n)) lines.push(`  style ${id(n)} stroke:#c00,color:#c00`);
    return lines.join("\n") + "\n";
  }
  if (format === "svg") return svg(g, pseudo, unreached, mq);
  throw new Error(`Unknown graph format '${format}' (use dot, mermaid or svg)`);
}

function svg(g: MapGraph, pseudo: Set<string>, unreached: (n: string) => boolean, title: string): string {
  const all = [...g.nodes, ...pseudo];
  const succ = new Map<string, string[]>(all.map(n => [n, [] as string[]]));
  for (const e of g.edges) if (e.from !== e.to) succ.get(e.from)?.push(e.to);
  const back = new Set<string>();
  const state = new Map<string, number>();
  const dfs = (n: string) => {
    state.set(n, 1);
    for (const m of succ.get(n) ?? []) {
      if (state.get(m) === 1) back.add(`${n}|${m}`);
      else if (!state.has(m)) dfs(m);
    }
    state.set(n, 2);
  };
  dfs(g.entry);
  for (const n of all) if (!state.has(n)) dfs(n);
  const layer = new Map<string, number>(all.map(n => [n, 0]));
  for (let it = 0; it < all.length; it++) {
    let changed = false;
    for (const e of g.edges) {
      if (e.from === e.to || back.has(`${e.from}|${e.to}`)) continue;
      if (layer.get(e.to)! < layer.get(e.from)! + 1) { layer.set(e.to, layer.get(e.from)! + 1); changed = true; }
    }
    if (!changed) break;
  }
  const maxReal = Math.max(0, ...g.nodes.map(n => layer.get(n)!));
  for (const p of pseudo) layer.set(p, Math.max(layer.get(p)!, maxReal + 1));
  const cols = new Map<number, string[]>();
  for (const n of all) (cols.get(layer.get(n)!) ?? cols.set(layer.get(n)!, []).get(layer.get(n)!)!).push(n);
  const keys = [...cols.keys()].sort((a, b) => a - b);
  for (let sweep = 0; sweep < 2; sweep++) {
    for (const l of keys) {
      const prevIdx = new Map<string, number>();
      for (const pl of keys.filter(k => k < l)) cols.get(pl)!.forEach((n, i) => prevIdx.set(n, i));
      const bary = (n: string) => {
        const ps = g.edges.filter(e => e.to === n && prevIdx.has(e.from)).map(e => prevIdx.get(e.from)!);
        return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 1e9;
      };
      cols.get(l)!.sort((a, b) => bary(a) - bary(b));
    }
  }
  const W = 160, H = 36, GX = 120, GY = 46, M = 24;
  const legend = g.shared.map(e => `${e.from} — ${e.label} → ${e.to}`);
  const top = M + 30 + (legend.length ? legend.length * 16 + 12 : 0) + 40;
  const posOf = new Map<string, { x: number; y: number }>();
  let height = 0;
  keys.forEach((l, li) => cols.get(l)!.forEach((n, i) => { const p = { x: M + li * (W + GX), y: top + i * (H + GY) }; posOf.set(n, p); height = Math.max(height, p.y + H); }));
  const width = Math.max(M * 2 + keys.length * (W + GX) - GX, 420);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height + M}" font-family="Helvetica, Arial, sans-serif" font-size="12">`,
    `<rect width="100%" height="100%" fill="#fff"/>`,
    `<defs><marker id="a" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#555"/></marker></defs>`,
  `<text x="${M}" y="${M + 6}" font-size="14" font-weight="bold">${esc(title)}</text>`];
  legend.forEach((l, i) => parts.push(`<text x="${M}" y="${M + 30 + i * 16}" fill="#555" font-size="11">${esc(l)}</text>`));
  const labels: string[] = [];
  const pair = new Map<string, string[]>();
  for (const e of g.edges) { const k = `${e.from}|${e.to}`; (pair.get(k) ?? pair.set(k, []).get(k)!).push(e.label); }
  let arc = 0;
  const placed: { x: number; y: number; w: number; h: number }[] = [...posOf.values()].map(p => ({ x: p.x, y: p.y, w: W, h: H }));
  for (const [k, lbls] of pair) {
    const [from, to] = k.split("|");
    const e = g.edges.find(x => x.from === from && x.to === to)!;
    const a = posOf.get(from)!, b = posOf.get(to)!;
    const label = [...new Set(lbls.filter(Boolean))].join(" / ");
    let d: string, lx: number, ly: number;
    if (from === to) {
      d = `M${a.x + W - 30},${a.y} C${a.x + W - 30},${a.y - 34} ${a.x + W + 10},${a.y - 34} ${a.x + W},${a.y + 8}`;
      lx = a.x + W - 10; ly = a.y - 26;
    } else if (b.x <= a.x) {
      const h = 30 + (arc++ % 4) * 14;
      const y = Math.min(a.y, b.y) - h;
      d = `M${a.x + W / 2},${a.y} C${a.x + W / 2},${y} ${b.x + W / 2},${y} ${b.x + W / 2},${b.y}`;
      lx = (a.x + b.x + W) / 2; ly = y + 12;
    } else {
      const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2;
      d = `M${x1},${y1} C${x1 + GX / 2},${y1} ${x2 - GX / 2},${y2} ${x2},${y2}`;
      const span = x2 - x1;
      const tt = span > GX * 1.5 ? Math.min(0.45, 70 / span) : 0.45;
      lx = x1 + span * tt; ly = y1 + (y2 - y1) * (tt * tt * (3 - 2 * tt)) - 4;
    }
    parts.push(`<path d="${d}" fill="none" stroke="#666" ${e.kind === "handler" ? 'stroke-dasharray="5,3"' : e.kind === "fall" ? 'stroke-dasharray="2,3"' : ""} marker-end="url(#a)"/>`);
    if (label) {
      const t = short(label, 34);
      const w = t.length * 6 + 6;
      for (let tries = 0; tries < 8; tries++) {
        const r = { x: lx - w / 2, y: ly - 10, w, h: 14 };
        if (!placed.some(o => r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h)) break;
        ly += tries % 2 ? -(tries + 1) * 15 : (tries + 1) * 15;
      }
      placed.push({ x: lx - w / 2, y: ly - 10, w, h: 14 });
      labels.push(`<rect x="${lx - w / 2}" y="${ly - 10}" width="${w}" height="14" rx="3" fill="#fff" fill-opacity="0.9"/><text x="${lx}" y="${ly}" text-anchor="middle" fill="#333" font-size="10">${esc(t)}</text>`);
    }
  }
  for (const n of all) {
    const p = posOf.get(n)!;
    const isPseudo = pseudo.has(n);
    const red = unreached(n);
    parts.push(`<rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="8" fill="${isPseudo ? "#f3f3f3" : "#fff"}" stroke="${red ? "#c00" : "#333"}" stroke-width="${n === g.entry ? 2.5 : 1}"/>`);
    parts.push(`<text x="${p.x + W / 2}" y="${p.y + H / 2 + 4}" text-anchor="middle" fill="${red ? "#c00" : "#000"}">${esc(short(n, 24))}</text>`);
  }
  parts.push(...labels, "</svg>");
  return parts.join("\n") + "\n";
}

import type { Diagnostics, Pos } from "../util.ts";
import type { IRMap, IRProgram, Op, IRTarget } from "../ir.ts";
import type { CheckResult } from "./check.ts";
import type { Manifest } from "./project.ts";

type Edge = { to: string } | { end: true } | { back: true };

export function walkOps(ops: Op[], f: (op: Op, conditional: boolean) => void, conditional = false) {
  for (const op of ops) {
    f(op, conditional);
    switch (op.op) {
      case "if": for (const a of op.arms) walkOps(a.body, f, true); if (op.else) walkOps(op.else, f, true); break;
      case "vary": for (const b of op.branches) walkOps(b.body, f, true); break;
      case "choice": for (const o of op.options) walkOps(o.body, f, true); if (op.fallback) walkOps(op.fallback, f, true); break;
    }
  }
}

export function nodeOps(map: IRMap, node: string): Op[][] {
  const n = map.nodes[node];
  return [n.body, ...n.handlers.map(h => h.body)];
}

export function blockTerminates(ops: Op[]): boolean {
  for (const op of ops) {
    switch (op.op) {
      case "goto": case "choice": return true;
      case "await": if (!op.until) return true; break;
      case "if": if (op.else && op.arms.every(a => blockTerminates(a.body)) && blockTerminates(op.else)) return true; break;
      case "vary": if (op.mode !== "once" && op.branches.length && op.branches.every(b => blockTerminates(b.body))) return true; break;
    }
  }
  return false;
}

function targetEdge(t: IRTarget, cur: string): Edge | null {
  if ("map" in t || "end" in t) return { end: true };
  if ("node" in t) return { to: t.node };
  if ("self" in t) return { to: cur };
  if ("back" in t) return { back: true };
  return null;
}

export function nodeEdges(map: IRMap, name: string): Edge[] {
  const out: Edge[] = [];
  for (const ops of nodeOps(map, name)) walkOps(ops, op => {
    if (op.op === "goto") { const e = targetEdge(op.target, name); if (e) out.push(e); }
  });
  const n = map.nodes[name];
  if (map.sequential && !blockTerminates(n.body) && !n.ownHandlers) {
    const i = map.order.indexOf(name);
    out.push(i + 1 < map.order.length ? { to: map.order[i + 1] } : { end: true });
  }
  return out;
}

function waitlessEdges(ops: Op[], cur: string): { to: string; uncond: boolean }[] {
  const out: { to: string; uncond: boolean }[] = [];
  const walk = (ops: Op[], cond: boolean): boolean => {
    for (const op of ops) {
      switch (op.op) {
        case "goto": {
          const e = targetEdge(op.target, cur);
          if (e && "to" in e) out.push({ to: e.to, uncond: !cond });
          return true;
        }
        case "choice": case "call": case "join": return true;
        case "await": return true;
        case "if": {
          let all = !!op.else;
          for (const a of op.arms) all = walk(a.body, true) && all;
          if (op.else) all = walk(op.else, true) && all;
          if (all) return true;
          if (op.arms.length) cond = true;
          break;
        }
        case "vary": {
          let all = op.mode !== "once";
          for (const b of op.branches) all = walk(b.body, true) && all;
          if (all) return true;
          cond = true;
          break;
        }
      }
    }
    return false;
  };
  walk(ops, false);
  return out;
}

export function analyze(ir: IRProgram, res: CheckResult, diags: Diagnostics, _m: Manifest) {
  const P = res.positions;
  const npos = (mq: string, n: string): Pos | undefined => P.nodes.get(`${mq}.${n}`);

  const callEdges = new Map<string, Set<string>>();
  const spawnEdges = new Map<string, Set<string>>();
  const crossEntries = new Set<string>();
  const writes = new Map<string, Set<string>>();
  const reads = new Set<string>();
  const written = new Set<string>();
  const spawned = new Set<string>();
  const usesBack = new Set<string>();
  for (const [mq, map] of Object.entries(ir.maps)) {
    const ce = new Set<string>(), se = new Set<string>(), w = new Set<string>();
    callEdges.set(mq, ce); spawnEdges.set(mq, se); writes.set(mq, w);
    const all: Op[][] = [map.bubble.map(h => h.body).flat()];
    for (const n of Object.keys(map.nodes)) all.push(...nodeOps(map, n));
    for (const ops of all) walkOps(ops, op => {
      if (op.op === "call") ce.add(op.map);
      if (op.op === "goto" && "map" in op.target) { ce.add(op.target.map); if (op.target.node && op.target.map !== mq) crossEntries.add(`${op.target.map}.${op.target.node}`); }
      if (op.op === "goto" && "back" in op.target) usesBack.add(mq);
      if (op.op === "spawn") { se.add(op.track); spawned.add(op.track); }
      if (op.op === "set" && "var" in op.place.root) { w.add(op.place.root.var); written.add(op.place.root.var); }
    });
    collectReads(map, reads);
  }
  for (const mig of ir.migrations) walkOps(mig.body, op => { if (op.op === "set" && "var" in op.place.root) written.add(op.place.root.var); });
  for (const t of res.tests) collectReadsJson(t.steps, reads);

  const reachMaps = (roots: string[], viaSpawn: boolean) => {
    const seen = new Set<string>();
    const stack = [...roots];
    while (stack.length) {
      const m = stack.pop()!;
      if (seen.has(m) || !ir.maps[m]) continue;
      seen.add(m);
      for (const n of callEdges.get(m) ?? []) stack.push(n);
      if (viaSpawn) for (const t of spawnEdges.get(m) ?? []) if (ir.tracks[t]) stack.push(ir.tracks[t].map);
    }
    return seen;
  };
  const testRoots = [...res.mods.values()].filter(m => m.isTest).flatMap(m => [...m.syms.values()].filter(s => s.kind === "map").map(s => s.q));
  const roots = [...ir.entries, ...Object.values(ir.tracks).map(t => t.map), ...testRoots];
  const reachable = reachMaps(roots, true);
  for (const mq of Object.keys(ir.maps)) {
    if (!reachable.has(mq)) diags.add("E0311", `Map '${mq}' is unreachable from the build entries`, P.maps.get(mq));
  }

  for (const [mq, map] of Object.entries(ir.maps)) {
    const edges = new Map<string, Edge[]>();
    for (const n of map.order) edges.set(n, nodeEdges(map, n));
    const seen = new Set<string>();
    const stack = [map.entry, ...map.order.filter(n => crossEntries.has(`${mq}.${n}`))];
    while (stack.length) {
      const n = stack.pop()!;
      if (seen.has(n)) continue;
      seen.add(n);
      for (const e of edges.get(n) ?? []) if ("to" in e) stack.push(e.to);
    }
    for (const n of map.order) if (!seen.has(n)) diags.add("E0310", `Node '${n}' is unreachable from the entry of map '${mq}'`, npos(mq, n));
    if (!map.endless) {
      const preds = new Map<string, string[]>();
      for (const [n, es] of edges) for (const e of es) if ("to" in e) (preds.get(e.to) ?? preds.set(e.to, []).get(e.to)!).push(n);
      const canEnd = new Set<string>();
      const work: string[] = [];
      for (const [n, es] of edges) if (es.some(e => "end" in e || "back" in e)) { canEnd.add(n); work.push(n); }
      while (work.length) {
        const n = work.pop()!;
        for (const p of preds.get(n) ?? []) if (!canEnd.has(p)) { canEnd.add(p); work.push(p); }
      }
      for (const n of map.order) if (seen.has(n) && !canEnd.has(n)) diags.add("E0312", `Trap: 'end' is unreachable from node '${n}' (mark the map @endless if that is intended)`, npos(mq, n));
    }
    const uncond = new Map<string, string>();
    const waitless = new Map<string, string[]>();
    for (const n of map.order) {
      const node = map.nodes[n];
      const wl = waitlessEdges(node.body, n);
      waitless.set(n, wl.map(e => e.to));
      const u = wl.find(e => e.uncond);
      if (u && wl.length === 1) uncond.set(n, u.to);
    }
    const reported = new Set<string>();
    for (const start of map.order) {
      const path: string[] = [];
      let cur: string | undefined = start;
      while (cur !== undefined && !path.includes(cur)) { path.push(cur); cur = uncond.get(cur); }
      if (cur !== undefined) {
        const cyc = path.slice(path.indexOf(cur));
        const key = [...cyc].sort().join(",");
        if (!reported.has(key)) {
          reported.add(key);
          for (const c of cyc) reported.add(`node:${c}`);
          diags.add("E0313", `Livelock: nodes ${cyc.join(" -> ")} -> ${cur} loop unconditionally with no wait`, npos(mq, cyc[0]));
        }
      }
    }
    for (const scc of sccs(map.order, n => waitless.get(n) ?? [])) {
      const cyclic = scc.length > 1 || (waitless.get(scc[0]) ?? []).includes(scc[0]);
      if (!cyclic || scc.some(n => reported.has(`node:${n}`))) continue;
      diags.add("W0314", `Possible livelock: nodes ${scc.join(", ")} can loop without waiting`, npos(mq, scc[0]));
    }
    const entered = ir.entries.includes(mq) && ![...callEdges.values()].some(s => s.has(mq)) && !Object.values(ir.tracks).some(t => t.map === mq);
    if (entered && !usesBack.has(mq)) {
      const cyclicNodes = new Set(sccs(map.order, n => (edges.get(n) ?? []).filter(e => "to" in e).map(e => (e as { to: string }).to))
        .filter(s => s.length > 1 || (edges.get(s[0]) ?? []).some(e => "to" in e && e.to === s[0])).flat());
      for (const n of map.order) {
        if (cyclicNodes.has(n)) continue;
        walkOps(map.nodes[n].body, op => {
          if (op.op === "choice") for (const o of op.options) if (o.once_key) diags.add("W0204", `'once' option in node '${n}', which is visited at most once`, P.options.get(o.once_key));
        });
      }
    }
  }

  const trackRoots = new Map<string, { maps: Set<string>; weight: number; background: boolean }>();
  trackRoots.set("main", { maps: reachMaps(ir.entries, false), weight: 1, background: false });
  for (const [tq, t] of Object.entries(ir.tracks)) {
    trackRoots.set(tq, { maps: reachMaps([t.map], false), weight: t.keyed ? 2 : 1, background: t.background });
    if (!spawned.has(tq)) diags.add("W0802", `Track '${tq}' is declared but never spawned`, P.tracks.get(tq));
    if (t.background) {
      for (const mq of trackRoots.get(tq)!.maps) {
        const map = ir.maps[mq];
        for (const n of Object.keys(map.nodes)) for (const ops of nodeOps(map, n)) walkOps(ops, op => {
          if (op.op === "choice") diags.add("E0804", `choice in '${mq}.${n}' is reachable from @background track '${tq}'`, P.choices.get(`${mq}.${n}`) ?? npos(mq, n));
        });
      }
    }
  }
  for (const sv of ir.state) {
    let count = 0;
    for (const [, tr] of trackRoots) if ([...tr.maps].some(m => writes.get(m)?.has(sv.name))) count += tr.weight;
    if (count >= 2 && !sv.shared) diags.add("W0801", `State '${sv.name}' is written from several tracks but is not @shared`, P.state.get(sv.name));
    if (written.has(sv.name) && !reads.has(sv.name) && !sv.pub) diags.add("W0701", `State '${sv.name}' is written but never read`, P.state.get(sv.name));
    if (!written.has(sv.name)) diags.add("W0702", `State '${sv.name}' is never written (it could be a const)`, P.state.get(sv.name));
  }
}

function collectReads(map: IRMap, reads: Set<string>) { collectReadsJson(map, reads); }

function collectReadsJson(v: unknown, reads: Set<string>) {
  if (Array.isArray(v)) { for (const x of v) collectReadsJson(x, reads); return; }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.var === "string") reads.add(o.var);
    for (const [k, x] of Object.entries(o)) {
      if (k === "place") { const p = x as { path: unknown }; collectReadsJson(p.path, reads); continue; }
      collectReadsJson(x, reads);
    }
    if (o.op === "set" && o.operator !== "=") { const r = (o.place as { root: { var?: string } }).root; if (r.var) reads.add(r.var); }
  }
}

function sccs(nodes: string[], succ: (n: string) => string[]): string[][] {
  let index = 0;
  const idx = new Map<string, number>(), low = new Map<string, number>(), on = new Set<string>();
  const stack: string[] = [], out: string[][] = [];
  const strong = (v: string) => {
    idx.set(v, index); low.set(v, index); index++;
    stack.push(v); on.add(v);
    for (const w of succ(v)) {
      if (!nodes.includes(w)) continue;
      if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const c: string[] = [];
      let w: string;
      do { w = stack.pop()!; on.delete(w); c.push(w); } while (w !== v);
      out.push(c.reverse());
    }
  };
  for (const n of nodes) if (!idx.has(n)) strong(n);
  return out;
}

import { compileProject } from "../../src/compiler/project.ts";
import { load, type Session } from "../../src/runtime/index.ts";
import type { IRProgram, Value } from "../../src/ir.ts";

export interface Fixture {
  records: { type: string; value: Value }[];
  calls: { name: string; kind: "query" | "action"; args: Value[]; result?: Value }[];
}

export function buildFixture(root = "examples/tavern"): { ir: IRProgram; fixture: Fixture } {
  const out = compileProject(root);
  if (!out.ir) throw new Error("example does not compile");
  const ir = out.ir;
  const prog = load(ir);
  const fx: Fixture = { records: [], calls: [] };
  const results: Record<string, Value> = { "game.tavern.player_level": 7, "setup.install.path_writable": true, "setup.install.disk_free_mb": 2000 };
  const host = {
    query: (name: string, args: Value[]) => { fx.calls.push({ name, kind: "query", args, result: results[name] }); return results[name]; },
    action: (name: string, args: Value[]) => { fx.calls.push({ name, kind: "action", args }); },
  };
  const drain = (s: Session) => {
    for (let i = 0; i < 500; i++) {
      for (const o of s.pending()) {
        if (o.kind === "node" && o.nodeKind) fx.records.push({ type: o.nodeKind, value: { $type: o.nodeKind, ...o.payload } });
        if (o.kind === "choices") for (const c of o.options) if (c.payload) fx.records.push({ type: String(c.payload.$type), value: c.payload });
      }
      const p = s.pending().find(o => o.kind === "node" || o.kind === "beat");
      if (!p) return;
      if (p.kind === "beat") fx.records.push({ type: p.type, value: p.value });
      s.step(p.track);
    }
  };
  const t = prog.start("game.tavern.tavern", { host, seed: 3, overrides: { "game.tavern.reputation": 10, "game.tavern.heard_rats": true } });
  drain(t);
  t.choose(0); drain(t);
  t.choose(1); drain(t);
  const rumors = () => { const c = t.pending()[0]; return c.kind === "choices" ? c.options.findIndex(o => prog.render(o.label).startsWith("Heard")) : -1; };
  t.choose(rumors()); drain(t);
  t.choose(0); drain(t);
  t.send("game.quests.cellar.entered_area", { area: "tavern_cellar" }); drain(t);
  t.send("game.quests.cellar.item_acquired", { item: { $ref: "game.items.items.old_key" } }); drain(t);
  for (let i = 0; i < 5; i++) { t.send("game.quests.cellar.enemy_killed", { kind: "giant_rat" }); drain(t); }
  const bye = t.pending()[0];
  if (bye.kind === "choices") { t.choose(bye.options.length - 1); drain(t); }
  const w = prog.start("setup.install.installer", { host, args: { defaults: { path: "/opt/acme" } } });
  drain(w);
  w.send("setup.install.next"); drain(w);
  w.send("setup.install.submit", { values: { path: "/usr/local/acme", shortcut: "false" } }); drain(w);
  w.send("setup.install.submit", { values: { docs: "true", samples: "false" } }); drain(w);
  w.choose(0); drain(w);
  w.send("setup.install.next"); drain(w);
  for (const [q, d] of Object.entries(ir.data)) fx.records.push({ type: d.type, value: d.value });
  return { ir, fixture: fx };
}

export function summary(fx: Fixture): string {
  const counts = new Map<string, number>();
  for (const r of fx.records) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  const lines = [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([t, n]) => `${t} ${n}`);
  lines.push(`calls ${fx.calls.length}`);
  return lines.join("\n");
}

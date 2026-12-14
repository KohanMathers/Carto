import { createInterface } from "node:readline";
import { readFileSync, writeFileSync } from "node:fs";
import type { IRProgram, Value } from "../ir.ts";
import { load, type Output, type Session, type StepResult, type Program } from "../runtime/session.ts";
import { isObj, isRef, isEnum, deref } from "../runtime/values.ts";
import { defaultFor } from "./testrunner.ts";

const C = { dim: "\x1b[2m", bold: "\x1b[1m", cyan: "\x1b[36m", yellow: "\x1b[33m", red: "\x1b[31m", green: "\x1b[32m", off: "\x1b[0m" };

export function describeValue(prog: Program, v: Value): string {
  if (isObj(v) && ("$text" in v || "$raw" in v)) return JSON.stringify(prog.render(v));
  if (isRef(v)) { const d = deref(prog.ir, v); const disp = prog.display(d); return disp && disp !== String((d as { $type?: string }).$type) ? disp : v.$ref.split(".").pop()!; }
  if (isEnum(v)) return v.v;
  if (Array.isArray(v)) return "[" + v.map(x => describeValue(prog, x)).join(", ") + "]";
  if (isObj(v) && typeof v.$type === "string") return `${v.$type.split(".").pop()}(${Object.entries(v).filter(([k]) => k !== "$type").map(([k, x]) => `${k}: ${describeValue(prog, x)}`).join(", ")})`;
  return JSON.stringify(v);
}

export function describeOutput(prog: Program, o: Output): string {
  const ir = prog.ir;
  const tr = o.track === "main" ? "" : `${C.dim}[${o.track}]${C.off} `;
  switch (o.kind) {
    case "node": {
      const payload = Object.entries(o.payload).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${describeValue(prog, v)}`).join(", ");
      return `${tr}${C.dim}── ${o.node}${o.nodeKind ? ` : ${o.nodeKind.split(".").pop()}` : ""}${payload ? ` { ${payload} }` : ""}${o.tags.length ? " #" + o.tags.join(" #") : ""}${C.off}`;
    }
    case "beat": {
      const say = ir.types[o.type]?.attrs.say;
      if (say) {
        const rest = Object.entries(o.value).filter(([k, v]) => k !== "$type" && !say.includes(k) && !(isEnum(v) && v.v === "neutral")).map(([k, v]) => describeValue(prog, v) || k);
        return `${tr}${C.bold}${describeValue(prog, o.value[say[0]])}${C.off}${rest.length ? ` (${rest.join(", ")})` : ""}: ${prog.render(o.value[say[1]])}`;
      }
      return `${tr}${C.cyan}${describeValue(prog, o.value)}${C.off}`;
    }
    case "choices":
      return o.options.map(op => `${tr}  ${op.enabled ? C.yellow : C.dim}${op.index}) ${prog.render(op.label)}${op.enabled ? "" : ` [disabled${op.reason !== undefined ? ": " + prog.render(op.reason) : ""}]`}${op.tags.length ? " #" + op.tags.join(" #") : ""}${C.off}`).join("\n");
    case "waiting":
      return `${tr}${C.dim}[waiting${o.events.length ? ` for ${o.events.map(e => e.split(".").pop()).join(", ")}` : ""}${o.until ? " until a condition holds" : ""}${o.joining ? ` for ${o.joining} to end` : ""}]${C.off}`;
  }
}

export async function play(ir: IRProgram, root: string, opts: { seed?: number; locale?: string; strings?: object; args?: Record<string, Value>; manual?: boolean; log?: string }) {
  const prog = load(ir);
  if (opts.locale) prog.setLocale(opts.locale, opts.strings);
  const mocks = new Map<string, Value>();
  const host = {
    query: (n: string) => mocks.has(n) ? mocks.get(n)! : defaultFor(ir, n),
    action: (n: string, a: Value[]) => console.log(`${C.green}  ! ${n.split(".").pop()}(${a.map(x => describeValue(prog, x)).join(", ")})${C.off}`),
  };
  let s: Session = prog.start(root, { host, seed: opts.seed ?? 0, args: opts.args, record: true });
  const out = (r: StepResult) => {
    for (const n of r.notices) {
      if (n.kind === "rejected") console.log(`${C.red}  rejected: ${n.reason}${C.off}`);
      if (n.kind === "raised") console.log(`${C.dim}  raised ${n.event.split(".").pop()} from ${n.from}${C.off}`);
      if (n.kind === "trackEnded") console.log(`${C.dim}  track ${n.track} ended (${n.reason})${n.value !== null ? ": " + describeValue(prog, n.value) : ""}${C.off}`);
    }
  };
  const auto = () => {
    for (let g = 0; g < 10000; g++) {
      const p = s.pending().find(o => o.kind === "node" || o.kind === "beat");
      if (!p || opts.manual) break;
      console.log(describeOutput(prog, p));
      out(s.step(p.track));
    }
  };
  const showPending = () => {
    if (s.ended) { console.log(`${C.bold}(the session has ended)${C.off}`); return; }
    for (const p of s.pending()) if (opts.manual || (p.kind !== "node" && p.kind !== "beat")) console.log(describeOutput(prog, p));
  };
  console.log(`${C.dim}carto play ${root}. Enter: step · number: choose · :help for commands${C.off}`);
  auto();
  showPending();
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
  rl.prompt();
  for await (const lineRaw of rl) {
    const line = lineRaw.trim();
    try {
      if (line === "" || line === ":step") {
        const p = s.pending().find(o => o.kind === "node" || o.kind === "beat");
        if (p) { if (!opts.manual) console.log(describeOutput(prog, p)); out(s.step(p.track)); }
      } else if (/^\d+$/.test(line)) {
        const ch = s.pending().find(o => o.kind === "choices");
        out(s.choose(Number(line), ch?.track ?? "main"));
      } else if (line.startsWith(":")) {
        const [cmd, ...rest] = line.slice(1).split(/\s+/);
        const arg = rest.join(" ");
        switch (cmd) {
          case "q": case "quit": rl.close(); return;
          case "help":
            console.log([":send EVENT [JSON payload] [@track]", ":choose N [track]", ":step [track]", ":set PATH JSON", ":get PATH", ":state", ":tracks",
              ":mock QUERY JSON", ":save FILE", ":load FILE", ":log FILE (write the replay log)", ":quit"].join("\n"));
            break;
          case "send": {
            const m = /^(\S+)\s*(\{.*\})?\s*(?:@(\S+))?$/.exec(arg);
            if (!m) { console.log("usage: :send EVENT [JSON] [@track]"); break; }
            out(s.send(m[1], m[2] ? JSON.parse(m[2]) : {}, m[3]));
            break;
          }
          case "choose": out(s.choose(Number(rest[0]), rest[1] ?? "main")); break;
          case "set": { const [p, ...v] = rest; s.set(resolveState(ir, p), JSON.parse(v.join(" "))); break; }
          case "get": console.log(describeValue(prog, s.get(resolveState(ir, arg)))); break;
          case "state": for (const sv of ir.state) console.log(`  ${sv.name} = ${describeValue(prog, s.get(sv.name))}`); break;
          case "tracks": for (const t of s.tracks()) console.log(`  ${t.id}: ${t.stack.join(" > ")}`); break;
          case "mock": { const [q, ...v] = rest; const qq = Object.keys(ir.externs).find(x => x === q || x.endsWith("." + q)) ?? q; mocks.set(qq, JSON.parse(v.join(" "))); break; }
          case "save": writeFileSync(arg, s.save()); console.log(`saved to ${arg}`); break;
          case "load": s = prog.restore(readFileSync(arg, "utf8"), host).session; break;
          case "log": writeFileSync(arg, JSON.stringify(s.replayLog(), null, 1)); console.log(`replay log written to ${arg}`); break;
          default: console.log(`unknown command :${cmd} (try :help)`);
        }
      } else console.log("Enter steps, a number chooses, :help lists commands");
      auto();
      showPending();
    } catch (e) {
      console.log(`${C.red}${(e as Error).message}${C.off}`);
      if (s.poisoned) console.log(`${C.red}The session is poisoned; use :load to restore a save.${C.off}`);
    }
    if (opts.log) writeFileSync(opts.log, JSON.stringify(s.replayLog(), null, 1));
    rl.prompt();
  }
}

function resolveState(ir: IRProgram, p: string): string {
  if (ir.state.some(s => s.name === p)) return p;
  const c = ir.state.filter(s => s.name.endsWith("." + p));
  if (c.length === 1) return c[0].name;
  throw new Error(`Unknown state variable '${p}'`);
}

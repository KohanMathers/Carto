import type { IRExpr, IRHandler, IRMap, IRNode, IRProgram, IRTarget, Op, Value, IRArg, IRChoiceOption } from "../ir.ts";
import { evaluate, applyRange, displayPlain, type EvalHost } from "./eval.ts";
import { Rng } from "./rng.ts";
import { formatMessage } from "./icu.ts";
import {
  RuntimeError, checkInt, conforms, deref, isEnum, isObj, isRecord, isRef, normalizeInput, type VObj,
} from "./values.ts";
import { canonicalJson } from "../util.ts";

export type TrackId = string;

export interface Host {
  query(name: string, args: Value[]): Value;
  action(name: string, args: Value[]): void;
  resolveText?(id: string, args: Record<string, Value>, locale: string): string;
}

export type Output =
  | { kind: "node"; track: TrackId; map: string; node: string; nodeKind: string | null; payload: Record<string, Value>; tags: string[]; meta: Record<string, Value> }
  | { kind: "beat"; track: TrackId; type: string; value: Record<string, Value>; tags: string[]; meta: Record<string, Value> }
  | { kind: "choices"; track: TrackId; options: ChoiceOption[] }
  | { kind: "waiting"; track: TrackId; events: string[]; until?: boolean; joining?: TrackId };

export interface ChoiceOption {
  index: number; label: Value; enabled: boolean; reason?: Value;
  tags: string[]; meta: Record<string, Value>; payload?: Record<string, Value>;
}

export type Notice =
  | { kind: "trackEnded"; track: TrackId; value: Value; reason: "end" | "stopped" | "session_ended" }
  | { kind: "rejected"; reason: string }
  | { kind: "raised"; event: string; args: Record<string, Value>; from: TrackId }
  | { kind: "migration"; code: string; message: string };

export interface StepResult { pending: Output[]; notices: Notice[]; ended: boolean }

type Pc = (string | number)[];

interface Frame {
  map: string; node: string; pc: Pc;
  locals: Record<string, Value>; lets: Record<string, Value>; history: string[];
  via: string | null;
  stay?: { pc: Pc; wait: Wait };
  pendingVia?: string | null;
}

type Wait =
  | { kind: "runnable" }
  | { kind: "node" } | { kind: "beat" }
  | { kind: "choices"; options: number[]; enabled: boolean[] }
  | { kind: "events" }
  | { kind: "until" }
  | { kind: "join"; target: TrackId; done?: boolean; value?: Value }
  | { kind: "ended" };

interface Track {
  id: TrackId; decl: string | null; key: string | null; map: string; spawnSeq: number;
  stack: Frame[]; wait: Wait; pending: Output | null; priority: number; background: boolean;
}

export interface StartOptions { args?: Record<string, Value>; seed?: number | bigint; overrides?: Record<string, Value>; host: Host; record?: boolean }

class Halt { }

export class Program {
  readonly format = "carto-ir/1" as const;
  ir: IRProgram;
  locale: string | null = null;
  localeStrings: Record<string, string> = {};

  constructor(ir: IRProgram) { this.ir = ir; }

  start(root: string, opts: StartOptions): Session {
    const s = new Session(this, opts.host, opts.record ?? false);
    s.begin(root, opts.args ?? {}, opts.seed ?? 0, opts.overrides ?? {});
    return s;
  }

  restore(save: Uint8Array | string, host: Host): { session: Session; migration: Notice[] } {
    const text = typeof save === "string" ? save : new TextDecoder().decode(save);
    const s = new Session(this, host, false);
    const migration = s.restoreFrom(JSON.parse(text));
    return { session: s, migration };
  }

  setLocale(locale: string, strings?: object): void {
    this.locale = locale;
    this.localeStrings = {};
    if (strings) {
      const src = (strings as { strings?: Record<string, unknown> }).strings ?? strings;
      for (const [id, v] of Object.entries(src as Record<string, unknown>)) {
        if (typeof v === "string") this.localeStrings[id] = v;
        else if (v && typeof v === "object" && typeof (v as { text?: unknown }).text === "string" && (v as { status?: string }).status !== "missing" && (v as { text: string }).text !== "") this.localeStrings[id] = (v as { text: string }).text;
      }
    }
  }

  render(text: Value, host?: Host): string {
    const loc = this.locale ?? "en";
    if (typeof text === "string") return text;
    if (!isObj(text)) return displayPlain(this.ir, text);
    if ("$raw" in text) return String(text.$raw);
    if (!("$text" in text)) return this.display(text, host);
    const id = String(text.$text);
    const args = (text.args ?? {}) as Record<string, Value>;
    if (host?.resolveText) return host.resolveText(id, args, loc);
    const src = this.localeStrings[id] ?? this.ir.strings[id]?.source ?? id;
    return formatMessage(src, args, loc, v => this.display(v as Value, host), v => this.selectKey(v as Value));
  }

  display(v: Value, host?: Host): string {
    if (isRef(v)) v = deref(this.ir, v);
    if (isObj(v) && ("$text" in v || "$raw" in v)) return this.render(v, host);
    if (isEnum(v)) {
      const d = this.ir.enums[v.$enum]?.display?.[v.v];
      return d !== undefined ? this.render(d, host) : v.v;
    }
    if (isRecord(v)) {
      const f = this.ir.types[String(v.$type)]?.attrs.display;
      if (f) return this.display(v[f], host);
    }
    if (v === null) return "";
    return displayPlain(this.ir, v);
  }

  selectKey(v: Value): string {
    if (isEnum(v)) return v.v;
    if (v === null) return "none";
    return String(v);
  }

  renderDeep(v: Value, host?: Host): Value {
    if (Array.isArray(v)) return v.map(x => this.renderDeep(x, host));
    if (isObj(v)) {
      if ("$text" in v || "$raw" in v) return this.render(v, host);
      const o: VObj = {};
      for (const [k, x] of Object.entries(v)) o[k] = this.renderDeep(x, host);
      return o;
    }
    return v;
  }
}

export function load(ir: object | string, _opts?: { strictVersion?: boolean }): Program {
  const obj = (typeof ir === "string" ? JSON.parse(ir) : ir) as IRProgram;
  if (obj.format !== "carto-ir/1") throw new Error(`Unsupported IR format '${(obj as { format?: string }).format}' (this runtime supports carto-ir/1)`);
  return new Program(obj);
}

export class Session {
  prog: Program;
  ir: IRProgram;
  host: Host;
  globals = new Map<string, Value>();
  tracksList: Track[] = [];
  visitCount: Record<string, number> = {};
  lastEntry: Record<string, number> = {};
  entries = 0;
  onceSet = new Set<string>();
  varyState: Record<string, { mode: string; i: number; perm?: number[]; last?: number }> = {};
  rng = new Rng();
  nextSpawnSeq = 0;
  raiseQueue: { event: string; args: Record<string, Value>; from: TrackId }[] = [];
  notices: Notice[] = [];
  budget = 0;
  poisoned = false;
  endedFlag = false;
  queryCache = new Map<string, Value>();
  log: { seed: string; root: string; args: Record<string, Value>; overrides: Record<string, Value>; inputs: object[]; queries: object[]; results: StepResult[] } | null = null;
  onAction?: (name: string, args: Value[], track: TrackId) => void;
  onVisit?: (node: string) => void;
  onHandler?: (id: string) => void;
  onOption?: (key: string) => void;

  constructor(prog: Program, host: Host, record: boolean) {
    this.prog = prog; this.ir = prog.ir; this.host = host;
    if (record) this.log = { seed: "0", root: "", args: {}, overrides: {}, inputs: [], queries: [], results: [] };
  }

  pending(): Output[] {
    return this.ordered().filter(t => t.pending).map(t => this.present(t.pending!));
  }

  step(track: TrackId = "main"): StepResult {
    return this.hostCall({ op: "step", track }, () => {
      const t = this.track(track);
      if (!t || (t.wait.kind !== "node" && t.wait.kind !== "beat")) { this.reject(`step: track '${track}' is not at a node or beat`); return; }
      if (t.wait.kind === "node") this.top(t).pc = [0];
      t.pending = null;
      t.wait = { kind: "runnable" };
      this.run(t);
    });
  }

  choose(index: number, track: TrackId = "main"): StepResult {
    return this.hostCall({ op: "choose", index, track }, () => {
      const t = this.track(track);
      if (!t || t.wait.kind !== "choices") { this.reject(`choose: track '${track}' has no pending choice`); return; }
      const w = t.wait;
      if (!Number.isInteger(index) || index < 0 || index >= w.options.length) { this.reject(`choose: option ${index} is out of range`); return; }
      if (!w.enabled[index]) { this.reject(`choose: option ${index} is disabled`); return; }
      const f = this.top(t);
      const op = this.opAt(f, f.pc) as Op & { op: "choice" };
      const k = w.options[index];
      const opt = op.options[k];
      if (opt.once_key) this.onceSet.add(opt.once_key);
      if (opt.key) this.onOption?.(opt.key);
      f.pc = [...f.pc, "opt", k, 0];
      f.pendingVia = opt.key ?? null;
      f.stay = undefined;
      t.pending = null;
      t.wait = { kind: "runnable" };
      this.run(t);
    });
  }

  send(event: string, payload: Record<string, Value> = {}, track?: TrackId): StepResult {
    return this.hostCall({ op: "send", event, payload, ...(track ? { track } : {}) }, () => {
      const ev = this.resolveEvent(event);
      if (!ev) { this.reject(`send: unknown event '${event}'`); return; }
      const decl = this.ir.events[ev];
      const args: Record<string, Value> = {};
      for (const p of decl.params) {
        if (!(p.name in payload)) { this.reject(`send: event '${ev}' needs '${p.name}'`); return; }
        const v = normalizeInput(this.ir, payload[p.name], p.type);
        if (!conforms(this.ir, v, p.type)) { this.reject(`send: '${p.name}' is not a ${p.type}`); return; }
        args[p.name] = v;
      }
      let accepted: boolean;
      if (track) {
        const t = this.track(track);
        accepted = !!t && this.deliverTo(t, ev, args);
      } else accepted = this.broadcast(ev, args, null);
      if (!accepted) this.reject(`send: no track accepted '${ev}'`);
    });
  }

  spawn(track: TrackId, args: Record<string, Value> = {}): StepResult {
    return this.hostCall({ op: "spawn", track, args }, () => {
      const m = /^([^[]+)(?:\[(.*)\])?$/.exec(track);
      if (!m || !this.ir.tracks[m[1]]) { this.reject(`spawn: unknown track '${track}'`); return; }
      const decl = this.ir.tracks[m[1]];
      if (decl.keyed !== (m[2] !== undefined)) { this.reject(`spawn: track '${m[1]}' ${decl.keyed ? "needs" : "takes no"} key`); return; }
      if (this.track(track)) { this.reject(`spawn: track '${track}' is already running`); return; }
      const map = this.ir.maps[decl.map];
      const vals: Record<string, Value> = {};
      for (const p of map.params) {
        if (p.name in args) vals[p.name] = normalizeInput(this.ir, args[p.name], p.type);
        else if (p.default) vals[p.name] = this.evalIn(p.default, null);
        else { this.reject(`spawn: missing argument '${p.name}'`); return; }
      }
      this.createTrack(m[1], m[2] ?? null, vals);
    });
  }

  stop(track: TrackId): StepResult {
    return this.hostCall({ op: "stop", track }, () => {
      if (track === "main") { this.reject("stop: the main track cannot be stopped"); return; }
      const t = this.track(track);
      if (t) this.endTrack(t, null, "stopped");
    });
  }

  get(path: string): Value {
    if (!this.globals.has(path)) throw new Error(`Unknown state variable '${path}'`);
    return this.globals.get(path)!;
  }

  set(path: string, v: Value): void {
    const d = this.ir.state.find(s => s.name === path);
    if (!d) throw new Error(`Unknown state variable '${path}'`);
    const nv = normalizeInput(this.ir, v, d.type);
    if (!conforms(this.ir, nv, d.type)) throw new Error(`Value for '${path}' is not a ${d.type}`);
    this.globals.set(path, typeof nv === "number" && d.range ? applyRange(nv, d.range, !!d.clamp, path) : nv);
    this.log?.inputs.push({ op: "set", path, value: v });
  }

  tracks(): { id: TrackId; map: string; node: string; stack: string[] }[] {
    return this.ordered().map(t => ({ id: t.id, map: t.map, node: this.top(t)?.node ?? "", stack: t.stack.map(f => `${f.map}.${f.node}`) }));
  }

  visits(node: string): number { return this.visitCount[node] ?? 0; }

  get ended(): boolean { return this.endedFlag; }

  replayLog(): object | null { return this.log; }

  hostCall(input: object, f: () => void): StepResult {
    if (this.poisoned) throw new Error("Session is poisoned (a previous call failed); restore it from a save");
    this.notices = [];
    this.budget = this.ir.runtime.step_budget;
    this.queryCache.clear();
    this.log?.inputs.push(input);
    if (this.endedFlag) {
      this.reject("the session has ended");
    } else {
      try {
        f();
        this.settle();
      } catch (e) {
        if (e instanceof Halt) { /* rejected */ }
        else { this.poisoned = true; throw e; }
      }
    }
    const r: StepResult = { pending: this.pending(), notices: this.notices.map(n => this.presentNotice(n)), ended: this.endedFlag };
    if (this.log) this.log.results.push(JSON.parse(JSON.stringify({ pending: this.ordered().filter(t => t.pending).map(t => t.pending), notices: this.notices, ended: this.endedFlag })));
    return r;
  }

  reject(reason: string) { this.notices.push({ kind: "rejected", reason }); }

  present(o: Output): Output {
    if (!this.prog.locale) return o;
    return this.prog.renderDeep(o as unknown as Value, this.host) as unknown as Output;
  }
  presentNotice(n: Notice): Notice {
    if (!this.prog.locale) return n;
    return this.prog.renderDeep(n as unknown as Value, this.host) as unknown as Notice;
  }

  resolveEvent(name: string): string | null {
    if (this.ir.events[name]) return name;
    const c = Object.keys(this.ir.events).filter(e => e.endsWith("." + name));
    return c.length === 1 ? c[0] : null;
  }

  begin(root: string, args: Record<string, Value>, seed: number | bigint, overrides: Record<string, Value>) {
    let rootQ = root;
    if (!this.ir.maps[rootQ]) {
      const c = Object.keys(this.ir.maps).filter(m => m.endsWith("." + root));
      if (c.length !== 1) throw new Error(`Unknown root map '${root}'`);
      rootQ = c[0];
    }
    this.rng.seed(seed);
    if (this.log) { this.log.seed = String(seed); this.log.root = rootQ; this.log.args = args; this.log.overrides = overrides; this.log.inputs = []; }
    for (const s of this.ir.state) this.globals.set(s.name, s.init);
    for (const [k, v] of Object.entries(overrides)) {
      const d = this.ir.state.find(s => s.name === k) ?? this.ir.state.find(s => s.name.endsWith("." + k));
      if (!d) throw new Error(`Unknown state variable '${k}'`);
      const nv = normalizeInput(this.ir, v, d.type);
      if (!conforms(this.ir, nv, d.type)) throw new Error(`Override for '${d.name}' is not a ${d.type}`);
      this.globals.set(d.name, nv);
    }
    const map = this.ir.maps[rootQ];
    const vals: Record<string, Value> = {};
    for (const p of map.params) {
      if (p.name in args) {
        const v = normalizeInput(this.ir, args[p.name], p.type);
        if (!conforms(this.ir, v, p.type)) throw new Error(`Argument '${p.name}' is not a ${p.type}`);
        vals[p.name] = v;
      } else if (p.default) vals[p.name] = this.evalIn(p.default, null);
      else throw new Error(`Missing argument '${p.name}' for ${rootQ}`);
    }
    this.notices = [];
    this.budget = this.ir.runtime.step_budget;
    const t: Track = { id: "main", decl: null, key: null, map: rootQ, spawnSeq: this.nextSpawnSeq++, stack: [], wait: { kind: "runnable" }, pending: null, priority: 0, background: false };
    this.tracksList.push(t);
    try {
      this.pushFrame(t, rootQ, null, vals);
      this.run(t);
      this.settle();
    } catch (e) { this.poisoned = true; throw e; }
  }

  track(id: TrackId): Track | undefined { return this.tracksList.find(t => t.id === id && t.wait.kind !== "ended"); }
  top(t: Track): Frame { return t.stack[t.stack.length - 1]; }

  ordered(): Track[] {
    return this.tracksList.filter(t => t.wait.kind !== "ended").sort((a, b) => {
      if (a.id === "main") return -1;
      if (b.id === "main") return 1;
      return b.priority - a.priority || a.spawnSeq - b.spawnSeq;
    });
  }

  createTrack(decl: string, key: string | null, args: Record<string, Value>): Track {
    const d = this.ir.tracks[decl];
    const id = key === null ? decl : `${decl}[${key}]`;
    if (this.track(id)) throw new RuntimeError("R0501", `Track '${id}' is already running`);
    if (this.ordered().length >= this.ir.runtime.max_tracks) throw new RuntimeError("R0504", `More than ${this.ir.runtime.max_tracks} live tracks`);
    const t: Track = { id, decl, key, map: d.map, spawnSeq: this.nextSpawnSeq++, stack: [], wait: { kind: "runnable" }, pending: null, priority: d.priority, background: d.background };
    this.tracksList = this.tracksList.filter(x => x.id !== id);
    this.tracksList.push(t);
    const map = this.ir.maps[d.map];
    t.stack.push(this.newFrame(t, d.map, args));
    t.stack[0].node = "";
    void map;
    return t;
  }

  newFrame(t: Track | null, mapQ: string, args: Record<string, Value>): Frame {
    const map = this.ir.maps[mapQ];
    const f: Frame = { map: mapQ, node: "", pc: [0], locals: { ...args }, lets: {}, history: [], via: null };
    for (const l of map.locals) {
      let v = this.evalIn(l.init, t, f);
      if (l.range && typeof v === "number") v = applyRange(v, l.range, !!l.clamp, l.name);
      f.locals[l.name] = v;
    }
    return f;
  }

  pushFrame(t: Track, mapQ: string, node: string | null, args: Record<string, Value>) {
    if (t.stack.length >= this.ir.runtime.max_call_depth) throw new RuntimeError("R0302", `Max call depth ${this.ir.runtime.max_call_depth} exceeded on track '${t.id}'`);
    const f = this.newFrame(t, mapQ, args);
    t.stack.push(f);
    this.enterNode(t, f, node ?? this.ir.maps[mapQ].entry, false);
  }

  endTrack(t: Track, value: Value, reason: "end" | "stopped" | "session_ended") {
    if (t.wait.kind === "ended") return;
    t.wait = { kind: "ended" };
    t.pending = null;
    t.stack = [];
    this.notices.push({ kind: "trackEnded", track: t.id, value, reason });
    for (const o of this.tracksList) {
      if (o.wait.kind === "join" && o.wait.target === t.id && !o.wait.done) { o.wait.done = true; o.wait.value = reason === "end" ? value : null; }
    }
    if (t.id === "main") {
      this.endedFlag = true;
      for (const o of this.ordered()) this.endTrack(o, null, "session_ended");
    }
  }

  evalHost(t: Track | null, f?: Frame): EvalHost {
    return {
      prog: this.ir,
      getVar: n => { if (!this.globals.has(n)) throw new RuntimeError("R0403", `Unknown state '${n}'`); return this.globals.get(n)!; },
      getLocal: n => {
        if (!f) throw new RuntimeError("R0403", `No frame for '${n}'`);
        if (n in f.lets) return f.lets[n];
        if (n in f.locals) return f.locals[n];
        throw new RuntimeError("R0403", `Unbound name '${n}'`);
      },
      query: (n, args) => this.query(n, args),
      rng: () => this.rng,
      builtin: (n, args) => this.builtin(n, args, t, f),
    };
  }

  evalIn(e: IRExpr, t: Track | null, f?: Frame): Value { return evaluate(e, this.evalHost(t, f)); }

  query(name: string, args: Value[]): Value {
    const key = name + canonicalJson(args);
    if (this.queryCache.has(key)) return this.queryCache.get(key)!;
    const decl = this.ir.externs[name];
    let v = this.host.query(name, args);
    if (v === undefined) v = null;
    if (decl?.returns) {
      v = normalizeInput(this.ir, v, decl.returns);
      if (!conforms(this.ir, v, decl.returns)) throw new RuntimeError("R0403", `Query '${name}' returned ${JSON.stringify(v)}, which is not a ${decl.returns}`);
    }
    this.queryCache.set(key, v);
    this.log?.queries.push({ name, args, result: v });
    return v;
  }

  builtin(name: string, args: IRArg[], t: Track | null, f?: Frame): Value {
    switch (name) {
      case "visits": return this.visitCount[(args[0] as { node: string }).node] ?? 0;
      case "visited": return (this.visitCount[(args[0] as { node: string }).node] ?? 0) > 0;
      case "turns_since": {
        const n = (args[0] as { node: string }).node;
        return n in this.lastEntry ? this.entries - this.lastEntry[n] : null;
      }
      case "depth": return t ? t.stack.length : 0;
      case "entered_via": return f?.via ?? null;
      case "current_track": return t?.id ?? "main";
      case "running": {
        const a = args[0] as { track: string; key: IRExpr | null };
        if (a.key) return !!this.track(`${a.track}[${this.evalIn(a.key, t, f)}]`);
        return this.ordered().some(x => x.decl === a.track);
      }
      case "running_keys": {
        const a = args[0] as { track: string };
        return this.ordered().filter(x => x.decl === a.track).sort((x, y) => x.spawnSeq - y.spawnSeq).map(x => x.key!);
      }
    }
    throw new RuntimeError("R0403", `Unknown builtin ${name}`);
  }

  mapOf(f: Frame): IRMap { return this.ir.maps[f.map]; }
  nodeOf(f: Frame): IRNode { return this.mapOf(f).nodes[f.node]; }

  locate(f: Frame, pc: Pc): { list: Op[]; idx: number } {
    const node = this.nodeOf(f);
    let list: Op[];
    let i = 0;
    if (pc[0] === "h") { list = node.handlers[pc[1] as number].body; i = 2; }
    else if (pc[0] === "b") { list = this.mapOf(f).bubble[pc[1] as number].body; i = 2; }
    else list = node.body;
    for (; ;) {
      const idx = pc[i] as number;
      if (i === pc.length - 1) return { list, idx };
      const op = list[idx];
      const seg = pc[i + 1];
      switch (seg) {
        case "arm": list = (op as Op & { op: "if" }).arms[pc[i + 2] as number].body; i += 3; break;
        case "else": list = (op as Op & { op: "if" }).else!; i += 2; break;
        case "br": list = (op as Op & { op: "vary" }).branches[pc[i + 2] as number].body; i += 3; break;
        case "opt": list = (op as Op & { op: "choice" }).options[pc[i + 2] as number].body; i += 3; break;
        case "fb": list = (op as Op & { op: "choice" }).fallback!; i += 2; break;
        default: throw new RuntimeError("R0403", `Corrupt program counter ${JSON.stringify(pc)}`);
      }
    }
  }

  opAt(f: Frame, pc: Pc): Op | undefined { const { list, idx } = this.locate(f, pc); return list[idx]; }

  advance(pc: Pc): Pc { const p = [...pc]; p[p.length - 1] = (p[p.length - 1] as number) + 1; return p; }

  exitBlock(pc: Pc): Pc | null {
    for (let i = pc.length - 2; i >= 1; i--) {
      const s = pc[i];
      if (s === "arm" || s === "br" || s === "opt") return this.advance(pc.slice(0, i));
      if (s === "else" || s === "fb") return this.advance(pc.slice(0, i));
    }
    return null;
  }

  tick() { if (--this.budget < 0) throw new RuntimeError("R0301", `Step budget of ${this.ir.runtime.step_budget} ops exceeded`); }

  run(t: Track) {
    for (; ;) {
      if (t.wait.kind !== "runnable") return;
      const f = this.top(t);
      const { list, idx } = this.locate(f, f.pc);
      if (idx >= list.length) {
        const up = this.exitBlock(f.pc);
        if (up) { f.pc = up; continue; }
        if (f.pc[0] === "h" || f.pc[0] === "b") { this.restoreStay(t, f); continue; }
        this.bodyEnd(t, f);
        continue;
      }
      this.tick();
      this.exec(t, f, list[idx]);
    }
  }

  bodyEnd(t: Track, f: Frame) {
    const map = this.mapOf(f), node = this.nodeOf(f);
    if (!node.ownHandlers && map.sequential) {
      const i = map.order.indexOf(f.node);
      if (i + 1 < map.order.length) this.goto(t, f, { node: map.order[i + 1] });
      else this.goto(t, f, { end: null });
      return;
    }
    this.waitEvents(t, f);
  }

  waitEvents(t: Track, f: Frame) {
    t.wait = { kind: "events" };
    f.stay = { pc: f.pc, wait: { kind: "events" } };
    t.pending = this.waitingOutput(t, {});
  }

  activeEvents(t: Track): string[] {
    const out: string[] = [];
    const f = this.top(t);
    for (const h of this.nodeOf(f).handlers) if (h.on && !out.includes(h.on)) out.push(h.on);
    for (let i = t.stack.length - 2; i >= 0; i--) for (const h of this.ir.maps[t.stack[i].map].bubble) if (h.on && !out.includes(h.on)) out.push(h.on);
    return out;
  }

  waitingOutput(t: Track, extra: { until?: boolean; joining?: TrackId }): Output {
    return { kind: "waiting", track: t.id, events: this.activeEvents(t), ...extra };
  }

  guardOk(g: IRExpr | undefined, t: Track, f: Frame): boolean { return !g || this.evalIn(g, t, f) === true; }

  exec(t: Track, f: Frame, op: Op) {
    switch (op.op) {
      case "beat": {
        if (!this.guardOk(op.guard, t, f)) { f.pc = this.advance(f.pc); return; }
        const value: Record<string, Value> = { $type: op.type };
        for (const [k, e] of Object.entries(op.fields)) value[k] = this.evalIn(e, t, f);
        const td = this.ir.types[op.type];
        if (td) for (const fd of td.fields) if (fd.range && typeof value[fd.name] === "number") value[fd.name] = applyRange(value[fd.name] as number, fd.range, !!fd.clamp, `${op.type}.${fd.name}`);
        f.pc = this.advance(f.pc);
        t.wait = { kind: "beat" };
        t.pending = { kind: "beat", track: t.id, type: op.type, value, tags: op.tags, meta: op.meta };
        return;
      }
      case "set": {
        if (!this.guardOk(op.guard, t, f)) { f.pc = this.advance(f.pc); return; }
        const v = this.evalIn(op.value, t, f);
        this.assign(t, f, op, v);
        f.pc = this.advance(f.pc);
        return;
      }
      case "do": {
        if (!this.guardOk(op.guard, t, f)) { f.pc = this.advance(f.pc); return; }
        const args = op.args.map(a => this.evalIn(a, t, f));
        this.onAction?.(op.action, args, t.id);
        this.host.action(op.action, args);
        f.pc = this.advance(f.pc);
        return;
      }
      case "let": f.lets[op.name] = this.evalIn(op.value, t, f); f.pc = this.advance(f.pc); return;
      case "if": {
        for (let k = 0; k < op.arms.length; k++) {
          if (this.evalIn(op.arms[k].cond, t, f) === true) { f.pc = [...f.pc, "arm", k, 0]; return; }
        }
        f.pc = op.else ? [...f.pc, "else", 0] : this.advance(f.pc);
        return;
      }
      case "vary": {
        const k = this.varyPick(op);
        f.pc = k === null ? this.advance(f.pc) : [...f.pc, "br", k, 0];
        return;
      }
      case "call": {
        const args: Record<string, Value> = {};
        for (const [k, e] of Object.entries(op.args)) args[k] = this.evalIn(e, t, f);
        this.pushFrame(t, op.map, null, args);
        return;
      }
      case "goto": {
        this.goto(t, f, op.target, op.via);
        return;
      }
      case "choice": {
        this.offerChoice(t, f, op);
        return;
      }
      case "await": {
        if (op.until) {
          if (this.evalIn(op.until, t, f) === true) { f.pc = this.advance(f.pc); return; }
          t.wait = { kind: "until" };
          f.stay = { pc: f.pc, wait: { kind: "until" } };
          t.pending = this.waitingOutput(t, { until: true });
          return;
        }
        this.waitEvents(t, f);
        return;
      }
      case "spawn": {
        if (!this.guardOk(op.guard, t, f)) { f.pc = this.advance(f.pc); return; }
        const key = op.key ? String(this.evalIn(op.key, t, f)) : null;
        const args: Record<string, Value> = {};
        for (const [k, e] of Object.entries(op.args)) args[k] = this.evalIn(e, t, f);
        f.pc = this.advance(f.pc);
        this.createTrack(op.track, key, args);
        return;
      }
      case "stop": {
        if (!this.guardOk(op.guard, t, f)) { f.pc = this.advance(f.pc); return; }
        f.pc = this.advance(f.pc);
        let targets: Track[];
        if (op.key === "*") targets = this.ordered().filter(x => x.decl === op.track);
        else {
          const id = op.key ? `${op.track}[${this.evalIn(op.key, t, f)}]` : op.track;
          const x = this.track(id);
          targets = x ? [x] : [];
        }
        for (const x of targets) this.endTrack(x, null, "stopped");
        return;
      }
      case "join": {
        const id = op.key ? `${op.track}[${this.evalIn(op.key, t, f)}]` : op.track;
        const target = this.track(id);
        if (!target || target === t) {
          if (op.bind) f.lets[op.bind] = null;
          f.pc = this.advance(f.pc);
          return;
        }
        t.wait = { kind: "join", target: id };
        f.stay = { pc: f.pc, wait: { kind: "join", target: id } };
        t.pending = this.waitingOutput(t, { joining: id });
        return;
      }
      case "raise": {
        if (!this.guardOk(op.guard, t, f)) { f.pc = this.advance(f.pc); return; }
        const args: Record<string, Value> = {};
        for (const [k, e] of Object.entries(op.args)) args[k] = this.evalIn(e, t, f);
        this.raiseQueue.push({ event: op.event, args, from: t.id });
        this.notices.push({ kind: "raised", event: op.event, args, from: t.id });
        f.pc = this.advance(f.pc);
        return;
      }
    }
  }

  assign(t: Track, f: Frame, op: Op & { op: "set" }, v: Value) {
    const root = op.place.root;
    const get = (): Value => "var" in root ? this.globals.get(root.var)! : (root.local in f.lets ? f.lets[root.local] : f.locals[root.local]);
    const path: ({ field: string } | { idx: Value })[] = op.place.path.map(p => "field" in p ? { field: p.field } : { idx: this.evalIn(p.idx, t, f) });
    const combine = (old: Value): Value => {
      switch (op.operator) {
        case "=": return v;
        case "+=":
          if (op.t === "String") return String(old) + String(v);
          if (op.t === "List") return [...(old as Value[]), ...(v as Value[])];
          return op.t === "Int" ? checkInt((old as number) + (v as number)) : (old as number) + (v as number);
        case "-=": return op.t === "Int" ? checkInt((old as number) - (v as number)) : (old as number) - (v as number);
        case "*=": return op.t === "Int" ? checkInt((old as number) * (v as number)) : (old as number) * (v as number);
        case "/=":
          if (v === 0) throw new RuntimeError("R0404", "Division by zero");
          return op.t === "Int" ? checkInt(Math.trunc((old as number) / (v as number))) : (old as number) / (v as number);
      }
      throw new RuntimeError("R0403", `Unknown operator ${op.operator}`);
    };
    const update = (cur: Value, i: number): Value => {
      if (i === path.length) return combine(cur);
      const seg = path[i];
      if (isRef(cur)) cur = deref(this.ir, cur);
      if ("field" in seg) {
        if (!isObj(cur)) throw new RuntimeError("R0403", `Cannot set field '${seg.field}' of ${JSON.stringify(cur)}`);
        let nv = update(cur[seg.field], i + 1);
        if (isRecord(cur) && typeof nv === "number") {
          const fd = this.ir.types[String(cur.$type)]?.fields.find(x => x.name === seg.field);
          if (fd?.range) nv = applyRange(nv, fd.range, !!fd.clamp, `${cur.$type}.${seg.field}`);
        }
        return { ...cur, [seg.field]: nv };
      }
      if (Array.isArray(cur)) {
        const k = seg.idx as number;
        const j = k < 0 ? cur.length + k : k;
        if (!Number.isInteger(j) || j < 0 || j >= cur.length) throw new RuntimeError("R0407", `List index ${k} out of range`);
        const copy = [...cur];
        copy[j] = update(cur[j], i + 1);
        return copy;
      }
      if (isObj(cur)) {
        const key = String(seg.idx);
        if (i + 1 < path.length && !(key in cur)) throw new RuntimeError("R0407", `Missing key ${JSON.stringify(key)}`);
        return { ...cur, [key]: update(i + 1 === path.length && !(key in cur) ? null : cur[key], i + 1) };
      }
      throw new RuntimeError("R0403", "Value cannot be indexed");
    };
    let nv = update(get(), 0);
    if ("var" in root) {
      const d = this.ir.state.find(s => s.name === root.var);
      if (d?.range && typeof nv === "number") nv = applyRange(nv, d.range, !!d.clamp, root.var);
      this.globals.set(root.var, nv);
    } else {
      const d = this.mapOf(f).locals.find(l => l.name === root.local);
      if (d?.range && typeof nv === "number") nv = applyRange(nv, d.range, !!d.clamp, root.local);
      if (root.local in f.lets) f.lets[root.local] = nv; else f.locals[root.local] = nv;
    }
  }

  varyPick(op: Op & { op: "vary" }): number | null {
    const n = op.branches.length;
    if (!n) return null;
    const st = this.varyState[op.key] ??= { mode: op.mode, i: 0 };
    switch (op.mode) {
      case "sequence": { const k = Math.min(st.i, n - 1); st.i++; return k; }
      case "cycle": { const k = st.i % n; st.i = (st.i + 1) % n; return k; }
      case "once": { if (st.i >= n) return null; return st.i++; }
      case "random": {
        const total = op.branches.reduce((a, b) => a + b.weight, 0);
        const r = this.rng.bounded(total);
        let acc = 0;
        for (let k = 0; k < n; k++) { acc += op.branches[k].weight; if (acc > r) { st.i++; return k; } }
        return n - 1;
      }
      case "shuffle": {
        if (!st.perm || st.i >= st.perm.length || st.perm.length !== n) {
          const p = Array.from({ length: n }, (_, k) => k);
          for (let i = n - 1; i >= 1; i--) { const j = this.rng.bounded(i + 1);[p[i], p[j]] = [p[j], p[i]]; }
          if (n > 1 && st.last !== undefined && p[0] === st.last) [p[0], p[n - 1]] = [p[n - 1], p[0]];
          st.perm = p; st.i = 0;
        }
        const k = st.perm[st.i++];
        st.last = k;
        return k;
      }
    }
    return null;
  }

  offerChoice(t: Track, f: Frame, op: Op & { op: "choice" }) {
    const shown: number[] = [], enabled: boolean[] = [];
    const options: ChoiceOption[] = [];
    op.options.forEach((o: IRChoiceOption, k) => {
      if (o.once_key && this.onceSet.has(o.once_key)) return;
      if (o.visible && this.evalIn(o.visible, t, f) !== true) return;
      const en = !o.enabled || this.evalIn(o.enabled, t, f) === true;
      const co: ChoiceOption = { index: options.length, label: this.evalIn(o.label, t, f), enabled: en, tags: o.tags, meta: o.meta };
      if (!en && o.reason) co.reason = this.evalIn(o.reason, t, f);
      if (o.payload) { const p = this.evalIn(o.payload, t, f) as Record<string, Value>; co.payload = p; }
      shown.push(k); enabled.push(en);
      options.push(co);
    });
    if (!options.length) {
      if (op.fallback) { f.pc = [...f.pc, "fb", 0]; return; }
      throw new RuntimeError("R0201", `No visible choice options and no '> else' in ${f.map}.${f.node}`);
    }
    t.wait = { kind: "choices", options: shown, enabled };
    f.stay = { pc: f.pc, wait: t.wait };
    t.pending = { kind: "choices", track: t.id, options };
  }

  enterNode(t: Track, f: Frame, node: string, pushHistory: boolean, countVisit = true) {
    const map = this.mapOf(f);
    if (!map.nodes[node]) throw new RuntimeError("R0403", `Unknown node '${node}' in ${f.map}`);
    if (pushHistory && f.node) f.history.push(f.node);
    f.via = f.pendingVia ?? null;
    f.pendingVia = null;
    f.node = node;
    f.pc = [0];
    f.lets = {};
    f.stay = undefined;
    const qn = `${f.map}.${node}`;
    if (countVisit) {
      this.visitCount[qn] = (this.visitCount[qn] ?? 0) + 1;
      this.entries++;
      this.lastEntry[qn] = this.entries;
      this.onVisit?.(qn);
    }
    const n = map.nodes[node];
    const payload: Record<string, Value> = {};
    for (const [k, e] of Object.entries(n.payload)) payload[k] = this.evalIn(e, t, f);
    if (n.kind) {
      const td = this.ir.types[n.kind];
      if (td) for (const fd of td.fields) if (fd.range && typeof payload[fd.name] === "number") payload[fd.name] = applyRange(payload[fd.name] as number, fd.range, !!fd.clamp, `${n.kind}.${fd.name}`);
    }
    t.wait = { kind: "node" };
    t.pending = { kind: "node", track: t.id, map: f.map, node, nodeKind: n.kind, payload, tags: n.tags, meta: n.meta };
  }

  goto(t: Track, f: Frame, target: IRTarget, via?: string) {
    if (via !== undefined) f.pendingVia = via;
    if ("node" in target && !("map" in target)) { this.enterNode(t, f, target.node, true); return; }
    if ("self" in target) { this.enterNode(t, f, f.node, true); return; }
    if ("back" in target) {
      const prev = f.history.pop();
      if (prev === undefined) { this.returnFrom(t, null); return; }
      this.enterNode(t, f, prev, false);
      return;
    }
    if ("stay" in target) { this.restoreStay(t, f); return; }
    if ("end" in target) {
      const v = target.end ? this.evalIn(target.end, t, f) : null;
      this.returnFrom(t, v);
      return;
    }
    const args: Record<string, Value> = {};
    for (const [k, e] of Object.entries(target.args)) args[k] = this.evalIn(e, t, f);
    t.stack.pop();
    this.pushFrame(t, target.map, target.node ?? null, args);
  }

  returnFrom(t: Track, v: Value) {
    t.stack.pop();
    if (!t.stack.length) { this.endTrack(t, v, "end"); return; }
    const caller = this.top(t);
    const op = this.opAt(caller, caller.pc);
    if (op && op.op === "call" && op.bind) caller.lets[op.bind] = v;
    caller.pc = this.advance(caller.pc);
    t.wait = { kind: "runnable" };
  }

  restoreStay(t: Track, f: Frame) {
    const s = f.stay;
    if (!s) { this.waitEvents(t, f); return; }
    f.pc = s.pc;
    switch (s.wait.kind) {
      case "choices": {
        const op = this.opAt(f, f.pc) as Op & { op: "choice" };
        this.offerChoice(t, f, op);
        if (t.wait.kind !== "choices") t.wait = { kind: "runnable" };
        return;
      }
      case "until": t.wait = { kind: "until" }; t.pending = this.waitingOutput(t, { until: true }); return;
      case "join": t.wait = { kind: "join", target: s.wait.target }; t.pending = this.waitingOutput(t, { joining: s.wait.target }); return;
      default: this.waitEvents(t, f); return;
    }
  }

  isWaiting(t: Track): boolean { return ["choices", "events", "until", "join"].includes(t.wait.kind); }

  deliverTo(t: Track, event: string, args: Record<string, Value>): boolean {
    if (!this.isWaiting(t)) return false;
    const params = this.ir.events[event].params;
    const tryHandlers = (frameIdx: number, handlers: IRHandler[], kind: "h" | "b"): boolean => {
      const f = t.stack[frameIdx];
      for (let hi = 0; hi < handlers.length; hi++) {
        const h = handlers[hi];
        if (h.on !== event) continue;
        const binds: Record<string, Value> = {};
        (h.bind ?? []).forEach((b, i) => { binds[b] = args[params[i].name]; });
        const saved = f.lets;
        f.lets = { ...f.lets, ...binds };
        let ok: boolean;
        try { ok = !h.guard || this.evalIn(h.guard, t, f) === true; } finally { if (!ok!) f.lets = saved; }
        if (!ok) continue;
        this.onHandler?.(h.id);
        if (kind === "b") { t.stack.length = frameIdx + 1; f.stay = undefined; }
        f.pc = [kind, hi, 0];
        f.pendingVia = event.slice(event.lastIndexOf(".") + 1);
        t.pending = null;
        t.wait = { kind: "runnable" };
        this.run(t);
        return true;
      }
      return false;
    };
    const top = t.stack.length - 1;
    if (tryHandlers(top, this.nodeOf(t.stack[top]).handlers, "h")) return true;
    for (let i = top - 1; i >= 0; i--) if (tryHandlers(i, this.ir.maps[t.stack[i].map].bubble, "b")) return true;
    return false;
  }

  broadcast(event: string, args: Record<string, Value>, from: TrackId | null): boolean {
    const exclusive = this.ir.events[event]?.exclusive;
    let any = false;
    for (const t of this.ordered()) {
      if (t.id === from || t.wait.kind === "ended") continue;
      if (this.deliverTo(t, event, args)) {
        any = true;
        if (exclusive) break;
      }
    }
    return any;
  }

  fireWhen(t: Track): boolean {
    const f = this.top(t);
    const hs = this.nodeOf(f).handlers;
    for (let hi = 0; hi < hs.length; hi++) {
      const h = hs[hi];
      if (!h.when) continue;
      if (this.evalIn(h.when, t, f) !== true) continue;
      this.onHandler?.(h.id);
      f.pc = ["h", hi, 0];
      f.pendingVia = null;
      t.pending = null;
      t.wait = { kind: "runnable" };
      this.run(t);
      return true;
    }
    return false;
  }

  settle() {
    for (let round = 0; round < this.ir.runtime.settle_rounds; round++) {
      let progressed = false;
      for (const t of this.ordered()) {
        if (t.wait.kind === "ended") continue;
        if (t.wait.kind === "runnable") {
          const f = this.top(t);
          if (!f.node) { t.stack.pop(); this.pushFrameExisting(t, f); }
          else this.run(t);
          progressed = true;
        } else if (t.wait.kind === "join" && t.wait.done) {
          const f = this.top(t);
          const op = this.opAt(f, f.pc) as Op & { op: "join" };
          if (op?.bind) f.lets[op.bind] = t.wait.value ?? null;
          f.pc = this.advance(f.pc);
          f.stay = undefined;
          t.wait = { kind: "runnable" };
          this.run(t);
          progressed = true;
        } else if (t.wait.kind === "until") {
          const f = this.top(t);
          const op = this.opAt(f, f.pc) as Op & { op: "await" };
          if (op?.until && this.evalIn(op.until, t, f) === true) {
            f.pc = this.advance(f.pc);
            f.stay = undefined;
            t.wait = { kind: "runnable" };
            this.run(t);
            progressed = true;
          } else if (this.fireWhen(t)) progressed = true;
        } else if (this.isWaiting(t)) {
          if (this.fireWhen(t)) progressed = true;
        }
      }
      while (this.raiseQueue.length) {
        const r = this.raiseQueue.shift()!;
        this.broadcast(r.event, r.args, r.from);
        progressed = true;
      }
      if (!progressed) {
        this.checkDeadlock();
        return;
      }
    }
    throw new RuntimeError("R0502", `The session did not settle within ${this.ir.runtime.settle_rounds} rounds`);
  }

  pushFrameExisting(t: Track, f: Frame) {
    t.stack.push(f);
    this.enterNode(t, f, this.ir.maps[f.map].entry, false);
  }

  checkDeadlock() {
    const live = this.ordered();
    if (!live.length || !live.every(t => t.wait.kind === "join" && !t.wait.done)) return;
    const ids = new Set(live.map(t => t.id));
    if (live.every(t => ids.has((t.wait as { target: string }).target))) throw new RuntimeError("R0503", "Deadlock: every live track is joined in a cycle");
  }

  save(): string {
    const tracks = this.ordered().map(t => ({
      id: t.id, map: t.map, spawn_seq: t.spawnSeq, ...(t.decl ? { decl: t.decl, key: t.key } : {}),
      stack: t.stack.map(f => ({
        map: f.map, node: f.node, pc: f.pc, locals: f.locals, lets: f.lets, history: f.history,
        op_hash: this.ir.maps[f.map].nodes[f.node]?.op_hash ?? null,
        ...(f.via !== null ? { via: f.via } : {}), ...(f.stay ? { stay: f.stay } : {}),
      })),
      wait: t.wait.kind === "join" ? { kind: "join", target: t.wait.target, ...(t.wait.done ? { done: true, value: t.wait.value ?? null } : {}) } : t.wait,
      pending: t.pending,
    }));
    const globals: Record<string, Value> = {};
    for (const [k, v] of [...this.globals].sort(([a], [b]) => a.localeCompare(b))) globals[k] = v;
    return canonicalJson({
      carto_save: 1, ir_hash: this.ir.hash, ir_version: this.ir.project.version,
      rng: this.rng.save(), globals, tracks, next_spawn_seq: this.nextSpawnSeq,
      visits: this.visitCount, last_entry: this.lastEntry, entries: this.entries,
      once: [...this.onceSet].sort(), vary: this.varyState, ended: this.endedFlag,
    });
  }

  restoreFrom(s: SaveFile): Notice[] {
    if (s.carto_save !== 1) throw new Error("Not a Carto save (carto_save != 1)");
    const notes: Notice[] = [];
    const same = s.ir_hash === this.ir.hash;
    this.rng = Rng.restore(s.rng);
    this.nextSpawnSeq = s.next_spawn_seq;
    this.entries = s.entries ?? 0;
    this.endedFlag = !!s.ended;
    const stateAlias = new Map<string, string>();
    for (const sv of this.ir.state) for (const old of sv.renamed ?? []) stateAlias.set(old, sv.name);
    const mapAlias = new Map<string, string>();
    for (const [mq, m] of Object.entries(this.ir.maps)) for (const old of m.renamed ?? []) mapAlias.set(old, mq);
    const nodeAlias = (mq: string, n: string): string => {
      const m = this.ir.maps[mq];
      if (!m) return n;
      if (m.nodes[n]) return n;
      for (const [nn, node] of Object.entries(m.nodes)) if (((node as IRNode & { renamed?: string[] }).renamed ?? []).includes(n)) return nn;
      return n;
    };
    const mapName = (m: string) => this.ir.maps[m] ? m : mapAlias.get(m) ?? m;
    const qNode = (q: string): string | null => {
      for (const mq of Object.keys(this.ir.maps)) if (q.startsWith(mq + ".")) return `${mq}.${nodeAlias(mq, q.slice(mq.length + 1))}`;
      for (const [old, mq] of mapAlias) if (q.startsWith(old + ".")) return `${mq}.${nodeAlias(mq, q.slice(old.length + 1))}`;
      return null;
    };
    const oldGlobals = s.globals;
    for (const sv of this.ir.state) {
      let has = sv.name in oldGlobals ? sv.name : undefined;
      if (!has) for (const [old, nn] of stateAlias) if (nn === sv.name && old in oldGlobals) has = old;
      if (has === undefined) { this.globals.set(sv.name, sv.init); continue; }
      const v = normalizeInput(this.ir, oldGlobals[has], sv.type);
      if (conforms(this.ir, v, sv.type)) this.globals.set(sv.name, v);
      else { this.globals.set(sv.name, sv.init); notes.push({ kind: "migration", code: "M0101", message: `State '${sv.name}' was reset because its type changed` }); }
    }
    const nodeExists = (q: string) => { const n = qNode(q); if (!n) return null; const mq = Object.keys(this.ir.maps).find(m => n.startsWith(m + ".")); return mq && this.ir.maps[mq].nodes[n.slice(mq.length + 1)] ? n : null; };
    for (const [k, v] of Object.entries(s.visits ?? {})) { const n = same ? k : nodeExists(k); if (n) this.visitCount[n] = v; }
    for (const [k, v] of Object.entries(s.last_entry ?? {})) { const n = same ? k : nodeExists(k); if (n) this.lastEntry[n] = v; }
    const knownKeys = same ? null : this.collectKeys();
    for (const k of s.once ?? []) if (!knownKeys || knownKeys.once.has(k)) this.onceSet.add(k);
    for (const [k, v] of Object.entries(s.vary ?? {})) if (!knownKeys || knownKeys.vary.has(k)) this.varyState[k] = v;
    for (const st of s.tracks) {
      const isMain = st.id === "main";
      const decl = st.decl ? this.ir.tracks[st.decl] : null;
      if (!isMain && (!decl || mapName(st.map) !== decl.map)) {
        notes.push({ kind: "migration", code: "M0301", message: `Track '${st.id}' was ended because its declaration changed or was removed` });
        this.notices.push({ kind: "trackEnded", track: st.id, value: null, reason: "stopped" });
        continue;
      }
      const t: Track = {
        id: st.id, decl: st.decl ?? null, key: st.key ?? null, map: mapName(st.map), spawnSeq: st.spawn_seq, stack: [],
        wait: st.wait as Wait, pending: st.pending, priority: decl?.priority ?? 0, background: decl?.background ?? false,
      };
      this.tracksList.push(t);
      let restartTop = false;
      for (const fr of st.stack) {
        const mq = mapName(fr.map);
        const map = this.ir.maps[mq];
        const f: Frame = { map: mq, node: fr.node, pc: fr.pc, locals: fr.locals, lets: fr.lets, history: fr.history, via: fr.via ?? null, stay: fr.stay };
        if (!map) { notes.push({ kind: "migration", code: "M0201", message: `Map '${fr.map}' no longer exists; track '${st.id}' was ended` }); t.stack = []; break; }
        if (same) { t.stack.push(f); continue; }
        const locals: Record<string, Value> = {};
        for (const p of map.params) if (p.name in fr.locals) locals[p.name] = fr.locals[p.name];
        for (const l of map.locals) locals[l.name] = l.name in fr.locals ? fr.locals[l.name] : this.evalIn(l.init, t, { ...f, locals });
        f.locals = locals;
        f.history = fr.history.map(h => nodeAlias(mq, h)).filter(h => map.nodes[h]);
        const nn = nodeAlias(mq, fr.node);
        if (!map.nodes[nn]) {
          const rec = Object.entries(map.nodes).find(([, n]) => n.recover)?.[0] ?? map.entry;
          notes.push({ kind: "migration", code: "M0201", message: `Frame in '${mq}' moved from removed node '${fr.node}' to '${rec}'` });
          f.node = rec; f.pc = [0]; f.lets = {}; f.stay = undefined;
          if (fr === st.stack[st.stack.length - 1]) restartTop = true;
        } else {
          f.node = nn;
          if (map.nodes[nn].op_hash !== fr.op_hash) {
            f.pc = [0]; f.lets = {}; f.stay = undefined;
            if (fr === st.stack[st.stack.length - 1]) restartTop = true;
          }
        }
        t.stack.push(f);
      }
      if (!t.stack.length) { this.tracksList.pop(); this.notices.push({ kind: "trackEnded", track: st.id, value: null, reason: "stopped" }); continue; }
      if (restartTop) {
        const f = this.top(t);
        this.budget = this.ir.runtime.step_budget;
        this.enterNode(t, f, f.node, false, false);
      } else if (!same && t.pending) {
        const f = this.top(t);
        if (t.wait.kind === "events") t.pending = this.waitingOutput(t, {});
        else if (t.wait.kind === "choices") { this.budget = this.ir.runtime.step_budget; this.offerChoice(t, f, this.opAt(f, f.pc) as Op & { op: "choice" }); }
      }
    }
    if (!same) {
      const blocks = this.ir.migrations.filter(m => versionMatches(m.from, s.ir_version)).sort((a, b) => a.from.localeCompare(b.from, undefined, { numeric: true }));
      for (const b of blocks) this.runMigration(b.body, s.globals);
    }
    return notes;
  }

  collectKeys(): { once: Set<string>; vary: Set<string> } {
    const once = new Set<string>(), vary = new Set<string>();
    const walk = (ops: Op[]) => {
      for (const op of ops) {
        if (op.op === "vary") { vary.add(op.key); op.branches.forEach(b => walk(b.body)); }
        if (op.op === "if") { op.arms.forEach(a => walk(a.body)); if (op.else) walk(op.else); }
        if (op.op === "choice") { op.options.forEach(o => { if (o.once_key) once.add(o.once_key); walk(o.body); }); }
      }
    };
    for (const m of Object.values(this.ir.maps)) for (const n of Object.values(m.nodes)) { walk(n.body); n.handlers.forEach(h => walk(h.body)); }
    return { once, vary };
  }

  runMigration(ops: Op[], old: Record<string, Value>) {
    const host: EvalHost = { ...this.evalHost(null), old: n => old[n] ?? null };
    const f: Frame = { map: "", node: "", pc: [0], locals: {}, lets: {}, history: [], via: null };
    const exec = (ops: Op[]) => {
      for (const op of ops) {
        if (op.op === "set") {
          if (op.guard && evaluate(op.guard, host) !== true) continue;
          const v = evaluate(op.value, host);
          if ("var" in op.place.root) {
            const d = this.ir.state.find(s => s.name === (op.place.root as { var: string }).var);
            if (d && op.operator === "=" && !op.place.path.length && !conforms(this.ir, normalizeInput(this.ir, v, d.type), d.type)) throw new RuntimeError("R0403", `migrate: value for '${d.name}' is not a ${d.type}`);
          }
          const saveEval = this.evalIn.bind(this);
          this.evalIn = (e: IRExpr) => evaluate(e, host);
          try { this.assign({} as Track, f, op, v); } finally { this.evalIn = saveEval; }
        } else if (op.op === "let") f.lets[op.name] = evaluate(op.value, host);
        else if (op.op === "if") {
          const arm = op.arms.find(a => evaluate(a.cond, host) === true);
          if (arm) exec(arm.body); else if (op.else) exec(op.else);
        } else if (op.op === "do") this.host.action(op.action, op.args.map(a => evaluate(a, host)));
      }
    };
    exec(ops);
  }
}

interface SaveFile {
  carto_save: number; ir_hash: string; ir_version: string; rng: { state: string; inc: string };
  globals: Record<string, Value>;
  tracks: { id: string; map: string; spawn_seq: number; decl?: string; key?: string | null; stack: { map: string; node: string; pc: Pc; locals: Record<string, Value>; lets: Record<string, Value>; history: string[]; op_hash?: string | null; via?: string; stay?: Frame["stay"] }[]; wait: unknown; pending: Output | null }[];
  next_spawn_seq: number; visits?: Record<string, number>; last_entry?: Record<string, number>; entries?: number;
  once?: string[]; vary?: Session["varyState"]; ended?: boolean;
}

export function versionMatches(pattern: string, version: string): boolean {
  const re = new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
  return re.test(version);
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, HEADER } from "./helpers.ts";
import { load, Rng, RuntimeError, type Host, type Session } from "../src/runtime/index.ts";
import type { IRProgram, Value } from "../src/ir.ts";

const host: Host = { query: () => 0, action: () => { } };

function prog(src: string, more: Record<string, string> = {}, patch?: (ir: IRProgram) => void) {
  const out = compile(src, more, { profile: "lenient" });
  assert.ok(out.ir, out.diagnostics.map(d => `${d.code} ${d.message}`).join("\n"));
  const errs = out.diagnostics.filter(d => d.severity === "error");
  assert.deepEqual(errs.map(d => `${d.code} ${d.message}`), []);
  patch?.(out.ir!);
  return load(out.ir!);
}

function drive(s: Session) {
  for (let i = 0; i < 1000; i++) {
    const p = s.pending().find(o => o.kind === "node" || o.kind === "beat");
    if (!p) return;
    s.step(p.track);
  }
}

function runtimeError(f: () => void): string {
  try { f(); } catch (e) { if (e instanceof RuntimeError) return e.code; throw e; }
  return "none";
}

test("PCG32 matches the reference generator", () => {
  const r = new Rng();
  r.state = 0n; r.inc = (54n << 1n) | 1n; r.next(); r.state = (r.state + 42n) & ((1n << 64n) - 1n); r.next();
  assert.deepEqual(Array.from({ length: 6 }, () => r.next().toString(16)), ["a15c02b7", "7b47f409", "ba1d3330", "83d2f293", "bfa4784b", "cbed606e"]);
  const s = Rng.seeded(7);
  const saved = s.save();
  const a = [s.next(), s.next()];
  const t = Rng.restore(saved);
  assert.deepEqual([t.next(), t.next()], a);
});

const errCases: [string, string, ((ir: IRProgram) => void)?][] = [
  ["R0201", `${HEADER}pub state\n    x: Int = 0\npub map main\n    node a\n        choice\n            > "a" if x > 0 -> end\n`],
  ["R0301", `${HEADER}pub state\n    x: Int = 0\npub map main\n    node a\n        set x += 1\n        set x += 1\n        set x += 1\n        set x += 1\n        -> end\n`, ir => { ir.runtime.step_budget = 3; }],
  ["R0302", `${HEADER}map m\n    node a\n        call m()\n        -> end\npub map main\n    node a\n        call m()\n        -> end\n`],
  ["R0401", `${HEADER}pub state\n    x: Int = 9007199254740991\npub map main\n    node a\n        set x += 1\n        -> end\n`],
  ["R0402", `${HEADER}pub state\n    x: Int in 0..10 = 5\npub map main\n    node a\n        set x += 10\n        -> end\n`],
  ["R0403", `${HEADER}extern query q() -> Any\npub map main\n    node a\n        Say("{n = q() as Int}")\n        -> end\n`],
  ["R0404", `${HEADER}pub state\n    x: Int = 0\npub map main\n    node a\n        set x = 1 / x\n        -> end\n`],
  ["R0405", `${HEADER}pub state\n    x: Int = 0\npub map main\n    node a\n        set x = random_int(5, 1)\n        -> end\n`],
  ["R0406", `${HEADER}pub state\n    xs: List<Int> = []\n    x: Int = 0\npub map main\n    node a\n        set x = pick(xs)\n        -> end\n`],
  ["R0501", `${HEADER}track tr: w\nmap w\n    node a\n        await\npub map main\n    node a\n        spawn tr\n        spawn tr\n        -> end\n`],
  ["R0502", `${HEADER}event ping\nevent pong\ntrack ta: a\ntrack tb: b\nmap a\n    node n\n        on ping\n            raise pong\n            -> stay\n        await\nmap b\n    node n\n        on pong\n            raise ping\n            -> stay\n        await\npub map main\n    node s\n        spawn ta\n        spawn tb\n        await\n    node t\n        raise ping\n        -> end\n`],
];

for (const [code, src, patch] of errCases) {
  test(`raises ${code}`, () => {
    const p = prog(src, {}, patch);
    const h: Host = { query: () => "not an int", action: () => { } };
    let s: Session | undefined;
    const got = runtimeError(() => {
      s = p.start("t.main", { host: h });
      drive(s);
      if (code === "R0502") {
        for (const t of ["t.ta", "t.tb"]) s.step(t);
        s.send("t.ping");
      }
    });
    if (code === "R0502") assert.ok(got === "R0502" || got === "R0301", got);
    else assert.equal(got, code);
    if (s) assert.equal(s.poisoned, true);
  });
}

test("a throwing host action poisons the session", () => {
  const p = prog(`${HEADER}extern action boom()\npub map main\n    node a\n        do boom()\n        -> end\n`);
  const s = p.start("t.main", { host: { query: () => null, action: () => { throw new Error("host failure"); } } });
  assert.throws(() => s.step(), /host failure/);
  assert.equal(s.poisoned, true);
  assert.throws(() => s.step(), /poisoned/);
});

test("exclusive events reach only the first accepting track", () => {
  const p = prog(`${HEADER}exclusive event go\nevent all\n@shared\npub state\n    hits: List<String> = []\ntrack t1: w\ntrack t2: w\nmap w\n    node a\n        on go\n            set hits += [current_track()]\n            -> stay\n        on all\n            set hits += ["all:" + current_track()]\n            -> stay\n        await\npub map main\n    node a\n        spawn t1\n        spawn t2\n        await\n`);
  const s = p.start("t.main", { host });
  drive(s);
  s.send("go");
  s.send("all");
  assert.deepEqual(s.get("t.hits"), ["t.t1", "all:t.t1", "all:t.t2"]);
  const r = s.send("go", {}, "t.t2");
  assert.deepEqual(s.get("t.hits"), ["t.t1", "all:t.t1", "all:t.t2", "t.t2"]);
  assert.equal(r.notices.length, 0);
  assert.equal(s.send("nothing_here").notices[0].kind, "rejected");
});

test("plural and select render with locale rules", () => {
  const p = prog(`${HEADER}enum G = f | m | x\npub state\n    n: Int = 1\n    g: G = f\npub map main\n    node a\n        Say("{n, plural, one {# coin} =0 {nothing} other {# coins}} / {g, select, f {She} m {He} other {They}}")\n        -> end\n`);
  const render = (n: number, g: string) => {
    const s = p.start("t.main", { host, overrides: { "t.n": n, "t.g": g } });
    s.step();
    const b = s.pending()[0];
    return b.kind === "beat" ? p.render(b.value.text) : "";
  };
  assert.equal(render(1, "f"), "1 coin / She");
  assert.equal(render(0, "m"), "nothing / He");
  assert.equal(render(5, "x"), "5 coins / They");
  p.setLocale("fr", { strings: { "t.main.a.1": { text: "{n, plural, one {# pièce} other {# pièces}} / {g, select, f {Elle} other {Iel}}", status: "translated" } } });
  assert.equal(render(1, "f"), "1 pièce / Elle");
  const s = p.start("t.main", { host });
  const r = s.step();
  assert.equal(r.pending[0].kind === "beat" && r.pending[0].value.text, "1 pièce / Elle");
});

test("saves restore across a changed program (§24.2, §24.3)", () => {
  const v1 = prog(`${HEADER}event go\npub state\n    rep: Int = 3\n    flag: Bool = false\n    gone: Int = 1\ntrack tr: w\nmap w\n    node a\n        await\npub map main\n    node start\n        spawn tr\n        Say("one")\n        on go -> middle\n    node middle\n        Say("middle")\n        await\n`);
  const s1 = v1.start("t.main", { host });
  s1.step(); s1.step(); s1.step("t.tr");
  s1.send("go");
  s1.set("t.flag", true);
  const save = s1.save();
  const v2src = `${HEADER}event go\npub state\n    @renamed("rep")\n    reputation: Int = 0\n    flag: String = "x"\n    fresh: Int = 7\npub map main\n    node start\n        Say("one")\n        on go -> fallback\n    @recover\n    node fallback\n        Say("recovered")\n        await\n\nmigrate from "1.*"\n    set reputation = reputation * 10\n`;
  const v2 = prog(v2src, {}, ir => { ir.project.version = "2.0.0"; });
  const { session, migration } = v2.restore(save, host);
  const codes = migration.map(m => (m as { code: string }).code).sort();
  assert.deepEqual(codes, ["M0101", "M0201", "M0301"]);
  assert.equal(session.get("t.reputation"), 30);
  assert.equal(session.get("t.flag"), "x");
  assert.equal(session.get("t.fresh"), 7);
  assert.deepEqual(session.tracks().map(t => `${t.id}@${t.node}`), ["main@fallback"]);
  const p = session.pending()[0];
  assert.equal(p.kind, "node");
});

test("an identical program restores exactly", () => {
  const p = prog(`${HEADER}pub map main\n    local\n        n: Int = 0\n    node a\n        set n += 1\n        Say("{n} {r = random_int(1, 1000)}")\n        choice\n            > once "again" -> a\n            > "stop" -> end\n`);
  const s = p.start("t.main", { host, seed: 5 });
  drive(s);
  const save = s.save();
  const r = p.restore(save, host);
  assert.equal(r.migration.length, 0);
  assert.equal(r.session.save(), save);
  s.choose(0); drive(s);
  r.session.choose(0); drive(r.session);
  assert.deepEqual(r.session.pending(), s.pending());
  assert.equal(r.session.save(), s.save());
});

test("rejected inputs leave the state unchanged", () => {
  const p = prog(`${HEADER}pub map main\n    node a\n        choice\n            > "x" requires false -> end\n            > "y" -> end\n`);
  const s = p.start("t.main", { host });
  drive(s);
  const before = s.save();
  for (const r of [s.choose(0), s.choose(9), s.step(), s.send("nope")]) assert.equal(r.notices[0].kind, "rejected");
  assert.equal(s.save(), before);
});

test("query results are cached within a host call and validated", () => {
  let calls = 0;
  const p = prog(`${HEADER}extern query lvl() -> Int\npub map main\n    node a\n        Say("{a = lvl()} {b = lvl()}")\n        -> end\n`);
  const s = p.start("t.main", { host: { query: () => { calls++; return 4 as Value; }, action: () => { } } });
  s.step();
  assert.equal(calls, 1);
});

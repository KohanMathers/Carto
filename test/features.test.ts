import { test } from "node:test";
import assert from "node:assert/strict";
import { compile, HEADER, project } from "./helpers.ts";
import { load, type Host, type Session, type Output } from "../src/runtime/index.ts";
import { compileProject } from "../src/compiler/project.ts";
import { runTests } from "../src/tools/testrunner.ts";
import { format } from "../src/tools/fmt.ts";
import { codegen } from "../src/tools/codegen.ts";
import { renderGraph } from "../src/tools/graph.ts";
import { pinStrings } from "../src/tools/strings.ts";
import { replay } from "../src/tools/replay.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const host: Host = { query: () => 0, action: () => { } };

function run(src: string, more: Record<string, string> = {}) {
  const out = compile(src, more, { profile: "lenient" });
  const errs = out.diagnostics.filter(d => d.severity === "error");
  assert.deepEqual(errs.map(d => `${d.code} ${d.message} @${d.pos?.line}`), []);
  return load(out.ir!);
}
function texts(p: ReturnType<typeof load>, s: Session, until: (o: Output) => boolean = o => o.kind === "choices" || o.kind === "waiting"): string[] {
  const out: string[] = [];
  for (let i = 0; i < 200; i++) {
    const o = s.pending()[0];
    if (!o || until(o)) break;
    if (o.kind === "beat") out.push(p.render(o.value.text ?? o.value.label ?? ""));
    if (o.kind === "node") out.push(`@${o.node}`);
    s.step();
  }
  return out;
}

test("generic templates with fn parameters (§17.3)", () => {
  const p = run(`${HEADER}pub type Hero\n    name: Text\n    level: Int\n
pub data ann: Hero = Hero(name: "Ann", level: 3)
pub data bob: Hero = Hero(name: "Bob", level: 9)
fn hero_label(h: Hero) -> Text = "{h.name} (lv {h.level})"

pub state
    chosen: Hero? = none

template pick_one<T>(prompt: Text, a: T, b: T, label: fn(T) -> Text, into: Target)
    local
        picks: Int = 0
    node ask
        Say(prompt)
        choice
            > "{l = label(a)}"
                set picks += 1
                -> into
            > "{l = label(b)}"
                set picks += 1
                -> into

pub map main
    use pick_one<Hero> as who(prompt: "Choose", a: ann, b: bob, label: hero_label, into: done)
    use pick_one as again(prompt: "Again", a: ann, b: bob, label: |h| h.name, into: done)
    node start
        -> who
    node done
        Say("{n = visits(who.ask)}")
        -> end
`);
  const s = p.start("t.main", { host });
  assert.deepEqual(texts(p, s), ["@start", "@who.ask", "Choose"]);
  const c = s.pending()[0];
  assert.ok(c.kind === "choices");
  assert.deepEqual(c.options.map(o => p.render(o.label)), ["Ann (lv 3)", "Bob (lv 9)"]);
  s.choose(1);
  assert.deepEqual(texts(p, s), ["@done", "1"]);
  assert.deepEqual(p.ir.maps["t.main"].locals.map(l => l.name), ["who.picks", "again.picks"]);
});

test("@choice payload types (§14.2)", () => {
  const p = run(`${HEADER}enum Tone = neutral | hostile
@choice(label)
pub type Opt
    label: Text
    icon: String?
    tone: Tone = neutral

pub map main
    node a
        choice
            > (icon: "sword", tone: hostile) "Draw." -> end
            > "Talk." -> end
`);
  const s = p.start("t.main", { host });
  s.step();
  const c = s.pending()[0];
  assert.ok(c.kind === "choices");
  assert.equal(c.options[0].payload?.icon, "sword");
  assert.deepEqual(c.options[0].payload?.tone, { $enum: "t.Tone", v: "hostile" });
  assert.equal(c.options[1].payload?.icon, null);
});

test("generic records, tables, sequential maps, @entry jumps and vary once", () => {
  const p = run(`${HEADER}pub type Pair<A, B>
    first: A
    second: B

pub type Item
    id: String
    name: Text
    price: Int

pub table items: Item
    | id    | name    | price |
    | apple | "Apple" | 2     |
    | pear  | "Pear"  | 3     |

pub state
    p: Pair<Int, String> = Pair(first: 1, second: "x")
    total: Int = 0

@sequential
map intro
    node one
        Say("one {n = p.first} {s = p.second} {items.pear.id}")
    @entry
    node two
        vary once
            - Say("two-once")
        set total = items.apple.price + items["pear"].price + len(items)

pub map main
    node a
        call intro()
        -> intro.two
`);
  const s = p.start("t.main", { host });
  assert.deepEqual(texts(p, s, () => false), ["@a", "@one", "one 1 x pear", "@two", "two-once", "@two"]);
  assert.equal(s.get("t.total"), 7);
  assert.equal(s.ended, true);
});

test("the test runner reports failures", () => {
  const root = project({
    "t.carto": `${HEADER}pub state\n    x: Int = 1\npub map main\n    node a\n        Say("hello")\n        choice\n            > "go" -> end\n`,
    "tests/t.carto": `import t.{main, x, Say}\n\ntest "passes"\n    start main\n    expect beat Say(text: "hel*")\n    expect x == 1\n    choose "go"\n    expect ended\n\ntest "fails on state"\n    start main\n    expect x == 2\n\ntest "fails on beat"\n    start main\n    expect beat Say(text: "bye")\n\ntest "fails on missing option"\n    start main\n    choose "nope"\n`,
  });
  const out = compileProject(root, { includeTests: true });
  assert.ok(out.ir);
  const { results } = runTests(out.ir!, out.tests);
  assert.deepEqual(results.map(r => r.ok), [true, false, false, false]);
  assert.match(results[1].message!, /1 == 2/);
  assert.match(results[2].message!, /No matching Say beat/);
  assert.match(results[3].message!, /No option matches "nope"/);
});

test("fmt is idempotent and aligns tables", () => {
  const src = "pub type  T\n  a: Int\n\n\n\npub table t: T\n  | id | a |\n  | long_id | 100 |\n";
  const a = format(src);
  assert.equal(format(a), a);
  assert.match(a, /\n {4}\| id {6}\| a {3}\|\n {4}\| long_id \| 100 \|\n$/);
  assert.ok(!a.includes("\n\n\n"));
});

test("fmt normalizes token spacing without changing meaning", () => {
  const messy = [
    "@say( speaker,text )",
    "pub type L<A,B>",
    "    speaker : String",
    "    text: Text",
    "    xs:List<Map<String,Int>>?=none",
    "pub enum E = a|b | c",
    "pub map main( d:Int )->Int?",
    "    node a",
    "        greta(happy,#whisper):\"Hi {x}\" if x>-1 #act=2 ~p.1  // note",
    "        set cs+=[\"docs\"] if v [ \"docs\" ]==\"true\" else []",
    "        use pick_one<Hero> as who( label:|h|h.name , into:done )",
    "        vary random",
    "            -(3) greta:\"x\"",
    "        branch",
    "            x>1->b",
    "            else->c",
    "        choice",
    "            >once  \"Who?\"->about",
    "",
  ].join("\n");
  const a = format(messy);
  assert.equal(format(a), a);
  assert.deepEqual(a.split("\n"), [
    "@say(speaker, text)",
    "pub type L<A, B>",
    "    speaker: String",
    "    text: Text",
    "    xs: List<Map<String, Int>>? = none",
    "pub enum E = a | b | c",
    "pub map main(d: Int) -> Int?",
    "    node a",
    "        greta (happy, #whisper): \"Hi {x}\" if x > -1 #act=2 ~p.1  // note",
    "        set cs += [\"docs\"] if v[\"docs\"] == \"true\" else []",
    "        use pick_one<Hero> as who(label: |h| h.name, into: done)",
    "        vary random",
    "            - (3) greta: \"x\"",
    "        branch",
    "            x > 1 -> b",
    "            else  -> c",
    "        choice",
    "            > once \"Who?\" -> about",
    "",
  ]);
});

test("codegen, graph and strings pin", () => {
  const root = project({ "t.carto": `${HEADER}event go\npub map main\n    node a\n        Say("hi")\n        choice\n            > "x" -> b\n            > "y" -> end\n    node b\n        on go -> end\n` });
  const out = compileProject(root);
  assert.ok(out.ok, out.diagnostics.map(d => d.message).join());
  for (const lang of ["ts", "cs", "rs", "gd", "lua"]) assert.ok(codegen(out.ir!, lang).length > 100, lang);
  assert.match(codegen(out.ir!, "ts"), /export interface Say \{/);
  assert.match(renderGraph(out.ir!, "t.main", "dot"), /"a" -> "b" \[label="x"\]/);
  assert.match(renderGraph(out.ir!, "t.main", "mermaid"), /flowchart LR/);
  assert.match(renderGraph(out.ir!, "t.main", "svg"), /^<svg/);
  assert.equal(pinStrings(out), 3);
  const src = readFileSync(join(root, "src/t.carto"), "utf8");
  assert.match(src, /Say\("hi"\) ~t\.main\.a\.1/);
  assert.match(src, /> "x" ~t\.main\.a\.2 -> b/);
  const again = compileProject(root);
  assert.ok(again.ok);
  assert.deepEqual(Object.keys(again.ir!.strings).sort(), Object.keys(out.ir!.strings).sort());
});

test("replay detects divergence after a content change", () => {
  const root = project({ "t.carto": `${HEADER}pub map main\n    node a\n        Say("v1")\n        choice\n            > "x" -> end\n` });
  const p = load(compileProject(root).ir!);
  const s = p.start("t.main", { host, record: true });
  s.step(); s.step(); s.choose(0);
  const log = JSON.parse(JSON.stringify(s.replayLog()));
  assert.ok(replay(p.ir, log).ok);
  const root2 = project({ "t.carto": `${HEADER}pub map main\n    node a\n        Say("v1")\n        Say("v2")\n        choice\n            > "x" -> end\n` });
  const r = replay(compileProject(root2).ir!, log);
  assert.equal(r.ok, false);
  assert.match(r.report.join("\n"), /diverged/);
});

test("rename updates references everywhere and writes @renamed so old saves restore", async () => {
  const { cpSync, mkdtempSync, writeFileSync: wf } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { rename, applyEdits } = await import("../src/tools/rename.ts");
  const root = mkdtempSync(join(tmpdir(), "carto-rename-"));
  cpSync("examples/tavern", root, { recursive: true, filter: p => !p.includes("/build") && !p.endsWith("carto.lock") });
  const before = compileProject(root, { includeTests: true });
  assert.ok(before.ok);
  const s0 = load(before.ir!).start("game.tavern.tavern", { host: { query: () => 0, action: () => { } } });
  s0.step(); s0.step(); s0.step(); s0.step(); s0.step();
  s0.choose(1);
  const save = s0.save();
  const tavern = join(root, "src/game/tavern.carto");
  const doRename = (find: string, offset: number, newName: string) => {
    const out = compileProject(root, { includeTests: true });
    const lines = readFileSync(tavern, "utf8").split("\n");
    const ln = lines.findIndex(l => l.includes(find));
    const r = rename(out, tavern, ln + 1, lines[ln].indexOf(find) + offset + 1, newName);
    assert.equal(r.error, undefined);
    for (const [f, es] of r.edits) wf(f, applyEdits(readFileSync(f, "utf8"), es));
    return r;
  };
  doRename("-> about", 3, "bio");
  doRename("gold: Int", 0, "coins");
  const r = doRename("pub map tavern", 8, "inn");
  assert.ok([...r.edits.keys()].some(f => f.endsWith("carto.toml")));
  const src = readFileSync(tavern, "utf8");
  assert.match(src, /@renamed\("about"\)\n    node bio/);
  assert.match(src, /@renamed\("gold"\)\n    coins: Int/);
  assert.match(src, /@renamed\("tavern"\)\npub map inn/);
  assert.match(src, /> once "Who are you\?" -> bio/);
  assert.match(readFileSync(join(root, "tests/tavern.carto"), "utf8"), /expect coins == 15/);
  const after = compileProject(root, { includeTests: true });
  assert.deepEqual(after.diagnostics.filter(d => d.severity === "error").map(d => d.message), []);
  assert.ok(runTests(after.ir!, after.tests).results.every(t => t.ok));
  const { session, migration } = load(after.ir!).restore(save, { query: () => 0, action: () => { } });
  assert.deepEqual(migration, []);
  assert.deepEqual(session.tracks().map(t => `${t.map}.${t.node}`), ["game.tavern.inn.bio"]);
  assert.equal(session.get("game.tavern.coins"), 20);
});

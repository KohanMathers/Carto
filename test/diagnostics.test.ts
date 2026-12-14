import { test } from "node:test";
import assert from "node:assert/strict";
import { codes, compile, HEADER } from "./helpers.ts";

const H = HEADER;
const ok = (body: string) => `${H}pub map main\n${body}`;

const cases: [string, string, Record<string, string>?][] = [
  ["E0001", ok("    node a\n        -> \n")],
  ["E0002", ok("    node a\n\t    -> end\n")],
  ["E0003", ok("    node a\n        Say(\"x\")\n      -> end\n")],
  ["E0010", ok("    node a\n        Say(\"{nope}\")\n        -> end\n")],
  ["E0011", `${H}pub type Say\n    x: Int\npub map main\n    node a\n        -> end\n`],
  ["E0012", `${H}pub state\n    x: Int = 1\npub map main\n    node a\n        let x = 2\n        -> end\n`],
  ["E0020", `${H}pub state\n    x: Int = "no"\npub map main\n    node a\n        -> end\n`],
  ["E0021", `${H}pub type P\n    a: Int\npub map main\n    node a\n        P()\n        -> end\n`],
  ["E0022", ok("    node a\n        Say(text: \"x\", nope: 1)\n        -> end\n")],
  ["E0024", `${H}enum A = red | blue\nenum B = red | green\npub map main\n    node a\n        if red == red\n            -> end\n        -> end\n`],
  ["E0025", `${H}@say(s, t)\npub type L1\n    s: String\n    t: Text\n@say(s, t)\npub type L2\n    s: String\n    t: Text\nconst who = "x"\npub map main\n    node a\n        who: "hi"\n        -> end\n`],
  ["E0026", ok("    node a\n        Say(\"x\") if 1\n        -> end\n")],
  ["E0027", `${H}pub state\n    x: Int? = none\npub map main\n    node a\n        Say("{n = x + 1}")\n        -> end\n`],
  ["E0030", `${H}const C = 1\npub map main\n    node a\n        set C = 2\n        -> end\n`],
  ["E0031", `import u.{x}\n${H}pub map main\n    node a\n        set x = 2\n        -> end\n`, { "u.carto": "pub state\n    x: Int = 1\n" }],
  ["E0040", `${H}pub state\n    x: Int = 1\nconst C = x + 1\npub map main\n    node a\n        Say("{C}")\n        -> end\n`],
  ["E0041", `${H}fn f(n: Int) -> Int = g(n)\nfn g(n: Int) -> Int = f(n)\npub map main\n    node a\n        Say("{n = f(1)}")\n        -> end\n`],
  ["E0051", `${H}pub map main\n    node a: Say\n        Say("x")\n        text = "y"\n        -> end\n`],
  ["E0101", `module wrong\n${H}pub map main\n    node a\n        -> end\n`],
  ["E0103", `${H}const A: Int = B\nconst B: Int = A\npub map main\n    node a\n        Say("{A}")\n        -> end\n`],
  ["E0301", ok("    node a\n        Say(\"x\")\n")],
  ["E0303", ok("    node a\n        -> nowhere\n")],
  ["E0304", `${H}pub map main\n    node a\n        -> other.inner\nmap other\n    node first\n        -> inner\n    node inner\n        -> end\n`],
  ["E0305", ok("    node a\n        -> next\n")],
  ["E0306", ok("    node a\n        branch\n            true -> a\n")],
  ["E0307", ok("    node a\n        -> stay\n")],
  ["E0310", ok("    node a\n        -> end\n    node b\n        -> end\n")],
  ["E0311", ok("    node a\n        -> end\nmap orphan\n    node a\n        -> end\n")],
  ["E0312", `${H}event e\npub map main\n    node a\n        -> b\n    node b\n        on e -> b\n`],
  ["E0313", ok("    node a\n        -> b\n    node b\n        -> a\n")],
  ["W0314", `${H}pub state\n    x: Int = 0\npub map main\n    node a\n        if x > 0\n            -> b\n        -> end\n    node b\n        if x > 1\n            -> a\n        -> end\n`],
  ["E0401", `${H}template t()\n    use t as again()\n    node n\n        -> end\npub map main\n    use t as x()\n    node a\n        -> x\n`],
  ["E0801", ok("    node a\n        spawn nope\n        -> end\n")],
  ["E0802", `${H}track tr: main\npub map main\n    node a\n        join tr\n        -> end\n`],
  ["E0803", `${H}track tr: w\nmap w\n    node a\n        stop tr\n        -> end\npub map main\n    node a\n        spawn tr\n        -> end\n`],
  ["E0804", `${H}@background\ntrack tr: w\nmap w\n    node a\n        choice\n            > "x" -> end\npub map main\n    node a\n        spawn tr\n        -> end\n`],
  ["E0805", `${H}track tr[String]: w\nmap w\n    node a\n        -> end\npub map main\n    node a\n        spawn tr\n        -> end\n`],
  ["E0601", ok("    node a\n        Say(\"x\") ~dup\n        Say(\"y\") ~dup\n        -> end\n")],
  ["E0602", `${H}pub state\n    xs: List<Int> = []\npub map main\n    node a\n        Say("{xs}")\n        -> end\n`],
  ["W0102", `import u\n${H}pub map main\n    node a\n        -> end\n`, { "u.carto": "pub const X = 1\n" }],
  ["W0203", `${H}pub state\n    x: Int = 0\npub map main\n    node a\n        choice\n            > "a" if x > 1 -> end\n            > once "b" -> end\n`],
  ["W0204", ok("    node a\n        choice\n            > once \"a\" -> end\n            > \"b\" -> end\n")],
  ["W0302", ok("    node a\n        -> end\n        Say(\"never\")\n")],
  ["W0701", `${H}state\n    x: Int = 0\npub map main\n    node a\n        set x = 1\n        -> end\n`],
  ["W0702", `${H}pub state\n    x: Int = 0\npub map main\n    node a\n        Say("{x}")\n        -> end\n`],
  ["W0703", ok("    node a\n        if 1 > 2\n            -> end\n        -> end\n")],
  ["W0704", `${H}map m -> Int\n    node a\n        -> end(1)\npub map main\n    node a\n        let r = call m()\n        -> end\n`],
  ["W0801", `${H}pub state\n    x: Int = 0\ntrack tr: w\nmap w\n    node a\n        set x += 1\n        -> end\npub map main\n    node a\n        set x += 1\n        spawn tr\n        Say("{x}")\n        -> end\n`],
  ["W0802", `${H}track tr: w\nmap w\n    node a\n        -> end\npub map main\n    node a\n        -> end\n`],
  ["W0803", ok("    node a\n        when 1 > 0 -> end\n        await\n")],
  ["W0901", `${H}pub type bad_name\n    x: Int\npub map main\n    node a\n        -> end\n`],
];

for (const [code, src, more] of cases) {
  test(`reports ${code}`, () => {
    const got = codes(src, more ?? {});
    assert.ok(got.includes(code), `expected ${code}, got [${got.join(", ")}]`);
  });
}

test("the spec's tavern example compiles cleanly", () => {
  const out = compile(`
import cast.{Line, greta}

state
    gold: Int = 20
    knows_greta: Bool = false

pub map main
    on leave -> end

    node entry
        if knows_greta
            greta (happy): "Back again?"
        else
            greta: "Welcome, stranger."
            set knows_greta = true
        -> menu

    node menu
        choice
            > "Buy an ale (5g)" requires gold >= 5
                set gold -= 5
                greta: "Coming right up."
                -> menu
            > once "Who are you?" -> about
            > "Goodbye." -> end

    node about
        greta: "Greta. I run this place."
        -> menu

event leave
`, { "cast.carto": "pub enum Mood = neutral | happy\n@display(name)\npub type Speaker\n    name: Text\n@say(speaker, text)\npub type Line\n    speaker: Speaker\n    text: Text\n    mood: Mood = neutral\npub data greta: Speaker = Speaker(name: \"Greta\")\n" });
  assert.deepEqual(out.diagnostics.map(d => `${d.code} ${d.message}`), []);
});

test("lenient profile downgrades strict warnings", () => {
  const src = ok("    node a\n        -> end\n    node b\n        -> end\n");
  assert.equal(compile(src).ok, false);
  assert.equal(compile(src, {}, { profile: "lenient" }).ok, true);
});

test("@allow suppresses a warning", () => {
  const got = codes(`${H}@allow(W0701)\nstate\n    x: Int = 0\npub map main\n    node a\n        set x = 1\n        -> end\n`);
  assert.ok(!got.includes("W0701"), got.join(","));
});

test("unguarded node handler shadows inherited ones, so -> next on the last node is fine", () => {
  const got = codes(`${H}event next\npub map main\n    group g\n        on next -> next\n        node a\n            await\n        node b\n            on next -> end\n`);
  assert.ok(!got.includes("E0305"), got.join(","));
});

test("narrowing with != none removes E0027", () => {
  const got = codes(`${H}pub state\n    x: Int? = none\npub map main\n    node a\n        if x != none\n            Say("{n = x + 1}")\n        Say("{n = (x ?? 0) + 1}")\n        -> end\n`);
  assert.ok(!got.includes("E0027"), got.join(","));
});

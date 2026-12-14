import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { tmpdir } from "node:os";
import { format } from "../src/tools/fmt.ts";
import { lex } from "../src/compiler/lexer.ts";
import { compileProject } from "../src/compiler/project.ts";
import { runTests } from "../src/tools/testrunner.ts";

const DOCS = join(import.meta.dirname, "..", "qtidocs");

function walk(d: string): string[] {
  return readdirSync(d).flatMap(f => {
    const p = join(d, f);
    if (f === "assets") return [];
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".md") ? [p] : [];
  });
}
const pages = walk(DOCS);
const urlOf = (file: string) => "/" + relative(DOCS, file).replace(/\.md$/, "").replace(/(^|\/)index$/, "");
const urls = new Set(pages.map(urlOf).map(u => (u === "/" ? "/" : u.replace(/\/$/, ""))));

function blocks(md: string, lang: string): string[] {
  return [...md.matchAll(/```(\S*)\n([\s\S]*?)```/g)].filter(m => m[1] === lang).map(m => m[2]);
}

test("every page has frontmatter with a title", () => {
  for (const p of pages) {
    const src = readFileSync(p, "utf8");
    assert.ok(src.startsWith("---\n"), `${p}: first line must be ---`);
    const fm = src.slice(4, src.indexOf("\n---\n", 4));
    assert.match(fm, /^title: .+$/m, `${p}: missing title`);
    for (const line of fm.split("\n")) assert.ok(!/^\w+: [^"'].*: /.test(line), `${p}: unquoted colon in frontmatter: ${line}`);
  }
});

test("every internal link points to a page", () => {
  for (const p of pages) {
    const src = readFileSync(p, "utf8").replace(/```[\s\S]*?```/g, "");
    for (const m of src.matchAll(/\]\((\/[^)\s#]*)\)/g)) {
      const u = m[1] === "/" ? "/" : m[1].replace(/\/$/, "");
      assert.ok(urls.has(u), `${relative(DOCS, p)}: broken link ${m[1]}`);
    }
    assert.ok(!/\]\([^)]*\.md\)/.test(src), `${p}: links must not end in .md`);
  }
});

test("every Carto block lexes, and complete modules are in canonical form", () => {
  for (const p of pages) {
    for (const b of blocks(readFileSync(p, "utf8"), "carto")) {
      if (/…|\.\.\.$|^\s*\.\.\./m.test(b)) continue;
      assert.doesNotThrow(() => lex(b, p), `${relative(DOCS, p)}: does not lex:\n${b}`);
      if (/^(module|import) /.test(b)) assert.equal(format(b), b, `${relative(DOCS, p)}: not in canonical form:\n${b}`);
    }
  }
});

function tutorialProject(pagesForSrc: string[], entries: string[], base: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "carto-docs-"));
  const files: Record<string, string> = {};
  let t = 0;
  for (const page of pagesForSrc) {
    for (const b of blocks(readFileSync(join(DOCS, page), "utf8"), "carto")) {
      const mod = /^module ([\w.]+)\n/.exec(b);
      if (mod) files[`src/${mod[1].replace(/\./g, "/")}.carto`] = b;
      else if (/^import /.test(b) && /\ntest "/.test(b)) files[`tests/t${t++}.carto`] = b;
    }
  }
  Object.assign(files, base);
  writeFileSync(join(root, "carto.toml"), `[project]\nname = "docs"\nversion = "1.0.0"\n[build]\nentries = ${JSON.stringify(entries)}\n`);
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), c); }
  const out = compileProject(root, { includeTests: true });
  assert.deepEqual(out.diagnostics.map(d => `${d.code} ${relative(root, d.pos?.file ?? "")}:${d.pos?.line} ${d.message}`), []);
  const { results } = runTests(out.ir!, out.tests);
  for (const r of results) assert.ok(r.ok, `${r.name}: ${r.message}`);
  return { files, results };
}

const example = (p: string) => readFileSync(join(import.meta.dirname, "..", "examples", "tavern", p), "utf8");

test("the dialogue tutorial's finished project compiles", () => {
  const { files } = tutorialProject(["tutorials/dialogue.md"], ["game.tavern.tavern"]);
  assert.ok(files["src/game/tavern.carto"] && files["src/game/cast.carto"] && files["src/game/items.carto"]);
});

test("the wizard tutorial's finished project compiles", () => {
  const { files } = tutorialProject(["tutorials/wizard.md"], ["setup.install.installer"]);
  assert.equal(files["src/setup/install.carto"], example("src/setup/install.carto"));
});

test("the quests tutorial compiles with the example tavern, and its test passes", () => {
  const { results } = tutorialProject(["tutorials/dialogue.md", "tutorials/quests.md"], ["game.tavern.tavern"],
    { "src/game/tavern.carto": example("src/game/tavern.carto") });
  assert.equal(results.length, 1);
});

test("the testing tutorial's tests pass against the example project", () => {
  const base: Record<string, string> = {};
  for (const f of ["game/cast", "game/items", "game/journal", "game/tavern", "game/quests/cellar", "ui", "ui/templates", "setup/install"]) base[`src/${f}.carto`] = example(`src/${f}.carto`);
  const { results } = tutorialProject(["tutorials/testing.md", "language/testing.md"], ["game.tavern.tavern", "setup.install.installer"], base);
  assert.ok(results.length >= 6);
});

test("the home page example compiles", () => {
  const md = readFileSync(join(DOCS, "index.md"), "utf8");
  const taste = blocks(md, "carto")[0];
  const root = mkdtempSync(join(tmpdir(), "carto-docs-"));
  writeFileSync(join(root, "carto.toml"), `[project]\nname = "docs"\nversion = "1.0.0"\n[build]\nentries = ["game.tavern.tavern"]\n`);
  mkdirSync(join(root, "src", "game"), { recursive: true });
  writeFileSync(join(root, "src", "game", "tavern.carto"), taste);
  writeFileSync(join(root, "src", "game", "cast.carto"), example("src/game/cast.carto"));
  const out = compileProject(root);
  assert.deepEqual(out.diagnostics.map(d => `${d.code} ${d.message}`), []);
});

test("getting started matches what `carto new` creates", async () => {
  const { main } = await import("../src/cli.ts");
  const dir = join(mkdtempSync(join(tmpdir(), "carto-docs-")), "hello");
  const log = console.log; console.log = () => { };
  try { assert.equal(await main(["new", dir]), 0); } finally { console.log = log; }
  const md = readFileSync(join(DOCS, "getting-started.md"), "utf8");
  assert.ok(blocks(md, "carto").includes(readFileSync(join(dir, "src", "main.carto"), "utf8")), "src/main.carto differs from the page");
  const toml = blocks(md, "toml")[0];
  assert.equal(toml, readFileSync(join(dir, "carto.toml"), "utf8"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixture, summary } from "./hosts/fixture.ts";
import { fixtureToLua } from "./hosts/lua/tolua.ts";
import { codegen } from "../src/tools/codegen.ts";

const { ir, fixture } = buildFixture();
const expected = summary(fixture) + "\n";
const HOSTS = join(import.meta.dirname, "hosts");

function which(...names: (string | undefined)[]): string | null {
  for (const n of names) {
    if (!n) continue;
    const flag = /lua/.test(n) ? "-v" : "--version";
    if (spawnSync(n, [flag], { stdio: "ignore" }).status === 0) return n;
  }
  return null;
}

function workdir(lang: string, template: string | null): string {
  const d = mkdtempSync(join(tmpdir(), `carto-host-${lang}-`));
  if (template) cpSync(join(HOSTS, template), d, { recursive: true });
  writeFileSync(join(d, "fixture.json"), JSON.stringify(fixture));
  return d;
}

function run(cmd: string, args: string[], cwd: string): string {
  try { return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 }); }
  catch (e) { const x = e as { stdout?: string; stderr?: string }; assert.fail(`${cmd} ${args.join(" ")} failed:\n${x.stdout ?? ""}\n${x.stderr ?? ""}`); }
}

for (const lua of [process.env.CARTO_TEST_LUA, "lua5.4", "lua5.3", "luajit", "lua"].filter((x, i, a) => x && a.indexOf(x) === i) as string[]) {
  test(`Lua host (${lua})`, { skip: which(lua) ? false : `${lua} not installed` }, () => {
    const d = workdir("lua", null);
    writeFileSync(join(d, "carto_generated.lua"), codegen(ir, "lua"));
    writeFileSync(join(d, "fixture.lua"), fixtureToLua(fixture));
    assert.equal(run(lua, [join(HOSTS, "lua", "host.lua"), d], d), expected);
  });
}

const dotnet = which(process.env.CARTO_TEST_DOTNET, "dotnet");
const hasSdk = !!dotnet && /\d/.test(spawnSync(dotnet, ["--list-sdks"], { encoding: "utf8" }).stdout ?? "");
test("C# host (.NET)", { skip: hasSdk ? false : "no .NET SDK installed" }, () => {
  const d = workdir("cs", "cs");
  writeFileSync(join(d, "CartoGenerated.cs"), codegen(ir, "cs"));
  assert.equal(run(dotnet!, ["run", "--project", d, "--", d], d), expected);
});

const cargo = which(process.env.CARTO_TEST_CARGO, "cargo");
test("Rust host (serde)", { skip: cargo ? false : "cargo not installed" }, () => {
  const d = workdir("rust", "rust");
  writeFileSync(join(d, "src", "carto_generated.rs"), codegen(ir, "rs"));
  assert.equal(run(cargo!, ["run", "--quiet", "--manifest-path", join(d, "Cargo.toml"), "--", d], d), expected);
});

const godot = which(process.env.CARTO_TEST_GODOT, "godot", "godot4");
test("GDScript host (Godot 4)", { skip: godot ? false : "godot not installed" }, () => {
  const d = workdir("godot", "godot");
  writeFileSync(join(d, "carto_generated.gd"), codegen(ir, "gd"));
  const out = run(godot!, ["--headless", "--path", d, "--script", "res://host_test.gd"], d);
  assert.equal(out.slice(out.indexOf(expected.split("\n")[0])), expected);
});

# Carto

An implementation of the Carto language (v1.0): a compiler, the TypeScript reference runtime and the `carto` toolchain.

From a checkout, Node.js ≥ 23.6 runs the TypeScript sources directly, so no build step is needed. The npm package ships compiled JavaScript and type declarations in `dist/` (built by `npm run build`, which `npm pack` runs for you) and needs Node.js ≥ 22.

```sh
npm install                      # dev tools only (TypeScript)
node bin/carto.js --help         # or: npm link, then `carto --help`
cd examples/tavern
../../bin/carto.js test --coverage
../../bin/carto.js play tavern
```

## Layout

| Path                         | Contents                                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `src/compiler/`              | lexer, parser, checker (name resolution, templates, types, lowering), graph and data-flow analysis, project/lock-file/locale handling |
| `src/runtime/`               | the runtime: `load`, `Program`, `Session`, tracks and the settle phase, saves and migration, PCG32, message formatting                |
| `src/tools/`                 | `test`, `fmt`, `graph`, `codegen`, `strings`, `explore`, `play`, `replay`, `conformance`, `lsp`                                       |
| `src/cli.ts`, `bin/carto.js` | the `carto` command                                                                                                                   |
| `carto-ir-1.schema.json`     | JSON Schema for the IR. Every generated IR in the repo validates against it.                                                          |
| `conformance/`               | runtime conformance cases: `src/`, `ir.json`, `script.json`, `expected.json`                                                          |
| `examples/tavern/`           | the §30 examples as one project (dialogue, setup wizard, background quest track) with tests                                           |
| `test/`                      | unit tests (`npm test`): every diagnostic code, runtime errors, migration, tools, codegen hosts, docs                                 |
| `qtidocs/`                   | the documentation and language specification, as a QTIDocs site                                                                       |

## Using the runtime

```ts
import { load } from "./src/runtime/index.ts";

const program = load(JSON.parse(readFileSync("build/my-game.carto.json", "utf8")));
program.setLocale("fr", JSON.parse(readFileSync("locales/fr.json", "utf8")));   // optional
const session = program.start("game.tavern.tavern", {
  seed: 42,
  host: { query: (name, args) => /* … */ 0, action: (name, args) => { /* … */ } },
});
let out = session.pending()[0];       // { kind: "node" | "beat" | "choices" | "waiting", … }
session.step(); session.choose(0); session.send("game.tavern.leave");
const save = session.save();          // canonical JSON (§24.1); program.restore(save, host)
```

Installed from npm, the same API is `import { load } from "carto/runtime"` (and `carto/compiler`).

`carto codegen --lang ts|cs|rs|gd|lua` generates host bindings: typed records and enums that decode the runtime's values (data references, `$enum` values, Text), event and data constants, an extern interface, and a dispatcher that routes the runtime's extern calls to your implementation (`makeHost`, `CartoHost.Call`, `dispatch`, `Carto.dispatch`, `make_host`).

## Commands

`new`, `check`, `build [--release]`, `test [--coverage]`, `explore MAP --depth N`, `play MAP`, `fmt [--check]`, `graph MAP --format dot|mermaid|svg`, `strings export|import|pin|stats`, `codegen --lang ts|cs|rs|gd|lua`, `replay LOG`, `lsp`, plus `conformance DIR [--generate]`.

`build` writes the IR, `carto.lock` and `locales/<source>.json`. `play` can record a replay log (`:log FILE` or `--log FILE`) for `carto replay`.

## Documentation

The documentation, including the language specification, lives on [carto.qtidocs.dev](https://carto.qtidocs.dev):

- `qtidocs/getting-started.md` and `qtidocs/tutorials/`: tutorials for dialogue, wizards, quests, localization, host integration and testing;
- `qtidocs/language/`: the language reference, which is the specification of Carto 0.2;
- `qtidocs/runtime/`: the runtime API, values, the IR format and conformance;
- `qtidocs/tooling/` and `qtidocs/reference/`: the CLI, LSP, codegen, diagnostics and grammar.

`npm test` checks the docs too (`test/docs.test.ts`): frontmatter, internal links, canonical formatting of every Carto module, and it compiles the tutorials' code and runs their tests.

## Tools in more detail

- **`fmt`** re-indents to 4 spaces and normalizes the spacing between tokens: operators, commas, calls, generics, say lines (`greta (happy): "…"`), lambdas and tags. It also aligns table pipes and the `->` of `branch` arms, and collapses blank lines. A line is only rewritten when the result lexes to exactly the same tokens, so formatting never changes meaning. Comments and string contents are untouched.
- **`lsp`** provides diagnostics, hover (doc comments and string IDs), go-to-definition, find-references and completion. **Rename** works across files, including tests and `carto.toml` entries. Renaming a node, map or state variable also writes `@renamed("old")`, so existing saves still restore. **Graph preview**: hovering a map shows its flow graph as Mermaid, a "Show graph" code lens renders `build/graphs/<map>.svg` and opens it (`window/showDocument`), and `carto/graph` returns any format on request.
- **Codegen hosts**: `test/codegen-hosts.test.ts` compiles and runs a real host program in each language against the generated bindings. The fixture is every record the runtime emits while playing the tavern example, plus every extern call. Each host must decode all of it and print the same summary. Lua (5.4, LuaJIT) runs here. The C# (.NET 8), Rust (serde) and GDScript (Godot 4) hosts run when their toolchains are installed (or pointed to with `CARTO_TEST_DOTNET`, `CARTO_TEST_CARGO`, `CARTO_TEST_GODOT`). Otherwise they are skipped and reported as such.

## Tests

```sh
npm test                                   # unit tests
node bin/carto.js conformance conformance  # runtime conformance suite
npx tsc -p .                               # type-check
(cd examples/tavern && ../../bin/carto.js test)
```

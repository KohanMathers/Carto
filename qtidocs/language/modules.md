---
title: Projects and modules
description: The carto.toml manifest, modules, imports and visibility.
order: 2
---

# Projects and modules

## The project manifest

A project is a directory that contains `carto.toml`:

```toml
[project]
name = "my-game"
version = "0.3.0"
src = "src"            # module root

[build]
out = "build/my-game.carto.json"
entries = ["game.tavern.tavern", "setup.install.installer"]
profile = "strict"         # "strict" (default) | "lenient"

[locales]
source = "en"
targets = ["fr", "de", "ja"]
dir = "locales"

[runtime]
max_call_depth = 64
step_budget = 10000     # max ops per host call before a runtime error
settle_rounds = 32        # max rounds of the settle phase
max_tracks = 256       # max live tracks per session

[test]
dir     = "tests"          # test modules (default "tests")
```

| Key               | Meaning                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `project.version` | Recorded in the IR and in saves. [`migrate` blocks](/language/persistence) match against it.                                              |
| `build.entries`   | The `pub` maps that sessions start from. They are the roots of reachability analysis. Each must name a `pub map` (`E0010`).               |
| `build.profile`   | `strict` makes the warnings marked "strict" in the [diagnostics reference](/reference/diagnostics) errors. `lenient` keeps them warnings. |
| `runtime.*`       | Copied into the IR and enforced by the runtime ([execution limits](/language/execution)).                                                 |

## Modules

- Each `.carto` file is one module. Its name is its path relative to `src`, with dots: `src/game/tavern.carto` is module `game.tavern`.
- A `module` line at the top is optional. If present, it must match the path (`E0101`).
- Declarations are private by default. Use `pub` to export one.
- Every fully qualified name is `module.decl`, for example `game.tavern.tavern` or `game.cast.greta`.
- A module and a directory may share a name: `src/ui.carto` (module `ui`) and `src/ui/templates.carto` (module `ui.templates`) can coexist.
- Test files under `tests/` are modules too. `tests/tavern.carto` is module `tests.tavern`. They are compiled only by `carto test` and `carto check`, never into the build.

## Imports

```carto
import game.cast                      // use as cast.greta, cast.Line
import game.cast as c                 // use as c.greta
import game.cast.{greta, Line}        // bring names into scope
import game.cast.{greta as g}         // with renaming
import game.items.items               // bring one declaration into scope
```

- An import path that names a module imports the module. If it does not, its last segment names a declaration of the module before it.
- Only `pub` declarations can be imported (`E0010`). Test modules may import private declarations, so tests can read private state.
- Import cycles are allowed for type and data references. They are an error (`E0103`) only when a constant's initializer depends on itself through the cycle.
- Unused imports are `W0102` (an error in the strict profile).
- Names never shadow each other. A local name that collides with an imported or outer name is `E0012`.
- Any declaration can also be reached by its fully qualified name, such as `game.quests.cellar.cellar_rats`, without an import.

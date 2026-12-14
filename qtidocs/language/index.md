---
title: Language reference
description: The Carto language specification, version 1.0.
order: 3
---

# Language reference

These pages are the specification of the Carto language, version 1.0. They describe the language as the reference toolchain implements it.

## Pages

| Page                                               | Covers                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------ |
| [Lexical structure](/language/lexical)             | encoding, indentation, comments, identifiers, keywords, literals, line markers |
| [Projects and modules](/language/modules)          | `carto.toml`, modules, imports, visibility                                     |
| [Types](/language/types)                           | built-in types, enums, records, generics, line sugar, compatibility            |
| [Data declarations](/language/data)                | `data`, `table`, `const`, `fn`                                                 |
| [State](/language/state)                           | global state, map locals, bindings, built-in state                             |
| [Expressions](/language/expressions)               | operators, precedence, built-in functions                                      |
| [Externs and events](/language/externs-events)     | queries, actions, events                                                       |
| [Maps and nodes](/language/maps-nodes)             | maps, nodes, kinded nodes, sequential maps                                     |
| [Statements](/language/statements)                 | beats, effects, conditionals, calls, `await`                                   |
| [Transitions](/language/transitions)               | `->`, `back`, `next`, `self`, `stay`, `branch`                                 |
| [Choices](/language/choices)                       | options, `once`, `if`, `requires`, payloads, fallback                          |
| [Handlers and groups](/language/handlers)          | `on`, `when`, groups, precedence, shadowing                                    |
| [Variation and randomness](/language/variation)    | `vary`, the seeded RNG                                                         |
| [Templates](/language/templates)                   | compile-time node templates                                                    |
| [Localization](/language/localization)             | `Text`, string IDs, interpolation, plural and select                           |
| [Attributes and tags](/language/attributes)        | `#tags` and `@attributes`                                                      |
| [Tracks](/language/tracks)                         | concurrency: `spawn`, `stop`, `join`, `raise`, `await until`                   |
| [Execution model](/language/execution)             | sessions, step semantics, outputs, atomicity, limits, replay                   |
| [Static analysis](/language/analysis)              | type, graph and data-flow checks, profiles                                     |
| [Persistence and migration](/language/persistence) | saves, restoring across versions, `migrate`                                    |
| [Tests](/language/testing)                         | the `test` language                                                            |
| [Grammar](/reference/grammar)                      | the full EBNF                                                                  |

## Notation

- Code in this reference is Carto unless it is labeled otherwise.
- `E0xxx`, `W0xxx`, `R0xxx` and `M0xxx` are diagnostic codes. They are listed in the [diagnostics reference](/reference/diagnostics).
- "Must" describes a rule the compiler or runtime enforces. "Should" describes a convention.
- Qualified names are written with dots: `game.tavern.gold` is the declaration `gold` in the module `game.tavern`.
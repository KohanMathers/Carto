---
title: Static analysis
description: The compiler's passes, type and name checks, graph checks, data-flow checks and profiles.
order: 19
---

# Static analysis

The compiler runs these passes in order: parse -> resolve -> expand templates -> type check and lower -> graph analysis -> localization checks -> lint. Every diagnostic is listed in the [diagnostics reference](/reference/diagnostics).

## Profiles

In the default `strict` profile, the warnings marked "strict" in the diagnostics reference are errors. The `lenient` profile (`build.profile = "lenient"`) keeps them warnings. `@allow(code)` on a declaration or map item suppresses a warning in the lines it covers.

## Type and name checks

- Every name resolves (`E0010`), no name is declared twice (`E0011`), and no name shadows another (`E0012`).
- Expressions are well typed (`E0020`), and guards are `Bool` (`E0026`).
- Records are complete (`E0021`) and contain no unknown fields (`E0022`).
- Optional values are narrowed before use (`E0027`).
- `set` targets are mutable places (`E0030`) owned by the writer (`E0031`).
- `const` initializers are compile-time evaluable (`E0040`), and functions are not recursive (`E0041`).

## Graph checks

The compiler builds a flow graph for each map. Its vertices are nodes. Its edges are all transitions, including those inside choices, handlers and conditionals, plus inherited handlers and `@sequential` fall-through.

| Check                                                                                              | Code                                                               |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| A transition target does not exist                                                                 | `E0303`                                                            |
| Control can fall off the end of a node, option body or handler                                     | `E0301`                                                            |
| A node is unreachable from the map's entry (or from an `@entry` node another map jumps to)         | `E0310` (strict)                                                   |
| A map is unreachable from the build entries and declared tracks                                    | `E0311` (strict)                                                   |
| A **trap**: a reachable node from which `end` cannot be reached (not `@endless`)                   | `E0312` (strict)                                                   |
| A **livelock**: a cycle of nodes that each go unconditionally to the next, with no wait in between | `E0313`                                                            |
| A cycle of conditional transitions with no wait in between                                         | `W0314` (possible livelock, caught at run time by the step budget) |
| A choice with no option that is provably always visible, and no `> else`                           | `W0203` (strict)                                                   |
| A `once` option in a node that can only be visited once                                            | `W0204`                                                            |

How the graph treats special targets:

- `-> back` can reach any node that was visited before, so it adds no new reachability. Because `back` with an empty history ends the map, a node with `back` is never a trap.
- A jump to another map leaves the current map, so it counts as reaching `end`.
- For livelock checks, a wait is a `choice`, `await`, `await until`, `join`, or `call`. Beats and node entries are not waits.

The analysis is not the smartest: it never reports reachability that does not exist, but it may fail to prove facts. Use `@allow` when the analyzer is too cautious.

## Data-flow checks

| Check                                                       | Code             |
| ----------------------------------------------------------- | ---------------- |
| A non-`pub` state variable is written but never read        | `W0701` (strict) |
| A state variable is never written, so it could be a `const` | `W0702`          |
| A condition is constant after folding                       | `W0703` (strict) |
| An optional value is used without being narrowed            | `E0027`          |
| A bound `call` result is never used                         | `W0704`          |

`pub` state is exempt from `W0701` because the host can read it with `Session.get`. Reads in test modules count as reads.

## Constant folding

The analyzer folds constant expressions, including inlined `fn` calls and `const`s, and uses the results for `W0703`, `W0803`, `W0203`, and range checks on record fields.

## Lint

- Naming style (`W0901`): `PascalCase` for types and enums, `snake_case` for everything else, and also `SCREAMING_CASE` for constants.
- Unused imports (`W0102`, strict).
- Uses of `@deprecated` declarations (`W0902`).

---
title: Diagnostics
description: Every error, warning, runtime error and migration notice code, with its meaning.
order: 1
---

# Diagnostics

Codes are stable. `E` is a compile error, `W` is a warning, `R` is a runtime error and `M` is a migration notice. "Strict" marks warnings that the default `strict` profile turns into errors. `@allow(code)` suppresses a warning ([static analysis](/language/analysis)).

## Syntax and names

| Code  | Strict | Message                                                                               |
| ----- | ------ | ------------------------------------------------------------------------------------- |
| E0001 |        | Syntax error                                                                          |
| E0002 |        | Tab in indentation                                                                    |
| E0003 |        | Inconsistent dedent                                                                   |
| E0010 |        | Unresolved name (also: not public, no `@say` type in scope, entry is not a `pub map`) |
| E0011 |        | Duplicate declaration                                                                 |
| E0012 |        | Name shadows an outer or imported name                                                |
| E0101 |        | `module` line does not match the file path                                            |
| E0103 |        | Cyclic constant initialization across modules                                         |

## Types

| Code  | Strict | Message                                   |
| ----- | ------ | ----------------------------------------- |
| E0020 |        | Type mismatch                             |
| E0021 |        | Missing required field or argument        |
| E0022 |        | Unknown field or argument                 |
| E0024 |        | Ambiguous bare enum variant               |
| E0025 |        | More than one `@say` type in scope        |
| E0026 |        | Guard is not `Bool`                       |
| E0027 |        | Optional used without narrowing           |
| E0030 |        | `set` target is not mutable               |
| E0031 |        | Write to another module's non-`mut` state |
| E0040 |        | `const` is not compile-time evaluable     |
| E0041 |        | Recursive `fn`                            |
| E0051 |        | Payload assignment after a statement      |

## Flow

| Code  | Strict | Message                                                    |
| ----- | ------ | ---------------------------------------------------------- |
| E0301 |        | Control can fall off the end of a node or option body      |
| E0303 |        | Unknown transition target                                  |
| E0304 |        | Jump into a non-`@entry` node of another map               |
| E0305 |        | `-> next` with no following node                           |
| E0306 |        | `branch` without `else`                                    |
| E0307 |        | `-> stay` outside an `on` handler body                     |
| E0310 | ✓      | Unreachable node                                           |
| E0311 | ✓      | Unreachable map                                            |
| E0312 | ✓      | Trap: `end` is unreachable from this node                  |
| E0313 |        | Livelock: an unconditional cycle with no wait              |
| E0401 |        | Recursive template expansion                               |
| W0203 | ✓      | Choice may have no visible options, and there is no `else` |
| W0204 |        | `once` option in a node that is visited at most once       |
| W0302 | ✓      | Unreachable statement after a transition                   |
| W0314 |        | Possible livelock (conditional cycle with no wait)         |

## Tracks

| Code  | Strict | Message                                                    |
| ----- | ------ | ---------------------------------------------------------- |
| E0801 |        | Unknown track                                              |
| E0802 |        | A map joins the track that runs it (deadlock)              |
| E0803 |        | A track stops itself                                       |
| E0804 |        | `choice` reachable from a `@background` track              |
| E0805 |        | Keyed track used without a key, or a single track with one |
| W0801 | ✓      | State written from several tracks is not `@shared`         |
| W0802 | ✓      | Track declared but never spawned                           |
| W0803 |        | `when` / `await until` condition reads only constants      |

## Localization

| Code  | Strict | Message                                                          |
| ----- | ------ | ---------------------------------------------------------------- |
| E0601 |        | Duplicate pinned string ID                                       |
| E0602 |        | Interpolated value is not displayable                            |
| E0605 |        | Translation placeholders do not match the source                 |
| W0603 |        | Missing translations (one per locale; an error with `--release`) |
| W0604 |        | Stale translations                                               |

## Data flow and lint

| Code  | Strict | Message                                                |
| ----- | ------ | ------------------------------------------------------ |
| W0102 | ✓      | Unused import                                          |
| W0701 | ✓      | State is written but never read (non-`pub` state only) |
| W0702 |        | State is never written (could be a `const`)            |
| W0703 | ✓      | Condition is always true or always false               |
| W0704 |        | Bound `call` result is never used                      |
| W0901 |        | Naming style                                           |
| W0902 |        | Use of a `@deprecated` declaration                     |

## Runtime errors

A runtime error poisons the session ([execution model](/language/execution)).

| Code  | Message                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------ |
| R0201 | No visible choice options and no `else`                                                          |
| R0301 | Step budget exceeded                                                                             |
| R0302 | Max call depth exceeded                                                                          |
| R0401 | Integer overflow                                                                                 |
| R0402 | Range constraint violated                                                                        |
| R0403 | Failed `as` narrowing, or a value of the wrong type (a bad query result, a bad `int()` argument) |
| R0404 | Division by zero                                                                                 |
| R0405 | Invalid `random_int` range                                                                       |
| R0406 | `pick` from an empty list                                                                        |
| R0407 | List index out of range, or missing map key                                                      |
| R0501 | `spawn` of a track that is already running                                                       |
| R0502 | The settle phase did not settle within `settle_rounds`                                           |
| R0503 | Deadlock: every live track is joined in a cycle                                                  |
| R0504 | `max_tracks` exceeded                                                                            |

## Migration notices

| Code  | Message                                                                     |
| ----- | --------------------------------------------------------------------------- |
| M0101 | State variable reset because its type changed                               |
| M0201 | Frame relocated because its node was removed                                |
| M0301 | Track ended during migration because its declaration changed or was removed |

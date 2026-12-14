---
title: Tests
description: The test language - starting sessions, mocking queries, driving input and asserting outputs.
order: 21
---

# Tests

Tests live in `.carto` files under `tests/` and run with `carto test`. A test module can import any declaration, including private ones.

```carto
import game.tavern.{tavern, gold, knows_greta, reputation, player_level, play_sfx, leave}
import game.cast.{Line, greta}

test "buying an ale costs 5 gold"
    start tavern with gold = 20, knows_greta = true, seed = 1
    expect beat Line(speaker: greta)
    expect choices ["Buy an ale (5g)", "Who are you?", "[Intimidate]*", "Goodbye."]
    choose "Buy an ale*"
    expect action play_sfx("coin")
    expect gold == 15
    expect at menu

test "ale is disabled when broke"
    start tavern with gold = 0
    expect choice "Buy an ale*" disabled

test "leaving works from anywhere"
    start tavern
    send leave
    expect ended

test "rumors need reputation"
    mock query player_level() = 10
    start tavern with reputation = 10
    expect choice "Heard any rumors?"
```

## Statements

| Statement                                           | Meaning                                                                                                                                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start MAP[(args)] [with var = v, …, seed = n]`     | Start a session, overriding global state.                                                                                                                                                      |
| `mock query NAME(pattern, …) = value`               | Stub a query. `_` matches any argument. Later mocks win.                                                                                                                                       |
| `choose LABEL \| INDEX [in TRACK]`                  | Pick an option. Fails if it is missing or disabled. Labels may use `*` as a glob.                                                                                                              |
| `send EVENT[(args)] [to TRACK]`                     | Send an event. Fails if it is rejected. Without `to`, it broadcasts.                                                                                                                           |
| `spawn TRACK[(args)]` / `stop TRACK`                | Spawn or stop a track from the host side. `stop T[*]` stops every instance.                                                                                                                    |
| `step [TRACK]`                                      | Step a track explicitly (rarely needed).                                                                                                                                                       |
| `expect beat PATTERN [in TRACK]`                    | A beat matching the record pattern was emitted since the last input. Unlisted fields are ignored, `_` matches anything, and `Text` fields are compared by their rendered text, with `*` globs. |
| `expect choices [labels] [in TRACK]`                | The visible options, in order. Globs allowed.                                                                                                                                                  |
| `expect choice LABEL [disabled] [in TRACK]`         | One option is visible, and enabled unless `disabled` is given.                                                                                                                                 |
| `expect at NODE` / `expect TRACK at NODE`           | The current node of `main` or of another track.                                                                                                                                                |
| `expect EXPR`                                       | A boolean assertion over state, such as `expect gold == 15` or `expect visited(about)`.                                                                                                        |
| `expect action NAME(pattern, …)`                    | The action was called since the last input.                                                                                                                                                    |
| `expect raised EVENT[(name: pattern, …)]`           | The event was raised since the last input.                                                                                                                                                     |
| `expect ended [value]`                              | The session has ended, optionally with this return value.                                                                                                                                      |
| `expect rejected`                                   | The last input was rejected.                                                                                                                                                                   |
| `expect running TRACK` / `expect not running TRACK` | A track's state. A keyed family without a key means "any instance".                                                                                                                            |

## How tests run

- After `start` and after every input, the runner advances through `node` and `beat` outputs automatically, on every track, in scheduling order. It records beats, actions and raised events for the `expect` statements that follow, until the next input.
- A query that is not mocked returns its first `@explore` value if it has one, or else a default: `false`, `0`, `""`, `[]`, `{}`, the first enum variant, or `none`.
- Labels and `Text` patterns are compared in the source locale.

## Coverage and exploration

- `carto test --coverage` reports the nodes, choice options and handlers that no test reached.
- `carto explore MAP --depth N` walks every choice and every event that an active handler accepts, up to `N` inputs deep. Queries take each combination of their `@explore` values, and event payloads take representative values of their types. It reports runtime errors (including `R0201`), stuck states where no input can move the session, and nodes it did not reach. It is a lightweight model checker.

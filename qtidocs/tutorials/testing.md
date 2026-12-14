---
title: Testing your flows
description: Write tests, mock queries, measure coverage, explore state spaces and replay sessions.
order: 6
---

# Testing your flows

Branching content breaks quietly: a typo in a condition hides an option, a rename strands a node. The compiler catches structural problems. Tests catch the rest.

## 1. A first test

Create `tests/tavern.carto`:

```carto
import game.tavern.{tavern, gold, knows_greta, play_sfx}
import game.cast.{Line, Narration, greta}

test "buying an ale costs 5 gold"
    start tavern with gold = 20, knows_greta = true, seed = 1
    expect beat Narration(text: "Warm light*")
    expect beat Line(speaker: greta)
    expect choices ["Buy an ale (5g)", "Who are you?", "[Intimidate]*", "Goodbye."]
    choose "Buy an ale*"
    expect action play_sfx("coin")
    expect beat Line(speaker: greta, text: "Coming right up.")
    expect gold == 15
    expect at menu
```

```sh
npx carto test
```

- `start` begins a session, overriding state with `with`. `seed` fixes the randomness.
- The runner steps through nodes and beats for you. `expect beat` checks the beats emitted since the last input. Fields you leave out are not checked, and text compares by its rendered words, with `*` as a wildcard.
- `choose` picks an option by label (globs allowed) or index, and fails if it is disabled.
- `expect EXPR` checks any condition on state.

## 2. Queries and events

```carto
import game.tavern.{tavern, player_level, leave}

test "intimidation needs level 5"
    mock query player_level() = 2
    start tavern
    expect choice "[Intimidate]*" disabled

test "leaving works from anywhere"
    start tavern
    send leave
    expect ended
```

`mock query` stubs a query for the test, and `_` matches any argument. Unmocked queries return their first `@explore` value, or a default (`0`, `false`, `""`).

Tests for maps with parameters pass arguments to `start`:

```carto
test "back from the first step ends the wizard"
    start installer(defaults: Config(path: "/x"))
    send back
    expect ended
```

## 3. Coverage

```sh
npx carto test --coverage
```

```text
coverage: nodes 100% · options 73% · handlers 92%
  unchosen options:
    game.tavern.tavern.menu.opt.4 "[Intimidate] Tell me what you know."
  unfired handlers:
    setup.install.installer.location: on submit
```

`npx carto graph tavern --format svg --highlight-unreached -o tavern.svg` draws the map with the untested nodes in red.

## 4. Exploration

Tests check the paths you thought of. `explore` checks the ones you did not:

```sh
npx carto explore tavern --depth 6
```

```text
explored 784 states in 2 query world(s)
  not reached within depth: reward
  no runtime errors or stuck states found
```

It tries every choice and every accepted event, up to the given depth, once for each combination of the queries' `@explore` values. It reports runtime errors (such as a choice with no visible options, `R0201`), states where no input can move the session, and nodes it never reached.

## 5. Replays

`carto play tavern --log session.json` records everything you do. Later, after changing the content:

```sh
npx carto replay session.json
```

It re-runs the same inputs against the new build and reports the first output that changed. Replay logs make good regression tests and good bug reports.

## What the compiler already checks

You do not need tests for these. `carto check` rejects them:

- transitions to nodes that do not exist, and nodes nothing can reach;
- nodes from which the map can never end (traps), and loops with no wait (livelocks);
- choices that may have no visible option and no `> else`;
- type errors, missing record fields, and optional values used without a check;
- background tracks that could show a choice, and state shared between tracks by accident;
- missing and stale translations.

See the [static analysis reference](/language/analysis) for the full list.

---
title: Statements
description: Beats, effects (set, do, let), guards, conditionals, calls and await.
order: 9
---

# Statements

Statements run top to bottom when a node is entered.

## Beats

A beat is a record construction written on its own line, or a line written with the `@say` sugar ([types](/language/types)). Each beat becomes one `beat` output to the host, and the track waits until the host steps it.

```carto
Narration("The door creaks open.")
Camera(shot: close_up, target: "greta")
greta (angry): "Out!"
Field("email", label: "Email", kind: email) if needs_email
```

A beat may end with, in this order:

- `if cond`, a guard that skips the beat when `cond` is false;
- `#tags` and `@meta(k: v, …)`, copied into the output;
- `~id`, which pins the beat's string IDs ([localization](/language/localization)).

## Effects

```carto
set gold -= 5
set flags["met_greta"] = true
set cfg.components += ["docs"]
do play_sfx("coin")
do give_item(items.ale, count: 2)
let price = items.ale.price * (2 if haggled else 1)
```

- `set` accepts `=`, `+=`, `-=`, `*=` and `/=`. `+=` also appends to a `List` and concatenates a `String`. The target must be a mutable place: a global, a map local, a field of one, or an index into one (`E0030`). A global of another module must be `pub mut` (`E0031`). Assigning to a missing map key inserts it.
- `do` calls an extern action. Arguments fill parameters by position, then by name, and parameter defaults apply.
- `let` binds an immutable name for the rest of the enclosing block. The name must not shadow any other name (`E0012`). `let x: T = …` checks the type.

## Guards

A `set`, `do`, `spawn`, `stop` or `raise` statement may end with an `if cond` guard, the same way a beat can. The statement is skipped when `cond` is false:

```carto
do play_sfx("coin") if sound_enabled
spawn cellar if not running(cellar)
set cfg.components += ["docs"] if v["docs"] == "true" else []   // a conditional value, not a guard
```

An `if` followed by `else` is a conditional expression. An `if` without `else` is a guard. `let` cannot take a guard, because the name would only be bound on some paths.

## Conditionals

```carto
if reputation >= 50
    greta (happy): "For you, half price."
elif reputation < 0
    greta (angry): "Pay first."
else
    greta: "Five gold."
```

The branches of an `if` can contain any statement, including transitions. Conditions must be `Bool` (`E0026`). A condition that is constant after folding is `W0703`.

## Calls

```carto
call shop(vendor: greta)                 // result discarded
let bought = call shop(vendor: greta)    // result bound
```

`call` suspends the current node. The callee map runs, with its outputs going to the host as usual. When the callee reaches `end`, execution continues with the statement after the `call`. A bound result that is never used is `W0704`.

## `await`

`await` stops the node and waits for an event that one of the active [handlers](/language/handlers) accepts. A node with handlers of its own awaits implicitly when its body ends, so an explicit `await` is needed when a node relies only on inherited handlers:

```carto
node intro: Step
    title = "Welcome"
    await                     // wait here; the map-level `on next` advances
```

Handlers always end in a transition, so execution never continues past a plain `await`.Statements after it are unreachable (`W0302`). `await until cond` is different: it waits until a condition holds and then continues ([tracks](/language/tracks)).

## Track statements

`spawn`, `stop`, `join`, `raise` and `await until` are described on the [tracks](/language/tracks) page.

---
title: State
description: Global state, map locals, let bindings, visibility, and the built-in session state.
order: 5
---

# State

## Scopes

| Scope     | Declared with                               | Lifetime                                   | Saved?                   |
| --------- | ------------------------------------------- | ------------------------------------------ | ------------------------ |
| Global    | `state` block at module level               | The whole session                          | Yes                      |
| Map-local | `local` block inside a `map`                | One activation of the map (one call frame) | Yes                      |
| Binding   | `let`, handler parameters, `let x = call …` | Until the node is left                     | Yes, while suspended     |
| Constant  | `const`                                     | Compile time                               | No (inlined into the IR) |

```carto
pub state
    gold: Int in 0..99999 = 20
    reputation: Int = 0
    flags: Map<String, Bool> = {}

pub map shop(vendor: Speaker) -> Item?
    local
        haggled: Bool = false
        cart: List<Item> = []
```

- Global initializers are evaluated at compile time. Map-local initializers are evaluated when the map is entered, so they can use the map's parameters (`cfg: Config = defaults`).
- Map parameters behave like read-only locals (`E0030` on `set`).
- A `let` binding is immutable (`E0030`). It is visible for the rest of the block it appears in, including nested blocks.
- A variable may carry a range (`in lo..hi`). Writing a value outside it is `R0402`, or the value is clamped if the variable has `@clamp`.

## Visibility and ownership

A global declared without `pub` can only be read and written by its own module. A `pub state` variable can be read by importers. Only the declaring module may write it (`E0031`), unless the block is marked `pub mut`. This keeps ownership of state visible in large projects.

A global written from maps that run on two or more tracks must be marked `@shared` (`W0801`). See [Tracks](/language/tracks).

## Built-in state

The runtime tracks some state automatically, and expressions can read it:

| Function                         | Type                    | Meaning                                                                                                                                                    |
| -------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `visits(node)`                   | `Int`                   | Number of times `node` was entered in this session                                                                                                         |
| `visited(node)`                  | `Bool`                  | `visits(node) > 0`                                                                                                                                         |
| `turns_since(node)`              | `Int?`                  | Number of node entries since `node` was last entered. `none` if it never was.                                                                              |
| `depth()`                        | `Int`                   | Current call-stack depth of the evaluating track                                                                                                           |
| `entered_via()`                  | `String?`               | How the current node was entered: the event's short name for a handler transition, or the option ID (such as `game.tavern.tavern.menu.opt.2`) for a choice |
| `current_track()`                | `String`                | The evaluating track: `"main"`, `"game.quests.cellar.cellar"`, `"game.npc.barks[greta]"`                                                                   |
| `running(T)` / `running_keys(T)` | `Bool` / `List<String>` | Track status ([tracks](/language/tracks))                                                                                                                  |

Inside its own map, a node is written by its bare name. Other maps' nodes are written `map.node` (`visited(tavern.about)`). Nodes created by a template are written with their expansion prefix (`visits(confirm_cancel.ask)`).

Visit counters, `once` flags and `vary` state belong to the session, not to a track. Every track sees and updates the same counters.

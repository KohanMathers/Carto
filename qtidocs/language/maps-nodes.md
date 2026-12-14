---
title: Maps and nodes
description: Maps as callable graphs, nodes, entry nodes, kinded nodes and sequential maps.
order: 8
---

# Maps and nodes

## Maps

A map is a named, callable graph with its own local state.

```carto
pub map installer(defaults: Config) -> Config?
    local
        cfg: Config = defaults

    on cancel -> confirm_cancel      // map-level handler, inherited by every node

    node welcome: Step
        title = "Welcome"
        await
```

A map body holds, in any order: `local` blocks, `on` and `when` handlers, `node`s, `group`s ([handlers and groups](/language/handlers)) and `use` template expansions ([templates](/language/templates)).

- The entry node is the first node declared directly in the map (not through `use`). Nodes in groups count as declared directly. A map without nodes is `E0303`.
- A map returns when it reaches `-> end` or `-> end(value)`. A map with a return type `R` needs `end(value)` with an `R` on every path, unless `R` is optional, in which case a bare `end` returns `none` (`E0020`).
- Maps are entered by calling them (`call m(args)`, which returns to the caller) or by jumping to them (`-> m(args)`, which replaces the current frame). A jump must return a type compatible with the current map's return type.
- The `pub` maps listed in `build.entries` are the roots of the program. Sessions start from them, and reachability analysis begins there.
- `@sequential`, `@endless` and `@renamed` apply to maps ([attributes](/language/attributes)).

## Nodes

```carto
node name[: Kind]
    <payload assignments>      // only for kinded nodes
    <statements>               // beats, effects, control flow, a choice
    <handlers>                 // optional `on` / `when` declarations
```

- A node name must be unique within its map, including nodes in groups and nodes created by template expansion (`E0011`). Groups do not create a namespace.
- Handlers declared in a node body are declarations, not statements: they apply while the node waits, wherever they appear in the body. They must be at the top level of the body (`E0001`).
- A node with handlers of its own waits implicitly when its body ends. Any other node must end every path with a transition, a choice or `await` (`E0301`), unless its map is `@sequential`.
- `@entry` on a node allows other maps to jump directly to it ([transitions](/language/transitions)). `@recover` marks the node that saves fall back to when their node was deleted ([persistence](/language/persistence)).

## Kinded nodes

A node can declare a kind, a record type that is its payload:

```carto
node location: Step
    title = "Install location"
    subtitle = "Choose where Acme Tools will live."
    Field("path", label: "Folder", kind: path, default: cfg.path)
    Field("shortcut", label: "Create desktop shortcut", kind: checkbox)
    await
```

- The payload assignments (`field = expr`) must come before any other statement (`E0051`). Each one must name a field of the kind (`E0022`). Every required field must be assigned (`E0021`). Fields with defaults, and optional fields, may be left out.
- Payload expressions are evaluated when the node is entered, so they can read state and interpolate text.
- The host receives the payload in the `node` output ([execution](/language/execution)) before any beats.

Nodes without a kind have no payload, which is typical for dialogue.

## Sequential maps

`@sequential` on a map means that a node whose body runs to the end without a transition, choice or `await` falls through to the next node in declaration order. The last node falls through to `end`. A node with handlers of its own still waits instead.

```carto
@sequential
pub map intro_cutscene
    node a
        narrator: "The year is 1312."
    node b
        narrator: "The kingdom is at war."
    node c
        narrator: "And you are late."
```

Without `@sequential`, a node that can fall off its end is `E0301`.

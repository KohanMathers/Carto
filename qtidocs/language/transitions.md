---
title: Transitions
description: Moving between nodes and maps with ->, and the reserved targets end, back, next, self and stay.
order: 10
---

# Transitions

```carto
-> menu                   // go to a node in this map
-> details                // go to the first node of a group or template expansion
-> shop(vendor: greta)    // jump to another map, replacing this frame
-> tavern.about           // jump into another map at an @entry node
-> end                    // end this map; return to the caller, or end the track
-> end(cfg)               // end and return a value
-> back                   // go back to the previous node in this map's history
-> next                   // the next node in declaration order
-> self                   // re-enter the current node (visit count increases)
-> stay                   // handlers only: keep waiting without re-entering the node
```

## Rules

- A transition ends the current node immediately. Statements after it in the same block are unreachable (`W0302`).
- An unknown target is `E0303`.
- `-> next` uses declaration order across the whole map, including groups and template expansions. On the last node it is `E0305`, except in a `@sequential` map, where it means `end`. In a handler inherited from a group or the map, `next` is relative to the node that is waiting, not to the group.
- `-> back` pops this map's history stack. If the history is empty, the map ends and returns `none`. State changes are not undone by `back`.
- `-> node` and `-> self` push the current node onto the history. `-> back` does not.
- `-> stay` is only valid in an `on` handler body (`E0307`). It finishes the handler and returns to the same wait, without re-entering the node or re-emitting its payload or beats. A pending choice is offered again, re-evaluated against the current state. Use `stay` for handlers that only update state, such as counters.
- When a node is entered through a transition, `entered_via()` reports the event or option that caused it ([state](/language/state)).

## Entering other maps

A jump into another map normally starts at its entry node. A jump to a specific node of another map (`-> tavern.about`) is only allowed if that node is marked `@entry` (`E0304`). This keeps the internals of a map private and lets you refactor them safely.

## Branch blocks

A short way to write guarded jumps:

```carto
branch
    reputation > 80 -> hero_greeting
    reputation < 0  -> hostile_greeting
    else            -> normal_greeting
```

The arms are tested in order and the first one that holds is taken. `branch` must have an `else` arm (`E0306`). The formatter aligns the arrows.

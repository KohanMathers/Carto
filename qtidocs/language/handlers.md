---
title: Handlers and groups
description: on and when handlers, where they apply, precedence, groups, shadowing and @bubble.
order: 12
---

# Handlers and groups

## `on` handlers

```carto
on submit(v) if path_writable(v["path"])
    set cfg.path = v["path"]
    -> next
on submit(v)
    Error("That folder isn't writable.")
    -> self
on timeout -> idle_chatter
```

- `on EVENT[(names)] [if COND]` is followed by either `-> target` or an indented body that ends in a transition (`E0301`).
- The names bind the event's parameters by position. For an event with several parameters, write `on hit(dmg, kind)`. You may bind fewer names than the event has parameters, but not more (`E0020`). The names must not shadow anything (`E0012`).
- The guard is evaluated with the names bound. A guard that does not hold lets the next handler try.

## Where handlers apply

Handlers can be declared on a node, on a group, or on a map. When an event arrives, the runtime tries handlers in this order:

1. the current node's handlers, in declaration order;
2. the handlers of each enclosing group, from the innermost outwards;
3. the map's handlers;
4. the `@bubble` handlers of the calling frames' maps, from the innermost caller outwards.

The first handler whose guard holds fires. If none does, the event is not accepted by this track. A `@bubble` handler that fires unwinds the frames above the map that declared it and runs in that map's frame.

Handlers are active only while their track is waiting: during `await`, `await until` or `join`, during a pending `choice`, or in the implicit wait at the end of a node with handlers. Events never interrupt a node body while it is running, and a track that is showing a beat or a node entry accepts no events until the host steps it.

A handler fires "as if its body were the continuation of the current node": it sees the node's `let` bindings.

## Groups

Groups share handlers among nodes. They do not create a namespace: node names stay flat within the map.

```carto
pub map installer
    on cancel -> confirm_cancel

    group steps
        on back -> back
        on next -> next

        node name: Step
            ...
        node location: Step
            ...
```

`-> steps` enters the group's first node. Groups may nest.

## Shadowing

A node that declares an unguarded handler for an event shadows every inherited handler for that event: they can never fire there, and they are left out of that node's handler list. Static checks (for example `E0305` for `-> next` on the last node) only look at handlers that are not shadowed.

## `when` handlers

```carto
node menu
    when rats_cleared and not reward_given -> reward
    when gold == 0
        greta: "Out of coin? Off you go, then."
        -> end
    choice
        ...
```

A `when COND` handler fires when `COND` holds while its track is waiting. It is checked during the settle phase of every host call ([tracks](/language/tracks)). This is how a track reacts to state that other tracks or the host have changed.

- `when` handlers follow the same scoping and precedence rules as `on` handlers: node, then groups, then map. Only the first one that holds fires.
- They are level-triggered. If the condition already holds when the track starts waiting, the handler fires in that host call's settle phase.
- Because a handler that stayed put would fire again in every round, a `when` body may not end in `-> stay` (`E0307`).
- A condition that reads only constants is `W0803`.

---
title: Externs and events
description: How Carto reaches the host (queries and actions) and how the host reaches Carto (events).
order: 7
---

# Externs and events

The host is reached in exactly two ways: queries (host-computed values that expressions can read) and actions (side effects that statements can trigger). Information comes back into the session as events.

```carto
@explore(1, 5, 10)
extern query player_level() -> Int
extern query has_item(id: String) -> Bool
extern action play_sfx(id: String)
extern action give_item(item: Item, count: Int = 1)

event leave
event submit(values: Map<String, String>)
event item_acquired(item: Item)
event timeout
exclusive event next          // delivered to one track only
```

## Queries

- A query must declare a return type. Its result is validated against it (`R0403`).
- Queries should be deterministic for a given game state. The runtime caches a query result, per name and arguments, within a single host call, and records results in replay logs ([execution](/language/execution)).
- `@explore(values…)` lists representative results. `carto explore` tries each of them, and tests use the first one when a query is not mocked.

## Actions

- An action cannot return a value (`E0020`). Call one with `do name(args)`.
- Actions run synchronously through the host callback when the statement executes. To get information back, have the host send an event, or read a query.
- If an action throws in the host, the session is poisoned and must be restored from a save ([execution](/language/execution)).

## Events

- Events are sent by the host ([runtime API](/runtime)) or raised by tracks ([tracks](/language/tracks)). They are matched by `on` handlers ([handlers](/language/handlers)).
- An event that no active handler accepts is rejected, which the host observes as a `rejected` notice. It is not an error.
- An event can be both sent by the host and raised by tracks. Its declaration does not distinguish between the two.
- The host names events by their qualified name (`game.tavern.leave`). The reference runtime also accepts an unambiguous short name (`leave`).
- `exclusive event` changes delivery: see [Tracks](/language/tracks).

`carto codegen` generates host-language signatures for all externs and events, so a host that is missing a handler fails to compile in its own language ([codegen](/tooling/codegen)).

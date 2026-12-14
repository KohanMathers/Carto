---
title: Tracks
description: Concurrency within a session - declaring tracks, spawn, stop, join, raise, await until, the settle phase and scheduling.
order: 17
---

# Tracks

A track is an independent flow of execution inside a session, with its own call stack, running one map. Tracks let a dialogue run while a quest listens for world events, let a tutorial watch over gameplay, or let each NPC run its own idle chatter. All tracks share the global state, the visit counters, the `once` and `vary` state, and the RNG.

Every session has the track `main`, which runs the root map.

## Declaring tracks

Tracks are declared at module level, so the compiler can check every use:

```carto
pub track cellar: game.quests.cellar.cellar_rats     // a single named track
pub track barks[String]: game.npc.idle_barks         // a keyed family of tracks
@background
pub track tutorial: game.tutorial.watch
@priority(5)
pub track director: game.director.run
```

- A track declaration names the map the track runs. The map's parameters become the arguments of `spawn`.
- A keyed track (`[String]`) is a family of instances, one per key: `barks["greta"]`, `barks["tom"]`. Keys are `String`s.
- `main` is reserved (`E0011`).
- `@background` declares that the track never offers choices. A `choice` reachable from its map through `call` and jumps is `E0804`. Hosts can rely on this and show choices only from foreground tracks.
- `@priority(n)` (default 0) affects the scheduling order.
- A track's ID is its qualified name, plus `[key]` for keyed instances: `game.quests.cellar.cellar`, `game.npc.barks[greta]`.

## Statements

```carto
spawn cellar                              // start the track (it must not be running)
spawn barks["greta"](npc: greta)          // start a keyed instance with arguments
stop cellar                               // end it now, with reason "stopped"
stop barks[*]                             // end every instance of a keyed track
let result = join cellar                  // wait for it to end and get its value
raise quest_accepted(quest: "cellar")     // signal the other tracks
await until visited(cellar_rats.cleared)  // wait for a condition to become true
```

| Statement       | Semantics                                                                                                                                                                                                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `spawn T(args)` | Creates track `T` and makes it runnable. It starts running during the settle phase of the current host call, after the spawning track has yielded. A spawn never interrupts the node that issues it. Spawning a track that is already running is `R0501`. Write `spawn T if not running(T)` to spawn conditionally. More than `max_tracks` live tracks is `R0504`. |
| `stop T`        | Ends `T` immediately with reason `"stopped"`. Its frames are discarded and its pending output is withdrawn. Stopping a track that is not running does nothing. A map cannot stop the track that runs it (`E0803`); it uses `-> end` instead.                                                                                                                       |
| `join T`        | Waits until `T` ends, then produces its return value. The type is `R?`, where `R` is the return type of `T`'s map: `none` if the track was stopped or was not running. A map that joins the track running that same map is `E0802`. While a track waits on a join, its handlers stay active.                                                                       |
| `raise E(args)` | Queues an event for other tracks.                                                                                                                                                                                                                                                                                                                                  |
| `await until C` | Suspends the node at this point until `C` holds, re-checked in each settle phase. If `C` already holds, execution simply continues. A condition reading only constants is `W0803`.                                                                                                                                                                                 |

Using an undeclared track is `E0801`. A keyed track used without a key, or a single track with one, is `E0805`.

Expressions can query tracks:

| Function          | Type           | Meaning                                                                                                                                                      |
| ----------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `running(T)`      | `Bool`         | `T`, or an instance of a keyed `T` such as `running(barks["tom"])`, has been spawned and has not ended. `running(barks)` is true if any instance is running. |
| `running_keys(T)` | `List<String>` | The keys of the running instances of a keyed track, in spawn order.                                                                                          |
| `current_track()` | `String`       | The ID of the track that is evaluating.                                                                                                                      |

## Events across tracks

Host events (`send`):

- By default an event is broadcast. Every waiting track with a handler that accepts it receives it, in scheduling order. Each receiving track runs to its next yield before the next one receives the event, so later tracks see the earlier tracks' state changes.
- An `exclusive event` is delivered only to the first track that accepts it. Use this for UI input such as `next`, where only one flow should react.
- `send(event, payload, track)` delivers to one track only. It is rejected if that track does not accept the event.
- The call is rejected only if no track accepted the event.

Raised events (`raise`):

- A `raise` adds the event to the session's raise queue and produces a `raised` notice. Nothing is delivered while the raising track is still running.
- The settle phase delivers queued events in FIFO order, broadcast to every waiting track except the one that raised it, following the same rules as host events, including `exclusive`.
- If no track accepts a raised event, it is dropped silently. The `raised` notice still lets the host log it.

## The settle phase

After the input of a host call has been applied, the runtime settles the session:

```text
settle():
  repeat up to settle_rounds times:
    progressed = false
    for each live track, in scheduling order:
      if the track is runnable (newly spawned, or its join target has ended):
        run it; progressed = true
      else if it waits on `await until C` and C holds:
        resume it; progressed = true
      else if it is waiting and one of its `when` handlers holds:
        fire the first such handler; progressed = true
    while the raise queue is not empty:
      deliver its first event; progressed = true
    if not progressed: return
  runtime error R0502 (the session did not settle)
```

Settling ensures that once a host call returns, every track is stopped at a yield and no condition is left waiting to fire. A raised event that triggers another raise is handled in the same call. A cycle of raises that never ends is caught by the step budget (`R0301`) or by `R0502`. If every live track is joined on another in a cycle, the runtime reports `R0503`.

## Scheduling order

Whenever the runtime visits tracks "in order", it uses this order:

1. `main` comes first;
2. then the other tracks by `@priority`, highest first;
3. ties are broken by spawn order, oldest first. This also orders the instances of a keyed track.

The order depends only on the program and its inputs, so it is deterministic.

## Lifecycle

```text
          spawn                  yield            -> end / stop
(none) ─────────▶ runnable ─────────▶ waiting ─────────────────▶ ended
                     ▲                   │
                     └── input, event, ──┘
                         condition, join
```

- A track ends when its map reaches `-> end(v)`, when it is stopped, or when the session ends. The host receives a `trackEnded` notice, any `join` on it completes, and its ID becomes free to spawn again.
- An ended track keeps no state. Its map's locals are gone, but anything it wrote to global state, the visit counters and the `once`/`vary` state remains.
- The session ends when `main` ends. The other live tracks are then ended with reason `"session_ended"`.

## Shared state

- Global state is shared by every track. Map locals and `let` bindings belong to their frame, and so to exactly one track.
- There are no data races. Tracks run one at a time in a fixed order, and each runs a whole segment, up to its next yield, without interruption.
- A global written by maps that can run on two or more tracks must be marked `@shared` (`W0801`, strict). A keyed track counts as several tracks. "Can run on track T" means the maps reachable from T's map through `call` and jumps; `main` runs the build entries.
- The `once` and `vary` state is per session, so instances of a keyed track that run the same map share it.

## Static checks

| Check                                                           | Code             |
| --------------------------------------------------------------- | ---------------- |
| `spawn`, `stop`, `join` or `running` names an undeclared track  | `E0801`          |
| A map joins the track that runs that same map                   | `E0802`          |
| A map stops the track that runs it                              | `E0803`          |
| A `choice` is reachable from a `@background` track              | `E0804`          |
| A keyed track is used without a key, or a single track with one | `E0805`          |
| A global written from more than one track is not `@shared`      | `W0801` (strict) |
| A track is declared but never spawned                           | `W0802` (strict) |
| A `when` or `await until` condition reads only constants        | `W0803`          |

Reachability analysis treats the map of every declared track as an additional root. The trap check (`E0312`) does not treat `stop` as a way to end, so a background track that is only ever stopped from outside must be marked `@endless`.

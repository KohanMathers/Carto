---
title: Execution model
description: Sessions, step semantics, outputs and notices, atomicity, handler dispatch, limits, determinism and replay.
order: 18
---

# Execution model

## Session

A session is one run that starts at a root map. It consists of:

- the global state of every module;
- one or more tracks. Each track holds a call stack of frames. Each frame holds the map, current node, program counter, locals, `let` bindings and history stack. Every session has the track `main`, which runs the root map;
- visit counters, `once` flags and `vary` state, which belong to the session and are shared by every track;
- one RNG, shared by all tracks and drawn from in a deterministic order.

## Step semantics

The host drives a session by calling `step`, `choose`, `send`, `spawn` or `stop` ([runtime API](/runtime)). Each call resumes one or more tracks. A resumed track executes until it reaches a yield point:

```text
run(track):
  loop:
    op = the next op of the track's current frame
    match op:
      beat          -> evaluate (skip if the guard is false); YIELD beat
      set/do/let    -> execute; continue
      if/branch     -> evaluate; descend into the chosen branch
      vary          -> select a branch; descend
      call M(args)  -> push a frame for M; enter its entry node
      goto T        -> resolve T; enter the node (yields NodeEntered)
      end(v)        -> pop the frame; if the stack is empty, the track ends with v; else bind v in the caller and continue after the call
      choice        -> evaluate the options; if none is visible, take else or raise R0201; YIELD choices
      spawn K(args) -> create track K, runnable; continue
      stop K        -> end track K with reason "stopped"; continue
      raise E(args) -> append E to the raise queue; continue
      join K        -> if K is not running, bind none and continue; else YIELD waiting(joining: K)
      await until C -> if C holds, continue; else YIELD waiting(until)
      await         -> YIELD waiting(events)
      body ends     -> node has handlers: YIELD waiting(events) @sequential map: goto the next node (or end)

enter_node(n):
  visits[n] += 1; update turns_since; push the previous node onto the history clear the let bindings; evaluate the payload; YIELD node
```

## Outputs

Each live track has exactly one pending output: the yield it is stopped at. Every output carries the `track` it belongs to.

| Output                                                                               | What the host does next                                                                                     |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `node {track, map, node, nodeKind, payload, tags, meta}`                             | `step(track)`                                                                                               |
| `beat {track, type, value, tags, meta}`                                              | `step(track)`, when it is ready for the next beat                                                           |
| `choices {track, options: [{index, label, enabled, reason?, tags, meta, payload?}]}` | `choose(i, track)`, or `send(event)` for an active handler                                                  |
| `waiting {track, events: [names], until?, joining?}`                                 | `send(event)`, or nothing: the runtime resumes the track itself when `until` holds or the joined track ends |

`events` lists the events that active handlers (including `@bubble` handlers of callers) accept.

There are also notices, reported once, in the result of the host call in which they happen:

| Notice                              | Meaning                                                                                                                                                                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trackEnded {track, value, reason}` | `reason` is `"end"`, `"stopped"` or `"session_ended"`.                                                                                                                                                                                                  |
| `rejected {reason}`                 | The input was refused and the state is unchanged. Causes: a disabled or out-of-range option, `step` on a track that is not at a `node` or `beat`, an event that no track accepted, an unknown or malformed event, or any input after the session ended. |
| `raised {event, args, from}`        | An event was raised. Informational, for logging and analytics.                                                                                                                                                                                          |
| `migration {code, message}`         | Returned by `restore` only ([persistence](/language/persistence)).                                                                                                                                                                                      |

## Atomicity

Each host call runs atomically. It applies the input, runs the tracks it resumes up to their next yields, and then runs the settle phase ([tracks](/language/tracks)), all before it returns. Actions (`do`) run synchronously during the call.

If an action throws in the host, or a runtime error occurs, the session is left poisoned: the call throws, every later call throws, and the session must be restored from a save. This is deliberate: a half-applied step never continues.

## Handler dispatch

`send(e)` collects, for each waiting track, the active handlers in the precedence order of [handlers and groups](/language/handlers). It evaluates their guards in order and runs the first one that matches, as if its body were the continuation of the current node. Which tracks receive the event is defined on the [tracks](/language/tracks) page.

## Limits

| Limit                                                                                  | Error             |
| -------------------------------------------------------------------------------------- | ----------------- |
| `step_budget`: ops executed by one host call, counting all tracks and the settle phase | `R0301`           |
| `max_call_depth`: frames on one track's call stack                                     | `R0302`           |
| `settle_rounds`: rounds of the settle phase                                            | `R0502`           |
| `max_tracks`: live tracks at once                                                      | `R0504`           |
| integer overflow, a violated range, a failed `as` or a bad value                       | `R0401` – `R0403` |
| division by zero, invalid `random_int` range, `pick` from an empty list                | `R0404` – `R0406` |
| a list index out of range or a missing map key                                         | `R0407`           |

The limits come from the `[runtime]` section of `carto.toml` and are stored in the IR.

## Determinism and replay

A session's outputs are fully determined by:

1. the IR's content hash,
2. the seed,
3. the ordered sequence of host inputs (`step`, `choose`, `send`, `spawn`, `stop`, `set`, with their track and payload),
4. the results of extern queries.

Tracks are interleaved cooperatively, in a fixed order. They never run in parallel threads, so concurrency does not weaken determinism.

The runtime can record a replay log of items 2 to 4, plus the results it produced. `carto replay LOG` re-runs the log against the current IR and reports the first input where the results diverge. Use it for bug reports and regression tests.

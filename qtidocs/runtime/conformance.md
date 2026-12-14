---
title: Conformance
description: What a runtime port must do, and the conformance suite that checks it.
order: 3
---

# Conformance

Any runtime that claims to implement Carto (the reference runtime or a port) must:

1. reject an IR whose `format` it does not support;
2. implement the RNG and the random functions exactly as specified ([variation](/language/variation)), so the same seed gives the same results in every runtime;
3. follow the scheduling order and the settle algorithm exactly ([tracks](/language/tracks));
4. emit outputs and notices in exactly the order the [execution model](/language/execution) gives;
5. produce saves that any other conforming runtime can restore ([persistence](/language/persistence)).

## The suite

The repository ships `conformance/`, with one directory per case:

```text
conformance/0007-tracks/
    src/test.carto       the source program
    ir.json              the compiled IR (runtimes only need this)
    script.json          host inputs, query results and seed
    expected.json        the sequence of StepResults
```

`script.json`:

```json
{
  "root": "test.main",
  "seed": 42,
  "queries": { "test.player_level": [ [ [], 5 ] ] },
  "inputs": [
    { "op": "step" },
    { "op": "choose", "index": 1 },
    { "op": "send", "event": "test.enemy_killed", "payload": { "kind": "rat" } },
    { "op": "step", "track": "test.high" },
    { "op": "save_restore" }
  ]
}
```

- `queries` maps each query to `[args, result]` pairs.
- `seed` may be a number or a decimal string, for seeds above 2^53.
- Inputs are `step`, `choose`, `send`, `spawn`, `stop` and `set`, with the same fields as the runtime API.
- `save_restore` saves the session, restores it into a fresh session, and continues. It checks that saves round-trip exactly.

A runtime passes a case when its results equal `expected.json`: the pending outputs right after `start`, then one `StepResult` per input, compared as canonical JSON (keys sorted, no insignificant whitespace).

```sh
carto conformance conformance             # run the suite with the reference runtime
carto conformance conformance --generate  # rebuild ir.json and expected.json from src/
```

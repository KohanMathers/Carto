---
title: Persistence and migration
description: The save format, restoring a save against a changed program, and migrate blocks.
order: 20
---

# Persistence and migration

## Saves

Between host calls, every track is at a yield and the raise queue is empty, so a session can be saved at any time. `session.save()` returns canonical JSON (keys sorted, no insignificant whitespace):

```json
{
  "carto_save": 1,
  "ir_hash": "sha256:…",
  "ir_version": "0.3.0",
  "rng": { "state": "853c49e6748fea9b", "inc": "b47c73972972b7b7" },
  "globals": { "game.tavern.gold": 15 },
  "tracks": [
    {
      "id": "main", "map": "game.tavern.tavern", "spawn_seq": 0,
      "stack": [
        { "map": "game.tavern.tavern", "node": "menu", "pc": [0], "locals": {}, "lets": {},
          "history": ["entry"], "op_hash": "567670775d672344" }
      ],
      "wait": { "kind": "choices", "options": [0, 1, 2], "enabled": [true, true, true] },
      "pending": { "kind": "choices", "track": "main", "options": [ … ] }
    }
  ],
  "next_spawn_seq": 1,
  "visits": { "game.tavern.tavern.entry": 1, "game.tavern.tavern.menu": 1 },
  "last_entry": { "game.tavern.tavern.entry": 1, "game.tavern.tavern.menu": 2 },
  "entries": 2,
  "once": ["game.tavern.tavern.menu.opt.2"],
  "vary": { "game.tavern.tavern.entry.v0": { "mode": "cycle", "i": 1 } },
  "ended": false
}
```

| Field                          | Meaning                                                                                                                                                                                                                                         |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ir_hash`, `ir_version`        | The program the save was made with: its content hash and `project.version`                                                                                                                                                                      |
| `tracks[].stack[].pc`          | A path into the node's op tree: indices, with `"arm", k` / `"else"` for `if`, `"br", k` for `vary`, `"opt", k` / `"fb"` for choices, and a `"h", k` or `"b", k` prefix inside a handler or `@bubble` handler body. Example: `[3, "arm", 0, 1]`. |
| `tracks[].stack[].op_hash`     | The hash of the node's ops, used by migration                                                                                                                                                                                                   |
| `tracks[].stack[].via`, `stay` | `entered_via()`, and the wait a `-> stay` returns to                                                                                                                                                                                            |
| `tracks[].decl`, `key`         | The track declaration and key, for tracks other than `main`                                                                                                                                                                                     |
| `tracks[].wait`                | `beat`, `node`, `choices` (with the shown options and their enabled flags), `events`, `until`, `join` (with `target`), or `runnable`                                                                                                            |
| `tracks[].pending`             | The pending output, so it can be re-presented exactly                                                                                                                                                                                           |
| `last_entry`, `entries`        | The node-entry counter behind `turns_since`                                                                                                                                                                                                     |

Any conforming runtime must restore any other conforming runtime's saves. With the same IR, `restore(save).save()` equals `save`.

## Restoring against a different program

When the save's `ir_hash` does not match the loaded program, the runtime migrates the save:

1. **Names.** Nodes, maps and state variables are matched by qualified name, after applying `@renamed` aliases.
2. **Globals.** A variable that no longer exists is dropped. A new variable gets its initial value. A variable whose value no longer fits its type is reset (`M0101`).
3. **Position.** If a frame's node still exists and its `op_hash` is unchanged, the `pc` is kept. Otherwise the frame restarts its node from the beginning, without incrementing visits, and presents its `node` output again. If the node itself is gone, the frame moves to the map's `@recover` node if one exists, or else to the map's entry (`M0201`).
4. **Counters.** `once`, `visits` and `vary` keys for things that no longer exist are dropped.
5. **Tracks.** A track whose declaration no longer exists, or whose declared map has changed, is ended with reason `"stopped"` (`M0301`).

Then `migrate` blocks run. `program.restore()` returns the migration notices alongside the session ([runtime API](/runtime)).

### `@renamed`

```carto
pub state
    @renamed("rep")
    reputation: Int = 0

@renamed("tavern")
pub map inn
    @renamed("about")
    node bio
        ...
```

Old names are relative to the module (for state and maps) or the map (for nodes). The language server's rename writes these attributes for you ([LSP](/tooling/lsp)).

## `migrate` blocks

```carto
migrate from "0.2.*"
    set reputation = old.rep * 10        // `old` exposes the save's raw globals
    set flags["met_greta"] = old.knows_greta
```

- A block runs when its version pattern matches the save's `ir_version`. `*` matches any text and `?` one character. Matching blocks run in version order, after the automatic steps above.
- `old.name` is the save's raw value of the global `name` in the same module. It is dynamically typed: it can be used wherever a value is expected and is checked when assigned (`R0403`).
- Migrate blocks may contain `set`, `let`, `if` and `do`. They are the only place where `old` is in scope.

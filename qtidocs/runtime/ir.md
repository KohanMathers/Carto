---
title: The IR
description: The carto-ir/1 JSON format - top level, maps, nodes, handlers, ops and expressions.
order: 2
---

# The IR

The IR is a single JSON document. Its JSON Schema ships with the toolchain as `carto-ir-1.schema.json` (also importable as `carto/schema`). Runtimes must reject an IR whose `format` they do not support.

## Top level

```json
{
  "format": "carto-ir/1",
  "project": { "name": "my-game", "version": "0.3.0" },
  "hash": "sha256:…",
  "types":   { "game.cast.Line": { "kind": "record", "fields": [ … ], "attrs": { "say": ["speaker", "text"] } } },
  "enums":   { "game.cast.Mood": { "variants": ["neutral", "happy", "angry", "sad"] } },
  "data":    { "game.cast.greta": { "type": "game.cast.Speaker", "value": { … } } },
  "tables":  { "game.items.items": { "type": "game.items.Item", "rows": ["ale", "rope", "old_key"] } },
  "state":   [ { "name": "game.tavern.gold", "type": "Int", "init": 20, "range": [0, 99999] } ],
  "externs": { "game.tavern.play_sfx": { "kind": "action", "params": [ { "name": "id", "type": "String" } ] } },
  "events":  { "game.tavern.leave": { "params": [], "exclusive": false } },
  "tracks":  { "game.quests.cellar.cellar": { "map": "game.quests.cellar.cellar_rats", "keyed": false,
               "background": true, "priority": 0 } },
  "maps":    { "game.tavern.tavern": { … } },
  "strings": { "game.tavern.tavern.entry.1": { "source": "Welcome, stranger.", "placeholders": [],
               "context": { "node": "entry", "file": "src/game/tavern.carto", "line": 31 }, "hash": "b3f1c2" } },
  "entries": ["game.tavern.tavern"],
  "docs":    { "game.cast.Speaker": "A character who can speak." },
  "migrations": [ { "from": "0.2.*", "body": [ … ops … ] } ],
  "runtime": { "max_call_depth": 64, "step_budget": 10000, "settle_rounds": 32, "max_tracks": 256 }
}
```

- `hash` is the SHA-256 of the canonical JSON of the document with `hash` set to `""`.
- Types are written as strings: `Int`, `List<String>`, `Map<String, game.cast.Mood>`, `game.cast.Speaker?`, `game.misc.Pair<Int, String>`.
- Record field `default`s, `data` values and `state` `init`s are fully evaluated values.
- Table rows are also entries of `data`: `game.items.items.ale`.
- `externs` entries may carry `returns` and `explore` (the `@explore` values).
- `state` entries may carry `range`, `clamp`, `shared`, `pub`, `mut` and `renamed`.

## Maps and nodes

```json
{
  "params": [ { "name": "defaults", "type": "setup.install.Config" } ],
  "returns": "setup.install.Config?",
  "locals": [ { "name": "cfg", "type": "setup.install.Config", "init": { "local": "defaults" } } ],
  "entry": "welcome",
  "order": ["confirm_cancel.ask", "welcome", "location", "components", "privacy", "summary"],
  "nodes": {
    "welcome": {
      "kind": "ui.Step",
      "payload": { "title": { "text": "setup.install.installer.welcome.1", "args": {} }, "subtitle": { "lit": null } },
      "tags": [],
      "meta": {},
      "handlers": [
        { "on": "setup.install.back", "bind": null, "guard": null, "body": [ { "op": "goto", "target": { "back": true } } ], "origin": "group", "id": "setup.install.installer.h2" },
        { "when": { "var": "…" }, "body": [ … ], "origin": "node", "id": "…" }
      ],
      "body": [ … ops … ],
      "op_hash": "0ca7c5a0d80d052c",
      "group": ["steps"]
    }
  },
  "bubble": [],
  "sequential": true,
  "endless": true,
  "renamed": ["game.tavern.old_name"]
}
```

- `order` is the declaration order, used by `next` and `@sequential` fall-through.
- Map locals' `init` are expressions, evaluated when the map is entered. Parameter `default`s are expressions too.
- The compiler flattens handlers. Each node's `handlers` list already holds the node, group and map handlers in precedence order, with shadowed handlers removed and `origin` recorded, so runtimes never walk scopes. A handler has either `on` (an event, with `bind` naming its parameters by position) or `when` (a condition). `@bubble` handlers are kept on the map in `bubble` and are consulted by walking the call stack.
- `-> next` and `-> self` are already resolved to node names.
- Optional node fields: `entry` (`@entry`), `recover` (`@recover`), `ownHandlers` (the node declared handlers itself, so its body ends with a wait), `renamed`.

## Ops

The body of a node is a tree of ops:

| Op       | Fields                                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `beat`   | `type`, `fields{…expr}`, `guard?`, `tags`, `meta`                                                                                                 |
| `set`    | `place {root: {var} \| {local}, path: [{field} \| {idx: expr}]}`, `operator`, `value`, `guard?`, `t?` (the arithmetic type)                       |
| `do`     | `action`, `args: [expr]` (positional, defaults filled), `guard?`                                                                                  |
| `let`    | `name`, `value`                                                                                                                                   |
| `if`     | `arms: [{cond, body}]`, `else?`                                                                                                                   |
| `vary`   | `key`, `mode`, `branches: [{weight, body}]`                                                                                                       |
| `call`   | `map`, `args{…}`, `bind?`                                                                                                                         |
| `goto`   | `target`: `{node}` \| `{map, node?, args}` \| `{end: expr \| null}` \| `{back: true}` \| `{self: true}` \| `{stay: true}`; `via?` (the option ID) |
| `choice` | `options: [{label, payload?, once_key?, visible?, enabled?, reason?, tags, meta, body, key}]`, `fallback?`                                        |
| `await`  | `until?`                                                                                                                                          |
| `spawn`  | `track`, `key?`, `args{…}`, `guard?`                                                                                                              |
| `stop`   | `track`, `key?` (an expression, or `"*"` for every instance), `guard?`                                                                            |
| `join`   | `track`, `key?`, `bind?`                                                                                                                          |
| `raise`  | `event`, `args{…}`, `guard?`                                                                                                                      |

`branch` compiles to an `if` whose arms each hold one `goto`.

## Expressions

```json
{ "lit": 5 }                                   // any value, including {"$enum": …}
{ "var": "game.tavern.gold" }                  // global
{ "local": "haggled" }                         // map local, parameter, or let binding
{ "get": [ <expr>, "price" ], "opt": true }    // field access; opt for ?.
{ "idx": [ <expr>, <expr> ] }                  // index
{ "op": ">=", "args": [ <expr>, <expr> ], "t": "Int" }
{ "fn": "visits", "args": [ { "node": "game.tavern.tavern.about" } ] }
{ "fn": "running", "args": [ { "track": "game.quests.cellar.cellar", "key": null } ] }
{ "query": "game.tavern.has_item", "args": [ … ] }
{ "text": "game.tavern.tavern.menu.1", "args": { "price": <expr> } }
{ "strfmt": [ <expr>, … ] }                    // String interpolation
{ "rec": "game.cast.Line", "fields": { … } }
{ "ref": "game.cast.greta" }
{ "table": "game.items.items" }                // the table as a Map of refs
{ "cond": [ <c>, <a>, <b> ] }
{ "list": [ … ] }
{ "map": [ [ <key>, <value> ], … ] }
{ "as": <expr>, "type": "Int" }
{ "old": "game.tavern.rep" }                   // migrate blocks only
```

Operators are `+ - * / %` (with `t` = `Int`, `Float`, `String` or `List`), `neg`, `not`, `and`, `or`, `??`, `== != < <= > >=`, `in` and `not in`. User `fn` calls and constants are inlined, so they never appear in the IR.

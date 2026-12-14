---
title: Values
description: How each Carto type appears in runtime outputs and in host inputs.
order: 1
---

# Values

Values crossing the boundary between the runtime and the host are plain JSON:

| Carto            | Runtime value                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- |
| `Bool`, `String` | `boolean`, `string`                                                                                                  |
| `Int`            | `number`. Always an integer within ±(2^53 − 1).                                                                      |
| `Float`          | `number`                                                                                                             |
| `Text`           | `{ "$text": id, "args": {…} }`, or `{ "$raw": s }` for `raw(s)`. A pre-rendered `string` once a locale has been set. |
| enum             | `{ "$enum": "game.cast.Mood", "v": "happy" }`                                                                        |
| record           | an object with a `"$type"` tag and every field: `{ "$type": "game.cast.Line", "speaker": …, "text": …, "mood": … }`  |
| data reference   | `{ "$ref": "game.cast.greta" }`. Resolve it with `program.ir.data[id].value`.                                        |
| `List<T>`        | an array                                                                                                             |
| `Map<String, T>` | an object                                                                                                            |
| `T?`             | the value, or `null`                                                                                                 |

## Host input

Values passed to `start` (`args`, `overrides`), `send` payloads, `spawn` arguments and `Session.set` are validated against the declared type and normalized:

- an enum may be given as a plain variant name: `"happy"`;
- a record may omit `$type` and any field with a default;
- a record-typed value may be a data reference `{ "$ref": … }`.

A value that does not fit is rejected (`send`, `spawn`) or throws (`start`, `set`).

## Generated bindings

`carto codegen` turns these shapes into typed host code: TypeScript types, C# records with `System.Text.Json` converters, Rust structs with `serde`, GDScript decoders, and Lua validators ([codegen](/tooling/codegen)).

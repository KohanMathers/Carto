---
title: Codegen
description: carto codegen - typed host bindings for TypeScript, C#, Rust, GDScript and Lua.
order: 2
---

# Codegen

`carto codegen --lang LANG [-o FILE]` generates host bindings from the compiled program. Every language gets:

- types for every record and enum, which decode the runtime's [values](/runtime/values): data references, `$enum` values and `Text`;
- a decoder for any record by its type name, for beats, node payloads, choice payloads and data;
- constants for event names, data IDs and maps;
- an extern interface, and a dispatcher that routes the runtime's `query`/`action` calls to your implementation. A host that is missing an extern fails to compile, or, in Lua and GDScript, is reported when the host is built.

| `--lang` | Output                                                            | Extern interface                                           | Dispatcher                                            | Decoder                                                  |
| -------- | ----------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| `ts`     | TypeScript types                                                  | `Externs`                                                  | `makeHost(impl)` returns a runtime `Host`             | the types themselves                                     |
| `cs`     | C# records and enums with `System.Text.Json` converters (.NET 8+) | `IExterns`                                                 | `CartoHost.Call(impl, name, args)`                    | `CartoHost.Decode(type, json)`                           |
| `rs`     | Rust structs and enums with `serde`                               | `trait Externs`                                            | `dispatch(&mut impl, name, &args)`                    | `decode_record(type, value)`                             |
| `gd`     | GDScript for Godot 4 (`preload` it)                               | an object with snake_case methods; `missing_externs(impl)` | `dispatch(impl, name, args)`                          | `decode(type, value)`, with errors collected in `errors` |
| `lua`    | A Lua 5.1+ / LuaJIT module                                        | a table of functions                                       | `make_host(impl)`, which checks arguments and results | `decode(type, value)` and `check(value, type)`           |

## Example (TypeScript)

```ts
import { load } from "carto/runtime";
import { makeHost, Events, Maps, type Externs } from "./carto.gen.ts";

const impl: Externs = {
  "game.tavern.player_level": () => player.level,
  "game.tavern.play_sfx": (id: string) => audio.play(id),
};
const session = load(ir).start(Maps.tavern, { host: makeHost(impl) });
session.send(Events.leave);
```

## How the bindings are tested

The toolchain's tests generate bindings for the tavern example and compile and run a real host in each language: .NET 8, Rust with serde, Godot 4.8 headless, Lua 5.4 and LuaJIT. Each host decodes every value the runtime emits while playing the example, dispatches every recorded extern call, and must print the same summary.

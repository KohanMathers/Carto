---
title: Attributes and tags
description: Free-form #tags, and @attributes with their meaning.
order: 16
---

# Attributes and tags

## Tags

`#word` tags are free-form labels. They are kept in the IR and passed to the host with beats, nodes and choice options. Common uses are `#voice_only`, `#skippable` and `#cutscene`. A tag may also have a value: `#act=2`, which the host receives as the string `"act=2"`.

Tags can appear after a beat, after a choice option's label, or as arguments of a `@say` line (`greta (#whisper): "…"`).

## Attributes

Attributes are written `@name` or `@name(args)`, either before a declaration on the same line or on the lines above it.

| Attribute             | Applies to                   | Effect                                                                                    |
| --------------------- | ---------------------------- | ----------------------------------------------------------------------------------------- |
| `@say(speaker, text)` | type                         | Line sugar ([types](/language/types))                                                     |
| `@choice(label)`      | type                         | Choice payload type ([choices](/language/choices))                                        |
| `@display(field)`     | type                         | How a record is shown in interpolation                                                    |
| `@display("Text")`    | enum variant                 | How a variant is shown in interpolation and UIs                                           |
| `@clamp`              | field, state variable, local | Clamp to the range instead of raising `R0402`                                             |
| `@entry`              | node                         | Allows jumps into this node from other maps ([transitions](/language/transitions))        |
| `@recover`            | node                         | Where frames go when a save's node was deleted ([persistence](/language/persistence))     |
| `@sequential`         | map                          | Nodes fall through to the next one ([maps and nodes](/language/maps-nodes))               |
| `@endless`            | map                          | The map is not required to reach `end` (no `E0312`)                                       |
| `@background`         | track                        | The track never offers choices ([tracks](/language/tracks))                               |
| `@priority(n)`        | track                        | Scheduling order among tracks ([tracks](/language/tracks))                                |
| `@shared`             | state block, state variable  | Allows the state to be written from several tracks                                        |
| `@bubble`             | map-level `on` handler       | Handler is also active while this map has called another ([handlers](/language/handlers)) |
| `@renamed("old", …)`  | node, map, state variable    | Save migration ([persistence](/language/persistence))                                     |
| `@explore(v, …)`      | extern query                 | Representative results for `carto explore` and unmocked test queries                      |
| `@deprecated("msg")`  | any declaration              | Using it is `W0902`                                                                       |
| `@allow(W0xxx)`       | any declaration or map item  | Suppresses that warning for the lines it covers                                           |
| `@meta(k: v, …)`      | node, beat, choice option    | Arbitrary constant data passed to the host as `meta`                                      |

`@meta` values must be compile-time constants. Unknown attributes are ignored.

---
title: Lexical structure
description: Encoding, indentation, comments, identifiers, keywords, literals and line markers.
order: 1
---

# Lexical structure

## Encoding and lines

- Source files are UTF-8. A byte-order mark is allowed and ignored.
- Lines end with LF or CRLF. Both are normalized to LF.
- A trailing backslash does not continue a line. Lines join only inside brackets (`()`, `[]`, `{}`), the same way they do in Python.

## Indentation

- Blocks are opened by indentation alone. A header line followed by a line that is indented further opens a block. Block headers do not end in a colon.
- Indentation must use spaces. A tab in leading whitespace is `E0002`.
- Each block may use any indentation width, but sibling lines must match exactly. Dedenting to a column that no enclosing block uses is `E0003`. The formatter normalizes to 4 spaces.
- The lexer emits `INDENT` and `DEDENT` tokens the way Python's does. Blank lines and lines that hold only comments do not affect indentation.

## Comments

```carto
// line comment
/* block comment, may span lines, does not nest */
```

Comments that start with `///` are doc comments. They attach to the next declaration, are kept in the IR's `docs` section, and are shown on hover by the language server.

Comments that start with `//!` are writer notes for translators and editors. They attach to the next string-bearing line and are exported with the string table as translator context ([localization](/language/localization)).

## Identifiers

```text
IDENT = [A-Za-z_][A-Za-z0-9_]*
```

Identifiers are case-sensitive. By convention, types and enums use `PascalCase` and everything else uses `snake_case`. Constants may also use `SCREAMING_CASE`. The linter reports other styles as `W0901`.

## Keywords

```text
module import as pub type enum data table state local const fn extern query action event map
node group template use on choice once requires if elif else set do call let end back next self
vary random test start with expect send choose and or not in true false none await stay branch
migrate track spawn stop join raise when until exclusive mut
```

Keywords are recognized by position. Outside the position where a keyword is expected, a keyword can be used as a name: `state` is a valid field name, and `next` and `back` are valid event names (`event next`, `on next -> next`). Only these words can never be names in an expression: `and or not in if else true false none requires`.

`end`, `back`, `next`, `self` and `stay` are reserved targets ([transitions](/language/transitions)).

## Literals

| Literal       | Examples                                        |
| ------------- | ----------------------------------------------- |
| Int           | `0`, `42`, `-7`, `1_000`, `0xFF`                |
| Float         | `3.14`, `-0.5`, `1e-3`                          |
| Bool          | `true`, `false`                                 |
| None          | `none`                                          |
| String / Text | `"hello"`, `"Hi {name}!"`, `"""multi-line"""`   |
| List          | `[1, 2, 3]`                                     |
| Map           | `{"a": 1, "b": 2}`                              |
| Record        | `Speaker(name: "Greta", portrait: "greta.png")` |

String escapes are `\n`, `\t`, `\\`, `\"`, `\{`, `\}`, `\#` and `\u{1F600}`. Interpolation uses `{expr}` ([localization](/language/localization)). To write a literal brace, use `\{` or `{{` (and `\}` or `}}`).

Whether a string literal is a `String` (not localized) or a `Text` (localized) depends on the expected type at that position. See [Types](/language/types).

A range is written `lo..hi` with no spaces, as in `hp: Int in 0..100`.

## Line markers

These tokens start lines inside node bodies:

| Marker  | Meaning                                                     |
| ------- | ----------------------------------------------------------- |
| `>`     | a choice option ([choices](/language/choices))              |
| `->`    | a transition ([transitions](/language/transitions))         |
| `-`     | a variation branch ([variation](/language/variation))       |
| `#tag`  | a tag ([attributes and tags](/language/attributes))         |
| `@attr` | an attribute ([attributes and tags](/language/attributes))  |
| `~id`   | a pinned string ID ([localization](/language/localization)) |
| `\|`    | a table row ([data declarations](/language/data))           |

A pinned ID after `~` may contain letters, digits, `_` and `.`: `~greta.hello.1`.

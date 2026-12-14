---
title: Expressions
description: Operators, precedence, conditional expressions and the built-in functions.
order: 6
---

# Expressions

Expressions are pure, apart from reading randomness through the seeded RNG and calling extern queries.

## Operators, highest precedence first

| Precedence | Operators                         | Associativity      |
| ---------- | --------------------------------- | ------------------ |
| 1          | `.` `?.` `[]` `()` (call), `as T` | left               |
| 2          | `-` (negation), `not`             | right              |
| 3          | `*` `/` `%`                       | left               |
| 4          | `+` `-`                           | left               |
| 5          | `??`                              | right              |
| 6          | `in`, `not in`                    | none               |
| 7          | `==` `!=` `<` `<=` `>` `>=`       | none (no chaining) |
| 8          | `and`                             | left               |
| 9          | `or`                              | left               |
| 10         | `a if cond else b`                | right              |

- `/` on two `Int`s truncates toward zero. `%` on `Int`s takes the sign of the dividend. Dividing by zero is `R0404` for both `Int` and `Float`.
- `Int` arithmetic that leaves ±(2^53 − 1) is `R0401`.
- `+` concatenates `String`s and `List`s. `Text` cannot be concatenated (`E0020`). Use interpolation.
- `==` compares records structurally and data references by identity. A reference and an inline record compare by value.
- `<`, `<=`, `>`, `>=` compare numbers, or `String`s lexicographically.
- `x in xs` tests list membership, map keys, or substrings.
- `a ?? b` is `a` unless `a` is `none`. `a?.f` is `none` when `a` is `none`.
- `and` and `or` short-circuit.
- `x as T` narrows an `Any` value. It is `R0403` if the value is not a `T`.
- `a if c else b`: when `if` follows an expression with no `else`, it is a statement guard, not a conditional expression (`set x = 1 if ready`).
- Indexing a `List` with an out-of-range index, or a `Map` with a missing key, is `R0407`. Indexing a `Map<String, T>` has type `T`. Use `k in m` or `m[k] if k in m else d` when the key may be missing.

## Built-in functions

| Function                                                   | Signature                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `len`                                                      | `(List<T> \| Map<String, T> \| String) -> Int`                                 |
| `min`, `max`                                               | `(Int, Int) -> Int`, or `Float` if either argument is a `Float`                |
| `clamp`                                                    | `(x, lo, hi)`, numeric                                                         |
| `abs`                                                      | numeric, same type                                                             |
| `floor`, `ceil`, `round`                                   | `(Float) -> Int`. `round` rounds half away from zero.                          |
| `int`                                                      | `(Int \| Float \| String \| Bool) -> Int`. Truncates. A bad string is `R0403`. |
| `float`                                                    | `(Int \| Float \| String) -> Float`                                            |
| `str`                                                      | `(Int \| Float \| Bool \| String \| enum) -> String`. Not for `Text`.          |
| `contains`                                                 | `(List<T>, T) \| (Map<String, T>, String) \| (String, String) -> Bool`         |
| `keys`, `values`                                           | `(Map<String, T>) -> List<String>` / `List<T>`                                 |
| `any`, `all`                                               | `(List<Bool>) -> Bool`                                                         |
| `random_int`                                               | `(lo: Int, hi: Int) -> Int`, inclusive, from the seeded RNG                    |
| `chance`                                                   | `(p: Float) -> Bool`, from the seeded RNG                                      |
| `pick`                                                     | `(List<T>) -> T`, from the seeded RNG. `R0406` on an empty list.               |
| `raw`                                                      | `(String) -> Text`, untranslated text                                          |
| `visits`, `visited`, `turns_since`, `depth`, `entered_via` | see [State](/language/state)                                                   |
| `running`, `running_keys`, `current_track`                 | see [Tracks](/language/tracks)                                                 |

The random functions are specified bit for bit on the [variation](/language/variation) page. They cannot be used in constants (`E0040`).

## Lambdas

`|x| x.name` is a lambda. Lambdas are only allowed as arguments to a template's `fn` parameter, or as the value of a `const` passed to one ([templates](/language/templates)).

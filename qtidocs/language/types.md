---
title: Types
description: Built-in types, enums, records, generic records, line sugar and type compatibility.
order: 3
---

# Types

Carto is statically and nominally typed. It does local type inference: a `let` or `const` without an annotation infers its type from its initializer.

## Built-in types

| Type             | Description                                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Bool`           | `true` / `false`                                                                                                                                                |
| `Int`            | Signed integer in the range ±(2^53 − 1). Going outside the range is runtime error `R0401`. The range keeps every `Int` exact in JSON and in JavaScript numbers. |
| `Float`          | IEEE-754 double                                                                                                                                                 |
| `String`         | Text that is not localized: IDs, paths, asset keys                                                                                                              |
| `Text`           | Localized text with a string ID, interpolation arguments and plural rules                                                                                       |
| `List<T>`        | Ordered, homogeneous list                                                                                                                                       |
| `Map<String, T>` | String-keyed dictionary. Only `String` keys are allowed.                                                                                                        |
| `T?`             | Optional: either a `T` or `none`                                                                                                                                |
| `Target`         | A transition target. Only valid as a [template](/language/templates) parameter.                                                                                 |
| `fn(A, B) -> R`  | A function type. Only valid as a template parameter.                                                                                                            |
| `Any`            | Only valid in extern signatures. Must be narrowed with `as` before use.                                                                                         |

### `String` versus `Text`

A string literal has type `Text` wherever a `Text` is expected: a record field, a choice label, or a parameter of type `Text`. Everywhere else it has type `String`.

- A `Text` never converts implicitly to a `String`, and `str(text)` is an error.
- A `String` converts to `Text` only through `raw(s)`, which marks the text as untranslatable. Raw text is reported in localization exports.
- `Text` cannot be concatenated with `+`. Use interpolation.

## Enums

```carto
enum Mood = neutral | happy | angry | sad

enum FieldKind
    text
    email
    path
    checkbox
    @display("Drop-down")      // optional display Text for UIs
    select
```

You can write a variant in full (`Mood.happy`) or bare (`happy`) wherever the expected type is a known enum. A bare variant where no enum type is expected is `E0024`. When a name is both a variant of the expected enum and a declaration in scope, the variant wins. A local binding (`let`, a handler parameter) with that name still wins over the variant.

## Records

```carto
/// A character who can speak.
pub type Speaker
    name: Text
    portrait: String?
    voice: String = "default"
    color: String = "#ffffff"
```

- A field may have a default value. Defaults are evaluated at compile time. A field without a default is required wherever the record is constructed (`E0021`). An optional field (`T?`) without a default defaults to `none`.
- Constructing a record with a field it does not have is `E0022`.
- Arguments fill fields by position in declaration order, then by name: `Field("path", label: "Folder")`.
- Records are values. Copying one copies it. Nothing in a record is shared and mutable.
- A field can carry a range constraint: `hp: Int in 0..100`. A value outside the range is runtime error `R0402`, or the value is clamped if the field has `@clamp`.

## Generic records

```carto
pub type Pair<A, B>
    first: A
    second: B
```

Type arguments are inferred from the field values or from the expected type: `Pair(first: 1, second: "x")` has type `Pair<Int, String>`. Generic parameters are only allowed on records and templates. There are no generic functions apart from the built-ins.

## Beat types and node kinds

Any record type can be used in two special roles:

- as a beat, emitted to the host in sequence while a node runs ([statements](/language/statements));
- as a node kind, the payload type of a whole node ([maps and nodes](/language/maps-nodes)).

No extra declaration is needed. Every record can play either role.

## Line sugar (`@say`)

Dialogue-heavy projects mark one record type as the line type:

```carto
@say(speaker, text)
pub type Line
    speaker: Speaker
    text: Text
    mood: Mood = neutral
```

In modules that can see `Line`, this line:

```carto
greta (happy): "Back again?"
```

desugars to:

```carto
Line(speaker: greta, text: "Back again?", mood: happy)
```

The rules:

- `@say(a, b)` names the field filled by the reference on the left and the field filled by the string on the right.
- The optional parenthesized arguments fill the remaining fields, by position (in declaration order) or by name. They may include tags: `greta (mood: happy, #whisper): "…"`.
- A `@say` type is visible if it is declared in the module or imported by name. At most one may be visible (`E0025`). If none is, a line is `E0010`.
- The left-hand reference must have the type of the speaker field (`E0020`).

## Type compatibility

- `T` is assignable to `T?`. A value of type `T?` must be narrowed before it is used where a `T` is expected (`E0027`). Narrowing happens through `if x != none` (also in `and` chains and conditional expressions), `??`, or `?.`. A `set` to the narrowed place ends the narrowing.
- `Int` widens to `Float` implicitly. `Float` never narrows implicitly. Use `int(x)`.
- Record and enum types are nominal: two types with the same shape are different types.
- `List<T>` and `Map<String, T>` are invariant.
- `Any` converts to another type only through `x as T`, which is checked at run time (`R0403`).

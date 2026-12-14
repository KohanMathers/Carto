---
title: Data declarations
description: Named constant records (data, table), compile-time constants (const) and pure functions (fn).
order: 4
---

# Data declarations

A Carto project is about data as much as flow. `data` and `table` declare named constant records. They compile into the IR's data section, and code refers to them by name.

## `data`

```carto
pub data greta: Speaker
    name = "Greta"
    portrait = "portraits/greta.png"
    voice = "alto_warm"

pub data player: Speaker = Speaker(name: "You")
```

A data entry is immutable and computed at compile time. When a field of type `Speaker` holds `greta`, it holds a reference: values carry `{"$ref": "game.cast.greta"}`, and the host resolves it from the IR's data table once instead of receiving a copy in every beat. Field access (`greta.name`) and equality work through references transparently.

## `table`

Tables declare many entries of the same type at once:

```carto
pub type Item
    name: Text
    price: Int
    stackable: Bool = true

pub table items: Item
    | id      | name          | price | stackable |
    | ale     | "Ale"         | 5     | true      |
    | rope    | "Rope (50ft)" | 12    | true      |
    | old_key | "Rusty Key"   | 0     | false     |
```

- The first row is the header. Its first column must be named `id`. That column gives the identifier of each entry, which becomes `items.ale`, `items.rope` and so on (qualified: `game.items.items.ale`). If the record type has an `id: String` field, it is filled in too.
- Any other column must name a field (`E0022`). A column may be left out if its field has a default. An empty cell (`| |`) uses the default.
- Cells are expressions. A cell may refer to constants and other data, but not to state (`E0040`).
- The formatter aligns the pipes.
- `items` itself has type `Map<String, Item>`, so `items["ale"]`, `keys(items)` and `len(items)` work.

## `const`

```carto
const MAX_REP: Int = 100
const SHOP_ITEMS = [items.ale, items.rope]
const by_name = |h| h.name
```

`const` values are computed at **compile time** and inlined. Their initializers must not read state, call queries, use randomness or call session built-ins (`E0040`). A constant that depends on itself, directly or across modules, is `E0103`. A `const` whose value is a lambda can only be passed to a [template](/language/templates) `fn` parameter.

## `fn`

```carto
fn can_afford(price: Int) -> Bool = gold >= price
fn rep_label(r: Int) -> Text =
    "Hero" if r > 80 else ("Known" if r > 20 else "Stranger")
```

- `fn` defines a pure expression function. It may read state but never writes it.
- A function may not call itself, directly or through other functions (`E0041`).
- Calls are inlined at compile time. An argument used several times in the body is evaluated each time it is used, which matters only for randomness: pass `random_int(…)` through a `let` if you need one draw.
- The body may continue on an indented line after `=`.

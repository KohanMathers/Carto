---
title: Writing a dialogue
description: Build a tavern conversation with characters, lines, choices, state, variation, items, queries and actions.
order: 1
---

# Writing a dialogue

In this tutorial you build a conversation with Greta, who runs a tavern. You will meet the core of Carto: records, the line sugar, nodes, choices, state, variation, tables, and the host boundary.

Start from an empty project:

```sh
npx carto new tavern
cd tavern
rm src/*.carto tests/*.carto
```

Set the build entry in `carto.toml`:

```toml
[build]
out     = "build/tavern.carto.json"
entries = ["game.tavern.tavern"]
```

## 1. Characters and lines

Carto has no built-in idea of a speaker. You declare one. Create `src/game/cast.carto`:

```carto
module game.cast

pub enum Mood = neutral | happy | angry | sad

/// A character who can speak.
@display(name)
pub type Speaker
    name: Text
    portrait: String?
    color: String = "#ffffff"

@say(speaker, text)
pub type Line
    speaker: Speaker
    text: Text
    mood: Mood = neutral

pub type Narration
    text: Text

pub data greta: Speaker
    name = "Greta"
    portrait = "portraits/greta.png"
    color = "#d9a441"

pub data narrator: Speaker = Speaker(name: "")
pub data player: Speaker = Speaker(name: "You")
```

- `Speaker`, `Line` and `Narration` are records. Your game receives them as typed values.
- `name: Text` is localized text. `portrait: String?` is an optional, non-localized string.
- `@say(speaker, text)` makes `Line` the line type: in any module that imports it, `greta: "Hi"` means `Line(speaker: greta, text: "Hi")`.
- `@display(name)` says how a `Speaker` appears when interpolated into text: by its name.
- `data` declares constant records. Lines refer to `greta` by reference, so the host receives `{"$ref": "game.cast.greta"}` instead of a copy of her record in every line.

## 2. A first conversation

Create `src/game/tavern.carto`:

```carto
module game.tavern

import game.cast.{Line, Narration, greta}

event leave

pub map tavern
    on leave -> end

    node entry
        Narration("Warm light and the smell of bread.")
        greta: "Welcome, stranger. First time in Millbrook?"
        -> menu

    node menu
        choice
            > once "Who are you?" -> about
            > "Goodbye." -> end

    node about
        greta: "Greta. I've run this place for twenty years."
        greta (sad): "Since my husband passed."
        -> menu
```

Run it:

```sh
npx carto play tavern
```

What you wrote:

- A `map` is a graph of `node`s. The first node, `entry`, is where the map starts.
- `Narration("…")` and `greta: "…"` are beats: records sent to your game one at a time. `greta (sad): "…"` fills the line's remaining field, `mood`.
- `-> menu` is a transition. Every node must end in one, in a choice, or in a wait. The compiler checks this (`E0301`).
- `choice` offers options. `once` removes "Who are you?" after it has been asked. `-> end` ends the map, and with it the session.
- `on leave -> end` is a map-level handler. Whenever the conversation is waiting (here, at the choice), your game can send the `leave` event to end it.

## 3. Remembering things

Greta should recognize you the second time. Add state, and branch on it:

```carto
pub state
    knows_greta: Bool = false

pub map tavern
    on leave -> end

    node entry
        Narration("Warm light and the smell of bread.")
        if knows_greta
            vary cycle
                - greta (happy): "Back again?"
                - greta: "The usual?"
        else
            //! Greta is gruff but kind. Keep it short.
            greta: "Welcome, stranger. First time in Millbrook?"
            set knows_greta = true
        -> menu
```

- `state` declares globals that live for the whole session and are saved with it. `pub` lets other modules, and your game, read them.
- `vary cycle` alternates between its branches each time it runs.
- `//!` is a writer note: it is exported with the line for translators.

## 4. Items and money

Declare items as a table in `src/game/items.carto`:

```carto
module game.items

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

Each row is a data entry: `items.ale`, `items.rope`, `items.old_key`. Now let the player buy an ale:

```carto
import game.items.items

pub state
    gold: Int in 0..99999 = 20
    knows_greta: Bool = false

fn can_afford(price: Int) -> Bool = gold >= price

…

    node menu
        choice
            > "Buy an ale ({items.ale.price}g)" requires can_afford(items.ale.price) else "Not enough gold"
                set gold -= items.ale.price
                greta: "Coming right up."
                -> menu
            > once "Who are you?" -> about
            > "Goodbye." -> farewell
```

- `gold: Int in 0..99999` is range-checked. Going below zero would be a runtime error.
- `fn` declares a pure helper. It is inlined where it is used.
- `{items.ale.price}` interpolates a value into the label. Translators see it as `{price}`.
- `requires … else "…"` disables the option instead of hiding it, and tells the player why.
- An option can have a body. Every option body ends in a transition.

## 5. Talking to the game

Some facts live in your game, not in Carto. Declare them as externs:

```carto
@explore(1, 7)
extern query player_level() -> Int
extern action play_sfx(id: String)
```

- A query is a value your game computes: `player_level()` can be used in any expression. `@explore(1, 7)` lists values that `carto explore` and tests should try.
- An action is something your game does: `do play_sfx("coin")` calls it.

Use them in the menu:

```carto
            > "[Intimidate] Tell me what you know." requires player_level() >= 5 else "Level 5" #hostile
                set reputation -= 5
                -> rumors
```

`#hostile` is a tag: free-form data your game receives with the option, perhaps to show a red icon.

## 6. Rumors and randomness

```carto
    node rumors
        vary random
            - (3) greta: "Nothing much. Quiet week."
            - (1)
                greta: "Rats in the cellar again. Big ones."
                set heard_rats = true
        -> menu
```

`vary random` picks a branch at random, here three times as often the first. The randomness comes from the session's seeded generator, so a replay with the same seed gives the same rumors.

## The finished tavern

Here is the whole module. The [quests tutorial](/tutorials/quests) adds a cellar quest to it.

```carto
module game.tavern

import game.cast.{Line, Narration, greta, player}
import game.items.items

pub state
    gold: Int in 0..99999 = 20
    reputation: Int = 0
    knows_greta: Bool = false
    heard_rats: Bool = false

@explore(1, 7)
extern query player_level() -> Int
extern action play_sfx(id: String)

event leave

fn can_afford(price: Int) -> Bool = gold >= price

pub map tavern
    on leave -> end

    node entry
        Narration("Warm light and the smell of bread.")
        if knows_greta
            vary cycle
                - greta (happy): "Back again?"
                - greta: "The usual?"
        else
            //! Greta is gruff but kind. Keep it short.
            greta: "Welcome, stranger. First time in Millbrook?"
            set knows_greta = true
        -> menu

    node menu
        choice
            > "Buy an ale ({items.ale.price}g)" requires can_afford(items.ale.price) else "Not enough gold"
                set gold -= items.ale.price
                do play_sfx("coin")
                greta: "Coming right up."
                -> menu
            > once "Who are you?" -> about
            > "Heard any rumors?" if reputation >= 10 or heard_rats -> rumors
            > "[Intimidate] Tell me what you know." requires player_level() >= 5 else "Level 5" #hostile
                set reputation -= 5
                -> rumors
            > "Goodbye." -> farewell

    node about
        greta: "Greta. I've run this place for twenty years."
        greta (sad): "Since my husband passed."
        -> menu

    node rumors
        vary random
            - (3) greta: "Nothing much. Quiet week."
            - (1)
                greta: "Rats in the cellar again. Big ones."
                set heard_rats = true
        -> menu

    node farewell
        greta: "Safe roads, {player.name}." if reputation >= 0
        greta (angry): "And don't come back." if reputation < 0
        -> end
```

New in the final version:

- `> "Heard any rumors?" if …` is hidden unless the condition holds, unlike `requires`.
- A beat can have a guard: `greta: "…" if reputation >= 0` is skipped when the condition is false.
- `{player.name}` interpolates `player`, which displays as its `name`.

Check it, and look at its graph:

```sh
npx carto check
npx carto graph tavern --format svg -o tavern.svg
```

Next: [Building a setup wizard](/tutorials/wizard).

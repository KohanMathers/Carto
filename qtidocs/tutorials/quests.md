---
title: Quests with tracks
description: Run a background quest next to the dialogue, and let the two cooperate with events, shared state and when handlers.
order: 3
---

# Quests with tracks

A quest listens for world events (enemies killed, areas entered) for a long time, while conversations come and go. In Carto, that is a track: a second flow in the same session, with its own call stack, sharing the global state.

In this tutorial Greta asks you to clear the rats from her cellar. The quest runs on a background track, and when it finishes, the tavern dialogue notices and pays you.

## 1. Journal entries

The quest reports progress as journal beats. Create `src/game/journal.carto`:

```carto
module game.journal

pub enum QuestState = active | done | failed

pub type JournalEntry
    quest: String
    state: QuestState
    text: Text
```

## 2. The quest map

Create `src/game/quests/cellar.carto`:

```carto
module game.quests.cellar

import game.items.{Item, items}
import game.journal.JournalEntry

event item_acquired(item: Item)
event enemy_killed(kind: String)
event entered_area(area: String)

@background
pub track cellar: cellar_rats

pub state
    rats_cleared: Bool = false
    found_key: Bool = false

pub map cellar_rats
    local
        rats_killed: Int = 0

    node accepted
        JournalEntry(quest: "cellar", state: active, text: "Greta asked me to deal with the rats in her cellar.")
        on entered_area(a) if a == "tavern_cellar" -> hunting

    group in_cellar
        on enemy_killed(k) if k == "giant_rat"
            set rats_killed += 1
            branch
                rats_killed >= 5 -> cleared
                else             -> stay
        on item_acquired(i) if i == items.old_key and not found_key
            set found_key = true
            JournalEntry(quest: "cellar", state: active, text: "A rusty key was hidden in the rats' nest.")
            -> stay

        node hunting
            JournalEntry(quest: "cellar", state: active, text: "Kill the giant rats ({rats_killed}/5).")
            await

    node cleared
        set rats_cleared = true
        JournalEntry(quest: "cellar", state: done, text: "The cellar is clear. Greta will be pleased.")
        -> end
```

- `pub track cellar: cellar_rats` declares a track that runs the map `cellar_rats`. `@background` promises it never offers choices, and the compiler enforces that (`E0804`).
- The quest only reacts to events. `on entered_area(a) if …` binds the event's payload to `a`.
- `-> stay` finishes a handler without leaving the node: the kill counter goes up and the track keeps waiting. `branch` picks the first arm that holds.
- `i == items.old_key` compares a data reference by identity.

## 3. Starting the quest from the dialogue

In `src/game/tavern.carto`, import the track and its state, and add an event the quest's acceptance raises:

```carto
import game.quests.cellar.{cellar, rats_cleared}

pub state
    …
    reward_given: Bool = false

event quest_accepted(quest: String)
```

After the rumor, offer the job:

```carto
    node rumors
        vary random
            - (3) greta: "Nothing much. Quiet week."
            - (1)
                greta: "Rats in the cellar again. Big ones."
                set heard_rats = true
        if heard_rats and not running(cellar) and not rats_cleared
            -> rats_offer
        -> menu

    node rats_offer
        choice
            > "I'll deal with them."
                raise quest_accepted(quest: "cellar")
                spawn cellar if not running(cellar)
                greta (happy): "Bless you."
                -> menu
            > "Not my problem." -> menu
```

- `spawn cellar` starts the track. It begins running after the current node yields, never in the middle of it.
- `spawn … if not running(cellar)` uses a statement guard. Spawning a running track would be runtime error `R0501`.
- `raise quest_accepted(…)` signals the other tracks. Your game also sees it as a `raised` notice, which is handy for analytics.

## 4. Noticing that the quest is done

When the cellar is clear, Greta should pay you the next time you are at the menu:

```carto
    node menu
        when rats_cleared and not reward_given -> reward
        choice
            …

    node reward
        greta (happy): "You cleared the cellar! Here, take this."
        set gold += 50
        set reputation += 20
        set reward_given = true
        -> menu
```

A `when` handler fires whenever its condition holds while the track is waiting. It is checked in the settle phase at the end of every host call, after all tracks have run. So when the game sends the fifth `enemy_killed`:

1. the event is broadcast; only `cellar` has a handler for it;
2. `cellar` moves to `cleared`, sets `rats_cleared`, and ends;
3. in the same call's settle phase, `main` is waiting at `menu`, and its `when` handler fires.

If the player is elsewhere, the handler fires the next time `main` waits at `menu`, because `when` handlers are level-triggered.

## 5. What the host sees

With two tracks, `session.pending()` returns one output per live track, `main` first. Each output names its `track`. Your game steps `node` and `beat` outputs on their own track:

```ts
for (const out of session.pending()) {
  if (out.kind === "beat" && out.type === "game.journal.JournalEntry") {
    journal.add(out.value);
    session.step(out.track);
  }
}
```

World events are sent without a track and broadcast to every track that accepts them:

```ts
session.send("game.quests.cellar.enemy_killed", { kind: "giant_rat" });
```

## 6. Test it

```carto
import game.tavern.{tavern, gold, reputation, heard_rats}
import game.cast.{Line, greta}
import game.quests.cellar.{cellar, rats_cleared, enemy_killed, entered_area, item_acquired, found_key}
import game.items.items
import game.tavern.quest_accepted

test "the cellar quest runs on a background track"
    start tavern with heard_rats = true, reputation = 10, seed = 7
    choose "Heard any rumors?"
    choose "I'll deal with them."
    expect raised quest_accepted(quest: "cellar")
    expect running cellar
    expect cellar at accepted
    send entered_area(area: "tavern_cellar")
    expect cellar at hunting
    send item_acquired(item: items.old_key)
    expect found_key
    send enemy_killed(kind: "giant_rat")
    send enemy_killed(kind: "giant_rat")
    send enemy_killed(kind: "giant_rat")
    send enemy_killed(kind: "giant_rat")
    expect not rats_cleared
    send enemy_killed(kind: "giant_rat")
    expect rats_cleared
    expect not running cellar
    expect beat Line(speaker: greta, text: "You cleared the cellar!*")
    expect gold == 70
    expect at menu
```

The test runner steps every track's nodes and beats automatically, so tests only deal with choices and events.

## Going further

- Keyed tracks run one instance per key: `pub track barks[String]: idle_barks`, then `spawn barks["greta"](npc: greta)` and `stop barks[*]`.
- `join` waits for a track to finish and gets its return value: `let r = join cellar`.
- `await until cond` pauses a node until a condition holds.
- `exclusive event` delivers an event to the first track that accepts it, instead of all.

The [tracks reference](/language/tracks) covers all of these.

Next: [Localizing your content](/tutorials/localization).

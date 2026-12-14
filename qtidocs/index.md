---
title: Carto
description: Carto is a statically checked language for mapping flows such as game dialogue, setup wizards and quests.
order: 0
---

# Carto

Carto is a declarative, statically checked language for writing maps: graphs of nodes connected by transitions, where each node carries typed data, and movement through the graph depends on state, choices and events.

Many problems have this shape:

| Domain                         | Nodes are…                   | Transitions are driven by…               |
| ------------------------------ | ---------------------------- | ---------------------------------------- |
| Video game dialogue            | lines and conversation beats | player choices, flags, reputation        |
| Setup wizards and onboarding   | screens and steps            | form submission, validation, back/next   |
| Quests and missions            | quest stages                 | world events (item acquired, NPC killed) |
| Support and triage flows       | questions                    | answers, computed scores                 |
| Tutorials                      | instructions                 | player actions reported by the game      |
| Menus, kiosks, IVR phone trees | screens and prompts          | selections, timeouts                     |

Carto source compiles to a portable JSON IR. A small runtime, which can be ported to any host language, loads the IR. The runtime walks the graph, evaluates conditions, keeps state, and passes content to the host (the game engine, UI framework or server) as typed values. The host decides how to render that content. Carto decides what happens next.

## A taste of Carto

```carto
module game.tavern

import game.cast.{Line, greta}

state
    gold: Int = 20
    knows_greta: Bool = false

event leave

pub map tavern
    on leave -> end

    node entry
        if knows_greta
            greta (happy): "Back again?"
        else
            greta: "Welcome, stranger."
            set knows_greta = true
        -> menu

    node menu
        choice
            > "Buy an ale (5g)" requires gold >= 5
                set gold -= 5
                greta: "Coming right up."
                -> menu
            > once "Who are you?" -> about
            > "Goodbye." -> end

    node about
        greta: "Greta. I run this place."
        -> menu
```

The host loop sees a stream of outputs like these:

```text
NodeEntered  entry
Beat         Line{speaker: greta, text: "Welcome, stranger.", mood: neutral}
NodeEntered  menu
Choices      [0 "Buy an ale (5g)" enabled] [1 "Who are you?"] [2 "Goodbye."]
```

## Where to go next

- New to Carto? Start with [Getting started](/getting-started), then follow the [dialogue tutorial](/tutorials/dialogue).
- Embedding Carto in a game or app? Read [Embedding the runtime](/tutorials/host-integration) and the [runtime API](/runtime).
- Looking something up? The [language reference](/language) is the specification. The [diagnostics reference](/reference/diagnostics) lists every error and warning code.

## Design goals

1. Domain-neutral core. The language has no built-in notion of "speaker" or "form field". You declare those as types. A small amount of optional syntax sugar makes dialogue pleasant to write.
2. Writer-friendly surface. Indentation gives the structure, and each line starts with a marker. A writer can read a dialogue file without knowing the type system.
3. Strict by default. Unreachable nodes, dangling targets, dead ends, type errors and untranslated strings are caught at compile time, not in QA.
4. Deterministic execution. Given the same IR, seed, inputs and extern results, a run always produces the same outputs, which makes replays and tests reliable.
5. Serializable at any wait point. Runtime state can always be saved and restored, including across content updates, with defined migration rules.
6. Portable. The IR is plain JSON with a published schema, and the runtime is small enough to port in a few days.
7. Localization from day one. Every player-facing string has a stable ID.

## Non-goals

- General-purpose computation. There are no loops, no user-defined recursion and no I/O. Complex logic belongs in the host and is reached through `extern` declarations.
- Presentation. Carto does not handle layout, animation, timing or audio. It can *describe* them as data (such as `mood: happy` or `sfx: "door"`), but the host performs them.
- Preemptive or multi-threaded execution. [Tracks](/language/tracks) run concurrently, but they are interleaved cooperatively and deterministically. They never run in parallel threads.

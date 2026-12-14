---
title: Choices
description: Offering options to the host, with once, visibility, requirements, payloads and fallback.
order: 11
---

# Choices

A `choice` block offers options to the host and waits for `choose(index)`.

```carto
choice
    > "Buy an ale ({items.ale.price}g)" requires can_afford(items.ale.price)
        set gold -= items.ale.price
        -> drink
    > once "Who are you?" -> about
    > "Heard any rumors?" if reputation >= 10 #rumor -> rumors
    > "[Intimidate]" requires player_level() >= 5 else "Requires level 5" -> threaten
    > "Goodbye." -> end
    > else -> menu_fallback
```

## Anatomy of an option

```text
> [once] [(ARGS)] TEXT [if COND] [requires COND [else TEXT]] [#tags] [@meta(…)] [~id] (-> TARGET | INDENTED BODY)
```

| Part                | Meaning                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `once`              | The option disappears for the rest of the session after it is chosen.                                                                        |
| `(ARGS)`            | Extra fields for a `@choice` payload type (below).                                                                                           |
| `if COND`           | **Hides** the option when the condition is false.                                                                                            |
| `requires COND`     | **Disables** the option when the condition is false. It is still shown with `enabled: false`, and with the `else` text as `reason` if given. |
| `#tags`, `@meta(…)` | Passed to the host with the option, for example for icons or styling hints.                                                                  |
| `~id`               | Pins the label's string ID. A `requires … else` reason gets `id.2`.                                                                          |
| body                | Statements that run after the option is chosen. The body must end in a transition (`E0301`).                                                 |

A `choice` ends the node body: statements after it are unreachable (`W0302`).

## Indices

The host sees only the visible options, numbered `0…n-1` in order. Hidden and used-up options take no index. `choose(i)` on a disabled option, or with an index out of range, is rejected and changes nothing.

## Option payloads

When a project needs choices that carry more than text, it declares a choice type with `@choice`:

```carto
@choice(label)
pub type DialogueOption
    label: Text
    icon: String?
    tone: Tone = neutral
```

When such a type is visible (declared in the module, or imported by name), every option carries a `payload` record of that type, with the label in the named field. Extra fields are given in parentheses, the same way the line sugar takes them:

```carto
> (icon: "sword", tone: hostile) "Draw your blade." -> fight
```

Arguments on an option without a visible `@choice` type are `E0010`.

## Fallback

`> else -> target` is taken **automatically** when no option is visible (all are hidden or used up). If no option is visible and there is no `else`, the runtime raises `R0201`. The analyzer warns ahead of time (`W0203`) when no option is provably always visible: an option without `once` whose `if` condition is absent or constant-true.

## Choices and events

While a choice is pending, the node's handlers and inherited handlers stay active. For example, a map-level `on leave -> end` still works while the player is looking at options, and a `when` handler can take the node away from a pending choice.

---
title: Building a setup wizard
description: Use kinded nodes, form events, groups, validation handlers and templates to build an installer flow.
order: 2
---

# Building a setup wizard

Carto is not only for games. In this tutorial you build a software installer: a sequence of screens with back/next navigation, form validation, a cancel confirmation and a final result. You will use kinded nodes, events with payloads, groups, and templates.

## 1. Screen types

A wizard screen is a node with a kind: a record type whose fields the node fills in, and that your UI receives when the screen is entered. Create `src/ui.carto`:

```carto
module ui

pub enum FieldKind
    text
    email
    path
    checkbox
    @display("Drop-down")
    select

pub type Step
    title: Text
    subtitle: Text?

pub type Prompt
    text: Text

pub type Paragraph
    text: Text

pub type Error
    text: Text

pub type Field
    id: String
    label: Text
    kind: FieldKind = text
    default: String = ""
```

`Step` and `Prompt` will be node kinds. `Paragraph`, `Error` and `Field` will be beats: items shown on the current screen.

## 2. Events and the result

Create `src/setup/install.carto`. Your UI talks to the flow with events:

```carto
pub type Config
    path: String
    shortcut: Bool = true
    components: List<String> = ["core"]
    telemetry: Bool = false

event next
event back
event cancel
event submit(values: Map<String, String>)

extern query path_writable(path: String) -> Bool
extern query disk_free_mb(path: String) -> Int
extern action write_config(cfg: Config)
```

`submit` carries the form's values. `path_writable` and `disk_free_mb` ask the host about the file system.

The wizard is a map that takes defaults and returns the final configuration, or `none` if the user cancels:

```carto
pub map installer(defaults: Config) -> Config?
    local
        cfg: Config = defaults
```

`local` declares state that belongs to this run of the map. It is initialized from the parameter.

## 3. Screens and navigation

```carto
    group steps
        on back -> back
        on next -> next

        node welcome: Step
            title = "Welcome"
            Paragraph("This wizard installs Acme Tools on your computer.")
            await

        node location: Step
            title = "Install location"
            Field("path", label: "Folder", kind: path, default: cfg.path)
            Field("shortcut", label: "Create desktop shortcut", kind: checkbox, default: str(cfg.shortcut))
```

- `node welcome: Step` is a kinded node. `title = "Welcome"` fills the payload. `subtitle` is optional and left as `none`.
- A group shares handlers among its nodes. Every step accepts `back` and `next`.
- `-> next` goes to the next node in declaration order. `-> back` returns to the previous node in this map's history. On the first screen, `back` has no history, so the map ends and returns `none`.
- `welcome` has no handlers of its own, so it needs an explicit `await` to wait for the group's.

## 4. Validation

The location screen checks the submitted folder before moving on:

```carto
            on submit(v) if not path_writable(v["path"])
                Error("You don't have permission to write to that folder.")
                -> self
            on submit(v) if disk_free_mb(v["path"]) < 500
                Error("At least 500 MB of free space is required.")
                -> self
            on submit(v)
                set cfg.path = v["path"]
                set cfg.shortcut = v["shortcut"] == "true"
                -> next
```

Handlers are tried in order and the first whose guard holds runs. `-> self` re-enters the screen, so the UI receives the `Step` payload again, then the `Error` beat, then the fields. A node with handlers of its own waits when its body ends, so `location` needs no `await`.

The remaining screens:

```carto
        node components: Step
            title = "Components"
            Field("docs", label: "Offline documentation", kind: checkbox)
            Field("samples", label: "Sample projects", kind: checkbox)
            on submit(v)
                set cfg.components = ["core"]
                set cfg.components += ["docs"] if v["docs"] == "true" else []
                set cfg.components += ["samples"] if v["samples"] == "true" else []
                -> next

        node privacy: Step
            title = "Privacy"
            Paragraph("Help us improve by sending anonymous usage statistics?")
            choice
                > "Yes, send statistics"
                    set cfg.telemetry = true
                    -> next
                > "No thanks" -> next

        node summary: Step
            title = "Ready to install"
            Paragraph("Installing to {path = cfg.path} with {n = len(cfg.components), plural, one {# component} other {# components}}.")
            on next
                do write_config(cfg)
                -> end(cfg)
```

- `privacy` uses a `choice` instead of a form. The group's `back` and `next` handlers still work while the choice is pending.
- `summary` declares its own `on next`. An unguarded handler shadows the group's `on next -> next`, which would be an error on the last node (`E0305`).
- `{n = …, plural, one {…} other {…}}` picks the right plural form for the active locale.
- `-> end(cfg)` returns the configuration to whoever started the wizard.

## 5. A reusable confirmation

Cancelling should ask first, from any screen. That is a pattern you will reuse, so write it as a template in `src/ui/templates.carto`:

```carto
module ui.templates

import ui.Prompt

pub template confirm(question: Text, yes: Target, no: Target)
    node ask: Prompt
        text = question
        choice
            > "Yes" -> yes
            > "No" -> no
```

A template is expanded at compile time. `Target` parameters take transition targets. Use it in the installer, together with a map-level handler:

```carto
    on cancel -> confirm_cancel

    use confirm as confirm_cancel(question: "Quit setup? Nothing has been installed yet.", yes: end, no: back)
```

The expansion creates the node `confirm_cancel.ask`. `-> confirm_cancel` goes to it. "No" goes `back` to whichever step the user cancelled from, because entering the confirmation pushed that step onto the history.

## The finished wizard

```carto
module setup.install

import ui.{Step, Paragraph, Field, Error}
import ui.templates.confirm

pub type Config
    path: String
    shortcut: Bool = true
    components: List<String> = ["core"]
    telemetry: Bool = false

event next
event back
event cancel
event submit(values: Map<String, String>)

extern query path_writable(path: String) -> Bool
extern query disk_free_mb(path: String) -> Int
extern action write_config(cfg: Config)

pub map installer(defaults: Config) -> Config?
    local
        cfg: Config = defaults

    on cancel -> confirm_cancel

    use confirm as confirm_cancel(question: "Quit setup? Nothing has been installed yet.", yes: end, no: back)

    group steps
        on back -> back
        on next -> next

        node welcome: Step
            title = "Welcome"
            Paragraph("This wizard installs Acme Tools on your computer.")
            await

        node location: Step
            title = "Install location"
            Field("path", label: "Folder", kind: path, default: cfg.path)
            Field("shortcut", label: "Create desktop shortcut", kind: checkbox, default: str(cfg.shortcut))
            on submit(v) if not path_writable(v["path"])
                Error("You don't have permission to write to that folder.")
                -> self
            on submit(v) if disk_free_mb(v["path"]) < 500
                Error("At least 500 MB of free space is required.")
                -> self
            on submit(v)
                set cfg.path = v["path"]
                set cfg.shortcut = v["shortcut"] == "true"
                -> next

        node components: Step
            title = "Components"
            Field("docs", label: "Offline documentation", kind: checkbox)
            Field("samples", label: "Sample projects", kind: checkbox)
            on submit(v)
                set cfg.components = ["core"]
                set cfg.components += ["docs"] if v["docs"] == "true" else []
                set cfg.components += ["samples"] if v["samples"] == "true" else []
                -> next

        node privacy: Step
            title = "Privacy"
            Paragraph("Help us improve by sending anonymous usage statistics?")
            choice
                > "Yes, send statistics"
                    set cfg.telemetry = true
                    -> next
                > "No thanks" -> next

        node summary: Step
            title = "Ready to install"
            Paragraph("Installing to {path = cfg.path} with {n = len(cfg.components), plural, one {# component} other {# components}}.")
            on next
                do write_config(cfg)
                -> end(cfg)
```

The `use` comes first, but the entry node is still `welcome`: nodes created by templates are never the entry. Add the map to `build.entries` and try it:

```sh
npx carto play installer --args '{"defaults": {"path": "/opt/acme"}}'
```

In `play`, send events with `:send next` and `:send submit {"values": {"path": "/tmp", "shortcut": "true"}}`.

Next: [Quests with tracks](/tutorials/quests).

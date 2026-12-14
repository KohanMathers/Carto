---
title: Getting started
description: Install the Carto toolchain, create a project, and run your first map and test.
order: 1
---

# Getting started

This page takes you from nothing to a running map with a passing test in about five minutes.

## Install

The toolchain is a Node.js package. It needs Node.js 22 or newer.

```sh
npm install --save-dev carto
npx carto --help
```

To work from a source checkout instead, run `npm install` in the checkout and use `node bin/carto.js` in place of `carto`. Node 23.6 or newer runs the TypeScript sources directly, so no build step is needed.

## Create a project

```sh
npx carto new hello
cd hello
```

This creates:

```text
hello/
├── carto.toml          project manifest
├── src/
│   ├── cast.carto      a speaker type, a line type and one character
│   └── main.carto      the map `intro`
└── tests/
    └── main.carto      one test
```

`carto.toml` names the project, the source folder, and the build entries: the maps a session can start from.

```toml
[project]
name    = "hello"
version = "0.1.0"
src     = "src"

[build]
out     = "build/hello.carto.json"
entries = ["main.intro"]
profile = "strict"

[locales]
source  = "en"
targets = []
dir     = "locales"
```

## Read the map

`src/main.carto`:

```carto
module main

import cast.{Line, guide}

pub state
    asked: Bool = false

pub map intro
    node hello
        guide: "Hello! Welcome to Carto."
        -> menu

    node menu
        choice
            > once "What is this?"
                guide (happy): "A language for mapping flows."
                set asked = true
                -> menu
            > "Bye." -> end
```

- `pub map intro` declares a map that other modules, and the build, can use.
- Each `node` is a step. `hello` is the entry node because it is declared first.
- `guide: "…"` is a line: sugar for constructing a `Line` record, because `cast.Line` is marked `@say(speaker, text)`.
- `-> menu` is a transition. `-> end` ends the map.
- `> once "…"` is a choice option that disappears after it has been chosen.

## Check, test and play

```sh
npx carto check      # all static analysis
npx carto test       # runs tests/*.carto
npx carto play intro # walk the map in your terminal
```

In `play`, press Enter to advance, type a number to choose an option, and type `:help` for commands such as `:state`, `:send` and `:save`.

## Build

```sh
npx carto build
```

This writes three files:

- `build/hello.carto.json`, the IR your game or app loads with the [runtime](/runtime);
- `carto.lock`, which keeps string IDs stable as you edit text ([localization](/language/localization));
- `locales/en.json`, the source-language string table.

Commit `carto.lock`. It is what keeps translations attached to the right lines.

## Next steps

- Follow the [dialogue tutorial](/tutorials/dialogue) to build a full conversation.
- Read [Embedding the runtime](/tutorials/host-integration) to drive the IR from your code.
- Install editor support: `carto lsp` is a language server ([tooling](/tooling/lsp)).

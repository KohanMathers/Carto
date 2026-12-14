---
title: Tooling
description: The carto command line - check, build, test, explore, play, fmt, graph, strings, codegen, replay and more.
order: 5
---

# Tooling

```text
carto [-C DIR] COMMAND [options]
```

Commands run in the project that contains the current directory (the nearest `carto.toml`), or in `DIR` with `-C`.

| Command                                                                                              | Purpose                                                                                                             |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `carto new NAME`                                                                                     | Create a new project with a sample map and test.                                                                    |
| `carto check [--release] [--json]`                                                                   | Run all analysis, including tests, without writing anything. `--json` prints diagnostics as JSON.                   |
| `carto build [--release] [--out FILE]`                                                               | Compile to IR. Also writes `carto.lock` and `locales/<source>.json`. `--release` makes missing translations errors. |
| `carto test [--coverage] [--filter TEXT]`                                                            | Run the tests in `tests/` ([tests](/language/testing)).                                                             |
| `carto explore MAP [--depth N] [--args JSON]`                                                        | Bounded state-space exploration ([tests](/language/testing)).                                                       |
| `carto play MAP [--seed N] [--locale L] [--args JSON] [--step] [--log FILE]`                         | Walk a map interactively in the terminal.                                                                           |
| `carto fmt [--check] [FILES…]`                                                                       | Canonical formatting. Without files, formats the whole project.                                                     |
| `carto graph MAP [--format dot\|mermaid\|svg] [--collapse-groups] [--highlight-unreached] [-o FILE]` | Render a map's flow graph.                                                                                          |
| `carto strings export [--format xliff\|po\|csv] [--locale L] [-o FILE]`                              | Export strings for translators.                                                                                     |
| `carto strings import FILE [--locale L]`                                                             | Import translations into `locales/<L>.json`.                                                                        |
| `carto strings pin`                                                                                  | Write the current auto IDs into the source as `~id`.                                                                |
| `carto strings stats`                                                                                | Translation progress per locale.                                                                                    |
| `carto codegen --lang ts\|cs\|rs\|gd\|lua [-o FILE]`                                                 | Generate host bindings ([codegen](/tooling/codegen)).                                                               |
| `carto replay LOG`                                                                                   | Replay a recorded session against the current IR and report divergence.                                             |
| `carto conformance DIR [--generate]`                                                                 | Run, or regenerate, the runtime [conformance suite](/runtime/conformance).                                          |
| `carto lsp`                                                                                          | Language server over stdio ([LSP](/tooling/lsp)).                                                                   |

A map name may be qualified (`game.tavern.tavern`) or an unambiguous suffix (`tavern`). Without a map, `explore`, `play` and `graph` use the first build entry.

## `play`

`play` shows nodes, beats, choices and waits, and runs actions by printing them. Queries return their first `@explore` value or a default, unless mocked.

| Input                                              | Effect                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------------- |
| Enter                                              | Step the next node or beat. Without `--step`, beats advance automatically. |
| a number                                           | Choose that option.                                                        |
| `:send EVENT [JSON] [@track]`                      | Send an event.                                                             |
| `:choose N [track]`, `:step [track]`               | Address a specific track.                                                  |
| `:set PATH JSON`, `:get PATH`, `:state`, `:tracks` | Inspect and change state.                                                  |
| `:mock QUERY JSON`                                 | Fix a query's result.                                                      |
| `:save FILE`, `:load FILE`                         | Save or restore the session.                                               |
| `:log FILE`                                        | Write the replay log for `carto replay`.                                   |
| `:quit`                                            | Leave.                                                                     |

## `fmt`

The formatter produces the canonical layout used throughout these docs:

- 4-space indentation, single blank lines, no trailing whitespace;
- canonical spacing between tokens: spaces around binary operators and `->`, none inside brackets or before commas and colons, `List<Map<String, Int>>` generics, `greta (happy): "…"` lines, `|x| x.name` lambdas, `#act=2` tags;
- aligned table pipes and aligned `->` in `branch` arms.

Comments and string contents are never changed. A line is only rewritten when the result lexes to exactly the same tokens, so formatting can never change a program's meaning. `fmt` is idempotent. `--check` lists the files that would change and exits non-zero.

## `graph`

`dot` and `mermaid` output draw groups as clusters. Inherited handlers that lead to the same place from every node are drawn once, from the group or from "(any node)". `svg` output is self-contained, uses a layered layout, and lists inherited handlers above the graph. `--collapse-groups` draws each group as one box. `--highlight-unreached` runs the tests and marks the nodes they never reach.

## `strings`

`export` writes every string with its current translation, status (`translated`, `stale` or `missing`), translator note, context (speaker, node, tags, file and line) and placeholders.

- **XLIFF 1.2**: `target state` is `translated`, `needs-review-translation` or `new`.
- **PO**: `msgctxt` is the string ID; stale entries are marked `fuzzy`.
- **CSV**: the columns are `id,source,target,status,note,context`.

`import` reads any of the three, recognized by the file extension (`.xliff`/`.xlf`, `.po`, `.csv`), and records each translation with the current source hash.

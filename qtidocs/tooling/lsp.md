---
title: Language server
description: carto lsp - diagnostics, hover, go-to-definition, references, rename with @renamed, graph preview and completion.
order: 1
---

# Language server

`carto lsp` speaks the Language Server Protocol over stdio. Point your editor's generic LSP client at it for `.carto` files, with the project folder as the workspace root.

| Feature          | Details                                                                                                                                                                                                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Diagnostics      | The whole project, including tests and locale files, is recompiled on every change, using unsaved editor buffers.                                                                                                                                                                                                                                     |
| Hover            | A declaration's kind, qualified name and `///` doc comment. On a string ID (`~id`), its source text. On a map, its flow graph as a Mermaid diagram and a link to the SVG.                                                                                                                                                                             |
| Go to definition | Declarations, nodes, and string IDs (to the line of the literal).                                                                                                                                                                                                                                                                                     |
| Find references  | Every use of a declaration or node, across modules, tests and imports.                                                                                                                                                                                                                                                                                |
| Rename           | Declarations, nodes and table rows, across every file, including `build.entries` in `carto.toml`. Renaming a node, map or state variable also writes `@renamed("old")` above it, or adds the old name to an existing `@renamed`, so existing saves still restore ([persistence](/language/persistence)). Renaming to a name that is taken is refused. |
| Code lens        | "Show graph" above each map. It renders `build/graphs/<map>.svg` and asks the editor to open it (`window/showDocument`).                                                                                                                                                                                                                              |
| Completion       | Keywords, the module's declarations and imports, and node names.                                                                                                                                                                                                                                                                                      |

## Custom requests

- `workspace/executeCommand` with command `carto.showGraph` and argument `"<map>"` renders the graph and returns `{ uri, mermaid }`.
- `carto/graph` with params `{ map, format }` returns the graph as `dot`, `mermaid` or `svg` text.

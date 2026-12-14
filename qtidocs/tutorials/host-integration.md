---
title: Embedding the runtime
description: Drive Carto sessions from a game or app - the host loop, externs, events, typed bindings and saves.
order: 5
---

# Embedding the runtime

Carto decides what happens next. Your host (a game engine, UI framework or server) decides how it looks. This tutorial wires the tavern project into a TypeScript host. The same structure works in any language with a runtime port or generated bindings.

## 1. Build the IR

```sh
npx carto build
```

`build/tavern-demo.carto.json` is everything the runtime needs. Ship it with your game.

## 2. Generate typed bindings

```sh
npx carto codegen --lang ts -o src/carto.gen.ts
```

This gives you types for every record (`Line`, `Step`, `JournalEntry`, …), the event and map names, and an `Externs` interface listing every query and action your host must provide.

## 3. Implement the externs

```ts
import { load } from "carto/runtime";
import { makeHost, Maps, Events, type Externs } from "./carto.gen.ts";

const externs: Externs = {
  "game.tavern.player_level": () => player.level,
  "game.tavern.play_sfx": (id: string) => audio.play(id),
  "setup.install.path_writable": (path: string) => fs.canWrite(path),
  "setup.install.disk_free_mb": (path: string) => fs.freeMb(path),
  "setup.install.write_config": cfg => settings.save(cfg),
};
```

If the program gains an extern, this object stops type-checking until you implement it.

- Queries should be cheap and deterministic for a given game state. The runtime calls each query at most once per host call for the same arguments.
- Actions run synchronously, in order. If one throws, the session is poisoned and every later call throws: restore from your last save.

## 4. The host loop

```ts
const program = load(JSON.parse(readFileSync("build/tavern-demo.carto.json", "utf8")));
const session = program.start(Maps.tavern, { host: makeHost(externs), seed: Date.now() });

async function pump() {
  for (;;) {
    const outputs = session.pending();
    const next = outputs.find(o => o.kind === "node" || o.kind === "beat");
    if (next) {
      if (next.kind === "beat") await ui.show(next.type, next.value, next.track);
      else ui.enterScene(next.node, next.payload);
      session.step(next.track);
      continue;
    }
    const choices = outputs.find(o => o.kind === "choices");
    if (choices) {
      const i = await ui.choose(choices.options.map(o => ({ text: program.render(o.label), enabled: o.enabled })));
      session.choose(i, choices.track);
      continue;
    }
    return;   // every track is waiting for an event, or the session has ended
  }
}
```

- `node` outputs come first, when a node is entered, with the node's payload.
- `beat` outputs are your lines, journal entries, form fields: anything the map emits. Step each one when the player has seen it.
- `choices` come with `index`, `label`, `enabled`, a `reason` for disabled options, `tags`, and a `payload` if you declared a `@choice` type.
- `waiting` means the track is waiting for an event. `events` lists the ones it accepts.

Each input returns a `StepResult` with `notices`: `trackEnded` when a track (or, for `main`, the session) ends, `raised` for events tracks raise, and `rejected` when an input could not apply.

## 5. Send events

Game happenings become events:

```ts
session.send(Events.leave);                                        // the player walked away
session.send("game.quests.cellar.enemy_killed", { kind: "giant_rat" });
await pump();
```

An event that no waiting track accepts is rejected, harmlessly. Events are only accepted while a track is waiting (at a choice, an `await`, or a node with handlers), never in the middle of showing beats.

## 6. Data references and text

Beats refer to data by reference, so `line.speaker` is `{ "$ref": "game.cast.greta" }`. Look the record up once:

```ts
const speaker = program.ir.data[line.speaker.$ref].value;   // { name, portrait, color, … }
```

Text values render with `program.render(value)`, or arrive as strings once you call `program.setLocale(…)` ([localization tutorial](/tutorials/localization)). Enum values look like `{ "$enum": "game.cast.Mood", "v": "happy" }`.

## 7. Save and load

```ts
localStorage.setItem("slot1", session.save());
const { session: restored, migration } = program.restore(localStorage.getItem("slot1")!, makeHost(externs));
```

A save can be made between any two calls. It restores exactly, pending outputs included. Saves made with an older build migrate to the new one: renamed nodes and variables follow their `@renamed` aliases, and deleted nodes fall back to a `@recover` node or the map's entry. The `migration` notices tell you what changed ([persistence](/language/persistence)).

## 8. Bug reports with replays

Start sessions with `record: true` in development builds. When something goes wrong, attach `session.replayLog()` to the bug report. `carto replay log.json` re-runs it against the current build and shows the first input where the results differ.

## Other languages

`carto codegen` also generates bindings for C# (`System.Text.Json`), Rust (`serde`), GDScript (Godot 4) and Lua. They decode the runtime's values into typed records and route extern calls to your code ([codegen](/tooling/codegen)). A runtime port must pass the [conformance suite](/runtime/conformance).

Next: [Testing your flows](/tutorials/testing).

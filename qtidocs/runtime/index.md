---
title: Runtime API
description: The TypeScript reference runtime - loading the IR, driving sessions, rendering text, saving and restoring.
order: 4
---

# Runtime API

The reference runtime is TypeScript. Ports to other languages should keep the same names, adapted to their naming conventions, and must pass the [conformance suite](/runtime/conformance).

```ts
import { load } from "carto/runtime";
```

## Interface

```ts
type TrackId = string;            // "main", "game.quests.cellar.cellar", "game.npc.barks[greta]"
type Value = null | boolean | number | string | Value[] | { [k: string]: Value };

interface Host {
  query(name: string, args: Value[]): Value;     // extern queries, by qualified name
  action(name: string, args: Value[]): void;     // extern actions; throwing poisons the session
  resolveText?(id: string, args: Record<string, Value>, locale: string): string;
}

type Output =
  | { kind: "node";    track: TrackId; map: string; node: string; nodeKind: string | null;
      payload: Record<string, Value>; tags: string[]; meta: Record<string, Value> }
  | { kind: "beat";    track: TrackId; type: string; value: Record<string, Value>;
      tags: string[]; meta: Record<string, Value> }
  | { kind: "choices"; track: TrackId; options: ChoiceOption[] }
  | { kind: "waiting"; track: TrackId; events: string[]; until?: boolean; joining?: TrackId };

interface ChoiceOption {
  index: number; label: Value; enabled: boolean; reason?: Value;
  tags: string[]; meta: Record<string, Value>; payload?: Record<string, Value>;
}

type Notice =
  | { kind: "trackEnded"; track: TrackId; value: Value; reason: "end" | "stopped" | "session_ended" }
  | { kind: "rejected";   reason: string }
  | { kind: "raised";     event: string; args: Record<string, Value>; from: TrackId }
  | { kind: "migration";  code: string; message: string };

interface StepResult {
  pending: Output[];      // one per live track, in scheduling order
  notices: Notice[];      // what happened during this call, in order
  ended: boolean;         // true once `main` has ended
}

declare function load(ir: object | string): Program;   // rejects an unsupported `format`

class Program {
  readonly format: "carto-ir/1";
  readonly ir: IRProgram;
  start(root: string, opts: { host: Host; args?: Record<string, Value>; seed?: number | bigint;
                              overrides?: Record<string, Value>; record?: boolean }): Session;
  restore(save: Uint8Array | string, host: Host): { session: Session; migration: Notice[] };
  setLocale(locale: string, strings?: object): void;
  render(text: Value): string;        // a Text value to a string in the active locale
  display(value: Value): string;      // any value as interpolation would show it
}

class Session {
  pending(): Output[];
  step(track?: TrackId): StepResult;                              // track defaults to "main"
  choose(index: number, track?: TrackId): StepResult;
  send(event: string, payload?: Record<string, Value>, track?: TrackId): StepResult;
  spawn(track: TrackId, args?: Record<string, Value>): StepResult; // host-side spawn
  stop(track: TrackId): StepResult;

  get(path: string): Value;              // a global, e.g. "game.tavern.gold"
  set(path: string, v: Value): void;     // validated against the declared type; logged for replay
  tracks(): { id: TrackId; map: string; node: string; stack: string[] }[];
  visits(node: string): number;          // qualified node name

  save(): string;                        // canonical JSON
  readonly ended: boolean;
  readonly poisoned: boolean;
  replayLog(): object | null;            // when started with record: true
}
```

## Driving a session

A host that uses a single track can ignore tracks entirely: it calls `step()`, `choose(i)` and `send(e)`, and reads `pending()[0]`.

```ts
const program = load(ir);
const session = program.start("game.tavern.tavern", { host, seed: 42 });

for (;;) {
  const out = session.pending()[0];
  if (!out) break;                                    // the session has ended
  if (out.kind === "node") { showScene(out); session.step(); }
  else if (out.kind === "beat") { await showLine(out.value); session.step(); }
  else if (out.kind === "choices") session.choose(await pickOption(out.options));
  else await nextGameEvent(session);                  // waiting: send events when they happen
}
```

With several tracks, step each `node` or `beat` output on its own track (`session.step(out.track)`), and send events without a track to broadcast them.

## Starting

- `root` is a qualified map name, or an unambiguous suffix of one.
- `args` fills the root map's parameters. Values are validated and normalized: a host may pass an enum as a plain variant string, and record fields with defaults may be left out.
- `overrides` sets globals before the session starts, by qualified or unambiguous short name.
- `seed` seeds the [RNG](/language/variation). The default is 0.
- `record: true` keeps a replay log, read with `replayLog()` and replayed with `carto replay`.

The first `node` output is pending as soon as `start` returns.

## Inputs and results

- Every input returns a `StepResult`. An input that cannot apply produces a `rejected` notice and changes nothing.
- `send` takes the event's parameters by name. It accepts a qualified event name or an unambiguous short one.
- An exception from a host callback, or a runtime error (an `Error` whose `code` is the `R` code), poisons the session. Restore it from a save to continue.

## Text and locales

- Without a locale, `Text` values arrive as `{"$text": id, "args": {…}}` and `program.render(v)` turns them into strings using the source text from the IR.
- `program.setLocale("fr", localeFile)` selects a locale and its strings, given as a locale file (`{"locale", "strings": {id: {text, …}}}`) or a flat `{id: text}` object. Strings without a translation fall back to the source text. From then on, outputs and notices arrive with every `Text` value already rendered to a string.
- `host.resolveText`, if present, replaces the built-in lookup and formatting entirely.

See [values](/runtime/values) for how every Carto type appears in outputs.

## Saving and restoring

```ts
const save = session.save();                      // a string; store it anywhere
const { session: s2, migration } = program.restore(save, host);
```

Restoring a save made with a different program migrates it ([persistence](/language/persistence)). The returned notices describe what changed.

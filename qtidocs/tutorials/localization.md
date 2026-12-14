---
title: Localizing your content
description: Prepare strings for translation, work with translators, handle plurals, and switch locales at run time.
order: 4
---

# Localizing your content

Every `Text` in Carto is localizable from the start: lines, choice labels, payload fields, data. This tutorial takes the tavern project through a translation into French.

## 1. Declare your locales

```toml
[locales]
source  = "en"
targets = ["fr"]
dir     = "locales"
```

`carto check` now reports the missing French translations as `W0603`, once, with a count. With `carto build --release` they are errors, so you cannot ship untranslated text by accident.

## 2. String IDs

Build the project:

```sh
npx carto build
```

Every `Text` literal has an ID, such as `game.tavern.tavern.menu.1` (the first string in node `menu`), and `game.items.items.ale.name` (the `name` of the table row `ale`). `locales/en.json` lists them, and `carto.lock` remembers them.

Commit `carto.lock`. When you edit a line, the lock file keeps its ID, so the translation stays attached and is marked stale for review instead of being lost. When you insert a new line, it gets a new ID, and the IDs of the lines around it do not change.

For lines that must never move, pin the ID:

```carto
greta: "Welcome, stranger." ~greta_welcome
```

`npx carto strings pin` pins every current auto ID in the source at once, which is a good idea before the first hand-off to translators.

## 3. Give translators context

```carto
//! Greta is gruff but kind. Keep it short.
greta: "Welcome, stranger. First time in Millbrook?"
```

The `//!` note, the speaker, the node, the tags, and the file and line all travel with the string when you export it.

## 4. Placeholders

```carto
greta: "Safe roads, {player.name}." if reputation >= 0
> "Buy an ale ({items.ale.price}g)" requires can_afford(items.ale.price)
```

Translators see `Safe roads, {name}.` and `Buy an ale ({price}g)`. A simple path is named after its last segment. Anything more complex must be named explicitly:

```carto
greta: "That's {total = items.ale.price * 2} for two."
```

A translation that drops or renames a placeholder is an error (`E0605`).

## 5. Plurals and gender

```carto
Paragraph("Installing to {path = cfg.path} with {n = len(cfg.components), plural, one {# component} other {# components}}.")
narrator: "{gender = hero.gender, select, f {She} m {He} other {They}} nods."
```

`plural` cases are the CLDR categories of the target language (`one`, `few`, `many`, `other`, and so on), plus exact matches like `=0`. Translators write the cases their language needs:

```text
{n, plural, one {# composant} other {# composants}}
```

`select` matches enum variants, strings or booleans.

## 6. Export, translate, import

```sh
npx carto strings export --format xliff --locale fr -o fr.xliff
# … send fr.xliff to your translators, get it back …
npx carto strings import fr.xliff
npx carto strings stats
```

`po` and `csv` work too. `stats` shows progress:

```text
52 strings (source locale: en)
  fr        52 translated     0 stale     0 missing  (100%)
```

`locales/fr.json` is plain JSON, and you can also edit it directly.

## 7. Switch locales at run time

```ts
const program = load(ir);
program.setLocale("fr", JSON.parse(readFileSync("locales/fr.json", "utf8")));
const session = program.start("game.tavern.tavern", { host });
// beats, labels and payloads now arrive as French strings
```

Without `setLocale`, `Text` values arrive as `{"$text": id, "args": {…}}`, and you render them with `program.render(value)`, which is useful if your engine handles fonts or text layout per string. Try a locale in the terminal with `npx carto play tavern --locale fr`.

Next: [Embedding the runtime](/tutorials/host-integration).

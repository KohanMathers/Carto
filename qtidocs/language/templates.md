---
title: Templates
description: Compile-time, parameterized fragments of nodes that expand inside a map.
order: 14
---

# Templates

A template is a compile-time, parameterized fragment of nodes that expands inside a map. It is for structural reuse. A map is a runtime subroutine.

|                       | `map`                       | `template`                                      |
| --------------------- | --------------------------- | ----------------------------------------------- |
| Resolved              | at run time (`call` / `->`) | at compile time (`use`)                         |
| Own locals            | yes                         | no. Its `local`s become locals of the host map. |
| Own history and frame | yes                         | no                                              |
| Parameters            | runtime values              | values, `Target`s, `Text`, `fn`s, types         |

## Declaring a template

```carto
pub template confirm(question: Text, yes: Target, no: Target)
    node ask: Prompt
        text = question
        choice
            > "Yes" -> yes
            > "No" -> no
```

A template body holds the same items as a map body: nodes, groups, handlers, `local` blocks and
further `use`s.

## Using a template

```carto
pub map installer(defaults: Config) -> Config?
    on cancel -> confirm_cancel

    use confirm as confirm_cancel(question: "Quit setup?", yes: end, no: back)
    ...
```

- An expansion named `confirm_cancel` creates nodes named `confirm_cancel.<node>`, here
  `confirm_cancel.ask`. The expansion's own name refers to its first node. Groups declared in the
  template are prefixed the same way.
- Expanded nodes inherit the handlers of the groups and map around the `use`, and a template's
  top-level handlers apply to its own nodes.
- A `Target` argument can be any [transition target](/language/transitions), including `end`,
  `end(value)`, `back`, a node, or a map. It is resolved where the `use` is written.
- Templates are hygienic. Names inside the template resolve where the template is
  declared, apart from its parameters and its own nodes and locals. Value arguments are
  checked where the `use` is written.
- Inside the template body, `outer.x` reads the host's local `x`, so a template that touches the
  host's state has to say so explicitly.
- A template may `use` other templates. Recursive expansion is `E0401`.
- Templates may declare `local` variables. They become locals of the host map, prefixed with the
  expansion name (`confirm_cancel.picks`).
- Expanded nodes are not candidates for the map's entry node.

## Type and function parameters

```carto
pub template pick_one<T>(prompt: Text, a: T, b: T, label: fn(T) -> Text, into: Target)
    node ask
        Say(prompt)
        choice
            > "{l = label(a)}" -> into
            > "{l = label(b)}" -> into

pub map main
    use pick_one<Hero> as who(prompt: "Choose", a: ann, b: bob, label: hero_label, into: done)
    use pick_one as again(prompt: "Again", a: ann, b: bob, label: |h| h.name, into: done)
    ...
```

- Type arguments may be given (`pick_one<Hero>`) or inferred from value arguments.
- Function-typed parameters take a named `fn`, a lambda (`|x| x.name`), or a `const` whose value
  is a lambda. Calls are inlined. A named `fn`'s body is checked where the `fn` is declared, and
  its arguments where the call is written.

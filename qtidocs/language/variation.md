---
title: Variation and randomness
description: vary blocks and the exact specification of the seeded random number generator.
order: 13
---

# Variation and randomness

## `vary`

`vary` picks one branch each time it executes:

```carto
vary cycle
    - greta: "Back again?"
    - greta: "The usual?"
    - greta: "You again."
```

| Mode       | Behavior                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| `sequence` | Branches 1, 2, …, n, then n forever. This is the default.                                                    |
| `cycle`    | 1, 2, …, n, 1, 2, …                                                                                          |
| `once`     | 1, 2, …, n, then nothing.                                                                                    |
| `shuffle`  | A random permutation. A new permutation is drawn when it runs out, and it never repeats the last item first. |
| `random`   | An independent weighted draw each time.                                                                      |

A branch is `-` followed by a statement on the same line, by an indented block, or both. In `random` mode, a branch can carry a weight, `- (3)`, which defaults to 1. Weights are positive integer literals, and are only allowed in `random` mode (`E0001`):

```carto
vary random
    - (3) greta: "Nice weather."
    - (1)
        greta: "Rats in the cellar again."
        set heard_rats = true
```

The counters and permutations of a `vary` are part of the saved session state. Each `vary` has a stable key, `<module>.<map>.<node>.v<n>` where `n` counts the `vary` blocks of the node from 0. Pin it with `~key` on the `vary` line (`vary cycle ~greeting`), which gives the key `<module>.greeting`.

`vary once` can run no branch, so it never counts as ending a block in flow analysis.

## Seeds

Each session has one RNG. It is seeded when the session starts and saved with the session. Every random function draws from it in execution order, which makes runs deterministic. Every runtime must implement the algorithms below bit for bit, so the same seed gives the same results in every runtime. All arithmetic is unsigned, modulo 2^64 or 2^32.

Generator. PCG32 (XSH-RR 64/32):

```text
state: u64, inc: u64

seed(s: u64):                         // the session seed, taken modulo 2^64
  state = 0; inc = (0xda3e39cb94b95bdb << 1) | 1     // = 0xb47c73972972b7b7
  next(); state += s; next()

next() -> u32:
  old = state
  state = old * 6364136223846793005 + inc
  xorshifted = u32(((old >> 18) ^ old) >> 27)
  rot = u32(old >> 59)
  return (xorshifted >> rot) | (xorshifted << ((-rot) & 31))

bounded(n: u32, n >= 1) -> u32:       // unbiased, in [0, n)
  threshold = (2^32 - n) % n
  loop: r = next(); if r >= threshold: return r % n
```

This is `pcg32_srandom(seed, 0xda3e39cb94b95bdb)` from the PCG reference implementation. As a check, with `inc = (54 << 1) | 1` and seed 42, the first outputs are `a15c02b7 7b47f409 ba1d3330`.

**Derived functions:**

| Function             | Algorithm                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `random_int(lo, hi)` | `lo + bounded(hi - lo + 1)`. `R0405` if `hi < lo` or the range is wider than 2^32. A range of exactly 2^32 uses `lo + next()`.                                                                              |
| `chance(p)`          | Always draws exactly once: `next() < floor(clamp(p, 0, 1) * 2^32)`.                                                                                                                                         |
| `pick(list)`         | `list[bounded(len(list))]`. `R0406` if the list is empty.                                                                                                                                                   |
| `vary random`        | `r = bounded(total weight)`. Takes the first branch whose cumulative weight is greater than `r`, in declaration order.                                                                                      |
| `vary shuffle`       | Fisher–Yates: for `i` from `n-1` down to `1`, `j = bounded(i + 1)`, then swap `i` and `j`. If `n > 1` and the new permutation starts with the branch that was played last, swap its first and last entries. |

A save stores `state` and `inc` as 16-digit lowercase hex strings.

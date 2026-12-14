import { RuntimeError } from "./values.ts";

const M64 = (1n << 64n) - 1n;
const MULT = 6364136223846793005n;
const DEFAULT_INC = ((0xda3e39cb94b95bdbn << 1n) | 1n) & M64;

export class Rng {
  state = 0n;
  inc = DEFAULT_INC;

  static seeded(seed: number | bigint): Rng {
    const r = new Rng();
    r.seed(seed);
    return r;
  }

  seed(s: number | bigint) {
    const sv = BigInt.asUintN(64, typeof s === "bigint" ? s : BigInt(Math.trunc(s)));
    this.state = 0n;
    this.inc = DEFAULT_INC;
    this.next();
    this.state = (this.state + sv) & M64;
    this.next();
  }

  next(): number {
    const old = this.state;
    this.state = (old * MULT + this.inc) & M64;
    const xorshifted = Number((((old >> 18n) ^ old) >> 27n) & 0xffffffffn) >>> 0;
    const rot = Number(old >> 59n);
    return ((xorshifted >>> rot) | (xorshifted << ((-rot) & 31))) >>> 0;
  }

  bounded(n: number): number {
    if (n < 1) throw new RuntimeError("R0405", "bounded(n) requires n >= 1");
    const threshold = ((2 ** 32 - n) % n) >>> 0;
    for (; ;) {
      const r = this.next();
      if (r >= threshold) return r % n;
    }
  }

  randomInt(lo: number, hi: number): number {
    const span = hi - lo + 1;
    if (hi < lo || span > 2 ** 32) throw new RuntimeError("R0405", `Invalid random_int range ${lo}..${hi}`);
    if (span === 2 ** 32) return lo + this.next();
    return lo + this.bounded(span);
  }

  chance(p: number): boolean {
    const c = Math.min(1, Math.max(0, p));
    return this.next() < Math.floor(c * 2 ** 32);
  }

  save(): { state: string; inc: string } {
    return { state: this.state.toString(16).padStart(16, "0"), inc: this.inc.toString(16).padStart(16, "0") };
  }

  static restore(s: { state: string; inc: string }): Rng {
    const r = new Rng();
    r.state = BigInt("0x" + s.state);
    r.inc = BigInt("0x" + s.inc);
    return r;
  }
}

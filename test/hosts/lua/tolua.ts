import type { Fixture } from "../fixture.ts";
export function fixtureToLua(fx: Fixture): string {
  const v = (x: unknown): string => {
    if (x === null) return "NULL";
    if (typeof x === "string") return JSON.stringify(x);
    if (typeof x === "number" || typeof x === "boolean") return String(x);
    if (Array.isArray(x)) return "{" + x.map(v).join(", ") + "}";
    return "{" + Object.entries(x as object).map(([k, y]) => `[${JSON.stringify(k)}] = ${v(y)}`).join(", ") + "}";
  };
  return `local NULL = setmetatable({}, { __tostring = function() return "null" end })\nreturn { NULL = NULL, records = ${v(fx.records)}, calls = ${v(fx.calls)} }\n`;
}

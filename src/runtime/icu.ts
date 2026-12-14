export type MsgPart =
  | string
  | { hash: true }
  | { arg: string; kind?: "plural" | "select"; cases?: { key: string; parts: MsgPart[] }[] };

const cache = new Map<string, MsgPart[]>();

export function parseMessage(src: string): MsgPart[] {
  const c = cache.get(src);
  if (c) return c;
  const r = parseParts(src, 0, false, false).parts;
  cache.set(src, r);
  return r;
}

function parseParts(s: string, i: number, inPlural: boolean, nested: boolean): { parts: MsgPart[]; end: number } {
  const parts: MsgPart[] = [];
  let buf = "";
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length) { buf += s[i + 1]; i += 2; continue; }
    if (c === "}" && nested) break;
    if (c === "#" && inPlural) { if (buf) parts.push(buf); buf = ""; parts.push({ hash: true }); i++; continue; }
    if (c === "{") {
      if (buf) parts.push(buf); buf = "";
      let j = i + 1;
      while (j < s.length && s[j] !== "}" && s[j] !== ",") j++;
      const arg = s.slice(i + 1, j).trim();
      if (s[j] === "}") { parts.push({ arg }); i = j + 1; continue; }
      let k = j + 1;
      while (k < s.length && s[k] !== ",") k++;
      const kind = s.slice(j + 1, k).trim() as "plural" | "select";
      k++;
      const cases: { key: string; parts: MsgPart[] }[] = [];
      for (; ;) {
        while (k < s.length && /\s/.test(s[k])) k++;
        if (s[k] === "}" || k >= s.length) { k++; break; }
        let e = k;
        while (e < s.length && !/[\s{]/.test(s[e])) e++;
        const key = s.slice(k, e);
        while (e < s.length && /\s/.test(s[e])) e++;
        if (s[e] !== "{") throw new Error(`Malformed message: expected '{' after '${key}' in ${JSON.stringify(s)}`);
        const sub = parseParts(s, e + 1, kind === "plural", true);
        cases.push({ key, parts: sub.parts });
        k = sub.end + 1;
      }
      parts.push({ arg, kind, cases });
      i = k;
      continue;
    }
    buf += c;
    i++;
  }
  if (buf) parts.push(buf);
  return { parts, end: i };
}

export function placeholders(src: string): string[] {
  const out = new Set<string>();
  const walk = (ps: MsgPart[]) => {
    for (const p of ps) {
      if (typeof p === "object" && "arg" in p) {
        out.add(p.arg);
        p.cases?.forEach(c => walk(c.parts));
      }
    }
  };
  walk(parseMessage(src));
  return [...out].sort();
}

const pluralRules = new Map<string, Intl.PluralRules>();
export function pluralCategory(locale: string, n: number): string {
  let r = pluralRules.get(locale);
  if (!r) {
    try { r = new Intl.PluralRules(locale); } catch { r = new Intl.PluralRules("en"); }
    pluralRules.set(locale, r);
  }
  return r.select(n);
}

export function formatMessage(
  src: string,
  args: Record<string, unknown>,
  locale: string,
  display: (v: unknown) => string,
  selectKey: (v: unknown) => string,
): string {
  const run = (ps: MsgPart[], num: number | null): string => {
    let out = "";
    for (const p of ps) {
      if (typeof p === "string") { out += p; continue; }
      if ("hash" in p) { out += num === null ? "#" : formatNumber(num, locale); continue; }
      const v = args[p.arg];
      if (!p.kind) { out += display(v); continue; }
      if (p.kind === "plural") {
        const n = typeof v === "number" ? v : Number(v);
        const exact = p.cases!.find(c => c.key === "=" + n);
        const cat = pluralCategory(locale, n);
        const c = exact ?? p.cases!.find(c => c.key === cat) ?? p.cases!.find(c => c.key === "other")!;
        out += run(c.parts, n);
      } else {
        const key = selectKey(v);
        const c = p.cases!.find(c => c.key === key) ?? p.cases!.find(c => c.key === "other")!;
        out += run(c.parts, num);
      }
    }
    return out;
  };
  return run(parseMessage(src), null);
}

export function formatNumber(n: number, _locale: string): string {
  return String(n);
}

export function escapeMsg(s: string, inPlural: boolean): string {
  let r = s.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
  if (inPlural) r = r.replace(/#/g, "\\#");
  return r;
}

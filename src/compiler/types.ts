export type Ty =
  | { k: "Bool" } | { k: "Int" } | { k: "Float" } | { k: "String" } | { k: "Text" }
  | { k: "None" } | { k: "Any" } | { k: "Target" } | { k: "Unknown" } | { k: "Void" }
  | { k: "List"; el: Ty }
  | { k: "Map"; val: Ty }
  | { k: "Opt"; inner: Ty }
  | { k: "Record"; name: string; args: Ty[] }
  | { k: "Enum"; name: string }
  | { k: "Fn"; params: Ty[]; ret: Ty }
  | { k: "Param"; name: string };

export const T = {
  Bool: { k: "Bool" } as Ty, Int: { k: "Int" } as Ty, Float: { k: "Float" } as Ty,
  String: { k: "String" } as Ty, Text: { k: "Text" } as Ty, None: { k: "None" } as Ty,
  Any: { k: "Any" } as Ty, Target: { k: "Target" } as Ty, Unknown: { k: "Unknown" } as Ty, Void: { k: "Void" } as Ty,
  List: (el: Ty): Ty => ({ k: "List", el }),
  Map: (val: Ty): Ty => ({ k: "Map", val }),
  Opt: (inner: Ty): Ty => inner.k === "Opt" || inner.k === "None" ? inner : ({ k: "Opt", inner }),
};

export function tyStr(t: Ty): string {
  switch (t.k) {
    case "List": return `List<${tyStr(t.el)}>`;
    case "Map": return `Map<String, ${tyStr(t.val)}>`;
    case "Opt": return `${tyStr(t.inner)}?`;
    case "Record": return t.args.length ? `${t.name}<${t.args.map(tyStr).join(", ")}>` : t.name;
    case "Enum": return t.name;
    case "Fn": return `fn(${t.params.map(tyStr).join(", ")}) -> ${tyStr(t.ret)}`;
    case "Param": return t.name;
    default: return t.k;
  }
}

export function tyShow(t: Ty): string {
  return tyStr(t).replace(/(?:[a-z_][A-Za-z0-9_]*\.)+([A-Z])/g, "$1");
}

export function tyEq(a: Ty, b: Ty): boolean {
  if (a.k !== b.k) return false;
  switch (a.k) {
    case "List": return tyEq(a.el, (b as typeof a).el);
    case "Map": return tyEq(a.val, (b as typeof a).val);
    case "Opt": return tyEq(a.inner, (b as typeof a).inner);
    case "Record": { const bb = b as typeof a; return a.name === bb.name && a.args.length === bb.args.length && a.args.every((x, i) => tyEq(x, bb.args[i])); }
    case "Enum": return a.name === (b as typeof a).name;
    case "Param": return a.name === (b as typeof a).name;
    case "Fn": { const bb = b as typeof a; return a.params.length === bb.params.length && a.params.every((x, i) => tyEq(x, bb.params[i])) && tyEq(a.ret, bb.ret); }
    default: return true;
  }
}

export function isNumeric(t: Ty) { return t.k === "Int" || t.k === "Float"; }
export function isOpt(t: Ty) { return t.k === "Opt" || t.k === "None"; }
export function unOpt(t: Ty): Ty { return t.k === "Opt" ? t.inner : t; }

export function assignable(from: Ty, to: Ty, opts: { anyOk?: boolean } = {}): boolean {
  if (from.k === "Unknown" || to.k === "Unknown") return true;
  if (to.k === "Any") return true;
  if (from.k === "Any") return !!opts.anyOk;
  if (tyEq(from, to)) return true;
  if (from.k === "Int" && to.k === "Float") return true;
  if (to.k === "Opt") {
    if (from.k === "None") return true;
    if (from.k === "Opt") return assignable(from.inner, to.inner, opts) && (from.inner.k === to.inner.k || tyEq(from.inner, to.inner) || from.inner.k === "Unknown");
    return assignable(from, to.inner, opts);
  }
  if (from.k === "List" && to.k === "List") return tyEq(from.el, to.el) || from.el.k === "Unknown";
  if (from.k === "Map" && to.k === "Map") return tyEq(from.val, to.val) || from.val.k === "Unknown";
  return false;
}

export function substTy(t: Ty, sub: Map<string, Ty>): Ty {
  switch (t.k) {
    case "Param": return sub.get(t.name) ?? t;
    case "List": return T.List(substTy(t.el, sub));
    case "Map": return T.Map(substTy(t.val, sub));
    case "Opt": return T.Opt(substTy(t.inner, sub));
    case "Record": return { k: "Record", name: t.name, args: t.args.map(a => substTy(a, sub)) };
    case "Fn": return { k: "Fn", params: t.params.map(p => substTy(p, sub)), ret: substTy(t.ret, sub) };
    default: return t;
  }
}

export function unify(decl: Ty, actual: Ty, sub: Map<string, Ty>): boolean {
  if (decl.k === "Param") {
    const cur = sub.get(decl.name);
    if (!cur) { sub.set(decl.name, actual); return true; }
    return assignable(actual, cur);
  }
  if (decl.k === "List" && actual.k === "List") return unify(decl.el, actual.el, sub);
  if (decl.k === "Map" && actual.k === "Map") return unify(decl.val, actual.val, sub);
  if (decl.k === "Opt") return actual.k === "None" || unify(decl.inner, unOpt(actual), sub);
  if (decl.k === "Record" && actual.k === "Record" && decl.name === actual.name) return decl.args.every((a, i) => unify(a, actual.args[i], sub));
  return assignable(actual, decl);
}

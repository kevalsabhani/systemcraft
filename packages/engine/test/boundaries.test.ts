// The layer rules of docs/DESIGN.md, enforced: who may import what, and that the engine, the knowledge base and the
// shared types use no clock, randomness, network, environment or DOM.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

const root = resolve(__dirname, "../../..");
const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
const read = (f: string) => readFileSync(join(root, f), "utf8");
const walk = (n: ts.Node, see: (n: ts.Node) => void): void => { see(n); ts.forEachChild(n, (c) => walk(c, see)); };
const parse = (src: string) => ts.createSourceFile("x.tsx", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
/** Everything a file loads, read from its syntax tree: import and export … from, import("…"), require("…") and the types in
 *  import("…").T. An address that is worked out at run time cannot be checked, so it counts as one that is not allowed. */
export function loads(src: string): { name: string; typeOnly: boolean }[] {
  const out: { name: string; typeOnly: boolean }[] = [];
  const add = (e: ts.Node | undefined, typeOnly = false) => { out.push({ name: e && ts.isStringLiteralLike(e) ? e.text : "(worked out at run time)", typeOnly }); };
  walk(parse(src), (n) => {
    if (ts.isImportDeclaration(n)) add(n.moduleSpecifier, !!n.importClause?.isTypeOnly || (!!n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings) && !n.importClause.name && n.importClause.namedBindings.elements.length > 0 && n.importClause.namedBindings.elements.every((x) => x.isTypeOnly)));
    else if (ts.isExportDeclaration(n) && n.moduleSpecifier) add(n.moduleSpecifier, n.isTypeOnly);
    else if (ts.isExternalModuleReference(n)) add(n.expression);
    else if (ts.isImportTypeNode(n)) add(ts.isLiteralTypeNode(n.argument) ? n.argument.literal : undefined, true);
    else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) add(n.arguments[0]);
  });
  return out;
}
/** package names a file imports (relative paths left out) */
const imports = (src: string) => loads(src).map((x) => x.name).filter((x) => !x.startsWith(".") && !x.startsWith("/"));
/** code with comments and string contents removed, so prose cannot trip the purity check */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');

/** relative imports that leave their own package: a way round the package names above */
const escapes = (dir: string) => files(dir).flatMap((f) => loads(read(f)).map((x) => x.name).filter((x) => /^[./]/.test(x) && !resolve(root, f, "..", x).startsWith(resolve(root, dir) + "/")).map((x) => `${f}: ${x}`));

/** Every name of a global that a pure file may not mention, used in any way: called, read, taken apart or passed on. A
 *  property of the same name ("tier.location") or a key ("{ process: 1 }") is not one of them. */
const IMPURE_NAMES = "Date|Intl|performance|crypto|fetch|XMLHttpRequest|WebSocket|EventSource|process|setTimeout|setInterval|setImmediate|queueMicrotask|requestAnimationFrame|localStorage|sessionStorage|indexedDB|globalThis|self|global|require|eval|Function|Buffer|Worker|postMessage|console";
/** a template's own text is prose, but what stands inside its ${…} is code */
const unquoted = (src: string) => { let s = code(src), was; do { was = s; s = s.replace(/`(?:\\.|[^`\\$]|\$(?!\{))*`/g, '""').replace(/`(?:\\.|[^`\\$]|\$(?!\{))*\$\{([^{}`]*)\}/g, "$1; `"); } while (s !== was); return s; };
export function impurities(src: string): string[] {
  const s = unquoted(src);
  return [
    ...[...s.matchAll(new RegExp(String.raw`(?<![\w$.])(?:${IMPURE_NAMES})\b(?!\s*\??:(?!:))`, "g"))].map((m) => m[0]),
    ...[...s.matchAll(/(?<![\w$.])(?:document|window|navigator|location)(?=\s*(?:\??\.\s*[A-Za-z[]|\[|[,;)]))/g)].map((m) => m[0]),
    // Math is allowed for its arithmetic only: written out in full, and never its random
    ...[...s.matchAll(/(?<![\w$.])Math\b(?!\.[a-zA-Z])|Math\.random/g)].map((m) => m[0]),
    // a way to the global Function that names none of it: (0).constructor.constructor("…")
    ...[...s.matchAll(/\.\s*constructor\b|__proto__/g), ...src.matchAll(/["'`](?:constructor|__proto__)["'`]/g)].map((m) => m[0]),
    ...[...s.matchAll(/\bimport\.meta\b|\.\s*toLocale(?:Date|Time)String\b|\bimport\s*\(/g)].map((m) => m[0]),
    // text that depends on the machine's language: a locale must be named, and names are ordered with < and >
    ...[...s.matchAll(/\.\s*toLocaleString\s*\(\s*(?:undefined\b[^)]*)?\)|\.\s*localeCompare\b|\.\s*toLocale(?:Upper|Lower)Case\b/g)].map((m) => m[0]),
  ];
}

/** Sums done on an engine figure, also through a name it was given first ("const c = r.monthlyCost.value ?? 0; c * 1.1").
 *  Comparing two figures to put designs in order is not one: x.value - y.value inside sort(). */
/** functions of the engine that return a figure of a design */
const FIGURE_FUNCTIONS = /^(?:planningCost|transferCost|modeCost|maxConnections|grownPeak)$/;
const FIGURE_NAME = /^(?:value|delta|time|price|unitPrice|(?:\w+C|c)ost(?:Always|DuringPeak)?|(?:\w+L|l)atency(?:Ms)?|(?:\w+U|u)tilisation)$/;
export function arithmetic(src: string): string[] {
  const file = parse(src), named = new Set<string>(), lists = new Set<string>(), getters = new Set<string>(), out: string[] = [];
  const figure = (e: ts.Node): boolean => {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return figure(e.expression);
    if (ts.isPropertyAccessExpression(e)) return FIGURE_NAME.test(e.name.text) || (named.has(`.${e.name.text}`) && !/^(?:length|size)$/.test(e.name.text));
    if (ts.isElementAccessExpression(e)) return ts.isStringLiteralLike(e.argumentExpression) && FIGURE_NAME.test(e.argumentExpression.text);
    if (ts.isIdentifier(e)) return named.has(e.text);
    if (ts.isConditionalExpression(e)) return figure(e.whenTrue) || figure(e.whenFalse);
    if (ts.isBinaryExpression(e)) return figure(e.left) || figure(e.right);
    if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && getters.has(e.expression.text)) return true;
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && /^(?:toFixed|toPrecision|valueOf)$/.test(e.expression.name.text)) return figure(e.expression.expression);
    // a figure read back out of its text: parseFloat(handle.text.slice(1))
    if (ts.isCallExpression(e) && /^(?:Number\.)?(?:parseFloat|parseInt)$|^Number$/.test(e.expression.getText(file)) && e.arguments.some((x) => /\.text\b/.test(x.getText(file)))) return true;
    return ts.isCallExpression(e) && /^(?:Math\.\w+|Number)$/.test(e.expression.getText(file)) && e.arguments.some((x) => figure(x) || (ts.isSpreadElement(x) && list(x.expression)));
  };
  const gives = (f: ts.Node | undefined): boolean => !!f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f) || ts.isFunctionDeclaration(f)) && !!f.body && (ts.isBlock(f.body) ? f.body.statements.some((x) => ts.isReturnStatement(x) && !!x.expression && figure(x.expression)) : figure(f.body));
  // the engine's own functions that return a figure
  for (const st of file.statements) if (ts.isImportDeclaration(st) && /engine/.test(st.moduleSpecifier.getText(file)) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) for (const x of st.importClause.namedBindings.elements) if (FIGURE_FUNCTIONS.test((x.propertyName ?? x.name).text)) getters.add(x.name.text);
  // a function that hands a figure on: const priceOf = (r) => r.monthlyCost.value ?? 0
  walk(file, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && gives(n.initializer)) getters.add(n.name.text);
    if (ts.isFunctionDeclaration(n) && n.name && gives(n)) getters.add(n.name.text);
  });
  walk(file, (n) => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && !ts.isArrowFunction(n.initializer) && figure(n.initializer)) named.add(n.name.text); });
  // a name given its figure later (let t; t = r.monthlyCost.value), and a figure kept under another name in an object
  walk(file, (n) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && figure(n.right)) { if (ts.isIdentifier(n.left)) named.add(n.left.text); else if (ts.isPropertyAccessExpression(n.left)) named.add(`.${n.left.name.text}`); }
    if (ts.isPropertyAssignment(n) && !ts.isStringLiteralLike(n.initializer) && figure(n.initializer) && !ts.isBinaryExpression(n.initializer)) named.add(`.${n.name.getText(file)}`);
  });
  // const { value } = r.monthlyCost, const { value: v } = …
  walk(file, (n) => { if (ts.isBindingElement(n) && ts.isIdentifier(n.name) && ts.isObjectBindingPattern(n.parent) && FIGURE_NAME.test((n.propertyName ?? n.name).getText(file))) named.add(n.name.text); });
  /** a list of figures: runs.map((r) => r.monthlyCost.value), and what is filtered from one */
  function list(e: ts.Node): boolean { return (ts.isArrayLiteralExpression(e) ? e.elements.some(figure) : ts.isIdentifier(e) ? lists.has(e.text) : ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) ? (/^(?:map|flatMap)$/.test(e.expression.name.text) && gives(e.arguments[0])) || (/^(?:filter|slice|concat)$/.test(e.expression.name.text) && list(e.expression.expression)) : false); }
  walk(file, (n) => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && list(n.initializer)) lists.add(n.name.text); });
  // for (const c of costs), const [a, b] = costs
  walk(file, (n) => {
    if (ts.isForOfStatement(n) && ts.isVariableDeclarationList(n.initializer) && list(n.expression)) for (const d of n.initializer.declarations) if (ts.isIdentifier(d.name)) named.add(d.name.text);
    if (ts.isVariableDeclaration(n) && ts.isArrayBindingPattern(n.name) && n.initializer && list(n.initializer)) for (const b of n.name.elements) if (ts.isBindingElement(b) && ts.isIdentifier(b.name)) named.add(b.name.text);
  });
  /** which of its arguments a function adds up, by its name */
  const helpers = new Map<string, Set<number>>();
  const sums = (f: ts.SignatureDeclaration & { body?: ts.Node }): Set<number> => {
    const at = new Set<number>(), names = f.parameters.map((x) => x.name.getText(file));
    // × 100 and ÷ 1e6 show a share as a percentage and requests in millions: the same figure, written another way
    if (f.body) walk(f.body, (n) => { if (ts.isBinaryExpression(n) && SUMS.has(n.operatorToken.kind) && !text(n) && !/^(?:100|1e6)$/.test(n.right.getText(file))) for (const e of [n.left, n.right]) { const i = ts.isIdentifier(e) ? names.indexOf(e.text) : -1; if (i >= 0) at.add(i); } });
    return at;
  };
  const text = (e: ts.Node): boolean => ts.isStringLiteralLike(e) || ts.isTemplateExpression(e) || (ts.isBinaryExpression(e) && (text(e.left) || text(e.right)));
  const SUMS = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken, ts.SyntaxKind.AsteriskEqualsToken, ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.AsteriskAsteriskToken, ts.SyntaxKind.PercentToken]);
  const sorting = (n: ts.Node): boolean => { for (let p = n.parent; p; p = p.parent) if (ts.isCallExpression(p.parent ?? p) && ts.isArrowFunction(p)) { const f = (p.parent as ts.CallExpression).expression; return ts.isPropertyAccessExpression(f) && /^(?:sort|toSorted)$/.test(f.name.text); } return false; };
  walk(file, (n) => {
    if (ts.isFunctionDeclaration(n) && n.name) helpers.set(n.name.text, sums(n));
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) helpers.set(n.name.text, sums(n.initializer));
  });
  walk(file, (n) => {
    if (!ts.isCallExpression(n)) return;
    const f = n.expression, by = ts.isIdentifier(f) ? helpers.get(f.text) : undefined;
    // figures handed to a function that does sums, by name or written on the spot: costs.map(yearly), costs.map((c) => c * 12)
    if (ts.isPropertyAccessExpression(f) && /^(?:map|flatMap|forEach)$/.test(f.name.text) && list(f.expression) && n.arguments[0]) {
      const g = n.arguments[0];
      if (ts.isIdentifier(g) ? helpers.get(g.text)?.has(0) : (ts.isArrowFunction(g) || ts.isFunctionExpression(g)) && sums(g).has(0)) out.push(n.getText(file).slice(0, 90));
    }
    if (by && n.arguments.some((a, k) => by.has(k) && figure(a))) out.push(n.getText(file).slice(0, 90));
    if (ts.isPropertyAccessExpression(f) && /^reduce(?:Right)?$/.test(f.name.text) && list(f.expression) && n.arguments[0] && (ts.isArrowFunction(n.arguments[0]) ? sums(n.arguments[0]).size > 0 : ts.isIdentifier(n.arguments[0]) && !!helpers.get(n.arguments[0].text)?.size)) out.push(n.getText(file).slice(0, 90));
  });
  walk(file, (n) => { if (ts.isBinaryExpression(n) && SUMS.has(n.operatorToken.kind) && !text(n) && (figure(n.left) || figure(n.right)) && !sorting(n)) out.push(n.getText(file).slice(0, 90)); });
  return out;
}

/** State kept between calls: a list, map or object at the top of a file that a function in it changes. */
export function keptState(src: string): string[] {
  const file = parse(src), top = new Set<string>(), taken = new Set<string>(), alias = new Set<ts.Node>(), out: string[] = [];
  for (const st of file.statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
    if (!(st.declarationList.flags & ts.NodeFlags.Const)) out.push(d.getText(file).slice(0, 60)); // let and var can be set again
    else if (ts.isIdentifier(d.name)) top.add(d.name.text);
  }
  // what a file imports, and its own functions, outlive a call too: STANDARD.calls++, run.count = 1
  for (const st of file.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) top.add(st.name.text);
    if (ts.isImportDeclaration(st)) { const c = st.importClause; if (c?.name) top.add(c.name.text); if (c?.namedBindings) { if (ts.isNamespaceImport(c.namedBindings)) top.add(c.namedBindings.name.text); else for (const x of c.namedBindings.elements) top.add(x.name.text); } }
  }
  const plain = (e: ts.Node): ts.Node => (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) ? plain(e.expression) : e);
  /** what a function called on the spot keeps for the functions it returns: (() => { let n = 0; return () => ++n; })() */
  const closed = new Map<ts.Node, Set<string>>();
  walk(file, (n) => {
    const f = ts.isCallExpression(n) ? plain(n.expression) : null;
    if (!f || !(ts.isArrowFunction(f) || ts.isFunctionExpression(f)) || !ts.isBlock(f.body)) return;
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return;
    closed.set(f, new Set(f.body.statements.flatMap((x) => (ts.isVariableStatement(x) ? x.declarationList.declarations.map((d) => d.name.getText(file)) : []))));
  });
  // a second name for the same list or map: const m = memo; m.set(…)
  for (let grew = true; grew;) { grew = false; walk(file, (n) => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) { const e = plain(n.initializer); if (ts.isIdentifier(e) && top.has(e.text) && !top.has(n.name.text) && n.parent.parent.parent !== file) { top.add(n.name.text); alias.add(n); grew = true; } } }); }
  // and one taken out of an object: const { m } = store; m.push(1)
  walk(file, (n) => { if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && n.parent.parent.parent !== file) { const r = plain(n.initializer), of = ts.isIdentifier(r) ? r.text : null; if (of && top.has(of)) for (const b of n.name.elements) if (ts.isIdentifier(b.name)) { taken.add(b.name.text); } } });
  const root = (e: ts.Node): string | null => (ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e) ? root(e.expression) : null);
  const inside = (n: ts.Node) => { for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return true; return false; };
  /** the name belongs to something nearer than the top of the file */
  const local = (n: ts.Node, name: string) => { for (let p = n.parent; p && !ts.isSourceFile(p); p = p.parent) { let found = false; if (ts.isFunctionLike(p) && p.parameters.some((x) => x.name.getText(file).split(/\W+/).includes(name))) return true; if (ts.isBlock(p)) for (const s of p.statements) if (ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText(file).split(/\W+/).includes(name))) found = true; if (found) return true; } return false; };
  const isAlias = (r: string) => [...alias].some((d) => (d as ts.VariableDeclaration).name.getText(file) === r);
  const hit = (n: ts.Node, e: ts.Node) => {
    const r = root(e);
    if (!r) return;
    let kept = (top.has(r) && inside(n) && (isAlias(r) || !local(n, r))) || taken.has(r), deep = false;
    for (let p = n.parent; p; p = p.parent) { if (closed.get(p)?.has(r) && deep) kept = true; if (ts.isFunctionLike(p)) deep = true; }
    if (kept) out.push(n.getText(file).slice(0, 80));
  };
  // an object, a generator or a searching pattern at the top of the file keeps its place between calls
  const classes = new Set<string>(), makers = new Set<string>(), searching = new Set<string>();
  walk(file, (n) => {
    if (ts.isClassDeclaration(n) && n.name) { let own = false; walk(n, (x) => { if ((ts.isPrefixUnaryExpression(x) || ts.isPostfixUnaryExpression(x)) && /^this\./.test(x.operand.getText(file)) && /\+\+|--/.test(x.getText(file))) own = true; if (ts.isBinaryExpression(x) && x.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && x.operatorToken.kind <= ts.SyntaxKind.LastAssignment && /^this\b/.test(x.left.getText(file))) own = true; if (ts.isCallExpression(x) && /^this\..*\.(?:push|pop|shift|unshift|splice|set|add|delete|clear)$/.test(x.expression.getText(file))) own = true; }); if (own) classes.add(n.name.text); }
    if (ts.isFunctionDeclaration(n) && n.asteriskToken && n.name) makers.add(n.name.text);
  });
  for (const st of file.statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
    const e = d.initializer && plain(d.initializer);
    if (!e) continue;
    if (ts.isNewExpression(e) && classes.has(e.expression.getText(file))) out.push(d.getText(file).slice(0, 60));
    if (ts.isCallExpression(e)) { const f = plain(e.expression); if ((ts.isFunctionExpression(f) && f.asteriskToken) || (ts.isIdentifier(f) && makers.has(f.text))) out.push(d.getText(file).slice(0, 60)); }
    if (ts.isRegularExpressionLiteral(e) && /[gy][a-z]*$/.test(e.text.slice(e.text.lastIndexOf("/")))) searching.add(d.name.getText(file));
  }
  walk(file, (n) => { if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(?:test|exec)$/.test(n.expression.name.text) && searching.has(n.expression.expression.getText(file)) && inside(n)) out.push(n.getText(file).slice(0, 80)); });
  // a class's own static field, unless it is read-only, and a list or map handed to a function that changes it
  walk(file, (n) => { if (ts.isPropertyDeclaration(n) && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) && !n.modifiers.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)) out.push(n.getText(file).slice(0, 60)); });
  const CHANGES = /^(?:push|pop|shift|unshift|splice|set|add|delete|clear)$/, changed = new Map<string, Set<number>>();
  const changes = (f: ts.SignatureDeclaration & { body?: ts.Node }) => { const names = f.parameters.map((x) => x.name.getText(file)), at = new Set<number>(); if (f.body) walk(f.body, (n) => { const e = ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && CHANGES.test(n.expression.name.text) ? n.expression.expression : ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && !ts.isIdentifier(n.left) ? n.left : null, i = e ? names.indexOf(root(e) ?? "") : -1; if (i >= 0) at.add(i); }); return at; };
  walk(file, (n) => { if (ts.isFunctionDeclaration(n) && n.name) changed.set(n.name.text, changes(n)); if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isArrowFunction(n.initializer)) changed.set(n.name.text, changes(n.initializer)); });
  walk(file, (n) => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && inside(n)) { const by = changed.get(n.expression.text); n.arguments.forEach((a, i) => { if (by?.has(i) && ts.isIdentifier(a) && top.has(a.text) && !local(n, a.text)) out.push(n.getText(file).slice(0, 80)); }); } });
  walk(file, (n) => {
    if (ts.isCallExpression(n) && /^(?:Object\.(?:assign|defineProperty)|Atomics\.\w+)$/.test(n.expression.getText(file)) && n.arguments[0]) hit(n, n.arguments[0]);
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && (!ts.isIdentifier(n.left) || !top.has(n.left.text))) hit(n, n.left);
    else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) hit(n, n.operand);
    else if (ts.isDeleteExpression(n)) hit(n, n.expression);
    else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear)$/.test(n.expression.name.text)) hit(n, n.expression.expression);
  });
  return out;
}

const ALLOWED: Record<string, RegExp> = {
  "packages/shared/src": /^$/,
  "packages/knowledge/src": /^(@systemcraft\/shared)$/,
  "packages/engine/src": /^(@systemcraft\/(shared|knowledge)|decimal\.js|@noble\/hashes(\/.*)?)$/,
};

describe("the purity check itself", () => {
  it.each(["(5).toLocaleString()", "(5).toLocaleString(undefined, { maximumFractionDigits: 2 })", "a.localeCompare(b)", "new Date()", "const { random } = Math;", 'globalThis["Date"]["now"]()', "new Intl.DateTimeFormat().format()", "navigator.language", "Math.random()", 'const m = "random"; Math[m]()', "`at ${Date.now()}`", "const f = fetch; f(x)", "process.env.X", "await import(name)", "(0, eval)(x)", '(0).constructor.constructor("return Date.now()")()'])("catches: %s", (s) => expect(impurities(s)).not.toEqual([]));
  it.each(["Math.round(1.5)", "tier.location", "const x = { process: 1, date: 2 };", "// new Date()", '"fetch the row"', "`the window is ${w} minutes`", "interface Update { date: string }"])("allows: %s", (s) => expect(impurities(s)).toEqual([]));
});

describe("the import check itself", () => {
  it.each(['import fs from"node:fs"', 'import{readFileSync}from"node:fs"', 'export * from "node:fs"', 'const x = await import("node:fs")', 'const x = require("node:fs")', 'import x = require("node:fs")', 'import "node:fs"', "import(`node:fs`)", 'type T = import("node:fs").Stats'])("sees: %s", (s) => expect(imports(s)).toEqual(["node:fs"]));
  it("does not let an address through that is worked out at run time, nor take one from a comment", () => {
    expect(imports('import("node:" + "fs")')).toEqual(["(worked out at run time)"]);
    expect(imports('// import fs from "node:fs"\nconst s = \'from "node:fs"\';')).toEqual([]);
  });
});

describe("the arithmetic check itself", () => {
  it.each(["const costs = rs.map((r) => r.monthlyCost.value); const x = Math.max(...costs) * 1.1;", "const costs = rs.map((r) => r.monthlyCost.value); let t = 0; for (const c of costs) t += c;", "const [a, b] = rs.map((r) => r.monthlyCost.value); const d = a - b;", "const y = Number(r.value.toFixed(0)) * 12;", "const f = ({ monthlyCost: { value: c } }) => c * 12;", 'import { planningCost } from "@systemcraft/engine"; const f = (r) => (planningCost(r) ?? 0) * 12;', "const f = (r) => r.time * 2;", "const f = (p, n) => p.price * n.tier.replicas * 730;", "const f = (ws) => parseFloat(ws.handles.f1.text.slice(1)) * 2;", "a.monthlyCost.value! - b.monthlyCost.value!", "0.05 * run.result.monthlyCost.value", "x.value + 1", "r.totalCost / 12", "const c = r.monthlyCost.value ?? 0; const d = c * 1.1;", "const priceOf = (r) => r.monthlyCost.value ?? 0; const y = priceOf(r) * 12;", "function priceOf(r) { return r.monthlyCost.value; } const y = priceOf(a) + priceOf(b);", "[a.value, b.value].reduce((x, y) => x + y);", "(x.value ?? 0) + 5", "let t = 0; t += r.cost;", "Math.max(1, r.value!) * 3", "r.totalCostAlways * 2", "r.worstLatency + 1", "const { value } = r.monthlyCost; value * 2", "const { value: v } = r.monthlyCost; const x = v + 1;", "const add = (a, b) => a + b; add(r.monthlyCost.value, 1)", "const vs = rs.map((r) => r.monthlyCost.value); vs.reduce((a, b) => a + b, 0)", "rs.map((r) => r.cost).filter(Boolean).reduce((a, b) => a + b, 0)", "const o = { total: r.monthlyCost.value }; o.total * 12", "let t; t = r.monthlyCost.value; t * 2", "r.monthlyCost['value'] * 12", "r.cost ** 2", "r.cost % 7", "const year = (c) => c * 12; rs.map((r) => r.cost).map(year)", "rs.map((r) => r.cost).map((c) => c * 12)"])("catches: %s", (s) => expect(arithmetic(s)).not.toEqual([]));
  it.each(["a.value > b.value", "list.sort((x, y) => x.cost! - y.cost!)", "f(a.value, b.value)", "const n = i + 1;", 'const t = "costs " + r.value;'])("allows: %s", (s) => expect(arithmetic(s)).toEqual([]));
});

describe("the check for kept state itself", () => {
  it.each(["import { STANDARD } from \"x\"; export const f = () => { STANDARD.calls++; };", "export function f() { f.calls = 1; }", "class Z { n = 0; next() { return ++this.n; } } const z = new Z(); export const f = () => z.next();", "const g = (function* () { let n = 0; while (true) yield n++; })(); export const f = () => g.next().value;", "const r = /a/g; export const f = (s) => r.test(s);", "const b = new Int32Array(1); export const f = () => Atomics.add(b, 0, 1);", "let n = 0;", "const memo = new Map(); export function f(k) { memo.set(k, 1); }", "const last = { at: 0 }; const f = () => { last.at = 1; };", "const seen = []; function f() { seen.push(1); }", "const c = { n: 0 }; function f() { c.n++; }", "const next = (() => { let n = 0; return () => ++n; })();", "const get = (() => { const m = new Map(); return (k) => { m.set(k, 1); }; })();", "class A { static n = 0; }", "const memo = new Map(); function f(k) { const m = memo; m.set(k, 1); }", "const memo = new Map(); const put = (m, k) => { m.set(k, 1); }; function f(k) { put(memo, k); }", "const store = { m: [] }; function f() { const { m } = store; m.push(1); }"])("catches: %s", (s) => expect(keptState(s)).not.toEqual([]));
  it.each(["const T = new Map([[1, 2]]); T.set(3, 4);", "const xs = [1]; function f() { const xs = []; xs.push(1); }", "const T = [1]; const f = (T) => { T.push(2); };", "const T = { a: 1 }; export const f = () => T.a;"])("allows: %s", (s) => expect(keptState(s)).toEqual([]));
});

describe("layer boundaries", () => {
  for (const [dir, ok] of Object.entries(ALLOWED)) {
    it(`${dir} imports only what its layer may`, () => {
      expect(files(dir).flatMap((f) => imports(read(f)).filter((i) => !ok.test(i)).map((i) => `${f}: ${i}`))).toEqual([]);
    });
    it(`${dir} is pure: no clock, randomness, network, environment or DOM`, () => {
      expect(files(dir).flatMap((f) => impurities(read(f)).map((m) => `${f}: ${m}`))).toEqual([]);
    });
  }
  it("the web app loads only the packages listed here: no orchestrator, no LLM SDK", () => {
    const ok = /^(@systemcraft\/(shared|knowledge|engine|integrations(\/text)?)|react|react-dom(\/client)?|@xyflow\/react(\/.*)?|html-to-image|tailwindcss|@fontsource-variable\/inter)$/;
    expect(files("apps/web/src").flatMap((f) => imports(read(f)).filter((i) => !ok.test(i)).map((i) => `${f}: ${i}`))).toEqual([]);
  });
  it("the importers and the command line use the engine and files, never the server, the web app or the LLM", () => {
    const ok = /^(@systemcraft\/(shared|knowledge|engine)|yaml|node:(fs|util|child_process|path))$/;
    expect(files("packages/integrations/src").flatMap((f) => imports(read(f)).filter((i) => !ok.test(i)).map((i) => `${f}: ${i}`))).toEqual([]);
  });
  it.each([...Object.keys(ALLOWED), "packages/integrations/src", "packages/orchestrator/src", "apps/web/src"])("%s reaches other packages only by name", (dir) => expect(escapes(dir)).toEqual([]));
  it("the server does not import the web app", () => {
    expect(files("packages/orchestrator/src").flatMap((f) => imports(read(f)).filter((i) => /systemcraft\/web|^react/.test(i)).map((i) => `${f}: ${i}`))).toEqual([]);
  });
  it("the web app calls its own server only: no address of another host is fetched", () => {
    expect(files("apps/web/src").flatMap((f) => [...read(f).matchAll(/(?:fetch|EventSource|WebSocket|sendBeacon)\s*\(\s*[`"'](?:https?|wss?):/g)].map((m) => `${f}: ${m[0]}`))).toEqual([]);
  });
  it("the server's packages are the ones listed here", () => {
    const ok = /^(@systemcraft\/(shared|knowledge|engine)|node:(crypto|fs|os|path|net|worker_threads|async_hooks)|fastify|@fastify\/[a-z-]+|pg|openid-client|@anthropic-ai\/sdk(\/.*)?)$/;
    expect(files("packages/orchestrator/src").flatMap((f) => imports(read(f)).filter((i) => !ok.test(i)).map((i) => `${f}: ${i}`))).toEqual([]);
  });
  it("one place in the web app talks to the network, and only to paths of its own server", () => {
    const users = files("apps/web/src").filter((f) => /(?<![\w$.])(?:fetch|EventSource|WebSocket|XMLHttpRequest|sendBeacon)\b/.test(unquoted(read(f))) || /navigator\s*\.\s*sendBeacon/.test(read(f)));
    expect(users).toEqual([join("apps/web/src", "api.ts")]);
    const api = read(join("apps/web/src", "api.ts"));
    expect([...api.matchAll(/\bcall(?:<[^(]*>)?\(\s*[`"']([^`"']*)/g)].map((m) => m[1]).filter((p) => !/^\/(?:api|auth)\//.test(p))).toEqual([]);
  });
  it("only llm.ts reaches a model: no other file loads the SDK, names its address or fetches", () => {
    const others = files("packages/orchestrator/src").filter((f) => !f.endsWith("llm.ts"));
    expect(others.filter((f) => /import\s*\(\s*["'`]@anthropic-ai|require\s*\(\s*["'`]@anthropic-ai|api\.anthropic\.com|\/v1\/messages/.test(read(f).replace(/^\s*(?:\/\/|\/?\*).*$/gm, "")))).toEqual([]);
    expect(others.filter((f) => /(?<![\w$.])(?:fetch|WebSocket|EventSource|XMLHttpRequest)\b/.test(unquoted(read(f)))).map((f) => f.replace(/^.*src./, ""))).toEqual([]);
  });
  it("the importers never touch the network", () => {
    expect(files("packages/integrations/src").filter((f) => /(?<![\w$.])(?:fetch|XMLHttpRequest|WebSocket|EventSource)\b/.test(unquoted(read(f))))).toEqual([]);
  });
  it("the web app loads nothing through an image or script address either", () => {
    expect(files("apps/web/src").filter((f) => /new\s+Image\b|\.src\s*=(?!=)|createElement\(\s*["'`](?:script|img|iframe|link)/.test(read(f)))).toEqual([]);
  });
  it("the server leaves the arithmetic to the engine: no figure is added, subtracted, multiplied or divided there", () => {
    // what the AI costs to run is the server's own count, not a figure of a design
    const own = ["llm.ts", "meter.ts", "shared-meter.ts", "metrics.ts"];
    expect(files("packages/orchestrator/src").filter((f) => !own.some((n) => f.endsWith(`/${n}`))).flatMap((f) => arithmetic(read(f)).map((m) => `${f}: ${m}`))).toEqual([]);
  });
  it("the web app and the importers only subtract two figures, or take a share of one, to show a change", () => {
    // Prove it works the engine's sums out a second time, on purpose, to check them
    const own = ["proveit.ts", "ProveIt.tsx"];
    // row() of check.ts prints a figure beside the one it was
    const show = (m: string) => /^row\(/.test(m) || /^[^+*]*-[^+*]*$/.test(m) || /\*\s*100\b|\b100\s*\*|\/ 100\b/.test(m);
    expect(["apps/web/src", "packages/integrations/src"].flatMap(files).filter((f) => !own.some((n) => f.endsWith(`/${n}`))).flatMap((f) => arithmetic(read(f)).filter((m) => !show(m)).map((m) => `${f}: ${m}`))).toEqual([]);
  });
  it("the engine, the knowledge base and the shared types keep nothing between two calls", () => {
    expect(["packages/engine/src", "packages/knowledge/src", "packages/shared/src"].flatMap(files).flatMap((f) => keptState(read(f)).map((m) => `${f}: ${m}`))).toEqual([]);
  });
  it("the shared package holds types only: nothing in it runs", () => {
    expect(files("packages/shared/src").flatMap((f) => [...unquoted(read(f)).matchAll(/^(?:export )?(?:const|function|class|enum|async)\b.*$/gm)].map((m) => `${f}: ${m[0]}`))).toEqual([]);
  });
  it("only llm.ts loads the LLM SDK at run time (types may be imported elsewhere)", () => {
    const users = files("packages/orchestrator/src").filter((f) => loads(read(f)).some((x) => !x.typeOnly && x.name.startsWith("@anthropic-ai/sdk")));
    expect(users).toEqual([join("packages/orchestrator/src", "llm.ts")]);
  });
});

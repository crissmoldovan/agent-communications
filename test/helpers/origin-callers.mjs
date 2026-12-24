import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';

/*
 * Finds, in the repository's own source, every use of a function that says which app started this process: core's
 * `desktopAppOrigin`, and each function that asks it for its own callers (`desktop-origin-callers.mjs` names those).
 * Read with the compiler's own parser, so a use in a comment, a string, an import or a type is not one, and a use
 * passed as a value, as `deps.appOrigin ?? desktopAppOrigin`, is.
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const slash = (path) => path.split(sep).join('/');

/** Every folder that holds code which ships or is run: never tests, what was built, or what was installed. */
const NOT_SOURCE = new Set(['node_modules', 'dist', 'target', 'test', 'tests', 'e2e', 'docs', 'gen']);
const CODE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|jsx)$/u;

/** The repository's code files, by their path from its root. */
export function codeFiles(root = ROOT) {
  const files = [];
  const visit = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!NOT_SOURCE.has(entry.name)) visit(path);
      } else if (entry.isFile() && CODE.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(path);
    }
  };
  visit(root);
  return files.sort();
}

/** The name a function is called by where it is declared, or undefined for one passed or kept without a name. */
function nameOf(node) {
  if (node.kind === SyntaxKind.FunctionDeclaration || node.kind === SyntaxKind.MethodDeclaration)
    return node.name?.text;
  if (node.kind !== SyntaxKind.ArrowFunction && node.kind !== SyntaxKind.FunctionExpression) return undefined;
  return node.parent?.kind === SyntaxKind.VariableDeclaration ? node.parent.name.text : undefined;
}

/** The nearest function with a name around a node. */
function within(node) {
  for (let up = node.parent; up !== undefined; up = up.parent) {
    const name = nameOf(up);
    if (name !== undefined) return name;
  }
  return '(the file)';
}

/** Whether an identifier only names the function — where it is imported, exported, declared or typed — and never uses it. */
function onlyNames(node) {
  const { parent } = node;
  switch (parent.kind) {
    case SyntaxKind.ImportSpecifier:
    case SyntaxKind.ExportSpecifier:
    case SyntaxKind.BindingElement:
      // Under another name it would be used unseen, so naming it anew counts as a use.
      return parent.propertyName === undefined;
    case SyntaxKind.TypeQuery:
    case SyntaxKind.PropertySignature:
      return true;
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.VariableDeclaration:
    case SyntaxKind.Parameter:
    case SyntaxKind.PropertyAssignment:
      return parent.name === node;
    case SyntaxKind.PropertyAccessExpression:
      // `deps.appOrigin` is another thing's property; `core.desktopAppOrigin` is the function.
      return false;
    default:
      return false;
  }
}

/** The call a used function is the callee of, looking through `(a ?? f)(…)`; undefined for one passed on as a value. */
function callOf(node) {
  let at = node;
  while (
    at.parent !== undefined &&
    [SyntaxKind.ParenthesizedExpression, SyntaxKind.BinaryExpression, SyntaxKind.PropertyAccessExpression].includes(
      at.parent.kind,
    )
  )
    at = at.parent;
  return at.parent?.kind === SyntaxKind.CallExpression && at.parent.expression === at ? at.parent : undefined;
}

const flat = (node, source) => source.text.slice(node.getStart(source), node.end).replace(/\s+/gu, ' ');

/** The nearest `case '…':` around a node, inside the same function: which command of a CLI it is in. */
function commandOf(node, source) {
  for (let up = node.parent; up !== undefined && nameOf(up) === undefined; up = up.parent)
    if (up.kind === SyntaxKind.CaseClause) return `case ${flat(up.expression, source)}`;
  return undefined;
}

/**
 * What a use is for, in the source's own words: what a person is asked to do (the first argument, a string), the change a
 * gate is handed, or the CLI's command it is in. Empty where the function it is in says enough.
 */
function whatFor(name, node, args, source) {
  if (name === 'gatedChangeAtTerminal') return args[1]?.replace(/^await /u, '').replace(/\(.*$/u, '') ?? '';
  if (/^['"`]/u.test(args[0] ?? '')) return args[0].slice(1, -1);
  return commandOf(node, source) ?? '';
}

/**
 * Every use of one of `names`: its file, the function it is used in, what it is for, the arguments it is called with, and
 * whether they say `acceptSessionBoard: true`.
 */
export function usesOf(names, root = ROOT) {
  const wanted = new Set(names);
  const files = codeFiles(root).filter((file) => {
    const text = readFileSync(file, 'utf8');
    return names.some((name) => text.includes(name));
  });
  const config = slash(join(root, 'tsconfig.origin-callers.json'));
  const text = JSON.stringify({
    compilerOptions: { noEmit: true, noResolve: true, noLib: true, types: [], allowJs: true, skipLibCheck: true },
    files: files.map(slash),
  });
  const api = new API({
    cwd: root,
    fs: {
      readFile: (name) => (slash(name) === config ? text : undefined),
      fileExists: (name) => (slash(name) === config ? true : undefined),
    },
  });
  const uses = [];
  try {
    const snapshot = api.updateSnapshot({ openProjects: [config] });
    const project = snapshot.getProject(config);
    for (const file of files) {
      const source = project.program.getSourceFile(slash(file));
      const visit = (node) => {
        const named =
          (node.kind === SyntaxKind.Identifier && !onlyNames(node)) ||
          // `lazy(() => import(…), 'name')`: used by its name in a string.
          (node.kind === SyntaxKind.StringLiteral && node.parent.kind === SyntaxKind.CallExpression);
        if (named && wanted.has(node.text)) {
          const call = callOf(node);
          const args = call === undefined ? [] : [...call.arguments].map((argument) => flat(argument, source));
          uses.push({
            file: slash(relative(root, file)),
            line: source.text.slice(0, node.getStart(source)).split('\n').length,
            name: node.text,
            within: within(node),
            for: whatFor(node.text, node, args, source),
            args,
            accepts: args.some((argument) => /\bacceptSessionBoard: true\b/u.test(argument)),
          });
        }
        node.forEachChild(visit);
      };
      visit(source);
    }
    snapshot.dispose();
  } finally {
    api.close();
  }
  return uses;
}

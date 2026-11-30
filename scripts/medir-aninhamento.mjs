import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

export function measureNesting(node) {
  let maximum = 0;
  function visit(child, depth) {
    if (ts.isFunctionLike(child)) return;
    if (ts.isTryStatement(child)) {
      visit(child.tryBlock, depth + 1);
      if (child.catchClause) visit(child.catchClause.block, depth + 1);
      if (child.finallyBlock) visit(child.finallyBlock, depth);
      return;
    }
    const isElseIf = ts.isIfStatement(child) && child.parent?.elseStatement === child;
    const control =
      (ts.isIfStatement(child) && !isElseIf) ||
      ts.isForStatement(child) ||
      ts.isForInStatement(child) ||
      ts.isForOfStatement(child) ||
      ts.isWhileStatement(child) ||
      ts.isDoStatement(child) ||
      ts.isSwitchStatement(child);
    const next = depth + Number(control);
    maximum = Math.max(maximum, next);
    ts.forEachChild(child, descendant => visit(descendant, next));
  }
  visit(node.body, 0);
  return maximum;
}

function functionName(node, source) {
  if (node.name) return node.name.getText(source);
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) {
    return parent.name.getText(source);
  }
  return '<anônima>';
}

let failures = 0;
for (const path of sourceFiles('src').sort()) {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  function inspect(node) {
    if (ts.isFunctionLike(node) && node.body) {
      const depth = measureNesting(node);
      if (depth > 3) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        console.log(`${path}:${line + 1} ${functionName(node, source)} ${depth}`);
        failures += 1;
      }
    }
    ts.forEachChild(node, inspect);
  }
  inspect(source);
}
process.exitCode = Number(failures > 0);

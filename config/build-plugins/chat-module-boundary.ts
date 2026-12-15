import { readFile, readdir } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type tsTypes from 'typescript-api'

type TypeScript = typeof tsTypes

/** Resolves an import the way the active bundler would; null when it cannot. */
export type ChatImportResolver = (spec: string, importer: string) => Promise<string | null>

export type ChatHostImports = { static: Map<string, Set<string> | '*'>; dynamic: Set<string> }

/** One import found in a chat source; dynamic ones carry their source span for rewriting. */
export type ChatImportRef =
  | { kind: 'static'; spec: string; names: Set<string> | '*' }
  | { kind: 'dynamic'; spec: string; start: number; end: number }

export type ChatImportTarget =
  | { kind: 'chat' }
  | { kind: 'style' }
  | { kind: 'host'; id: string; resolved: string | null }

const CHAT_SOURCE_DIR = 'src/renderer/src/components/chat'
const TEST_FILE_NAME = /\.(?:test|spec)\./
const LOCAL_HOST_MODULE_ID = /^(src\/.+?)(?:\/index)?\.(?:tsx?|mts|jsx?)$/
const SCRIPT_FILE = /\.(?:tsx?|mts|cts|jsx?|mjs)$/
const STYLE_SPECIFIER = /\.(?:css|scss|sass|less|styl)$/
const NON_PACKAGE_PREFIXES = ['.', '/', '@/', '@renderer/']

function toPosix(path: string): string {
  return sep === '/' ? path : path.split(sep).join('/')
}

function stripQuery(id: string): string {
  return id.replace(/[?#].*$/, '')
}

function repoRelative(absPath: string, repoRoot: string): string {
  return toPosix(relative(repoRoot, stripQuery(absPath)))
}

/** True for a file the Chat release ships: everything under the chat folder except tests. */
export function isChatSource(absPath: string, repoRoot: string): boolean {
  const rel = repoRelative(absPath, repoRoot)
  return rel.startsWith(`${CHAT_SOURCE_DIR}/`) && !TEST_FILE_NAME.test(basename(rel))
}

/**
 * The id a host module is exposed under in the registry. A bare package specifier is its own id;
 * a resolved repo path loses its extension and any trailing `/index`.
 */
export function canonicalHostModuleId(resolved: string, repoRoot: string): string {
  if (!isAbsolute(resolved)) {
    return resolved
  }
  const rel = repoRelative(resolved, repoRoot)
  const match = LOCAL_HOST_MODULE_ID.exec(rel)
  if (!match?.[1]) {
    throw new Error(`"${rel}" is not a source module the Chat host registry can expose`)
  }
  return match[1]
}

async function loadTypescript(): Promise<TypeScript> {
  // loaded on demand so builds that never scan chat don't pay for the compiler
  const { default: tsApi } = await import('typescript-api')
  return tsApi
}

function scriptKindFor(tsApi: TypeScript, file: string) {
  if (file.endsWith('.tsx')) {
    return tsApi.ScriptKind.TSX
  }
  if (file.endsWith('.jsx')) {
    return tsApi.ScriptKind.JSX
  }
  if (/\.(?:m?js|cjs)$/.test(file)) {
    return tsApi.ScriptKind.JS
  }
  return tsApi.ScriptKind.TS
}

function parseSource(tsApi: TypeScript, file: string, text: string) {
  return tsApi.createSourceFile(
    stripQuery(file),
    text,
    tsApi.ScriptTarget.Latest,
    false,
    scriptKindFor(tsApi, file)
  )
}

function importedNames(tsApi: TypeScript, node: tsTypes.ImportDeclaration): ChatImportRef | null {
  if (!tsApi.isStringLiteral(node.moduleSpecifier)) {
    return null
  }
  const spec = node.moduleSpecifier.text
  const clause = node.importClause
  if (!clause) {
    return { kind: 'static', spec, names: new Set() }
  }
  if (clause.phaseModifier === tsApi.SyntaxKind.TypeKeyword) {
    return null
  }
  const bindings = clause.namedBindings
  if (bindings && tsApi.isNamespaceImport(bindings)) {
    return { kind: 'static', spec, names: '*' }
  }
  const names = new Set<string>()
  if (clause.name) {
    names.add('default')
  }
  let hasTypeSpecifier = false
  for (const element of bindings?.elements ?? []) {
    if (element.isTypeOnly) {
      hasTypeSpecifier = true
    } else {
      names.add((element.propertyName ?? element.name).text)
    }
  }
  if (names.size === 0 && hasTypeSpecifier) {
    return null
  }
  return { kind: 'static', spec, names }
}

function reexportedNames(tsApi: TypeScript, node: tsTypes.ExportDeclaration): ChatImportRef | null {
  if (node.isTypeOnly || !node.moduleSpecifier || !tsApi.isStringLiteral(node.moduleSpecifier)) {
    return null
  }
  const spec = node.moduleSpecifier.text
  const clause = node.exportClause
  if (!clause || tsApi.isNamespaceExport(clause)) {
    return { kind: 'static', spec, names: '*' }
  }
  const names = new Set<string>()
  for (const element of clause.elements) {
    if (!element.isTypeOnly) {
      names.add((element.propertyName ?? element.name).text)
    }
  }
  return names.size === 0 ? null : { kind: 'static', spec, names }
}

/** Every static and dynamic import of a script, skipping type-only ones. */
export async function readImportRefs(file: string, text: string): Promise<ChatImportRef[]> {
  const tsApi = await loadTypescript()
  const source = parseSource(tsApi, file, text)
  const refs: ChatImportRef[] = []
  const visit = (node: tsTypes.Node): void => {
    if (tsApi.isImportDeclaration(node)) {
      const ref = importedNames(tsApi, node)
      if (ref) {
        refs.push(ref)
      }
    } else if (tsApi.isExportDeclaration(node)) {
      const ref = reexportedNames(tsApi, node)
      if (ref) {
        refs.push(ref)
      }
    } else if (
      tsApi.isCallExpression(node) &&
      node.expression.kind === tsApi.SyntaxKind.ImportKeyword
    ) {
      const [target] = node.arguments
      if (target && tsApi.isStringLiteralLike(target)) {
        refs.push({
          kind: 'dynamic',
          spec: target.text,
          start: node.getStart(source),
          end: node.end
        })
      }
    }
    tsApi.forEachChild(node, visit)
  }
  visit(source)
  return refs
}

function isLocalSource(resolved: string | null, repoRoot: string): resolved is string {
  if (resolved === null || !isAbsolute(resolved)) {
    return false
  }
  const rel = repoRelative(resolved, repoRoot)
  return !rel.startsWith('..') && !rel.split('/').includes('node_modules')
}

function isPackageSpecifier(spec: string): boolean {
  return !NON_PACKAGE_PREFIXES.some((prefix) => spec.startsWith(prefix))
}

/** Sorts one import of a chat source into chat code, a stylesheet or a host module. */
export async function classifyChatImport(
  spec: string,
  importer: string,
  repoRoot: string,
  resolve: ChatImportResolver
): Promise<ChatImportTarget> {
  if (STYLE_SPECIFIER.test(stripQuery(spec))) {
    return { kind: 'style' }
  }
  const resolved = await resolve(spec, importer)
  if (resolved !== null && isChatSource(resolved, repoRoot)) {
    return { kind: 'chat' }
  }
  if (isPackageSpecifier(spec)) {
    return { kind: 'host', id: spec, resolved }
  }
  if (isLocalSource(resolved, repoRoot)) {
    return { kind: 'host', id: canonicalHostModuleId(resolved, repoRoot), resolved }
  }
  throw new Error(`Cannot resolve "${spec}" imported by ${repoRelative(importer, repoRoot)}`)
}

async function listChatSourceFiles(repoRoot: string): Promise<string[]> {
  const entries = await readdir(join(repoRoot, CHAT_SOURCE_DIR), { recursive: true })
  return entries
    .filter((entry) => SCRIPT_FILE.test(entry) && !entry.endsWith('.d.ts'))
    .map((entry) => join(repoRoot, CHAT_SOURCE_DIR, entry))
    .filter((file) => isChatSource(file, repoRoot))
    .sort()
}

function mergeStaticNames(
  imports: Map<string, Set<string> | '*'>,
  id: string,
  names: Set<string> | '*'
): void {
  const existing = imports.get(id)
  if (existing === '*' || names === '*') {
    imports.set(id, '*')
  } else if (existing) {
    for (const name of names) {
      existing.add(name)
    }
  } else {
    imports.set(id, new Set(names))
  }
}

/** Adds the host modules one file imports to `imports`; chat code, types and stylesheets add nothing. */
export async function recordHostImports(
  imports: ChatHostImports,
  file: string,
  repoRoot: string,
  resolve: ChatImportResolver
): Promise<void> {
  const refs = await readImportRefs(file, await readFile(file, 'utf8'))
  const targets = await Promise.all(
    refs.map((ref) => classifyChatImport(ref.spec, file, repoRoot, resolve))
  )
  refs.forEach((ref, index) => {
    const target = targets[index]
    if (target?.kind !== 'host') {
      return
    }
    if (ref.kind === 'dynamic') {
      imports.dynamic.add(target.id)
    } else {
      mergeStaticNames(imports.static, target.id, ref.names)
    }
  })
}

/**
 * Every host module the chat sources import, with the names they read. The result is what the
 * registry has to expose and what a release has to declare in `requires`.
 */
export async function scanChatHostImports(
  repoRoot: string,
  resolve: ChatImportResolver
): Promise<ChatHostImports> {
  const imports: ChatHostImports = { static: new Map(), dynamic: new Set() }
  for (const file of await listChatSourceFiles(repoRoot)) {
    await recordHostImports(imports, file, repoRoot, resolve)
  }
  return imports
}

function bindingNames(tsApi: TypeScript, name: tsTypes.BindingName, into: Set<string>): void {
  if (tsApi.isIdentifier(name)) {
    into.add(name.text)
    return
  }
  for (const element of name.elements) {
    if (tsApi.isBindingElement(element)) {
      bindingNames(tsApi, element.name, into)
    }
  }
}

function hasModifier(tsApi: TypeScript, node: tsTypes.Node, kind: tsTypes.SyntaxKind): boolean {
  return tsApi.canHaveModifiers(node) && !!tsApi.getModifiers(node)?.some((m) => m.kind === kind)
}

/**
 * The value names a local module exports, following `export *`. Needed where a namespace has to
 * be rebuilt as explicit bindings because a bundler cannot re-export an object's properties.
 */
export async function hostModuleExportNames(
  file: string,
  resolve: ChatImportResolver,
  visited = new Set<string>()
): Promise<Set<string>> {
  const names = new Set<string>()
  if (visited.has(file)) {
    return names
  }
  visited.add(file)
  const tsApi = await loadTypescript()
  const source = parseSource(tsApi, file, await readFile(stripQuery(file), 'utf8'))
  const { SyntaxKind } = tsApi
  for (const statement of source.statements) {
    if (tsApi.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) {
        continue
      }
      const clause = statement.exportClause
      if (clause && tsApi.isNamedExports(clause)) {
        for (const element of clause.elements) {
          if (!element.isTypeOnly) {
            names.add(element.name.text)
          }
        }
      } else if (clause) {
        names.add(clause.name.text)
      } else if (statement.moduleSpecifier && tsApi.isStringLiteral(statement.moduleSpecifier)) {
        const spec = statement.moduleSpecifier.text
        const target = await resolve(spec, file)
        if (target === null || !isAbsolute(target)) {
          throw new Error(`Cannot resolve "${spec}" re-exported by ${file}`)
        }
        for (const name of await hostModuleExportNames(target, resolve, visited)) {
          if (name !== 'default') {
            names.add(name)
          }
        }
      }
    } else if (tsApi.isExportAssignment(statement)) {
      if (!statement.isExportEquals) {
        names.add('default')
      }
    } else if (
      hasModifier(tsApi, statement, SyntaxKind.ExportKeyword) &&
      !hasModifier(tsApi, statement, SyntaxKind.DeclareKeyword)
    ) {
      if (hasModifier(tsApi, statement, SyntaxKind.DefaultKeyword)) {
        names.add('default')
      } else if (tsApi.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          bindingNames(tsApi, declaration.name, names)
        }
      } else if (
        (tsApi.isFunctionDeclaration(statement) ||
          tsApi.isClassDeclaration(statement) ||
          tsApi.isEnumDeclaration(statement)) &&
        statement.name
      ) {
        names.add(statement.name.text)
      }
    }
  }
  return names
}

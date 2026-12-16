import { globSync, readFileSync, realpathSync } from 'node:fs'
import { posix, relative, resolve } from 'node:path'
import ts from 'typescript-api'
import { literalString, propertyName, unwrap } from './static-module-specifiers.mjs'
import { createWorkspaceSourceResolver } from './workspace-source-exports.mjs'

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.mjs', '.js', '.jsx', '.cjs', '.json']
const EMITTED_EXTENSIONS = new Map([
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']]
])
const INDIRECT_MODULE =
  /^(?:node:)?(?:fs(?:\/promises)?|child_process|module|worker_threads|vm)$|^(?:@quirky\/process-host|bun|electron|glob|fast-glob|tinyglobby|globby|graceful-fs|fs-extra|execa|shelljs|@parcel\/watcher)(?:\/|$)/
const EXTRA_INPUT =
  /\b(?:require|createRequire|getBuiltinModule|Worker|SharedWorker|importScripts|eval|Function|Bun)\b|\b(?:import|export)\s+type\b|\bimport\s*(?:[(./]|$)|\b(?:mock|doMock|unmock|doUnmock|importActual|importMock|new\s+URL)\s*[<(]|(?:\bsrc\/|\.{1,2}\/)[^'"\s`]+\.test\.tsx?\b/
const TEST_MODULE_CALLS = new Set([
  'mock',
  'doMock',
  'unmock',
  'doUnmock',
  'importActual',
  'importMock'
])

function localPath(file, specifier) {
  if (specifier.startsWith('.')) {
    return posix.join(posix.dirname(file), specifier)
  }
  if (specifier.startsWith('@renderer/')) {
    return posix.normalize(`src/renderer/src/${specifier.slice(10)}`)
  }
  if (specifier.startsWith('@/')) {
    return posix.normalize(`src/renderer/src/${specifier.slice(2)}`)
  }
  if (specifier.startsWith('/')) {
    return posix.normalize(specifier).slice(1)
  }
  return null
}

function* possiblePaths(path) {
  yield path
  const extension = posix.extname(path)
  const emitted = EMITTED_EXTENSIONS.get(extension)
  if (emitted) {
    const stem = path.slice(0, -extension.length)
    for (const source of emitted) {
      yield stem + source
    }
  } else if (!EXTENSIONS.includes(extension)) {
    for (const suffix of EXTENSIONS) {
      yield path + suffix
      yield `${path}/index${suffix}`
    }
  }
}

function extraInputs(file, source, addSpecifier, addTestReference, markOpaque) {
  if (!EXTRA_INPUT.test(source)) {
    return []
  }
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false)
  const typeOnly = []
  if (ast.parseDiagnostics.length) {
    markOpaque()
  }
  function visit(node, calleeOrMember = false) {
    if (
      (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) ||
      (ts.isExportDeclaration(node) && node.isTypeOnly && node.moduleSpecifier)
    ) {
      typeOnly.push(node.moduleSpecifier)
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)
      const member = propertyName(callee)
      const id = ts.isIdentifier(callee) ? callee.text : null
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        id === 'require' ||
        member === 'require' ||
        TEST_MODULE_CALLS.has(member) ||
        (member === 'resolve' &&
          (callee.expression.getText(ast) === 'require' ||
            callee.expression.getText(ast) === 'import.meta'))
      ) {
        const target = node.arguments[0]
        const specifier = literalString(target)
        if (specifier !== null) {
          addSpecifier(specifier)
        } else if (
          !(
            target &&
            ts.isCallExpression(target) &&
            target.expression.kind === ts.SyntaxKind.ImportKeyword
          )
        ) {
          markOpaque()
        }
      } else if (
        id === 'eval' ||
        id === 'Function' ||
        member === 'eval' ||
        id === 'importScripts' ||
        member === 'importScripts' ||
        (['file', 'spawn', 'spawnSync', 'build'].includes(member) &&
          callee.expression.getText(ast) === 'Bun') ||
        (['glob', 'globEager'].includes(member) && callee.expression.getText(ast) === 'import.meta')
      ) {
        markOpaque()
      }
      visit(node.expression, true)
      for (const argument of node.arguments) {
        visit(argument)
      }
      return
    }
    if (ts.isNewExpression(node)) {
      const constructor = node.expression.getText(ast)
      if (constructor === 'URL' && node.arguments?.[1]?.getText(ast) === 'import.meta.url') {
        const specifier = literalString(node.arguments[0])
        if (specifier === null) {
          markOpaque()
        } else {
          addSpecifier(specifier)
        }
      } else if (
        ['Worker', 'SharedWorker', 'Function'].includes(
          propertyName(node.expression) ?? constructor
        ) ||
        constructor === 'Bun.Glob'
      ) {
        markOpaque()
      }
    }
    if (
      ts.isIdentifier(node) &&
      (['createRequire', 'getBuiltinModule'].includes(node.text) ||
        (node.text === 'require' && !calleeOrMember))
    ) {
      markOpaque()
    }
    if (!calleeOrMember && propertyName(node) === 'require') {
      markOpaque()
    }
    if (ts.isStringLiteralLike(node) && /\.test\.tsx?$/.test(node.text)) {
      addTestReference(node.text)
    }
    ts.forEachChild(node, (child) => {
      visit(child, calleeOrMember || ts.isPropertyAccessExpression(node))
    })
  }
  visit(ast)
  return typeOnly
}

export function buildUnitDependencyGraph(sources, workspace = { resolve: () => null }) {
  const reverse = new Map()
  const opaque = new Set()
  const referencedTests = new Set()
  const typeOnlyConsumers = new Map()
  function addConsumer(input, file, typeOnly = false) {
    if (!reverse.has(input)) {
      reverse.set(input, new Set())
    }
    const consumers = reverse.get(input)
    if (typeOnly && !consumers.has(file)) {
      if (!typeOnlyConsumers.has(input)) {
        typeOnlyConsumers.set(input, new Set())
      }
      typeOnlyConsumers.get(input).add(file)
    } else if (!typeOnly) {
      typeOnlyConsumers.get(input)?.delete(file)
    }
    consumers.add(file)
  }
  for (const [file, source] of sources) {
    if (file.startsWith('config/') || file.startsWith('tests/')) {
      opaque.add(file)
    }
    if (file.endsWith('.json')) {
      continue
    }
    const markOpaque = () => opaque.add(file)
    function addSpecifier(raw, typeOnly = false) {
      const specifier = raw.replace(/[?#].*$/, '')
      if (
        !typeOnly &&
        (INDIRECT_MODULE.test(specifier) || raw.startsWith('#') || raw.startsWith('file:'))
      ) {
        markOpaque()
      }
      const workspaceSource = workspace.resolve(specifier)
      const path = workspaceSource?.file ?? localPath(file, specifier)
      if (path === null) {
        return
      }
      let found = false
      // Bun and Vite don't always prefer the same extension. Keep every plausible consumer.
      for (const candidate of possiblePaths(path)) {
        if (sources.has(candidate)) {
          addConsumer(candidate, file, typeOnly)
          found = true
        }
      }
      if (workspaceSource) {
        addConsumer(workspaceSource.manifest, file, typeOnly)
      }
      if (!found && !typeOnly) {
        markOpaque()
      }
    }
    const typeOnly = extraInputs(
      file,
      source,
      addSpecifier,
      (reference) => {
        for (const candidate of [reference, localPath(file, reference)]) {
          // Listing a test in a runtime inventory does not import its dependency tree into Vitest.
          if (candidate !== file && sources.has(candidate)) {
            referencedTests.add(candidate)
          }
        }
      },
      markOpaque
    )
    const { importedFiles, referencedFiles } = ts.preProcessFile(source, true, true)
    for (const imported of importedFiles) {
      addSpecifier(
        imported.fileName,
        typeOnly.some((node) => node.pos <= imported.pos && imported.pos < node.end)
      )
    }
    for (const reference of referencedFiles) {
      addSpecifier(`./${reference.fileName}`, true)
    }
  }
  return { reverse, opaque, typeOnlyConsumers, referencedTests }
}

export function collectUnitDependencyGraph(root = process.cwd()) {
  root = realpathSync(root)
  const entries = globSync(
    ['src', 'config', 'tests'].map(
      (directory) => `${directory}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json}`
    ),
    { cwd: root, exclude: ['**/node_modules/**', '**/dist/**'], withFileTypes: true }
  )
  const sources = new Map()
  const links = new Map()
  for (const entry of entries) {
    const path = resolve(root, entry.parentPath, entry.name)
    const file = relative(root, path).replaceAll('\\', '/')
    if (entry.isSymbolicLink()) {
      const target = relative(root, realpathSync(path)).replaceAll('\\', '/')
      if (target === '..' || target.startsWith('../')) {
        throw new Error(`Source link escapes the checkout: ${file}`)
      }
      links.set(file, target)
    } else if (!entry.isFile()) {
      continue
    }
    sources.set(file, readFileSync(path, 'utf8'))
  }
  const graph = buildUnitDependencyGraph(sources, createWorkspaceSourceResolver(root))
  for (const [file, target] of links) {
    if (!sources.has(target)) {
      throw new Error(`Source link target is outside the dependency graph: ${file}`)
    }
    if (!graph.reverse.has(target)) {
      graph.reverse.set(target, new Set())
    }
    graph.reverse.get(target).add(file)
  }
  return { ...graph, files: new Set(sources.keys()) }
}

export function unitConsumers(seeds, reverse, typeOnlyConsumers) {
  const result = new Set(seeds)
  for (const file of result) {
    const typeOnly = typeOnlyConsumers?.get(file)
    for (const consumer of reverse.get(file) ?? []) {
      if (!typeOnly?.has(consumer)) {
        result.add(consumer)
      }
    }
  }
  return result
}

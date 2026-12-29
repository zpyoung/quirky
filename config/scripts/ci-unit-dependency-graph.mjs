import { globSync, readFileSync, realpathSync } from 'node:fs'
import { matchesGlob, posix, relative, resolve } from 'node:path'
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
const DYNAMIC_LOADER = /^(?:node:)?(?:module|vm)$/
const EXTRA_INPUT =
  /\b(?:type|require|createRequire|getBuiltinModule|Worker|SharedWorker|importScripts|eval|Function|Bun)\b|\bimport\s*(?:[(./]|$)|\b(?:mock|doMock|unmock|doUnmock|importActual|importMock|new\s+URL)\s*[<(]/
const PATH_INPUT =
  /(?:['"`](?:[./]*\/)?(?:src|mobile|plugins|tests|config)(?:\/|['"`])|['"`][\w./-]+\.[cm]?[jt]sx?['"`]|\b(?:read(?:File|dir)(?:Sync)?|glob(?:Sync)?|entryPoints)\b)/
const EMBEDDED_PATH =
  /(?:^|[^\w./-])((?:\.\.\/|\.\/|\/)*(?:src|mobile|plugins|tests|config)(?:\/[\w.@-]+)+\/?)/g
const CHECKOUT_SOURCE_PATH = /^(?:\.\/)?(?:src|mobile|plugins)\/\S+$/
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
    const root = file.startsWith('mobile/') ? 'mobile/src' : 'src/renderer/src'
    return posix.normalize(`${root}/${specifier.slice(2)}`)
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

function erasedBindings(bindings) {
  return Boolean(bindings?.elements?.length && bindings.elements.every((node) => node.isTypeOnly))
}

function collectInputs(file, source, inputs) {
  if (!EXTRA_INPUT.test(source) && !PATH_INPUT.test(source)) {
    const { importedFiles, referencedFiles } = ts.preProcessFile(source, true, true)
    for (const imported of importedFiles) {
      inputs.specifier(imported.fileName)
    }
    for (const reference of referencedFiles) {
      inputs.specifier(`./${reference.fileName}`, true)
    }
    return
  }
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false)
  if (ast.parseDiagnostics.length) {
    inputs.unknown()
  }

  function load(target) {
    target = unwrap(target)
    const specifier = literalString(target)
    if (specifier !== null) {
      inputs.specifier(specifier)
    } else if (target && ts.isConditionalExpression(target)) {
      load(target.whenTrue)
      load(target.whenFalse)
    } else if (
      !target ||
      !ts.isCallExpression(target) ||
      target.expression.kind !== ts.SyntaxKind.ImportKeyword
    ) {
      inputs.unknown()
    }
  }

  function visit(node, usedAsCallee = false) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = literalString(node.moduleSpecifier)
      if (specifier !== null) {
        const clause = node.importClause
        const erased =
          node.isTypeOnly ||
          clause?.isTypeOnly ||
          (clause && !clause.name && erasedBindings(clause.namedBindings)) ||
          erasedBindings(node.exportClause)
        inputs.specifier(specifier, Boolean(erased))
      }
      return
    } else if (ts.isImportTypeNode(node)) {
      const specifier = ts.isLiteralTypeNode(node.argument) && literalString(node.argument.literal)
      if (typeof specifier === 'string') {
        inputs.specifier(specifier, true)
      }
      return
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) {
        const specifier = literalString(node.moduleReference.expression)
        if (specifier !== null) {
          inputs.specifier(specifier, node.isTypeOnly)
        }
      }
      return
    }
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(ast) === 'replacement' &&
      ts.isCallExpression(node.initializer) &&
      node.initializer.expression.getText(ast) === 'resolve' &&
      node.initializer.arguments.every((argument) => literalString(argument) !== null)
    ) {
      // Vite alias destinations are lookup roots, not reads of their contents.
      return
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)
      const member = propertyName(callee)
      const id = ts.isIdentifier(callee) ? callee.text : null
      const object = member === null ? null : callee.expression.getText(ast)
      const assignedRequire =
        ts.isCallExpression(callee) &&
        (callee.expression.getText(ast) === 'createRequire' ||
          propertyName(callee.expression) === 'createRequire')
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        id === 'require' ||
        assignedRequire ||
        (member === 'require' && ['module', 'global', 'globalThis'].includes(object)) ||
        TEST_MODULE_CALLS.has(member) ||
        (member === 'resolve' && ['require', 'import.meta'].includes(object))
      ) {
        load(node.arguments[0])
      } else if (object === 'import.meta' && ['glob', 'globEager'].includes(member)) {
        const target = node.arguments[0]
        const patterns =
          target && ts.isArrayLiteralExpression(target)
            ? target.elements.map(literalString)
            : [literalString(target)]
        inputs.glob(patterns)
        return
      } else if (
        id === 'eval' ||
        id === 'Function' ||
        member === 'eval' ||
        id === 'importScripts' ||
        member === 'importScripts'
      ) {
        inputs.unknown()
      }
      if (['join', 'resolve'].includes(member ?? id)) {
        // An input root is often assembled separately from the scanner which consumes it.
        const parts = []
        for (const argument of node.arguments) {
          const value = literalString(argument)
          if (value === null) {
            if (parts.length) {
              break
            }
            if (['__dirname', 'import.meta.dirname'].includes(argument.getText(ast))) {
              parts.push('./')
            }
          } else {
            parts.push(value)
          }
        }
        if (parts.length) {
          inputs.path(parts.join('/'), true)
        }
      }
      visit(node.expression, true)
      for (const argument of node.arguments) {
        visit(argument)
      }
      return
    }
    if (ts.isNewExpression(node)) {
      const constructor = propertyName(node.expression) ?? node.expression.getText(ast)
      if (constructor === 'URL' && node.arguments?.[1]?.getText(ast) === 'import.meta.url') {
        load(node.arguments[0])
      } else if (constructor === 'Function') {
        inputs.unknown()
      } else if (['Worker', 'SharedWorker'].includes(constructor)) {
        load(node.arguments?.[0])
      }
    }
    if (
      ts.isIdentifier(node) &&
      (['createRequire', 'getBuiltinModule'].includes(node.text) ||
        (node.text === 'require' && !usedAsCallee))
    ) {
      inputs.unknown()
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
      inputs.path(node.text)
    }
    ts.forEachChild(node, (child) => {
      visit(child, usedAsCallee || ts.isPropertyAccessExpression(node))
    })
  }
  visit(ast)
  for (const reference of ast.referencedFiles) {
    inputs.specifier(`./${reference.fileName}`, true)
  }
}

function addToIndex(index, key, file) {
  let readers = index.get(key)
  if (!readers) {
    readers = new Set()
    index.set(key, readers)
  }
  readers.add(file)
}

export function buildUnitDependencyGraph(
  sources,
  workspace = { resolve: () => null },
  lookup = sources
) {
  const reverse = new Map()
  const opaque = new Set()
  const unresolved = new Set()
  const pathReaders = new Map()
  const referencedTests = new Set()
  const typeOnlyConsumers = new Map()
  const sourceDirectories = new Set()
  const mobileEntries = new Map()
  for (const [file, source] of sources) {
    for (
      let dir = posix.dirname(file);
      dir !== '.' && !sourceDirectories.has(dir);
      dir = posix.dirname(dir)
    ) {
      sourceDirectories.add(dir)
    }
    if (/^mobile\/(?:packages|modules)\/[^/]+\/package\.json$/.test(file)) {
      const { name, main } = JSON.parse(source)
      if (typeof name === 'string' && typeof main === 'string') {
        mobileEntries.set(name, { file: posix.join(posix.dirname(file), main), manifest: file })
      }
    }
  }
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
    // Data and documentation are graph nodes (import and path-read targets) but carry no imports.
    if (file.endsWith('.json') || /\.(?:md|mdx|txt)$/.test(file)) {
      continue
    }
    const markOpaque = () => opaque.add(file)
    function addSpecifier(raw, typeOnly = false) {
      const specifier = raw.replace(/[?#].*$/, '')
      if (!typeOnly && DYNAMIC_LOADER.test(specifier)) {
        markOpaque()
      }
      if (!typeOnly && (raw.startsWith('#') || raw.startsWith('file:'))) {
        markOpaque()
      }
      const workspaceSource = mobileEntries.get(specifier) ?? workspace.resolve(specifier)
      const path = workspaceSource?.file ?? localPath(file, specifier)
      if (path === null) {
        return
      }
      let found = false
      // Bun and Vite don't always prefer the same extension. Keep every plausible consumer.
      for (const candidate of possiblePaths(path)) {
        if (lookup.has(candidate)) {
          addConsumer(candidate, file, typeOnly)
          found = true
        }
      }
      if (workspaceSource) {
        addConsumer(workspaceSource.manifest, file, typeOnly)
      }
      const extension = posix.extname(path)
      if (!found && !typeOnly && (!extension || EXTENSIONS.includes(extension))) {
        unresolved.add(file)
      }
    }

    function addPath(raw, directory = false) {
      const path = localPath(file, raw) ?? posix.normalize(raw)
      for (const candidate of possiblePaths(path)) {
        if (candidate === file || !sources.has(candidate)) {
          continue
        }
        // Inventory entries are not imports of the listed tests' dependencies.
        if (/\.test\.[cm]?[jt]sx?$/.test(candidate)) {
          referencedTests.add(candidate)
        } else {
          addToIndex(pathReaders, candidate, file)
        }
      }
      const base = path.replace(/\/$/, '')
      if (directory && sourceDirectories.has(base)) {
        addToIndex(pathReaders, `${base}/`, file)
      }
    }

    function addPathReferences(text, directory = false) {
      // Test discovery globs enumerate suites, not every source underneath their directory.
      if (/^[\w./@*?-]*\*[\w./@*?-]*\.test\.[cm]?[jt]sx?$/.test(text)) {
        return
      }
      if (
        /^[\w./@-]+\.(?:[cm]?[jt]sx?|md|mdx|txt|json)$/.test(text) ||
        /^\.{1,2}\/[\w./@-]+$/.test(text)
      ) {
        addPath(text, directory || text.endsWith('/'))
        if (!text.startsWith('.') && !text.startsWith('/')) {
          addPath(`./${text}`, directory)
        }
      } else if (directory && /^[\w./@-]+$/.test(text)) {
        addPath(text, true)
      } else if (CHECKOUT_SOURCE_PATH.test(text) && !/\.test\./.test(text)) {
        const wildcard = text.search(/[*?{[]/)
        const path = wildcard === -1 ? text : text.slice(0, text.lastIndexOf('/', wildcard) + 1)
        addPath(path, true)
      } else {
        for (const [, path] of text.matchAll(EMBEDDED_PATH)) {
          addPath(path, !/\.[^/]+$/.test(path))
        }
      }
    }

    function addGlob(patterns) {
      for (const pattern of patterns) {
        if (pattern === null) {
          markOpaque()
          continue
        }
        // Ignoring negative patterns can only retain extra consumers.
        if (pattern.startsWith('!')) {
          continue
        }
        const path = localPath(file, pattern)
        if (!path || /[[\]\\()]/.test(path)) {
          markOpaque()
          continue
        }
        for (const candidate of sources.keys()) {
          if (matchesGlob(candidate, path)) {
            addConsumer(candidate, file)
          }
        }
      }
    }

    collectInputs(file, source, {
      specifier: addSpecifier,
      path: addPathReferences,
      glob: addGlob,
      unknown: markOpaque
    })
  }
  return {
    reverse,
    opaque,
    unresolved,
    pathReaders,
    typeOnlyConsumers,
    referencedTests
  }
}

export function collectUnitDependencyGraph(
  root = process.cwd(),
  { baseIntegrationSources, changed, dataPaths = [] } = {}
) {
  root = realpathSync(root)
  const entries = globSync(
    [
      '{src,config,tests,mobile,plugins}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json}',
      '.github/scripts/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json}',
      // Documentation nodes, so docs path readers are proven coverage rather than invisible inputs.
      'docs/**/*.{md,mdx,txt}',
      '*.{md,mdx}',
      '.github/*.{md,mdx}',
      '.github/CODEOWNERS',
      'LICENSE'
    ],
    {
      cwd: root,
      exclude: ['**/node_modules/**', '**/dist/**', '**/.expo/**', '**/build/**'],
      withFileTypes: true
    }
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
  // Deleted documents and separately verified package inputs may still have desktop readers.
  for (const file of dataPaths) {
    if (!sources.has(file)) {
      sources.set(file, '')
    }
  }
  const workspace = createWorkspaceSourceResolver(root, { includeDirectSources: true })
  const graph = buildUnitDependencyGraph(sources, workspace)
  if (baseIntegrationSources?.size) {
    const changedPaths = new Set(changed)
    graph.baseIntegrations = buildUnitDependencyGraph(baseIntegrationSources, workspace, {
      has: (file) => sources.has(file) || changedPaths.has(file)
    }).reverse
  }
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

// Reading a file’s bytes depends on edits to that file, not edits to files it imports.
export function unitSourceReaders(file, pathReaders) {
  const readers = new Set(pathReaders.get(file))
  for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
    for (const reader of pathReaders.get(file.slice(0, end + 1)) ?? []) {
      readers.add(reader)
    }
  }
  return readers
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

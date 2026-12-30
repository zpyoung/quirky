import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import ts from 'typescript-api'
import { isNonProductMobilePath } from './scope.mjs'

const exec = promisify(execFile)
const maxDistance = 1000
// The JSON paths occupy a single argument; Linux allows at most 128 KiB on 4 KiB pages.
const maxArgumentBytes = 96 * 1024
// Bound the number of per-component match lists in each native response.
const maxBatchPaths = 512
const excludedTags = new Set([
  'prototype',
  'capture',
  'native-capture',
  'colab-collection',
  'test-only'
])
const sourceRoots = ['src/renderer', 'mobile', 'plugins']
const excludedPaths = [
  '**/node_modules/**',
  '**/dist/**',
  '**/out/**',
  '**/test/**',
  '**/tests/**',
  '**/test-support/**',
  '**/__tests__/**',
  '**/fixtures/**',
  '**/__fixtures__/**',
  '**/mocks/**',
  '**/__mocks__/**',
  '**/storybook/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/*.stories.*',
  '**/*.fixture.*',
  '**/*.fixtures.*',
  '**/*-fixture.*',
  '**/*-fixtures.*',
  '**/*.mock.*'
]
const shellScenes = new Set(['attention', 'diagnostics', 'home', 'pairing', 'settings', 'shell'])

export function isLiveStory(entry) {
  return (
    entry.type === 'story' &&
    entry.subtype !== 'test' &&
    !entry.tags?.some((tag) => excludedTags.has(tag)) &&
    !/^Plugins\/Issues designs(?:\/|$)/i.test(entry.title) &&
    !/(?:^|[/\\])collections[/\\]/.test(entry.importPath)
  )
}

function hasRenderExpression(node) {
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
    return true
  }
  if (ts.isCallExpression(node)) {
    const callee = ts.isPropertyAccessExpression(node.expression)
      ? node.expression.name
      : node.expression
    if (
      ts.isIdentifier(callee) &&
      /^(createElement|cloneElement|jsx|jsxs|jsxDEV|memo|forwardRef|lazy)$/.test(callee.text)
    ) {
      return true
    }
  }
  return ts.forEachChild(node, (child) => hasRenderExpression(child) || undefined) === true
}

function isComponentExpression(node) {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return isComponentExpression(node.expression)
  }
  return (
    (ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isClassExpression(node) ||
      ts.isCallExpression(node)) &&
    hasRenderExpression(node)
  )
}

function isComponentDeclaration(node) {
  if (ts.isVariableDeclaration(node)) {
    return Boolean(node.initializer && isComponentExpression(node.initializer))
  }
  return (
    (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && hasRenderExpression(node)
  )
}

function declaresComponent(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false)
  const localComponents = new Set()
  const exportedLocals = new Set()
  for (const statement of source.statements) {
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
    const exported = modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    const defaultExport = modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword
    )
    if (ts.isExportAssignment(statement)) {
      if (ts.isIdentifier(statement.expression)) {
        exportedLocals.add(statement.expression.text)
      } else if (isComponentExpression(statement.expression)) {
        return true
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        if (
          !element.isTypeOnly &&
          (element.name.text === 'default' || /^[A-Z]/.test(element.name.text))
        ) {
          exportedLocals.add((element.propertyName ?? element.name).text)
        }
      }
    } else {
      const declarations = ts.isVariableStatement(statement)
        ? statement.declarationList.declarations
        : [statement]
      for (const declaration of declarations) {
        const name =
          declaration.name && ts.isIdentifier(declaration.name) ? declaration.name.text : ''
        if (isComponentDeclaration(declaration)) {
          if (exported && (defaultExport || /^[A-Z]/.test(name))) {
            return true
          }
          localComponents.add(name)
        }
      }
    }
  }
  return [...exportedLocals].some((name) => localComponents.has(name))
}

async function discoverComponents(root) {
  const components = new Map()
  for (const sourceRoot of sourceRoots) {
    for (const file of ts.sys.readDirectory(
      join(root, sourceRoot),
      ['.tsx', '.jsx'],
      excludedPaths
    )) {
      const path = relative(root, file)
      if (!isNonProductMobilePath(path) && declaresComponent(file, await readFile(file, 'utf8'))) {
        components.set(path, new Set())
      }
    }
  }
  return components
}

function addAll(destination, values) {
  for (const value of values) {
    destination.add(value)
  }
}

async function queryStorybook(root, componentPaths) {
  const { stdout } = await exec(
    'pnpm',
    [
      'exec',
      'storybook',
      'tools',
      '--config-dir',
      'config/storybook',
      '--no-attach',
      '--json',
      'stories',
      'find-by-component',
      '--componentPaths',
      JSON.stringify(componentPaths),
      '--maxDistance',
      String(maxDistance)
    ],
    { cwd: root, maxBuffer: 32 * 1024 * 1024, timeout: 180_000 }
  )
  return stdout
}

function* componentBatches(requested) {
  let batch = []
  let bytes = 2
  for (const path of requested.keys()) {
    const size = Buffer.byteLength(JSON.stringify(path)) + 1
    if (size + 2 > maxArgumentBytes) {
      throw new Error(`Component path exceeds Storybook's argument budget: ${path}`)
    }
    if (batch.length === maxBatchPaths || bytes + size > maxArgumentBytes) {
      yield batch
      batch = []
      bytes = 2
    }
    batch.push(path)
    bytes += size
  }
  if (batch.length) {
    yield batch
  }
}

async function addStorybookBatch(root, batch, requested, liveIds, findByComponent) {
  let response
  try {
    response = JSON.parse(await findByComponent(root, batch))
  } catch (error) {
    if (error?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || batch.length === 1) {
      throw error
    }
  }
  if (response === undefined) {
    const middle = Math.floor(batch.length / 2)
    await addStorybookBatch(root, batch.slice(0, middle), requested, liveIds, findByComponent)
    await addStorybookBatch(root, batch.slice(middle), requested, liveIds, findByComponent)
    return
  }

  const pending = new Set(batch)
  if (response?.maxDistance !== maxDistance || !Array.isArray(response.results)) {
    throw new Error('Invalid find-by-component response')
  }
  for (const result of response.results) {
    if (typeof result?.componentPath !== 'string' || !Array.isArray(result.matches)) {
      throw new Error('Invalid find-by-component result')
    }
    const path = relative(root, resolve(root, result.componentPath))
    if (!pending.delete(path)) {
      throw new Error(`Unexpected or duplicate component result: ${result.componentPath}`)
    }
    if (result.clipped?.count > 0) {
      throw new Error(`Storybook clipped the dependency results for ${result.componentPath}`)
    }
    const hits = requested.get(path)
    for (const match of result.matches) {
      if (typeof match?.storyId !== 'string' || !match.storyId) {
        throw new Error(`Invalid story match for ${result.componentPath}`)
      }
      if (liveIds.has(match.storyId)) {
        hits.add(match.storyId)
      }
    }
  }
  if (pending.size) {
    throw new Error(`Missing find-by-component result for ${pending.values().next().value}`)
  }
}

async function addStorybookCoverage(root, requested, liveIds, findByComponent) {
  try {
    for (const batch of componentBatches(requested)) {
      await addStorybookBatch(root, batch, requested, liveIds, findByComponent)
    }
  } catch (error) {
    throw new Error(`Could not resolve Storybook component coverage in ${root}: ${error.message}`, {
      cause: error
    })
  }
}

async function mobileRoutePatterns(path) {
  const source = ts.createSourceFile(
    path,
    await readFile(path, 'utf8'),
    ts.ScriptTarget.Latest,
    false
  )
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue
    }
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(name) &&
        name.text === 'mobileRoutePatterns' &&
        initializer &&
        ts.isObjectLiteralExpression(initializer)
      ) {
        const patterns = new Map()
        for (const property of initializer.properties) {
          if (
            ts.isPropertyAssignment(property) &&
            (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
            ts.isStringLiteral(property.initializer)
          ) {
            patterns.set(property.name.text, property.initializer.text)
          }
        }
        return patterns
      }
    }
  }
  throw new Error(`Could not resolve the mobile Storybook route patterns in ${path}`)
}

function findMobileScenes(node, pages, shell) {
  if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
    const tag = ts.isIdentifier(node.tagName) ? node.tagName.text : ''
    for (const attribute of node.attributes.properties) {
      if (
        !ts.isJsxAttribute(attribute) ||
        !attribute.initializer ||
        !ts.isStringLiteral(attribute.initializer)
      ) {
        continue
      }
      const name = attribute.name.getText()
      const value = attribute.initializer.text
      if (tag === 'MobilePage' && name === 'route') {
        pages.add(value)
      } else if (tag === 'ShellScene' && name === 'group' && shellScenes.has(value)) {
        shell.add(`storybook/${value}.tsx`)
      }
    }
  }
  ts.forEachChild(node, (child) => findMobileScenes(child, pages, shell))
}

function addMobileClosure({ root, mobileRoot, inputs, entries, ids, requested }) {
  const pending = [...entries]
  const visited = new Set()
  while (pending.length > 0) {
    const input = pending.pop()
    // The generated router registry imports every route; the page's route and layouts are seeded separately.
    if (input === 'web-entry/route-manifest.ts' || visited.has(input)) {
      continue
    }
    visited.add(input)
    const hits = requested.get(relative(root, resolve(mobileRoot, input)))
    if (hits) {
      addAll(hits, ids)
    }
    for (const imported of inputs[input]?.imports ?? []) {
      if (!imported.external && Object.hasOwn(inputs, imported.path)) {
        pending.push(imported.path)
      }
    }
  }
}

// Vite only sees the iframe wrapper. Follow the same esbuild inputs as the shipped mobile bundle.
async function addMobileCoverage(root, requested, idsByFile) {
  const pages = new Map()
  const shell = new Map()
  const mobileStories = `${join(root, 'config/storybook/Mobile')}/`
  for (const [file, ids] of idsByFile) {
    if (!file.startsWith(mobileStories)) {
      continue
    }
    const source = ts.createSourceFile(
      file,
      await readFile(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true
    )
    const pageNames = new Set()
    const shellNames = new Set()
    findMobileScenes(source, pageNames, shellNames)
    for (const [names, scenes] of [
      [pageNames, pages],
      [shellNames, shell]
    ]) {
      for (const name of names) {
        if (!scenes.has(name)) {
          scenes.set(name, new Set())
        }
        addAll(scenes.get(name), ids)
      }
    }
  }
  if (pages.size === 0 && shell.size === 0) {
    return
  }

  const load = (path) => import(pathToFileURL(join(root, path)).href)
  const [
    { mobileWebAppBuildOptions },
    { collectMobileWebAppRoutes, routePathnameFromKey },
    {
      default: { build }
    }
  ] = await Promise.all([
    load('config/scripts/build-mobile-web-app-bundle.mjs'),
    load('config/scripts/mobile-web-app-route-manifest.mjs'),
    load('node_modules/esbuild/lib/main.js')
  ])
  const mobileRoot = join(root, 'mobile')
  if (pages.size > 0) {
    const routes = await collectMobileWebAppRoutes(join(mobileRoot, 'app'))
    const options = mobileWebAppBuildOptions(routes)
    const patterns = await mobileRoutePatterns(join(mobileStories, 'route-data.ts'))
    const {
      metafile: { inputs }
    } = await build(options)
    const pageIds = new Set()
    for (const [name, ids] of pages) {
      const route = routes.find(({ key }) => routePathnameFromKey(key) === patterns.get(name))
      if (!route) {
        throw new Error(`Mobile Storybook route ${name} did not resolve in ${root}`)
      }
      const entries = [relative(mobileRoot, route.module)]
      for (const { key, module } of routes) {
        if (
          /_layout\.[tj]sx?$/.test(key) &&
          route.key.startsWith(key.slice(0, key.lastIndexOf('/') + 1))
        ) {
          entries.push(relative(mobileRoot, module))
        }
      }
      addAll(pageIds, ids)
      addMobileClosure({ root, mobileRoot, inputs, entries, ids, requested })
    }
    addMobileClosure({
      root,
      mobileRoot,
      inputs,
      entries: options.entryPoints.map((entry) => relative(mobileRoot, entry)),
      ids: pageIds,
      requested
    })
  }
  if (shell.size > 0) {
    const options = mobileWebAppBuildOptions([])
    const shellEntry = 'storybook/index.tsx'
    const recoveryImporters = new Set([
      join(mobileRoot, 'src/components/ProtocolBlockScreen.tsx'),
      join(mobileRoot, 'src/mobile-web-shell/PageRouteUnavailableScreen.tsx')
    ])
    const {
      metafile: { inputs }
    } = await build({
      ...options,
      entryPoints: [join(mobileRoot, shellEntry)],
      plugins: [
        ...options.plugins,
        {
          name: 'storybook-recovery-navigation',
          setup(builder) {
            builder.onResolve({ filter: /^\.\.\/navigation\/route-handoff$/ }, ({ importer }) =>
              recoveryImporters.has(importer)
                ? { path: join(mobileRoot, 'storybook/shell-route-handoff.ts') }
                : undefined
            )
          }
        }
      ]
    })
    const shared =
      inputs[shellEntry]?.imports
        .filter(({ kind }) => kind !== 'dynamic-import')
        .map(({ path }) => path) ?? []
    for (const [name, ids] of shell) {
      addMobileClosure({ root, mobileRoot, inputs, entries: [name, ...shared], ids, requested })
    }
  }
}

export async function componentCoverage({
  root,
  index,
  paths = [],
  dependencies,
  findByComponent = queryStorybook
}) {
  const components = await discoverComponents(root)
  const requested = new Map(components)
  if (dependencies) {
    for (const path of paths) {
      const hits = requested.get(path) ?? new Set()
      requested.set(path, hits)
      dependencies.set(path, hits)
    }
  }
  const idsByFile = new Map()
  const liveIds = new Set()
  for (const entry of Object.values(index.entries)) {
    if (isLiveStory(entry)) {
      liveIds.add(entry.id)
      const path = entry.importPath
        .replaceAll('\\', '/')
        .replace(/^(?:\.\/)+/, '')
        .replace(/^storybook\//, 'config/storybook/')
      const file = resolve(root, path)
      if (!idsByFile.has(file)) {
        idsByFile.set(file, new Set())
      }
      idsByFile.get(file).add(entry.id)
    }
  }
  if (requested.size && liveIds.size) {
    await addStorybookCoverage(root, requested, liveIds, findByComponent)
    await addMobileCoverage(root, requested, idsByFile)
  }
  return components
}

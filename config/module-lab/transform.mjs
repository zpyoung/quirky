import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { transformSync } from 'oxc-transform-react'
import ts from 'typescript-api'
import { isSafePluginRelativePath } from '../../src/shared/plugins/plugin-path-safety.ts'
import {
  analyzeFactory,
  editText,
  factoryInput,
  factoryLinkArguments,
  factorySource,
  isNamed,
  literalString,
  nameAllocator,
  unwrap
} from './factory.mjs'
import { refreshFamilies } from './refresh-signatures.mjs'
import {
  declarationNames,
  importBindings,
  initializationEffects,
  modifier,
  ownsLifecycleState,
  stableEdits
} from './transform-initialization.mjs'
import {
  MODULE_PATH,
  RUNTIME,
  firstParty,
  fullPackageProvider,
  isRendererModule,
  isUrlAsset,
  plainStyle
} from './transform-boot.mjs'

export { factoryLinkArguments, factorySource }
export {
  BOOT_FACTORIES_FILE,
  BOOT_PROVIDERS_SPECIFIER,
  bootNativeRegistration,
  bootProviderRequests,
  bootProviderSource,
  bootRegistration,
  fullPackageProvider,
  isRendererModule,
  isUrlAsset,
  rendererEntryPreamble
} from './transform-boot.mjs'

const RENDERER = 'src/renderer/src/'
const QUERY =
  /^[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?(?:&[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?)*$/i
const LIFECYCLE = 'localModuleLifecycle'
const REQUIRES = 'localModuleRequires'

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function normalizeAssetKey(key) {
  return key.endsWith('?url') && isUrlAsset(key.slice(0, -4)) ? key.slice(0, -4) : key
}

export function resolveEdge(id, spec) {
  const split = spec.indexOf('?')
  const path = split === -1 ? spec : spec.slice(0, split)
  const query = split === -1 ? '' : spec.slice(split + 1)
  let key = path
  if (path.startsWith('./') || path.startsWith('../') || path === '.' || path === '..') {
    key = posix.normalize(posix.join(posix.dirname(id.split('?')[0]), path)).replace(/\/$/, '')
    if (!firstParty(key)) {
      throw new Error(`${id}: import ${JSON.stringify(spec)} leaves the renderer source graph`)
    }
  } else if (
    path === '@' ||
    path === '@renderer' ||
    path.startsWith('@/') ||
    path.startsWith('@renderer/')
  ) {
    key = posix.normalize(RENDERER + path.replace(/^@(?:renderer)?\/?/, '')).replace(/\/$/, '')
    if (!firstParty(key)) {
      throw new Error(`${id}: import ${JSON.stringify(spec)} leaves the renderer source graph`)
    }
  } else if (path.startsWith('/src/')) {
    key = posix.normalize(`src/renderer${path}`).replace(/\/$/, '')
    if (!firstParty(key)) {
      throw new Error(`${id}: import ${JSON.stringify(spec)} leaves the renderer source graph`)
    }
  }
  const safePath = key.replace(/^(?:node|virtual):/, '')
  if (
    spec.length > 1024 ||
    key.length + query.length + Number(split !== -1) > 1024 ||
    /[\\%#\p{Cc}]/u.test(path) ||
    !isSafePluginRelativePath(safePath) ||
    (split !== -1 && !QUERY.test(query))
  ) {
    throw new Error(`${id}: unsupported module specifier ${JSON.stringify(spec)}`)
  }
  return normalizeAssetKey(split === -1 ? key : `${key}?${query}`)
}

function annotatedSource(file) {
  function directives(statements) {
    for (const stmt of statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isStringLiteral(stmt.expression)) {
        return false
      }
      if (stmt.expression.text === 'use memo') {
        return true
      }
    }
    return false
  }
  function visit(node) {
    return (
      (ts.isFunctionLike(node) &&
        node.body &&
        ts.isBlock(node.body) &&
        directives(node.body.statements)) ||
      ts.forEachChild(node, visit)
    )
  }
  return Boolean(directives(file.statements) || ts.forEachChild(file, visit))
}

function moduleBindings(id, file) {
  const imports = []
  const exports = new Set()
  const imported = new Map()
  const local = new Map()
  let defaultExpression
  const aliases = []
  const variables = new Map()
  let attributes = false

  function edge(spec, names) {
    const edge = { spec, key: resolveEdge(id, spec), names }
    imports.push(edge)
    return edge
  }
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const spec = statement.moduleSpecifier.text
      const names = []
      const link = edge(spec, names)
      attributes ||= Boolean(statement.attributes)
      importBindings(statement, (localName, name) => {
        names.push(name)
        imported.set(localName, { edge: link, name })
      })
    } else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause
      attributes ||= Boolean(statement.attributes)
      if (statement.moduleSpecifier) {
        const spec = statement.moduleSpecifier.text
        if (!clause) {
          edge(spec, ['*']).reexport = true
          continue
        }
        const bindings = ts.isNamespaceExport(clause)
          ? [{ imported: '*', exported: clause.name.text }]
          : clause.elements.map((item) => ({
              imported: (item.propertyName ?? item.name).text,
              exported: item.name.text
            }))
        for (const { exported } of bindings) {
          exports.add(exported)
        }
        const link = edge(spec, [...new Set(bindings.map(({ imported }) => imported))])
        if (bindings.length) {
          link.reexport = true
          link.bindings = bindings
        }
      } else if (clause && ts.isNamedExports(clause)) {
        for (const item of clause.elements) {
          const name = item.name.text
          exports.add(name)
          aliases.push({ local: (item.propertyName ?? item.name).text, exported: name })
        }
      }
    } else if (
      ts.isExportAssignment(statement) ||
      modifier(statement, ts.SyntaxKind.DefaultKeyword)
    ) {
      exports.add('default')
      if (ts.isExportAssignment(statement)) {
        const value = unwrap(statement.expression)
        defaultExpression = ts.isIdentifier(value) ? value.text : '%default%'
      } else if (statement.name) {
        aliases.push({ local: statement.name.text, exported: 'default' })
      } else {
        defaultExpression = '%default%'
      }
    } else if (ts.isVariableStatement(statement)) {
      const exported = modifier(statement, ts.SyntaxKind.ExportKeyword)
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          statement.declarationList.flags & ts.NodeFlags.Const
        ) {
          variables.set(declaration.name.text, declaration.initializer)
        }
        if (exported) {
          declarationNames(declaration.name, (name) => {
            exports.add(name)
            local.set(name, name)
          })
        }
      }
    } else if (modifier(statement, ts.SyntaxKind.ExportKeyword) && statement.name) {
      const name = statement.name.text
      exports.add(name)
      local.set(name, name)
    }
  }
  const localBindings = []
  for (const binding of aliases) {
    const from = imported.get(binding.local)
    if (from) {
      from.edge.reexport = true
      ;(from.edge.bindings ??= []).push({ imported: from.name, exported: binding.exported })
    } else {
      local.set(binding.exported, binding.local)
      if (binding.local !== binding.exported) {
        localBindings.push(binding)
      }
    }
  }
  function initializer(name) {
    return unwrap(variables.get(local.get(name)))
  }
  const componentBindings = [...exports]
    .filter((name) => name !== REQUIRES)
    .map((name) => local.get(name) ?? (name === 'default' ? defaultExpression : undefined))
  return {
    imports,
    exports: [...exports].sort(),
    localBindings,
    attributes,
    initializer,
    componentBindings
  }
}

function protectedPath(id) {
  const path = id.split('?')[0]
  return (
    !MODULE_PATH.test(path) ||
    /^src\/renderer\/src\/(?:main|popout|space|web\/main)\.[cm]?[jt]sx?$/.test(path) ||
    /^src\/renderer\/src\/(?:store\/index|lib\/lazy-with-retry)\.[cm]?[jt]sx?$/.test(path) ||
    /\.worker\.[cm]?[jt]sx?$/.test(path)
  )
}

/** Modules a guarded boot never evaluates through the registry: workers and the web entry. */
function bootExcludedPath(id) {
  const path = id.split('?')[0]
  return (
    !MODULE_PATH.test(path) ||
    /^src\/renderer\/src\/web\/main\.[cm]?[jt]sx?$/.test(path) ||
    /\.worker\.[cm]?[jt]sx?$/.test(path)
  )
}

function hasExportsBinding(file) {
  for (const statement of file.statements) {
    if (isNamed(statement.name, 'exports')) {
      return true
    }
    if (ts.isVariableStatement(statement)) {
      let found = false
      for (const { name } of statement.declarationList.declarations) {
        declarationNames(name, (id) => {
          found ||= id === 'exports'
        })
      }
      if (found) {
        return true
      }
    }
  }
  return false
}

export function compile(id, source, options = {}) {
  const path = id.split('?')[0]
  const original = ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true)
  const annotated = source.includes('use memo') && annotatedSource(original)
  const fresh = nameAllocator(source)
  const refreshReg = fresh('register')
  const refreshSig = fresh('signature')
  const result = transformSync(path, source, {
    sourceType: 'module',
    jsx: { runtime: 'automatic', development: true, refresh: { refreshReg, refreshSig } },
    reactCompiler: annotated ? { target: '19', compilationMode: 'annotation' } : false
  })
  if (result.fatal) {
    throw new Error(`${id}: ${result.errors.map(({ message }) => message).join('\n')}`)
  }
  const code = result.code.replace(/^#![^\n]*(?:\n|$)/, '')
  const file = ts.createSourceFile(
    `${path}.js`,
    code,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.JS
  )
  const { imports, exports, localBindings, initializer, attributes, componentBindings } =
    moduleBindings(id, file)
  const syntax = analyzeFactory(file, fresh, options, refreshReg)
  const nativeStatic =
    syntax.topLevelAwait || syntax.urls.length
      ? new Set(imports.map(({ spec }) => spec))
      : undefined
  for (const { spec } of syntax.lazy) {
    const edge = { spec, key: resolveEdge(id, spec), names: ['*'] }
    // A TLA initializer may reach the import through callbacks or promise aliases.
    imports.push(syntax.topLevelAwait ? edge : { ...edge, lazy: true })
  }
  for (const { spec } of syntax.urls) {
    imports.push({ spec, key: resolveEdge(id, spec), names: ['default'] })
  }

  const lifecycle = initializer(LIFECYCLE)
  if (exports.includes(LIFECYCLE) && (!lifecycle || !ts.isObjectLiteralExpression(lifecycle))) {
    throw new Error(`${id}: ${LIFECYCLE} must be a local const lifecycle object`)
  }
  let requires
  if (exports.includes(REQUIRES)) {
    const list = initializer(REQUIRES)
    if (!list || !ts.isArrayLiteralExpression(list)) {
      throw new Error(`${id}: ${REQUIRES} must be a literal array of capability names`)
    }
    const values = new Set()
    for (const item of list.elements) {
      const name = literalString(item)
      if (!name || !/^[a-z0-9][a-z0-9._:-]*$/i.test(name) || name.length > 1024) {
        throw new Error(`${id}: ${REQUIRES} must contain only literal capability names`)
      }
      values.add(name)
    }
    requires = [...values].sort()
  }

  let rootReason = protectedPath(id)
    ? 'protected host initialization requires a renderer reload'
    : (syntax.rootReason ??
      (attributes ? 'import attributes require native module linking' : undefined) ??
      (hasExportsBinding(file) || exports.includes('__esModule')
        ? 'the module uses a reserved CommonJS exports binding'
        : undefined))
  let line
  let stable
  if (!rootReason && ownsLifecycleState(id, original, resolveEdge)) {
    rootReason = 'installed state owner requires a renderer reload'
  }
  if (!rootReason) {
    const initialization = initializationEffects(id, original, resolveEdge)
    if (initialization.reason) {
      ;({ reason: rootReason, line } = initialization)
    } else if (initialization.stable.size) {
      stable = stableEdits(id, file, initialization.stable)
      if (stable) {
        syntax.edits.unshift(...stable.opens)
        syntax.edits.push(...stable.closes)
      } else {
        rootReason = 'identity-bearing module state could not be made stable'
      }
    }
  }
  const bootable = !(
    syntax.rootReason ||
    attributes ||
    hasExportsBinding(file) ||
    exports.includes('__esModule') ||
    bootExcludedPath(id)
  )
  const families = refreshFamilies(code, { refreshReg, refreshSig })
  const component =
    componentBindings.length > 0 &&
    componentBindings.every((name) => syntax.families.has(name)) &&
    !imports.some(({ reexport, names, bindings }) => reexport && !bindings && names.includes('*'))
  const kind = rootReason ? 'root' : lifecycle ? 'stateful' : component ? 'component' : 'helper'
  return {
    code,
    imports,
    exports,
    kind,
    bootable,
    annotated,
    ...(rootReason ? { rootReason } : {}),
    ...(line ? { line } : {}),
    ...(families.length ? { families } : {}),
    ...(requires ? { requires } : {}),
    ...(localBindings.length ? { localBindings } : {}),
    [factoryInput]: {
      ...syntax,
      attributes,
      nativeStatic,
      stable,
      refreshReg,
      refreshSig,
      moduleArgument: fresh('module')
    }
  }
}

// Keep Rolldown's own linking and lifetime. The companion functions are never entry points.
export function instrument(id, compiled, onProvider, providerTarget) {
  const { code, imports, kind } = compiled
  const { lazy, urls, attributes, nativeStatic, topLevelAwait, stable, refreshReg, refreshSig } =
    compiled[factoryInput]
  const fresh = nameAllocator(code)
  const literalId = JSON.stringify(id)
  const lines = []
  if (code.includes(refreshReg)) {
    lines.push(
      `const ${refreshReg} = (type, key) => ${RUNTIME}.register(type, ${literalId} + ' ' + key, ${literalId});`
    )
  }
  if (code.includes(refreshSig)) {
    lines.push(`const ${refreshSig} = ${RUNTIME}.signatures(${literalId});`)
  }
  const lazyKeys = new Map(
    (topLevelAwait ? imports : imports.filter(({ lazy }) => lazy)).map(({ spec, key }) => [
      spec,
      key
    ])
  )
  const edits = [...(stable?.opens ?? [])]
  const registeredLazy = new Set()
  for (const { spec, start, end, nativeOnly } of lazy) {
    const key = lazyKeys.get(spec)
    if (key === undefined || nativeOnly) {
      continue
    }
    const literal = JSON.stringify(key)
    if (!topLevelAwait) {
      edits.push({ start, end: start, replacement: `${RUNTIME}.importInstalled(${literal},()=>` })
      edits.push({ start: end, end, replacement: ')' })
    }
    if (!registeredLazy.has(key)) {
      registeredLazy.add(key)
      onProvider?.({ spec, key, lazy: true })
      // Register without opening the chunk; a patched importer may be its first caller.
      lines.push(
        `if(!${RUNTIME}.hasLazyProvider(${literal}))${RUNTIME}.provideLazy(${literal},()=>import(${JSON.stringify(spec)}));`
      )
    }
  }
  edits.push(...(stable?.closes ?? []))
  lines.push(editText(code, edits))

  const nativeOnly = new Set()
  for (const { spec, worker } of urls) {
    if ((worker || kind === 'root') && !nativeStatic.has(spec)) {
      nativeOnly.add(spec)
    }
  }
  if (topLevelAwait) {
    for (const { spec } of lazy) {
      if (!nativeStatic.has(spec)) {
        nativeOnly.add(spec)
      }
    }
  }
  const providers = new Map()
  for (const { spec, key, names, lazy } of imports) {
    if (lazy || isRendererModule(key) || nativeOnly.has(spec) || plainStyle(spec) || attributes) {
      continue
    }
    if (!providers.has(key)) {
      providers.set(key, { spec, names: new Set() })
    }
    for (const name of names) {
      providers.get(key).names.add(name)
    }
  }
  for (const [key, { spec, names }] of providers) {
    const literal = JSON.stringify(key)
    if (!names.size) {
      onProvider?.({ spec, key, names: [], lazy: false })
      lines.push(`;${RUNTIME}.provide(${literal});`)
      continue
    }
    const ns = fresh('namespace')
    const full = firstParty(key) || fullPackageProvider(key) || names.has('*')
    const members = full ? undefined : [...names].sort()
    const selection = JSON.stringify(members)
    const target = providerTarget?.(spec)
    const token = target === undefined ? undefined : JSON.stringify(`${target}:${selection ?? ''}`)
    onProvider?.({ spec, key, names: members, lazy: false })
    lines.push(`import * as ${ns} from ${JSON.stringify(spec)};`)
    let registration
    if (full) {
      registration = `${RUNTIME}.provide(${literal},()=>${ns}${token === undefined ? '' : `,void 0,${token}`});`
    } else {
      const cache = fresh('members')
      const getters = members
        .map((name) => {
          const member = JSON.stringify(name)
          return `get [${member}](){return ${ns}[${member}]}`
        })
        .join(',')
      registration = `let ${cache};${RUNTIME}.provide(${literal},()=>${cache}??=({${getters}}),${selection}${token === undefined ? '' : `,${token}`});`
    }
    lines.push(
      token === undefined
        ? `{${registration}}`
        : `if(!${RUNTIME}.reuseProvider(${literal},${token})){${registration}}`
    )
  }
  const self = fresh('installed')
  lines.push(`import * as ${self} from ${JSON.stringify(`./${posix.basename(id)}`)};`)
  if (kind !== 'root') {
    lines.push(
      `${RUNTIME}.baseline(${literalId},${JSON.stringify(kind)},()=>[${JSON.stringify(imports)},${factorySource(id, compiled)}${factoryLinkArguments(compiled)}]);`
    )
  }
  // Canonical keys exclude control characters. Only reverse edges are needed before linking.
  const dependencies = [...new Set(imports.filter(({ lazy }) => !lazy).map(({ key }) => key))]
  lines.push(
    `${RUNTIME}.loaded(${literalId},${JSON.stringify(dependencies.join('\0'))},()=>${self});`
  )
  return lines.join('\n')
}

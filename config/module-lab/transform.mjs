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
  isMember,
  isNamed,
  literalString,
  memberName,
  nameAllocator,
  unwrap
} from './factory.mjs'

export { factoryLinkArguments, factorySource }

const RENDERER = 'src/renderer/src/'
const MODULE_PATH = /^(?:src\/renderer\/src|src\/shared)\/.+\.[cm]?[jt]sx?$/
const QUERY =
  /^[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?(?:&[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?)*$/i
// Vite's ordinary URL imports; loader flags like raw and worker never collapse into these IDs.
const URL_ASSET =
  /\.(?:apng|bmp|png|jpe?g|jfif|pjpeg|pjp|gif|svg|ico|webp|avif|cur|jxl|mp4|webm|ogg|mp3|wav|flac|aac|opus|mov|m4a|vtt|woff2?|eot|ttf|otf|webmanifest|pdf|txt)$/i
const LIFECYCLE = 'localModuleLifecycle'
const REQUIRES = 'localModuleRequires'
const RUNTIME = 'globalThis.__quirkyLocalModules'
const SINGLETON_PACKAGES = new Set([
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react/compiler-runtime'
])

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function isUrlAsset(path) {
  return URL_ASSET.test(path)
}

export function normalizeAssetKey(key) {
  return key.endsWith('?url') && isUrlAsset(key.slice(0, -4)) ? key.slice(0, -4) : key
}

export function fullPackageProvider(key) {
  return SINGLETON_PACKAGES.has(key)
}

export function isRendererModule(id) {
  const [path, query] = id.split('?')
  return (
    MODULE_PATH.test(path) &&
    (!query || !/(?:^|&)(?:raw|url|worker|sharedworker|inline)(?:&|$)/.test(query))
  )
}

function firstParty(key) {
  return key.startsWith('src/') || key.startsWith('resources/')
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

function modifier(node, kind) {
  return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((item) => item.kind === kind)
}

function declarationNames(name, add) {
  if (ts.isIdentifier(name)) {
    add(name.text)
  } else {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        declarationNames(element.name, add)
      }
    }
  }
}

function importBindings(statement, add) {
  const clause = statement.importClause
  if (!clause || clause.isTypeOnly) {
    return
  }
  if (clause.name) {
    add(clause.name.text, 'default')
  }
  const bindings = clause.namedBindings
  if (bindings && ts.isNamespaceImport(bindings)) {
    add(bindings.name.text, '*')
  } else if (bindings) {
    for (const item of bindings.elements) {
      if (!item.isTypeOnly) {
        add(item.name.text, (item.propertyName ?? item.name).text)
      }
    }
  }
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
    /^src\/renderer\/src\/store\/(?:index|slices\/terminal-quick-command-hosts)\.[cm]?[jt]sx?$/.test(
      path
    ) ||
    /\.worker\.[cm]?[jt]sx?$/.test(path)
  )
}

const PURE_FACTORIES = new Map([
  ['react', new Set(['forwardRef', 'lazy', 'memo'])],
  ['class-variance-authority', new Set(['cva'])]
])

function effectfulInitialization(file) {
  const imported = new Map()
  const localNames = new Set()
  const localData = new Set()
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      importBindings(statement, (name, member) =>
        imported.set(name, { spec: statement.moduleSpecifier.text, member })
      )
    } else if (ts.isVariableStatement(statement)) {
      for (const { name } of statement.declarationList.declarations) {
        declarationNames(name, (binding) => localNames.add(binding))
      }
    } else if (
      statement.name &&
      ts.isIdentifier(statement.name) &&
      !modifier(statement, ts.SyntaxKind.DeclareKeyword)
    ) {
      localNames.add(statement.name.text)
    }
  }
  const global = (node, name) => isNamed(node, name) && !localNames.has(name) && !imported.has(name)
  function pureCall(node) {
    const callee = unwrap(node.expression)
    if (ts.isIdentifier(callee)) {
      const binding = imported.get(callee.text)
      return PURE_FACTORIES.get(binding?.spec)?.has(binding.member)
    }
    if (isMember(callee) && ts.isIdentifier(callee.expression)) {
      const name = memberName(callee)
      if (global(callee.expression, 'Object') && name === 'freeze') {
        const target = unwrap(node.arguments[0])
        return (
          target && (ts.isObjectLiteralExpression(target) || ts.isArrayLiteralExpression(target))
        )
      }
      const binding = imported.get(callee.expression.text)
      return (
        (binding?.member === '*' || binding?.member === 'default') &&
        PURE_FACTORIES.get(binding.spec)?.has(name)
      )
    }
    return false
  }
  // A read, spread or destructure can invoke a getter even without a call expression.
  function plainData(expression) {
    const node = unwrap(expression)
    if (ts.isIdentifier(node)) {
      return localData.has(node.text) || global(node, 'Math') || global(node, 'Number')
    }
    if (isMember(node)) {
      return ts.isMetaProperty(unwrap(node.expression)) && memberName(node) === 'env'
    }
    return (
      ts.isLiteralExpression(node) ||
      ts.isMetaProperty(node) ||
      ts.isArrayLiteralExpression(node) ||
      ts.isObjectLiteralExpression(node)
    )
  }
  function pureName(name) {
    return !name || !ts.isComputedPropertyName(name) || pure(name.expression)
  }
  function pureClass(node) {
    return (
      !ts.getDecorators(node)?.length &&
      (node.heritageClauses ?? []).every((clause) =>
        clause.types.every(({ expression }) => pure(expression))
      ) &&
      node.members.every(
        (member) =>
          !ts.isClassStaticBlockDeclaration(member) &&
          !(
            (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) &&
            modifier(member, ts.SyntaxKind.StaticKeyword)
          ) &&
          !ts.getDecorators(member)?.length &&
          pureName(member.name) &&
          (!modifier(member, ts.SyntaxKind.StaticKeyword) ||
            !ts.isPropertyDeclaration(member) ||
            !member.initializer ||
            pure(member.initializer))
      )
    )
  }
  function pure(node) {
    node = unwrap(node)
    if (ts.isIdentifier(node)) {
      return !['window', 'document', 'globalThis', 'localStorage', 'sessionStorage'].includes(
        node.text
      )
    }
    if (
      ts.isLiteralExpression(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword ||
      node.kind === ts.SyntaxKind.OmittedExpression ||
      ts.isMetaProperty(node)
    ) {
      return true
    }
    if (isMember(node)) {
      return (
        plainData(node.expression) &&
        pure(node.expression) &&
        (!ts.isElementAccessExpression(node) || pure(node.argumentExpression))
      )
    }
    if (ts.isConditionalExpression(node)) {
      return pure(node.condition) && pure(node.whenTrue) && pure(node.whenFalse)
    }
    if (ts.isPrefixUnaryExpression(node)) {
      return (
        node.operator !== ts.SyntaxKind.PlusPlusToken &&
        node.operator !== ts.SyntaxKind.MinusMinusToken &&
        pure(node.operand)
      )
    }
    if (ts.isTypeOfExpression(node)) {
      return ts.isIdentifier(unwrap(node.expression)) || pure(node.expression)
    }
    if (ts.isVoidExpression(node)) {
      return pure(node.expression)
    }
    if (ts.isSpreadElement(node)) {
      return pure(node.expression) && plainData(node.expression)
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind
      return (
        (operator < ts.SyntaxKind.FirstAssignment || operator > ts.SyntaxKind.LastAssignment) &&
        pure(node.left) &&
        pure(node.right)
      )
    }
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.every(pure)
    }
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.every(
        (property) =>
          !ts.isGetAccessorDeclaration(property) &&
          !ts.isSetAccessorDeclaration(property) &&
          !(ts.isPropertyAssignment(property) && property.name.text === '__proto__') &&
          pureName(property.name) &&
          (ts.isSpreadAssignment(property)
            ? pure(property.expression) && plainData(property.expression)
            : ts.isPropertyAssignment(property)
              ? pure(property.initializer)
              : ts.isShorthandPropertyAssignment(property)
                ? pure(property.name)
                : true)
      )
    }
    if (ts.isTemplateExpression(node)) {
      return node.templateSpans.every(({ expression }) => pure(expression))
    }
    if (ts.isCallExpression(node)) {
      return pureCall(node) && node.arguments.every(pure)
    }
    if (ts.isNewExpression(node)) {
      return (
        (global(node.expression, 'RegExp') || global(node.expression, 'URL')) &&
        (node.arguments ?? []).every(pure)
      )
    }
    return ts.isClassExpression(node) && pureClass(node)
  }
  function bindingIsPure({ name, initializer }) {
    if (!initializer || !pure(initializer)) {
      return false
    }
    if (ts.isIdentifier(name)) {
      if (plainData(initializer)) {
        localData.add(name.text)
      }
      return true
    }
    return (
      plainData(initializer) &&
      name.elements.every(
        (element) =>
          !ts.isBindingElement(element) ||
          (ts.isIdentifier(element.name) &&
            pureName(element.propertyName) &&
            (!element.initializer || pure(element.initializer)))
      )
    )
  }
  for (const statement of file.statements) {
    if (
      ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isFunctionDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEmptyStatement(statement) ||
      modifier(statement, ts.SyntaxKind.DeclareKeyword) ||
      (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression))
    ) {
      continue
    }
    if (
      ts.isVariableStatement(statement) &&
      statement.declarationList.flags & ts.NodeFlags.Const &&
      statement.declarationList.declarations.every(bindingIsPure)
    ) {
      continue
    }
    if (ts.isClassDeclaration(statement) && pureClass(statement)) {
      continue
    }
    if (
      ts.isEnumDeclaration(statement) &&
      statement.members.every(
        (member) => pureName(member.name) && (!member.initializer || pure(member.initializer))
      )
    ) {
      continue
    }
    if (
      ts.isExportAssignment(statement) &&
      !statement.isExportEquals &&
      pure(statement.expression)
    ) {
      continue
    }
    const { line } = file.getLineAndCharacterOfPosition(statement.getStart(file))
    return `effectful module initialization at line ${line + 1} requires a renderer reload`
  }
  return undefined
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

  const rootReason = protectedPath(id)
    ? 'protected host initialization requires a renderer reload'
    : (syntax.rootReason ??
      (attributes ? 'import attributes require native module linking' : undefined) ??
      (hasExportsBinding(file) || exports.includes('__esModule')
        ? 'the module uses a reserved CommonJS exports binding'
        : undefined) ??
      effectfulInitialization(original))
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
    annotated,
    ...(rootReason ? { rootReason } : {}),
    ...(requires ? { requires } : {}),
    ...(localBindings.length ? { localBindings } : {}),
    [factoryInput]: {
      ...syntax,
      attributes,
      nativeStatic,
      refreshReg,
      refreshSig,
      moduleArgument: fresh('module')
    }
  }
}

function plainStyle(spec) {
  return (
    /\.(?:css|scss|sass|less|styl|stylus|pcss|sss)$/.test(spec) && !/\.module\.[^.]+$/.test(spec)
  )
}

// Keep Rolldown's own linking and lifetime. The companion functions are never entry points.
export function instrument(id, compiled, onProvider, providerTarget) {
  const { code, imports, kind } = compiled
  const { lazy, urls, attributes, nativeStatic, topLevelAwait, refreshReg, refreshSig } =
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
  const edits = []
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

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
import { refreshFamilies } from './refresh-signatures.mjs'

export { factoryLinkArguments, factorySource }

const RENDERER = 'src/renderer/src/'
const MODULE_PATH = /^(?:src\/renderer\/src|src\/shared)\/.+\.[cm]?[jt]sx?$/
const QUERY =
  /^[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?(?:&[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?)*$/i
// Vite's ordinary URL imports; loader flags like raw and worker never collapse into these IDs.
const URL_ASSET =
  /\.(?:apng|bmp|png|jpe?g|jfif|pjpeg|pjp|gif|svg|ico|webp|avif|cur|jxl|mp4|webm|ogg|mp3|wav|flac|aac|opus|mov|m4a|vtt|woff2?|eot|ttf|otf|webmanifest|pdf|txt)$/i
const LIFECYCLE = 'localModuleLifecycle'
const LIFECYCLE_FACTORY = 'createLocalModuleLifecycle'
const LIFECYCLE_MODULE = 'src/shared/local-modules/lifecycle'
const LAZY_WITH_RETRY_MODULE = 'src/renderer/src/lib/lazy-with-retry'
const INTL_FORMATTERS = new Set([
  'NumberFormat',
  'DateTimeFormat',
  'RelativeTimeFormat',
  'Collator',
  'PluralRules',
  'ListFormat'
])
const CODEMIRROR_DEFINERS = new Set(['Annotation', 'StateEffect', 'Facet'])
const STABLE_COLLECTIONS = new Map([
  ['Set', 1],
  ['Map', 1],
  ['WeakMap', 0],
  ['WeakSet', 0]
])
const REQUIRES = 'localModuleRequires'
const RUNTIME = 'globalThis.__quirkyLocalModules'

/** Import specifier of the module that registers package providers for a guarded boot. */
export const BOOT_PROVIDERS_SPECIFIER = 'virtual:quirky-boot-providers'
/** Companion asset that registers every boot factory when a guarded boot loads it. */
export const BOOT_FACTORIES_FILE = 'local-assets/quirky-boot-factories.js'
const SINGLETON_PACKAGES = new Set([
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react/compiler-runtime'
])

/** Source prepended to a desktop entry so the installed capability bridge starts with it. */
export function rendererEntryPreamble(id) {
  if (!/^src\/renderer\/src\/(?:main|popout|space)\.tsx$/.test(id)) {
    return ''
  }
  const index = id === 'src/renderer/src/main.tsx'
  const chat = index
    ? `import {installLocalChatGate as __quirkyInstallChatGate} from './components/chat-plugin/ChatReleaseControllerBridge';\n`
    : ''
  return `import {installLocalModuleCapabilities as __quirkyInstallCapabilities} from './lib/local-modules-capabilities';
import * as __quirkyCompilerRuntime from 'react/compiler-runtime';
${chat}globalThis.__quirkyLocalModules.provide('react/compiler-runtime', () => __quirkyCompilerRuntime);
window.addEventListener('pagehide', __quirkyInstallCapabilities(globalThis.__quirkyLocalModules${index ? ', __quirkyInstallChatGate' : ''}), { once: true });
`
}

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

const PURE_FACTORIES = new Map([
  ['react', new Set(['forwardRef', 'lazy', 'memo'])],
  ['class-variance-authority', new Set(['cva'])]
])

function topLevelScope(file) {
  const imported = new Map()
  const localNames = new Set()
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
  return { imported, localNames }
}

function importsFromModule(id, spec, modulePath) {
  const key = resolveEdge(id, spec)
  return key === modulePath || key === `${modulePath}.ts`
}

/**
 * The arguments of a top-level factory whose result is an identity-bearing container (a context,
 * collection, or CodeMirror definition), or undefined for any other initializer. Callers must
 * still prove the arguments pure.
 */
function stableArguments(initializer, { imported, localNames }) {
  const node = unwrap(initializer)
  if (!node) {
    return undefined
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
    const name = node.expression.text
    const args = node.arguments ?? []
    return STABLE_COLLECTIONS.has(name) &&
      !localNames.has(name) &&
      !imported.has(name) &&
      args.length <= STABLE_COLLECTIONS.get(name)
      ? args
      : undefined
  }
  if (!ts.isCallExpression(node) || node.arguments.length > 1) {
    return undefined
  }
  const callee = unwrap(node.expression)
  if (ts.isIdentifier(callee)) {
    const binding = imported.get(callee.text)
    return binding?.spec === 'react' && binding.member === 'createContext'
      ? node.arguments
      : undefined
  }
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
    const binding = imported.get(callee.expression.text)
    if (!binding) {
      return undefined
    }
    if (
      binding.spec === 'react' &&
      (binding.member === '*' || binding.member === 'default') &&
      callee.name.text === 'createContext'
    ) {
      return node.arguments
    }
    return binding.spec === '@codemirror/state' &&
      CODEMIRROR_DEFINERS.has(binding.member) &&
      callee.name.text === 'define'
      ? node.arguments
      : undefined
  }
  return undefined
}

function lazyImportCall(node) {
  node = unwrap(node)
  return (
    node &&
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    node.arguments.length === 1 &&
    literalString(node.arguments[0]) !== undefined
  )
}

// A zero-parameter loader that only reaches a literal import, optionally mapped by one function.
function pureLazyLoader(node) {
  node = unwrap(node)
  if (!node || !ts.isArrowFunction(node) || node.parameters.length || ts.isBlock(node.body)) {
    return false
  }
  const body = unwrap(node.body)
  if (lazyImportCall(body)) {
    return true
  }
  if (!ts.isCallExpression(body) || body.arguments.length !== 1) {
    return false
  }
  const callee = unwrap(body.expression)
  const mapper = unwrap(body.arguments[0])
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'then' &&
    lazyImportCall(callee.expression) &&
    (ts.isArrowFunction(mapper) || ts.isFunctionExpression(mapper))
  )
}

function isComponentInitializer(node) {
  node = unwrap(node)
  return (
    node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isCallExpression(node))
  )
}

/** Whether the module constructs the installed state owner, which only a reload can replace. */
function ownsLifecycleState(id, file) {
  const { imported } = topLevelScope(file)
  function creator(callee) {
    callee = unwrap(callee)
    if (ts.isIdentifier(callee)) {
      const binding = imported.get(callee.text)
      return (
        binding?.member === LIFECYCLE_FACTORY &&
        importsFromModule(id, binding.spec, LIFECYCLE_MODULE)
      )
    }
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      const binding = imported.get(callee.expression.text)
      return (
        binding?.member === '*' &&
        callee.name.text === LIFECYCLE_FACTORY &&
        importsFromModule(id, binding.spec, LIFECYCLE_MODULE)
      )
    }
    return false
  }
  function visit(node) {
    return (ts.isCallExpression(node) && creator(node.expression)) || ts.forEachChild(node, visit)
  }
  return Boolean(ts.forEachChild(file, visit))
}

/**
 * Finds the first top-level statement that has effects beyond defining bindings, and the const
 * identity containers that must be shared across generations instead of re-created.
 */
function initializationEffects(id, file) {
  const scope = topLevelScope(file)
  const { imported, localNames } = scope
  const stable = new Set()
  const components = new Set()
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      components.add(statement.name.text)
    } else if (
      ts.isVariableStatement(statement) &&
      statement.declarationList.flags & ts.NodeFlags.Const
    ) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && isComponentInitializer(initializer)) {
          components.add(name.text)
        }
      }
    }
  }
  const global = (node, name) => isNamed(node, name) && !localNames.has(name) && !imported.has(name)
  function pureCall(node) {
    const callee = unwrap(node.expression)
    if (ts.isIdentifier(callee)) {
      const binding = imported.get(callee.text)
      if (binding?.member === 'lazyWithRetry') {
        const [loader, options, ...rest] = node.arguments
        return (
          importsFromModule(id, binding.spec, LAZY_WITH_RETRY_MODULE) &&
          pureLazyLoader(loader) &&
          !rest.length &&
          (!options || pure(options))
        )
      }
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
    if (ts.isVoidExpression(node) || ts.isSpreadElement(node)) {
      return pure(node.expression)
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
          pureName(property.name) &&
          (ts.isSpreadAssignment(property)
            ? pure(property.expression)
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
      const constructor = unwrap(node.expression)
      return (
        (global(node.expression, 'RegExp') ||
          global(node.expression, 'URL') ||
          (ts.isPropertyAccessExpression(constructor) &&
            global(constructor.expression, 'Intl') &&
            INTL_FORMATTERS.has(constructor.name.text))) &&
        (node.arguments ?? []).every(pure)
      )
    }
    return ts.isClassExpression(node) && pureClass(node)
  }
  function stableIsPure(binding) {
    const args =
      ts.isIdentifier(binding.name) && binding.initializer
        ? stableArguments(binding.initializer, scope)
        : undefined
    if (args?.every(pure)) {
      stable.add(binding.name.text)
      return true
    }
    return false
  }
  function displayNameAssignment(expression) {
    expression = unwrap(expression)
    if (
      !ts.isBinaryExpression(expression) ||
      expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
    ) {
      return false
    }
    const target = unwrap(expression.left)
    return (
      ts.isPropertyAccessExpression(target) &&
      target.name.text === 'displayName' &&
      ts.isIdentifier(unwrap(target.expression)) &&
      components.has(unwrap(target.expression).text) &&
      literalString(expression.right) !== undefined
    )
  }
  function bindingIsPure(binding) {
    if (!pureName(binding.propertyName) || (binding.initializer && !pure(binding.initializer))) {
      return false
    }
    return (
      ts.isIdentifier(binding.name) ||
      binding.name.elements.every(
        (element) => !ts.isBindingElement(element) || bindingIsPure(element)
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
      statement.declarationList.declarations.every(
        (binding) => stableIsPure(binding) || bindingIsPure(binding)
      )
    ) {
      continue
    }
    if (ts.isClassDeclaration(statement) && pureClass(statement)) {
      continue
    }
    if (ts.isExpressionStatement(statement) && displayNameAssignment(statement.expression)) {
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
    return {
      reason: `effectful module initialization at line ${line + 1} requires a renderer reload`,
      line: line + 1,
      stable
    }
  }
  return { stable }
}

// Edits that make each identity container created once per module binding for the whole window.
// Openers go before every other edit and closers after, so the wrapper encloses edits inside it.
function stableEdits(id, file, names) {
  const scope = topLevelScope(file)
  const opens = []
  const closes = []
  let found = 0
  for (const statement of file.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !(statement.declarationList.flags & ts.NodeFlags.Const)
    ) {
      continue
    }
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isIdentifier(name) || !names.has(name.text)) {
        continue
      }
      if (!initializer || !stableArguments(initializer, scope)) {
        return undefined
      }
      found++
      opens.push({
        start: initializer.getStart(file),
        end: initializer.getStart(file),
        replacement: `${RUNTIME}.stable(${JSON.stringify(id)},${JSON.stringify(name.text)},()=>`
      })
      closes.push({ start: initializer.end, end: initializer.end, replacement: ')' })
    }
  }
  return found === names.size ? { opens, closes } : undefined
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
  if (!rootReason && ownsLifecycleState(id, original)) {
    rootReason = 'installed state owner requires a renderer reload'
  }
  if (!rootReason) {
    const initialization = initializationEffects(id, original)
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

function plainStyle(spec) {
  return (
    /\.(?:css|scss|sass|less|styl|stylus|pcss|sss)$/.test(spec) && !/\.module\.[^.]+$/.test(spec)
  )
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

/**
 * The registration that lets a guarded boot evaluate this module through the registry, whether or
 * not the installed build keeps it native. `imports` are the edges after build resolution.
 */
export function bootRegistration(id, compiled, imports) {
  const linked = { ...compiled, imports }
  return `${RUNTIME}.bootFactory(${JSON.stringify(id)},${JSON.stringify(compiled.kind)},()=>[${JSON.stringify(imports)},${factorySource(id, compiled, { boot: true })}${factoryLinkArguments(linked)}]);`
}

/**
 * The edges of a module a guarded boot cannot evaluate, so the boot can tell that something it
 * must evaluate would import it and refuse instead of keeping the installed copy.
 */
export function bootNativeRegistration(id, imports) {
  const keys = [...new Set(imports.map(({ key }) => key))]
  return `${RUNTIME}.bootNative(${JSON.stringify(id)},${JSON.stringify(keys)});`
}

/**
 * The package and data modules a boot factory reads through registry providers, keyed like the
 * providers `instrument` registers. Assets come from the loader script and styles are skipped.
 */
export function bootProviderRequests(compiled, imports) {
  const { attributes } = compiled[factoryInput]
  const requests = new Map()
  for (const { spec, key, names, lazy } of imports) {
    if (lazy || attributes || isRendererModule(key) || isUrlAsset(key) || plainStyle(spec)) {
      continue
    }
    let request = requests.get(key)
    if (!request) {
      request = { spec, names: new Set() }
      requests.set(key, request)
    }
    for (const name of names) {
      request.names.add(name)
    }
  }
  return requests
}

/**
 * ES module source that imports each requested module once and registers it as a provider, with
 * the same member selection the installed modules use so tree shaking keeps its result.
 * `providers` maps a registry key to `{ specifier, names }`.
 */
export function bootProviderSource(providers) {
  // marks the module as loaded, and keeps it from being an empty chunk when nothing needs a provider
  const lines = [`${RUNTIME}.provide(${JSON.stringify(BOOT_PROVIDERS_SPECIFIER)});`]
  let serial = 0
  for (const [key, { specifier, names }] of [...providers].sort(([a], [b]) => a.localeCompare(b))) {
    const literal = JSON.stringify(key)
    const from = JSON.stringify(specifier)
    if (!names.size) {
      lines.push(`import ${from};`, `${RUNTIME}.provide(${literal});`)
      continue
    }
    const ns = `__quirky_boot_namespace_${serial++}`
    lines.push(`import * as ${ns} from ${from};`)
    if (firstParty(key) || fullPackageProvider(key) || names.has('*')) {
      lines.push(`${RUNTIME}.provide(${literal},()=>${ns});`)
      continue
    }
    const members = [...names].sort()
    const getters = members
      .map((name) => `get [${JSON.stringify(name)}](){return ${ns}[${JSON.stringify(name)}]}`)
      .join(',')
    lines.push(
      `{let members;${RUNTIME}.provide(${literal},()=>members??=({${getters}}),${JSON.stringify(members)});}`
    )
  }
  return lines.join('\n')
}

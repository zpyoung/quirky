import ts from 'typescript-api'

export const factoryInput = Symbol('factory input')

const DEFAULT_ENV = { BASE_URL: './', MODE: 'production', DEV: false, PROD: true, SSR: false }
const UNKNOWN = Symbol('unknown constant')
const META = {}

export function unwrap(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node))
  ) {
    node = node.expression
  }
  return node
}

export function literalString(node) {
  node = unwrap(node)
  return node && ts.isStringLiteralLike(node) ? node.text : undefined
}

export function isNamed(node, name) {
  return node && ts.isIdentifier(node) && node.text === name
}

export function isMember(node) {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
}

export function memberName(node) {
  return ts.isPropertyAccessExpression(node)
    ? node.name.text
    : literalString(node.argumentExpression)
}

function isMeta(node) {
  return ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword
}

function metaMember(node, name) {
  node = unwrap(node)
  return node && isMember(node) && isMeta(unwrap(node.expression)) && memberName(node) === name
}

function literalAsset(node) {
  if (!node || !ts.isNewExpression(node) || !isNamed(node.expression, 'URL')) {
    return undefined
  }
  const [path, base] = node.arguments ?? []
  const spec = literalString(path)
  return node.arguments?.length === 2 && metaMember(base, 'url') && /^\.\.?\//.test(spec ?? '')
    ? spec
    : undefined
}

function defineValue(value) {
  if (value === 'undefined') {
    return undefined
  }
  // Build defines are source literals. Interpretation here must never execute them.
  try {
    return JSON.parse(value)
  } catch {
    return UNKNOWN
  }
}

export function editText(text, edits) {
  let offset = 0
  const pieces = []
  for (const { start, end, replacement } of edits.sort((a, b) => a.start - b.start)) {
    pieces.push(text.slice(offset, start), replacement)
    offset = end
  }
  pieces.push(text.slice(offset))
  return pieces.join('')
}

export function nameAllocator(source) {
  let serial = 0
  return (label) => {
    let name
    do {
      name = `__quirky_${label}_${serial++}`
    } while (source.includes(name))
    return name
  }
}

export function analyzeFactory(file, fresh, options, refreshReg) {
  const env = { ...DEFAULT_ENV, ...options.env }
  const define = options.define ?? {}
  const defineNames = new Set()
  const families = new Set()
  const constants = new Map()
  const edits = []
  const lazy = []
  const urls = []
  const load = fresh('load')
  const loadLazy = fresh('loadLazy')
  const envName = fresh('env')
  const metaName = fresh('meta')
  let hasEnv = false
  let hasMeta = false
  let topLevelAwait = false
  let rootReason

  function replace(node, replacement) {
    edits.push({ start: node.getStart(file), end: node.end, replacement })
  }

  function constant(node, topLevel) {
    node = unwrap(node)
    if (ts.isIdentifier(node)) {
      if (topLevel && constants.has(node.text)) {
        return constants.get(node.text)
      }
      return node.text === 'undefined'
        ? undefined
        : Object.hasOwn(define, node.text) && topLevel
          ? defineValue(define[node.text])
          : UNKNOWN
    }
    if (ts.isStringLiteralLike(node)) {
      return node.text
    }
    if (ts.isNumericLiteral(node)) {
      return Number(node.text)
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      return node.kind === ts.SyntaxKind.TrueKeyword
    }
    if (node.kind === ts.SyntaxKind.NullKeyword) {
      return null
    }
    if (isMeta(node)) {
      return META
    }
    if (metaMember(node, 'hot')) {
      return undefined
    }
    if (isMember(node) && metaMember(node.expression, 'env')) {
      const name = memberName(node)
      return name === undefined || !Object.hasOwn(env, name) ? UNKNOWN : env[name]
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const value = constant(node.operand, topLevel)
      return value === UNKNOWN ? UNKNOWN : !value
    }
    if (ts.isBinaryExpression(node)) {
      const left = constant(node.left, topLevel)
      if (left === UNKNOWN) {
        return UNKNOWN
      }
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.AmpersandAmpersandToken:
          return left && constant(node.right, topLevel)
        case ts.SyntaxKind.BarBarToken:
          return left || constant(node.right, topLevel)
        case ts.SyntaxKind.QuestionQuestionToken:
          return left ?? constant(node.right, topLevel)
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsEqualsToken: {
          const right = constant(node.right, topLevel)
          if (right === UNKNOWN) {
            return UNKNOWN
          }
          return node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
            ? left === right
            : left !== right
        }
      }
    }
    return UNKNOWN
  }

  function branch(condition, yes, no, functionDepth, blockDepth, statement) {
    visit(condition, functionDepth, blockDepth)
    const guard = constant(condition, functionDepth === 0 && blockDepth === 0)
    if (guard === UNKNOWN || guard) {
      visit(yes, functionDepth, blockDepth)
    } else {
      replace(yes, statement ? '{}' : 'void 0')
    }
    if (no) {
      if (guard === UNKNOWN || !guard) {
        visit(no, functionDepth, blockDepth)
      } else {
        replace(no, statement ? '{}' : 'void 0')
      }
    }
  }

  function visit(node, functionDepth, blockDepth) {
    if (ts.isFunctionLike(node)) {
      ts.forEachChild(node, (child) => visit(child, functionDepth + 1, blockDepth))
      return
    }
    if (
      ts.isBlock(node) ||
      ts.isCaseBlock(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node)
    ) {
      blockDepth++
    }
    if (
      functionDepth === 0 &&
      (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier))
    ) {
      topLevelAwait = true
      rootReason ??= 'top-level await requires a renderer reload'
    }
    if (ts.isIfStatement(node)) {
      branch(
        node.expression,
        node.thenStatement,
        node.elseStatement,
        functionDepth,
        blockDepth,
        true
      )
      return
    }
    if (ts.isConditionalExpression(node)) {
      branch(node.condition, node.whenTrue, node.whenFalse, functionDepth, blockDepth, false)
      return
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind
      if (
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken
      ) {
        const value = constant(node.left, functionDepth === 0 && blockDepth === 0)
        if (
          value !== UNKNOWN &&
          (operator === ts.SyntaxKind.AmpersandAmpersandToken
            ? !value
            : operator === ts.SyntaxKind.BarBarToken
              ? Boolean(value)
              : value !== null && value !== undefined)
        ) {
          visit(node.left, functionDepth, blockDepth)
          replace(node.right, 'void 0')
          return
        }
      }
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const spec = literalString(node.arguments[0])
        const nativeOnly = spec === undefined || node.arguments.length !== 1
        if (nativeOnly) {
          rootReason ??= 'dynamic import requires one literal module specifier'
        }
        if (spec !== undefined) {
          lazy.push({ spec, start: node.getStart(file), end: node.end, nativeOnly })
          if (!nativeOnly) {
            replace(node.expression, loadLazy)
            return
          }
        }
      } else if (isNamed(unwrap(node.expression), 'require')) {
        rootReason ??= 'CommonJS loaders cannot be used by a renderer factory'
      } else if (isNamed(node.expression, refreshReg)) {
        const family = literalString(node.arguments[1])
        if (family !== undefined) {
          families.add(family)
        }
      }
    }
    if (ts.isNewExpression(node)) {
      const worker = isNamed(node.expression, 'Worker') || isNamed(node.expression, 'SharedWorker')
      const asset = worker ? literalAsset(unwrap(node.arguments?.[0])) : literalAsset(node)
      if (asset !== undefined && !/[?#]/.test(asset)) {
        const spec = `${asset}${worker ? '?worker&url' : '?url'}`
        urls.push({ spec, worker })
        if (worker) {
          rootReason ??= 'native worker construction requires a renderer reload'
          for (const option of node.arguments.slice(1)) {
            visit(option, functionDepth, blockDepth)
          }
        } else {
          replace(
            node,
            `new URL(${load}(${JSON.stringify(spec)}).default, globalThis.document.baseURI)`
          )
        }
        return
      }
    }
    if (metaMember(node, 'env')) {
      hasEnv = true
      replace(node, envName)
      return
    }
    if (metaMember(node, 'hot')) {
      replace(node, '(void 0)')
      return
    }
    if (isMeta(node)) {
      const parent = node.parent
      if (
        ts.isTypeOfExpression(parent) ||
        (ts.isBinaryExpression(parent) &&
          (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
            parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
          isNamed(unwrap(parent.left === node ? parent.right : parent.left), 'undefined'))
      ) {
        hasMeta = true
        replace(node, metaName)
      } else {
        rootReason ??= 'unsupported import.meta usage requires a renderer reload'
      }
      return
    }
    if (isMember(node) && memberName(node) === 'NODE_ENV') {
      const object = unwrap(node.expression)
      if (
        isMember(object) &&
        memberName(object) === 'env' &&
        isNamed(unwrap(object.expression), 'process')
      ) {
        replace(
          node,
          define['process.env.NODE_ENV'] ?? JSON.stringify(env.DEV ? 'development' : 'production')
        )
        return
      }
    }
    if (ts.isIdentifier(node) && Object.hasOwn(define, node.text)) {
      defineNames.add(node.text)
    }
    ts.forEachChild(node, (child) => visit(child, functionDepth, blockDepth))
  }

  for (const statement of file.statements) {
    visit(statement, 0, 0)
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) {
          constants.set(declaration.name.text, constant(declaration.initializer, true))
        }
      }
    }
  }
  return {
    edits,
    lazy,
    urls,
    families,
    load,
    loadLazy,
    topLevelAwait,
    rootReason,
    bindings: [
      ...(hasEnv ? [`const ${envName} = ${JSON.stringify(env)};`] : []),
      ...(hasMeta ? [`const ${metaName} = {};`] : []),
      ...[...defineNames].map((name) => `const ${name} = (${define[name]});`)
    ]
  }
}

function lowerImports(context) {
  const { factory } = context
  return (file) => {
    const directives = []
    const links = []
    const declarations = []
    let prologue = true
    for (const statement of file.statements) {
      if (
        prologue &&
        ts.isExpressionStatement(statement) &&
        ts.isStringLiteral(statement.expression)
      ) {
        directives.push(statement)
        continue
      }
      prologue = false
      if (ts.isImportDeclaration(statement)) {
        links.push(statement)
      } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
        // Runtime links stars before invoking any member of a cycle.
        links.push(
          statement.exportClause
            ? statement
            : factory.createImportDeclaration(
                undefined,
                undefined,
                statement.moduleSpecifier,
                statement.attributes
              )
        )
      } else {
        declarations.push(statement)
      }
    }
    return factory.updateSourceFile(file, [...directives, ...links, ...declarations])
  }
}

function isExportPlaceholder(statement) {
  if (statement.pos >= 0 || !ts.isExpressionStatement(statement)) {
    return false
  }
  let node = statement.expression
  while (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    isMember(node.left) &&
    isNamed(node.left.expression, 'exports')
  ) {
    node = node.right
  }
  return node !== statement.expression && ts.isVoidExpression(node)
}

const namespaceHelpers = new Set([
  'typescript:commonjsimportdefault',
  'typescript:commonjsimportstar',
  'typescript:commonjscreatebinding',
  'typescript:commonjscreatevalue'
])

function isNamespaceHelper(helper) {
  return namespaceHelpers.has(helper.name)
}

function isRequireCall(node) {
  return ts.isCallExpression(node) && isNamed(node.expression, 'require')
}

function lowerCommonJs(context, load) {
  const loader = context.factory.createIdentifier(load)
  const visit = (node) => {
    if (isRequireCall(node)) {
      // A lexical loader, not a Vite/CommonJS bundling edge.
      return context.factory.updateCallExpression(node, loader, node.typeArguments, node.arguments)
    }
    if (
      node.pos < 0 &&
      ts.isCallExpression(node) &&
      (isNamed(node.expression, '__importDefault') || isNamed(node.expression, '__importStar')) &&
      node.arguments.length === 1 &&
      isRequireCall(node.arguments[0])
    ) {
      // The registry already returns a live ES module namespace, even for native CJS packages.
      return visit(node.arguments[0])
    }
    return ts.visitEachChild(node, visit, context)
  }
  return (file) => {
    const helpers = ts.getEmitHelpers(file)
    if (
      helpers &&
      !helpers.some(
        (helper) => !isNamespaceHelper(helper) && helper.dependencies?.some(isNamespaceHelper)
      )
    ) {
      // Keep TypeScript's interop lowering, but don't emit fresh copies of its no-op wrappers.
      for (let index = helpers.length - 1; index >= 0; index--) {
        if (isNamespaceHelper(helpers[index])) {
          ts.removeEmitHelper(file, helpers[index])
        }
      }
    }
    // The registry distinguishes lexical TDZ from an explicitly initialized undefined.
    const statements = file.statements.filter((statement) => !isExportPlaceholder(statement))
    return ts.visitEachChild(context.factory.updateSourceFile(file, statements), visit, context)
  }
}

/**
 * Source of the registry factory for a module. A root has one only for a guarded boot, which
 * evaluates it once through the registry instead of natively. The text is kept with the compiled
 * module, because the installed build needs it for both the module and its boot registration.
 */
export function factorySource(id, compiled, { boot = false } = {}) {
  if (compiled.kind === 'root' && !boot) {
    throw new Error(`${id}: ${compiled.rootReason ?? 'renderer reload required'}`)
  }
  const input = compiled[factoryInput]
  input.source ??= emitFactory(id, compiled)
  return input.source
}

function emitFactory(id, compiled) {
  const { edits, load, loadLazy, bindings, refreshReg, refreshSig, moduleArgument } =
    compiled[factoryInput]
  const result = ts.transpileModule(editText(compiled.code, edits), {
    fileName: `${id.split('?')[0]}.js`,
    compilerOptions: {
      allowJs: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      alwaysStrict: true,
      removeComments: true
    },
    reportDiagnostics: true,
    transformers: {
      before: [lowerImports],
      after: [(context) => lowerCommonJs(context, load)]
    }
  })
  const diagnostics = result.diagnostics?.filter(
    (item) => item.category === ts.DiagnosticCategory.Error
  )
  if (diagnostics?.length) {
    throw new Error(
      `${id}: ${diagnostics.map((item) => ts.flattenDiagnosticMessageText(item.messageText, '\n')).join('\n')}`
    )
  }
  const body = result.outputText.replace(/^#![^\n]*\n/, '')
  // Nest only when needed so identical source names can shadow the installed build defines.
  const text = bindings.length
    ? `'use strict';\n${bindings.join('\n')}\n(()=>{\n${body}})();`
    : body
  return `function(${moduleArgument},exports,${load},${refreshReg},${refreshSig},${loadLazy}){\n${text}}`
}

export function factoryLinkArguments({ exports, imports, localBindings }) {
  const reexports = imports.flatMap(({ spec, names, reexport, bindings }) => {
    if (!reexport) {
      return []
    }
    if (bindings) {
      return bindings.map(({ imported, exported }) => ({ spec, imported, exported }))
    }
    return names.includes('*') ? [{ spec, imported: '*', exported: '*' }] : []
  })
  const explicit = `,${JSON.stringify(exports)}`
  if (localBindings?.length) {
    return `${explicit},${JSON.stringify(reexports)},${JSON.stringify(localBindings)}`
  }
  return reexports.length ? `${explicit},${JSON.stringify(reexports)}` : explicit
}

import ts from 'typescript-api'
import { isNamed, isMember, literalString, memberName, unwrap } from './factory.mjs'
import { RUNTIME } from './transform-boot.mjs'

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

export function modifier(node, kind) {
  return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((item) => item.kind === kind)
}

export function declarationNames(name, add) {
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

export function importBindings(statement, add) {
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

const PURE_FACTORIES = new Map([
  ['react', new Set(['forwardRef', 'lazy', 'memo'])],
  ['class-variance-authority', new Set(['cva'])]
])

export function topLevelScope(file) {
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

function importsFromModule(resolveEdge, id, spec, modulePath) {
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
export function ownsLifecycleState(id, file, resolveEdge) {
  const { imported } = topLevelScope(file)
  function creator(callee) {
    callee = unwrap(callee)
    if (ts.isIdentifier(callee)) {
      const binding = imported.get(callee.text)
      return (
        binding?.member === LIFECYCLE_FACTORY &&
        importsFromModule(resolveEdge, id, binding.spec, LIFECYCLE_MODULE)
      )
    }
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      const binding = imported.get(callee.expression.text)
      return (
        binding?.member === '*' &&
        callee.name.text === LIFECYCLE_FACTORY &&
        importsFromModule(resolveEdge, id, binding.spec, LIFECYCLE_MODULE)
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
export function initializationEffects(id, file, resolveEdge) {
  const scope = topLevelScope(file)
  const { imported, localNames } = scope
  const stable = new Set()
  const components = new Set()
  const localData = new Set()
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
          importsFromModule(resolveEdge, id, binding.spec, LAZY_WITH_RETRY_MODULE) &&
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
  // A read, spread or destructure can invoke a getter even without a call expression.
  function plainData(expression) {
    const node = unwrap(expression)
    if (ts.isIdentifier(node)) {
      return localData.has(node.text) || global(node, 'Math') || global(node, 'Number')
    }
    if (isMember(node)) {
      return ts.isMetaProperty(unwrap(node.expression)) && memberName(node) === 'env'
    }
    if (ts.isObjectLiteralExpression(node)) {
      return !node.properties.some(
        (property) => ts.isGetAccessorDeclaration(property) || ts.isSetAccessorDeclaration(property)
      )
    }
    return (
      ts.isLiteralExpression(node) || ts.isMetaProperty(node) || ts.isArrayLiteralExpression(node)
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
export function stableEdits(id, file, names) {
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

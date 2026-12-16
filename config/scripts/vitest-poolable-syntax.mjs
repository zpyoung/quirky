import ts from 'typescript-api'

const vitestBindings = new Map([
  ['describe', 'suite'],
  ['suite', 'suite'],
  ['it', 'test'],
  ['test', 'test'],
  ['expect', 'expect']
])
const primitives = new Set(['undefined', 'NaN', 'Infinity'])
const pureFunctions = new Set([
  'Boolean',
  'Number',
  'String',
  'BigInt',
  'parseInt',
  'parseFloat',
  'encodeURI',
  'encodeURIComponent',
  'decodeURI',
  'decodeURIComponent'
])
const staticMethods = new Map([
  ['Array', new Set(['from', 'isArray', 'of'])],
  ['JSON', new Set(['parse', 'stringify'])],
  ['Math', new Set(['abs', 'ceil', 'floor', 'max', 'min', 'round', 'sign', 'trunc'])],
  ['Number', new Set(['isFinite', 'isInteger', 'isNaN', 'isSafeInteger'])],
  ['Object', new Set(['entries', 'fromEntries', 'hasOwn', 'is', 'keys', 'values'])],
  ['String', new Set(['fromCharCode', 'fromCodePoint'])]
])
const readMethods = new Set([
  'at',
  'charAt',
  'charCodeAt',
  'codePointAt',
  'concat',
  'endsWith',
  'every',
  'filter',
  'find',
  'findIndex',
  'findLast',
  'flat',
  'flatMap',
  'includes',
  'indexOf',
  'join',
  'lastIndexOf',
  'map',
  'match',
  'normalize',
  'padEnd',
  'padStart',
  'reduce',
  'repeat',
  'replace',
  'replaceAll',
  'search',
  'slice',
  'some',
  'split',
  'startsWith',
  'substring',
  'test',
  'toLowerCase',
  'toReversed',
  'toSorted',
  'toString',
  'toUpperCase',
  'trim',
  'trimEnd',
  'trimStart'
])
const matchers = new Set([
  'toBe',
  'toBeCloseTo',
  'toBeDefined',
  'toBeFalsy',
  'toBeGreaterThan',
  'toBeGreaterThanOrEqual',
  'toBeLessThan',
  'toBeLessThanOrEqual',
  'toBeNaN',
  'toBeNull',
  'toBeTruthy',
  'toBeUndefined',
  'toContain',
  'toContainEqual',
  'toEqual',
  'toHaveLength',
  'toHaveProperty',
  'toMatch',
  'toMatchObject',
  'toStrictEqual',
  'toThrow'
])
const asymmetricMatchers = new Set([
  'anything',
  'arrayContaining',
  'objectContaining',
  'stringContaining',
  'stringMatching'
])
const forbiddenKeys = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'caller',
  'callee',
  'arguments',
  'stack'
])
const errorConstructors = new Set(['Error', 'RangeError', 'TypeError', 'SyntaxError'])
const K = ts.SyntaxKind

function erasure(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node))
  ) {
    node = node.expression
  }
  return node
}

function modifiersAreStatic(node) {
  return !node.modifiers?.some(({ kind }) => kind !== K.ExportKeyword && kind !== K.DefaultKeyword)
}

function staticKey(node) {
  return (
    (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) &&
    !forbiddenKeys.has(node.text)
  )
}

function dataKey(node) {
  // A general member read could extract an inherited mutator and alias it as a reader.
  return (
    ts.isNumericLiteral(node) ||
    ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && node.text === 'length')
  )
}

function bind(scope, name, role = 'value') {
  if (ts.isIdentifier(name)) {
    if (Object.hasOwn(scope, name.text)) {
      return false
    }
    scope[name.text] = role
    return true
  }
  return name.elements.every(
    (element) => ts.isOmittedExpression(element) || bind(scope, element.name)
  )
}

function bindingIsStatic(scope, name) {
  return (
    ts.isIdentifier(name) ||
    name.elements.every(
      (element) =>
        ts.isOmittedExpression(element) ||
        ((!ts.isObjectBindingPattern(name) ||
          element.dotDotDotToken ||
          dataKey(element.propertyName ?? element.name)) &&
          (!element.initializer || expression(scope, element.initializer)) &&
          bindingIsStatic(scope, element.name))
    )
  )
}

function functionBody(scope, node, mode) {
  if (!node.body || node.asteriskToken || !modifiersAreStatic(node)) {
    return false
  }
  const inner = Object.create(scope)
  if (
    !node.parameters.every((param) => !param.modifiers?.length && bind(inner, param.name)) ||
    !node.parameters.every(
      (param) =>
        bindingIsStatic(inner, param.name) &&
        (!param.initializer || expression(inner, param.initializer))
    )
  ) {
    return false
  }
  return ts.isBlock(node.body)
    ? statements(inner, node.body.statements, mode)
    : (mode === 'test' && assertion(inner, node.body)) || expression(inner, node.body)
}

function scopedRole(scope, node) {
  return ts.isIdentifier(node) ? scope[node.text] : undefined
}

function expression(scope, raw, allowAsymmetric = false) {
  const node = erasure(raw)
  const check = (child) => expression(scope, child, allowAsymmetric)
  if (ts.isIdentifier(node)) {
    const role = scope[node.text]
    return (
      role === 'value' || (!role && (primitives.has(node.text) || pureFunctions.has(node.text)))
    )
  }
  if (
    ts.isLiteralExpression(node) ||
    node.kind === K.NullKeyword ||
    node.kind === K.TrueKeyword ||
    node.kind === K.FalseKeyword
  ) {
    // Stateful RegExp instances can retain lastIndex across files.
    return (
      !ts.isRegularExpressionLiteral(node) ||
      !/[gy]/.test(node.text.slice(node.text.lastIndexOf('/') + 1))
    )
  }
  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.every((span) => check(span.expression))
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.every(
      (item) =>
        ts.isOmittedExpression(item) || check(ts.isSpreadElement(item) ? item.expression : item)
    )
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every((prop) => {
      if (ts.isPropertyAssignment(prop)) {
        return staticKey(prop.name) && check(prop.initializer)
      }
      if (ts.isShorthandPropertyAssignment(prop)) {
        return !prop.objectAssignmentInitializer && staticKey(prop.name) && check(prop.name)
      }
      return ts.isSpreadAssignment(prop) && check(prop.expression)
    })
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return functionBody(scope, node, 'pure')
  }
  if (ts.isPropertyAccessExpression(node)) {
    return dataKey(node.name) && check(node.expression)
  }
  if (ts.isElementAccessExpression(node)) {
    const key = erasure(node.argumentExpression)
    return !ts.isIdentifier(key) && dataKey(key) && check(node.expression)
  }
  if (ts.isCallExpression(node)) {
    const callee = erasure(node.expression)
    const allowed = ts.isIdentifier(callee)
      ? check(callee)
      : ts.isPropertyAccessExpression(callee) &&
        ((allowAsymmetric &&
          scopedRole(scope, callee.expression) === 'expect' &&
          asymmetricMatchers.has(callee.name.text)) ||
          (ts.isIdentifier(callee.expression) &&
            !scope[callee.expression.text] &&
            staticMethods.get(callee.expression.text)?.has(callee.name.text)) ||
          (readMethods.has(callee.name.text) && check(callee.expression)))
    return (
      Boolean(allowed) &&
      node.arguments.every((arg) => check(ts.isSpreadElement(arg) ? arg.expression : arg))
    )
  }
  if (ts.isPrefixUnaryExpression(node)) {
    return (
      node.operator !== K.PlusPlusToken &&
      node.operator !== K.MinusMinusToken &&
      check(node.operand)
    )
  }
  if (ts.isTypeOfExpression(node) || ts.isVoidExpression(node)) {
    return check(node.expression)
  }
  if (ts.isBinaryExpression(node)) {
    const kind = node.operatorToken.kind
    return (
      (kind < K.FirstAssignment || kind > K.LastAssignment) && check(node.left) && check(node.right)
    )
  }
  return (
    ts.isConditionalExpression(node) &&
    check(node.condition) &&
    check(node.whenTrue) &&
    check(node.whenFalse)
  )
}

function inspection(scope, raw) {
  const node = erasure(raw)
  if (ts.isPropertyAccessExpression(node)) {
    return staticKey(node.name) && inspection(scope, node.expression)
  }
  if (ts.isElementAccessExpression(node)) {
    const key = erasure(node.argumentExpression)
    return !ts.isIdentifier(key) && staticKey(key) && inspection(scope, node.expression)
  }
  return expression(scope, node)
}

function assertion(scope, raw) {
  const node = erasure(raw)
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    !matchers.has(node.expression.name.text)
  ) {
    return false
  }
  let expectCall = node.expression.expression
  if (ts.isPropertyAccessExpression(expectCall) && expectCall.name.text === 'not') {
    expectCall = expectCall.expression
  }
  // Only toThrow invokes its received value; other matchers may inspect a field without leaking it.
  const checkActual = node.expression.name.text === 'toThrow' ? expression : inspection
  return (
    ts.isCallExpression(expectCall) &&
    scopedRole(scope, expectCall.expression) === 'expect' &&
    expectCall.arguments.length === 1 &&
    checkActual(scope, expectCall.arguments[0]) &&
    node.arguments.every((arg) => expression(scope, arg, true))
  )
}

function registration(scope, node) {
  if (
    !ts.isCallExpression(node) ||
    node.arguments.length !== 2 ||
    !ts.isStringLiteralLike(node.arguments[0])
  ) {
    return false
  }
  const callback = node.arguments[1]
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) {
    return false
  }
  let callee = node.expression
  if (
    ts.isCallExpression(callee) &&
    ts.isPropertyAccessExpression(callee.expression) &&
    callee.expression.name.text === 'each' &&
    callee.arguments.length === 1 &&
    ts.isArrayLiteralExpression(erasure(callee.arguments[0])) &&
    expression(scope, callee.arguments[0])
  ) {
    callee = callee.expression.expression
  } else if (callback.parameters.length) {
    // A direct test callback would receive Vitest's mutable TestContext, not fixture data.
    return false
  }
  const role = scopedRole(scope, callee)
  return (
    (role === 'suite' || role === 'test') &&
    functionBody(scope, callback, role === 'suite' ? 'collect' : 'test')
  )
}

function constList(list) {
  return (list.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const
}

function constDeclarations(scope, list) {
  return list.declarations.every(
    ({ name, initializer }) =>
      bindingIsStatic(scope, name) && initializer && expression(scope, initializer)
  )
}

function statement(scope, node, mode) {
  if (ts.isExpressionStatement(node)) {
    return (
      (mode === 'collect' && registration(scope, node.expression)) ||
      (mode === 'test' && assertion(scope, node.expression)) ||
      expression(scope, node.expression)
    )
  }
  if (ts.isBlock(node)) {
    return statements(scope, node.statements, mode)
  }
  if (ts.isIfStatement(node)) {
    return (
      expression(scope, node.expression) &&
      statement(scope, node.thenStatement, mode) &&
      (!node.elseStatement || statement(scope, node.elseStatement, mode))
    )
  }
  if (
    ts.isForOfStatement(node) &&
    !node.awaitModifier &&
    ts.isVariableDeclarationList(node.initializer) &&
    constList(node.initializer)
  ) {
    const inner = Object.create(scope)
    return (
      expression(scope, node.expression) &&
      node.initializer.declarations.every(
        ({ name }) => bind(inner, name) && bindingIsStatic(inner, name)
      ) &&
      statement(inner, node.statement, mode)
    )
  }
  if (ts.isReturnStatement(node)) {
    return !node.expression || expression(scope, node.expression)
  }
  if (ts.isThrowStatement(node)) {
    const value = node.expression
    return (
      ts.isNewExpression(value) &&
      ts.isIdentifier(value.expression) &&
      !scope[value.expression.text] &&
      errorConstructors.has(value.expression.text) &&
      (value.arguments?.every((arg) => expression(scope, arg)) ?? true)
    )
  }
  return (
    ts.isVariableStatement(node) &&
    modifiersAreStatic(node) &&
    constList(node.declarationList) &&
    constDeclarations(scope, node.declarationList)
  )
}

function statements(parent, body, mode, importModule) {
  const scope = Object.create(parent)
  for (const node of body) {
    if (
      ts.isVariableStatement(node) &&
      (!modifiersAreStatic(node) ||
        !constList(node.declarationList) ||
        !node.declarationList.declarations.every(({ name }) => bind(scope, name)))
    ) {
      return false
    }
    if (ts.isFunctionDeclaration(node) && node.name && !bind(scope, node.name)) {
      return false
    }
    if (
      ts.isImportDeclaration(node) &&
      (!importModule || (!node.importClause?.isTypeOnly && !importModule(scope, node)))
    ) {
      return false
    }
  }
  return body.every((node) => {
    if (
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isEmptyStatement(node)
    ) {
      return true
    }
    if (ts.isFunctionDeclaration(node)) {
      return functionBody(scope, node, 'pure')
    }
    if (ts.isImportDeclaration(node)) {
      return true
    }
    if (ts.isExportDeclaration(node)) {
      return (
        node.isTypeOnly ||
        Boolean(
          importModule &&
          !node.attributes &&
          (node.moduleSpecifier
            ? importModule(scope, node)
            : node.exportClause &&
              ts.isNamedExports(node.exportClause) &&
              node.exportClause.elements.every(
                (element) =>
                  element.isTypeOnly ||
                  scopedRole(scope, element.propertyName ?? element.name) === 'value'
              ))
        )
      )
    }
    return statement(scope, node, mode)
  })
}

function staticImport(scope, node, test, dependency) {
  if (node.attributes || !ts.isStringLiteral(node.moduleSpecifier)) {
    return false
  }
  const specifier = node.moduleSpecifier.text
  const clause = node.importClause
  if (specifier === 'vitest') {
    return (
      test &&
      !clause?.name &&
      clause?.namedBindings &&
      ts.isNamedImports(clause.namedBindings) &&
      clause.namedBindings.elements.every((element) => {
        const role = vitestBindings.get((element.propertyName ?? element.name).text)
        return element.isTypeOnly || (role && bind(scope, element.name, role))
      })
    )
  }
  if (!dependency(specifier)) {
    return false
  }
  if (!clause) {
    return true
  }
  const bindings = clause.namedBindings
  return (
    (!clause.name || bind(scope, clause.name)) &&
    (!bindings ||
      (ts.isNamespaceImport(bindings)
        ? bind(scope, bindings.name)
        : bindings.elements.every((element) => element.isTypeOnly || bind(scope, element.name))))
  )
}

/** Deliberately not a general purity checker: any syntax outside this no-write subset stays isolated. */
export function isVitestPoolableSource(file, contents, test, dependency) {
  if (/@(?:vitest|jest)-/i.test(contents)) {
    return false
  }
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest)
  return (
    source.parseDiagnostics.length === 0 &&
    statements(null, source.statements, test ? 'collect' : 'pure', (scope, node) =>
      staticImport(scope, node, test, dependency)
    )
  )
}

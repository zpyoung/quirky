import { createHash } from 'node:crypto'
import ts from 'typescript-api'
import { isNamed, literalString, unwrap } from './factory.mjs'

const COMPONENT_FAMILY_NAME = /^[\w$.]{1,1024}$/

function declaredSignatureFunctions(file, refreshSig) {
  const names = new Set()
  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      isNamed(node.initializer.expression, refreshSig)
    ) {
      names.add(node.name.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return names
}

/**
 * The hook signature digest of every React refresh family a compiled module registers, in
 * registration order. Two builds of a family share a digest only when their hook key strings
 * and force-reset flags match, which is what decides between a remount and an in-place refresh.
 *
 * @param {string} code compiled module code containing the refresh registration calls
 * @param {{ refreshReg: string, refreshSig: string }} names the allocated registration identifiers
 * @returns {{ name: string, signature: string, forceReset?: boolean }[]}
 */
export function refreshFamilies(code, { refreshReg, refreshSig }) {
  if (!code.includes(refreshReg)) {
    return []
  }
  const file = ts.createSourceFile(
    'refresh.js',
    code,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.JS
  )
  const signers = declaredSignatureFunctions(file, refreshSig)
  const registered = []
  const assigned = new Map()
  const direct = new Map()
  const declared = new Map()

  // function bodies belong to the component itself; only the wrapping calls carry its signature
  function collect(node, found) {
    if (ts.isFunctionLike(node)) {
      return found
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      signers.has(node.expression.text) &&
      node.arguments.length >= 2
    ) {
      const key = literalString(node.arguments[1])
      const reset = unwrap(node.arguments[2])?.kind === ts.SyntaxKind.TrueKeyword
      found.push(key === undefined ? 'reset:unknown' : `${reset ? 'reset' : 'keep'}:${key}`)
      collect(node.arguments[0], found)
      return found
    }
    ts.forEachChild(node, (child) => collect(child, found))
    return found
  }

  function visit(node) {
    if (ts.isCallExpression(node) && isNamed(node.expression, refreshReg)) {
      const [variable, name] = node.arguments
      const text = literalString(name)
      // the refresh transform keys non-component call expressions by their source text
      if (
        variable &&
        ts.isIdentifier(variable) &&
        text !== undefined &&
        COMPONENT_FAMILY_NAME.test(text)
      ) {
        registered.push({ variable: variable.text, name: text })
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      assigned.set(node.left.text, node.right)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)

  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer) {
          declared.set(name.text, initializer)
        }
      }
    } else if (ts.isExpressionStatement(statement)) {
      const call = statement.expression
      if (
        ts.isCallExpression(call) &&
        ts.isIdentifier(call.expression) &&
        signers.has(call.expression.text) &&
        call.arguments.length >= 2 &&
        ts.isIdentifier(call.arguments[0])
      ) {
        const target = call.arguments[0].text
        direct.set(target, [...(direct.get(target) ?? []), ...collect(call, [])])
      }
    }
  }

  const families = new Map()
  for (const { variable, name } of registered) {
    const expression = unwrap(assigned.get(variable))
    let keys = []
    if (expression && ts.isIdentifier(expression)) {
      const initializer = declared.get(expression.text)
      keys = [
        ...(direct.get(expression.text) ?? []),
        ...(initializer ? collect(initializer, []) : [])
      ]
    } else if (expression) {
      keys = collect(expression, [])
    }
    families.set(name, {
      name,
      signature: createHash('sha256').update(keys.join('\n---\n')).digest('hex'),
      ...(keys.some((key) => key.startsWith('reset:')) && { forceReset: true })
    })
  }
  return [...families.values()]
}

import type * as t from '@babel/types'
import { sha256 } from '../content-digest'
import { isFunctionNode, isRunningNode, withoutAssertions, type FunctionNode } from './syntax-node'

/** Fields that say where code is, how it is laid out or what its types are. None changes what runs. */
const SILENT_FIELDS: ReadonlySet<string> = new Set([
  'type',
  'start',
  'end',
  'loc',
  'range',
  'extra',
  'leadingComments',
  'innerComments',
  'trailingComments',
  'typeAnnotation',
  'typeParameters',
  'typeArguments',
  'superTypeArguments',
  'returnType',
  'implements',
  'accessibility',
  'abstract',
  'declare',
  'definite',
  'override',
  'readonly',
  'shorthand',
  'sourceType'
])

type Detail = {
  /** Leaves out the bodies of functions, which are compared on their own. */
  outline?: boolean
}

function written(value: unknown, detail: Detail): string {
  if (Array.isArray(value)) {
    const parts = value.map((one) => written(one, detail))
    return `[${parts.filter((part) => part !== '').join(',')}]`
  }
  if (typeof value !== 'object' || value === null) {
    return typeof value === 'bigint' ? `${value}n` : (JSON.stringify(value) ?? '')
  }
  return isRunningNode(value) ? codeOf(value, detail) : 'type' in value ? '' : JSON.stringify(value)
}

/** The text React shows, without the line breaks and indentation around it. */
function shownText(text: string): string {
  const lines = text.split('\n')
  const shown = lines.map((line, at) => {
    const start = at === 0 ? line : line.trimStart()
    return at === lines.length - 1 ? start : start.trimEnd()
  })
  return shown.some(Boolean) ? JSON.stringify(shown.filter(Boolean).join(' ')) : ''
}

function isTypeOnly(node: t.Node): boolean {
  return (
    ('importKind' in node && node.importKind === 'type') ||
    ('exportKind' in node && node.exportKind === 'type') ||
    ('declare' in node && node.declare === true)
  )
}

function codeOf(found: t.Node, detail: Detail): string {
  const node = withoutAssertions(found)
  if (detail.outline && isFunctionNode(node)) {
    return 'function'
  }
  if (node.type === 'JSXText') {
    return shownText(node.value)
  }
  if (isTypeOnly(node)) {
    return ''
  }
  const optional =
    node.type === 'OptionalMemberExpression' || node.type === 'OptionalCallExpression'
  const fields = Object.entries(node).filter(
    ([name, value]) =>
      !SILENT_FIELDS.has(name) &&
      value !== undefined &&
      // A parameter that can be left out differs from any other only in its type.
      (name !== 'optional' || optional) &&
      !(name === 'expression' && typeof value === 'boolean')
  )
  return `${node.type}{${fields.map(([name, value]) => `${name}:${written(value, detail)}`).join(';')}}`
}

/** Short, because an index holds one for every statement. */
export function codeDigest(code: string): string {
  return sha256(code).slice(0, 16)
}

/** Digest of what a passage does. Comments, layout, brackets and types don't change it. */
export function runtimeDigest(node: t.Node, detail: Detail = {}): string {
  return codeDigest(codeOf(node, detail))
}

/** Digest of what a function does, whatever its name is and wherever it is written. */
export function functionDigest(node: FunctionNode): string {
  const { params, body, async, generator } = node
  // Only an arrow function takes `this` from the code around it.
  const parts = [node.type === 'ArrowFunctionExpression', async, generator, params, body]
  return codeDigest(written(parts, {}))
}

/** The number an expression always gives, or null when it depends on anything but numbers. */
export function constantNumber(expression: t.Node): number | null {
  const value = numberOf(expression)
  return Number.isFinite(value) ? value : null
}

function numberOf(expression: t.Node): number {
  const node = withoutAssertions(expression)
  if (node.type === 'NumericLiteral') {
    return node.value
  }
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    return -numberOf(node.argument)
  }
  if (node.type !== 'BinaryExpression') {
    return Number.NaN
  }
  const left = numberOf(node.left)
  // Most expressions stop here, so the right side is only read when it can matter.
  return Number.isNaN(left) ? Number.NaN : calculated(node.operator, left, numberOf(node.right))
}

function calculated(operator: string, left: number, right: number): number {
  switch (operator) {
    case '+':
      return left + right
    case '-':
      return left - right
    case '*':
      return left * right
    case '/':
      return left / right
    case '**':
      return left ** right
    default:
      return Number.NaN
  }
}

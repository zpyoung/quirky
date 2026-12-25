import type * as t from '@babel/types'
import { keyName, withoutAssertions } from './syntax-node'

const NAME = /^[A-Za-z0-9@$_][\w@$:./#-]{0,159}$/
const NAME_PART = /^[\w@$:./#-]{0,159}$/

/** Whether a string can name a contract. Prose, URLs and code never pass, so they are never kept. */
export function isContractName(text: string): boolean {
  return NAME.test(text) && !text.includes('//')
}

/** The contract name an expression spells out, or null when it has none or one of another shape. */
export function writtenName(expression: t.Node | null | undefined): string | null {
  const node = expression && withoutAssertions(expression)
  const text =
    node?.type === 'StringLiteral'
      ? node.value
      : node?.type === 'TemplateLiteral' && node.expressions.length === 0
        ? (node.quasis[0]?.value.cooked ?? null)
        : null
  return text !== null && isContractName(text) ? text : null
}

/** The fixed text of a template with computed parts, or null when it fixes nothing useful. */
export function namePattern(expression: t.Node): string[] | null {
  const node = withoutAssertions(expression)
  if (node.type !== 'TemplateLiteral') {
    return null
  }
  const parts = node.quasis.map(({ value }) => value.cooked ?? value.raw)
  return parts.every((part) => NAME_PART.test(part) && !part.includes('//')) &&
    parts.some((part) => part.length > 0)
    ? parts
    : null
}

/** Whether a name can come out of a template with these fixed parts. */
export function fitsPattern(name: string, parts: readonly string[]): boolean {
  const last = parts.length - 1
  const [first = ''] = parts
  const end = parts[last] ?? ''
  if (!name.startsWith(first) || !name.endsWith(end) || name.length < first.length + end.length) {
    return false
  }
  let at = first.length
  for (const part of parts.slice(1, last)) {
    const found = name.indexOf(part, at)
    if (found === -1) {
      return false
    }
    at = found + part.length
  }
  return at <= name.length - end.length
}

/** The names a callee is spelled with, such as `['window', 'api', 'list']`, `*` for unknown parts. */
export function calleePath(expression: t.Node): string[] {
  const node = withoutAssertions(expression)
  switch (node.type) {
    case 'Identifier':
      return [node.name]
    case 'ThisExpression':
      return ['this']
    case 'MemberExpression':
    case 'OptionalMemberExpression':
      return [...calleePath(node.object), keyName(node.property, node.computed) ?? '*']
    default:
      return ['*']
  }
}

/** The value or method an object literal has under a key. */
export function propertyOf(node: t.ObjectExpression, key: string): t.Node | null {
  const property = node.properties.findLast(
    (one) => one.type !== 'SpreadElement' && keyName(one.key, one.computed) === key
  )
  if (property?.type === 'ObjectProperty') {
    return property.value
  }
  return property?.type === 'ObjectMethod' ? property : null
}

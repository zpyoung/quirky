import type * as t from '@babel/types'
import type { Reference } from './module-facts'
import { isFunctionNode, keyName, withoutAssertions, type FunctionNode } from './syntax-node'

type InlineFunction = { node: FunctionNode; path: string }

/** Functions written inside an argument, directly or as members of the objects in it. */
export function inlineFunctions(argument: t.Node, path = ''): InlineFunction[] {
  const node = withoutAssertions(argument)
  if (isFunctionNode(node)) {
    return [{ node, path }]
  }
  if (node.type === 'ArrayExpression') {
    return node.elements.flatMap((element) => (element ? inlineFunctions(element, path) : []))
  }
  if (node.type !== 'ObjectExpression') {
    return []
  }
  return node.properties.flatMap((property) => {
    if (property.type === 'SpreadElement') {
      return []
    }
    const inner = `${path}.${keyName(property.key, property.computed) ?? '@computed'}`
    return inlineFunctions(property.type === 'ObjectMethod' ? property : property.value, inner)
  })
}

/** A name for a function that has none, taken from what it is handed to. */
export function calleeLabel(target: Reference, callee: t.Node): string {
  const node = withoutAssertions(callee)
  const own =
    node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
      ? keyName(node.property, node.computed)
      : node.type === 'Identifier'
        ? node.name
        : null
  return `@${own ?? target.members.at(-1) ?? 'call'}`
}

/** Declared or imported values an argument hands over by name. */
export function passedNames(
  nodes: readonly t.Node[],
  read: (node: t.Node) => Reference
): Reference[] {
  return nodes.flatMap((argument) => {
    const node = withoutAssertions(argument)
    if (node.type === 'ObjectExpression') {
      const values = node.properties.flatMap((property) =>
        property.type === 'ObjectProperty' ? [property.value] : []
      )
      return passedNames(values, read)
    }
    if (node.type !== 'Identifier' && node.type !== 'MemberExpression') {
      return []
    }
    const target = read(node)
    return target.to === 'symbol' || target.to === 'import' ? [target] : []
  })
}

/** What runs when the promise a call is chained to is rejected, or null when the call handles none. */
export function rejectionHandler(callee: t.Node, given: readonly t.Node[]): t.Node | null {
  const node = withoutAssertions(callee)
  const member =
    node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
      ? keyName(node.property, node.computed)
      : null
  const handler = member === 'catch' ? given[0] : member === 'then' ? given[1] : undefined
  const none =
    !handler ||
    handler.type === 'NullLiteral' ||
    (handler.type === 'Identifier' && handler.name === 'undefined')
  return none ? null : withoutAssertions(handler)
}

const REPEAT_KEY =
  /^(?:client)?(?:idempotency|operation|request|submission|dedupe)_?(?:key|id|token)$/i

/** The name of an argument, or of a member of one, by which the target can tell a repeated request. */
export function repeatKey(given: readonly t.Node[]): string | undefined {
  return (
    given
      .flatMap((argument) => {
        const node = withoutAssertions(argument)
        if (node.type === 'ObjectExpression') {
          return node.properties.flatMap((property) =>
            property.type === 'ObjectProperty'
              ? [keyName(property.key, property.computed), ...nameOf(property.value)]
              : []
          )
        }
        return nameOf(node)
      })
      .find((name) => name !== null && REPEAT_KEY.test(name)) ?? undefined
  )
}

function nameOf(expression: t.Node): (string | null)[] {
  const node = withoutAssertions(expression)
  return node.type === 'Identifier'
    ? [node.name]
    : node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
      ? [keyName(node.property, node.computed)]
      : []
}

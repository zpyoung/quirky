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

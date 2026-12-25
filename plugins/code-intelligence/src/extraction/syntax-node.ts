import type * as t from '@babel/types'

/** TypeScript nodes that wrap or hold running code. Every other `TS…` node is only a type. */
const RUNNING_TS_NODES: ReadonlySet<string> = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'TSParameterProperty',
  'TSExportAssignment',
  'TSEnumDeclaration',
  'TSEnumBody',
  'TSEnumMember',
  'TSModuleDeclaration',
  'TSModuleBlock'
])

function isNode(value: unknown): value is t.Node {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  )
}

/** Whether something in the tree is code that can run, and not a type or a detail of a node. */
export function isRunningNode(value: unknown): value is t.Node {
  return isNode(value) && (!value.type.startsWith('TS') || RUNNING_TS_NODES.has(value.type))
}

/** Child nodes that can run, in the order the parser stores them. */
export function childNodes(node: t.Node): t.Node[] {
  const values: unknown[] = Object.values(node)
  return values.flat().filter(isRunningNode)
}

/** The expression under type assertions, which change nothing at run time. */
export function withoutAssertions(node: t.Node): t.Node {
  let current = node
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSTypeAssertion' ||
    current.type === 'TSInstantiationExpression' ||
    current.type === 'ParenthesizedExpression'
  ) {
    current = current.expression
  }
  return current
}

export type FunctionNode =
  | t.FunctionDeclaration
  | t.FunctionExpression
  | t.ArrowFunctionExpression
  | t.ObjectMethod
  | t.ClassMethod
  | t.ClassPrivateMethod

export function isFunctionNode(node: t.Node): node is FunctionNode {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'ObjectMethod' ||
    node.type === 'ClassMethod' ||
    node.type === 'ClassPrivateMethod'
  )
}

/** Every name a pattern introduces, such as a parameter or the left side of a declaration. */
export function patternNames(pattern: t.Node): string[] {
  switch (pattern.type) {
    case 'Identifier':
      return [pattern.name]
    case 'ObjectPattern':
      return pattern.properties.flatMap((property) =>
        patternNames(property.type === 'RestElement' ? property.argument : property.value)
      )
    case 'ArrayPattern':
      return pattern.elements.flatMap((element) => (element ? patternNames(element) : []))
    case 'AssignmentPattern':
      return patternNames(pattern.left)
    case 'RestElement':
      return patternNames(pattern.argument)
    case 'TSParameterProperty':
      return patternNames(pattern.parameter)
    default:
      return []
  }
}

/** Names declared with `var` anywhere in a function, which all belong to the function itself. */
export function hoistedNames(node: t.Node): string[] {
  if (isFunctionNode(node) || node.type === 'ClassBody' || node.type === 'TSModuleBlock') {
    return []
  }
  const own =
    node.type === 'VariableDeclaration' && node.kind === 'var'
      ? node.declarations.flatMap(({ id }) => patternNames(id))
      : []
  return [...own, ...childNodes(node).flatMap(hoistedNames)]
}

/** The name of a property key, or null when only running the code can tell. */
export function keyName(node: t.Node, computed: boolean): string | null {
  if (node.type === 'PrivateName') {
    return `#${node.id.name}`
  }
  if (node.type === 'Identifier') {
    return computed ? null : node.name
  }
  // Other string keys stay out: they can hold any text, and this index stores no source.
  return node.type === 'StringLiteral' && /^[\w$-]{1,128}$/.test(node.value) ? node.value : null
}

/** The name an object gives a function, by which code that holds the object calls it. */
export function objectMember(node: FunctionNode | t.ObjectProperty): string | undefined {
  return node.type === 'ObjectMethod' || node.type === 'ObjectProperty'
    ? (keyName(node.key, node.computed) ?? undefined)
    : undefined
}

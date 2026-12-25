import type * as t from '@babel/types'
import type { ExpressionReader } from './expression-reference'
import type { FactRecorder, Frame } from './fact-recorder'
import type { ModuleFacts, Reference } from './module-facts'
import { isFunctionNode, withoutAssertions } from './syntax-node'

const SUITES: ReadonlySet<string> = new Set(['describe', 'suite', 'context'])
const CASES: ReadonlySet<string> = new Set(['it', 'test', 'specify'])
const RUNNERS: ReadonlySet<string> = new Set([
  'vitest',
  '@jest/globals',
  '@playwright/test',
  'node:test',
  'bun:test',
  'mocha'
])

const MODIFIERS: ReadonlySet<string> = new Set([
  'concurrent',
  'each',
  'fails',
  'fixme',
  'for',
  'only',
  'parallel',
  'runIf',
  'sequential',
  'serial',
  'shuffle',
  'skip',
  'skipIf',
  'slow',
  'todo'
])

/** What kind of test a call declares, judged by the function's name. */
function testBlock(
  target: Reference,
  { imports }: Pick<ModuleFacts, 'imports'>
): { kind: 'suite' | 'case'; certain: boolean } | null {
  if (target.to !== 'global' && target.to !== 'import') {
    return null
  }
  const runner = target.to === 'import' ? imports[target.import]!.specifier : null
  const [imported, ...modifiers] = target.members
  // Node's runner is also its module's default export.
  const root = imported === 'default' && runner === 'node:test' ? 'test' : imported
  if (root === undefined || (!SUITES.has(root) && !CASES.has(root))) {
    return null
  }
  // `test.beforeEach` and `it.extend` belong to a runner but declare no test.
  const inner = modifiers.find((name) => !MODIFIERS.has(name))
  if (inner !== undefined && !SUITES.has(inner)) {
    return null
  }
  return {
    kind: SUITES.has(root) || inner !== undefined ? 'suite' : 'case',
    certain: runner !== null && RUNNERS.has(runner)
  }
}

/** `it.each(table)('…')` and `it.each` with a template declare what their inner callee names. */
function testCallee(node: t.Node): t.Node {
  if (node.type === 'CallExpression' && node.callee.type !== 'Super') {
    return node.callee
  }
  return node.type === 'TaggedTemplateExpression' ? node.tag : node
}

export function recordTest(
  node: t.CallExpression | t.OptionalCallExpression | t.NewExpression,
  frame: Frame,
  { facts, source }: FactRecorder,
  reader: ExpressionReader
): void {
  const block = testBlock(reader.read(testCallee(node.callee), frame), facts)
  const body = node.arguments.findLast((argument) => isFunctionNode(withoutAssertions(argument)))
  const symbol = body && reader.symbols.get(withoutAssertions(body))
  if (!block || symbol === undefined) {
    return
  }
  const [title] = node.arguments
  facts.tests.push({
    ...block,
    owner: frame.owner,
    body: symbol,
    titleDigest: title && title !== body ? source.digest(title) : null,
    range: source.range(node)
  })
}

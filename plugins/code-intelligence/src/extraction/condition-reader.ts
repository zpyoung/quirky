import type * as t from '@babel/types'
import { calleePath } from './contract-name'
import type { ExpressionReader } from './expression-reference'
import type { FactRecorder, Frame } from './fact-recorder'
import type { Condition, Operand, Reference, Term } from './module-facts'
import { codeDigest, constantNumber, runtimeDigest } from './runtime-code'
import { keyName, withoutAssertions } from './syntax-node'

const MAX_TERMS = 12
const MAX_LABEL = 120

/** How each operator is stored, and whether it asks the opposite of what is stored. */
const OPERATORS: ReadonlyMap<string, readonly [op: Term['op'], negated: boolean]> = new Map([
  ['===', ['===', false]],
  ['!==', ['===', true]],
  ['==', ['==', false]],
  ['!=', ['==', true]],
  ['<', ['<', false]],
  ['>=', ['<', true]],
  ['>', ['>', false]],
  ['<=', ['>', true]],
  ['in', ['in', false]],
  ['instanceof', ['instanceof', false]]
] as const)

/** The expression under any number of `!`, and whether they turn it around. */
function withoutNegation(expression: t.Node): { node: t.Node; negated: boolean } {
  let node = withoutAssertions(expression)
  let negated = false
  while (node.type === 'UnaryExpression' && node.operator === '!') {
    node = withoutAssertions(node.argument)
    negated = !negated
  }
  return { node, negated }
}

export function writtenLabel(node: t.Node): string {
  return calleePath(node).join('.').slice(0, MAX_LABEL)
}

/** Reads what a predicate asks, so that two versions of it can be told apart part by part. */
export class ConditionReader {
  /** Numbers that constants inside a function hold. They have no declaration of their own. */
  private readonly localNumbers = new Map<object, number>()

  constructor(
    private readonly recorder: FactRecorder,
    private readonly reader: ExpressionReader
  ) {}

  /** Remembers the numbers a declaration holds. `fixed` ones can't be given another value. */
  declared({ id, init }: t.VariableDeclarator, frame: Frame, fixed: boolean): void {
    const found = id.type === 'Identifier' ? frame.scope.find(id.name) : null
    const value = init ? withoutAssertions(init) : null
    if (!found || !value) {
      return
    }
    const numbers = heldNumbers(value)
    const { target } = found.binding
    if (numbers.length > 0 && target?.to === 'symbol' && target.members.length === 0) {
      this.recorder.facts.symbols[target.symbol]!.numbers = Object.fromEntries(numbers)
    }
    const own = constantNumber(value)
    if (fixed && own !== null && target === null) {
      this.localNumbers.set(found.binding, own)
    }
  }

  /** A member that code writes to holds no fixed number, wherever in the file the write is. */
  finish(): void {
    const { effects, symbols } = this.recorder.facts
    for (const { kind, target } of effects) {
      if (target?.to === 'symbol' && (kind === 'write' || kind === 'delete')) {
        delete symbols[target.symbol]!.numbers?.[target.members.join('.')]
      }
    }
  }

  read(expression: t.Node, frame: Frame): Condition {
    const { node, negated } = withoutNegation(expression)
    const joins = new Set<string>()
    const all = this.terms(node, frame, joins)
    const [only] = joins
    const join = joins.size === 0 ? 'one' : joins.size > 1 ? 'mixed' : only === '&&' ? 'all' : 'any'
    const terms = all.slice(0, MAX_TERMS)
    const [first] = all
    // One comparison turns around with its operator, so `>=` is an inverted `<`.
    const single = join === 'one' && node.type === 'BinaryExpression' && first ? first : null
    const turned = negated !== (single?.negated === true)
    return {
      digest:
        single && node.type === 'BinaryExpression'
          ? codeDigest(`${single.op} ${runtimeDigest(node.left)} ${runtimeDigest(node.right)}`)
          : runtimeDigest(node),
      ...(turned ? { negated: true } : {}),
      join,
      terms: single ? [withPolarity(single, false)] : terms,
      ...(all.length > terms.length ? { omitted: all.length - terms.length } : {})
    }
  }

  /** What a `case` asks of the value the `switch` is about. */
  match(discriminant: t.Node, test: t.Node, frame: Frame): Condition {
    const left = this.operand(discriminant, frame)
    const right = this.operand(test, frame)
    return {
      digest: codeDigest(`=== ${runtimeDigest(discriminant)} ${runtimeDigest(test)}`),
      join: 'one',
      terms: [{ op: '===', left, right, range: this.recorder.source.range(test) }]
    }
  }

  /** What a value asks, or null when it is no comparison. */
  asked(expression: t.Node, frame: Frame): Condition | null {
    const { node } = withoutNegation(expression)
    const compares =
      node !== withoutAssertions(expression) ||
      node.type === 'LogicalExpression' ||
      (node.type === 'BinaryExpression' && OPERATORS.has(node.operator))
    return compares ? this.read(expression, frame) : null
  }

  operand(expression: t.Node, frame: Frame): Operand {
    let node = withoutAssertions(expression)
    if (node.type === 'AwaitExpression') {
      node = withoutAssertions(node.argument)
    }
    const value = constantNumber(node) ?? this.localNumber(node, frame)
    if (value !== null) {
      return { is: 'number', value }
    }
    switch (node.type) {
      case 'StringLiteral':
        return { is: 'text', digest: codeDigest(node.value) }
      case 'BooleanLiteral':
        return { is: 'constant', value: node.value ? 'true' : 'false' }
      case 'NullLiteral':
        return { is: 'constant', value: 'null' }
      case 'Identifier':
      case 'MemberExpression':
      case 'OptionalMemberExpression':
      case 'ThisExpression':
        return { is: 'name', ...this.named(node, frame) }
      case 'CallExpression':
      case 'OptionalCallExpression':
        return { is: 'call', ...this.named(node.callee, frame) }
      default:
        return { is: 'other' }
    }
  }

  private localNumber(node: t.Node, { scope }: Frame): number | null {
    const found = node.type === 'Identifier' ? scope.find(node.name) : null
    return (found && this.localNumbers.get(found.binding)) ?? null
  }

  private named(node: t.Node, frame: Frame): { label: string; ref?: Reference } {
    const ref = this.reader.read(node, frame)
    const label = writtenLabel(node)
    return ref.to === 'symbol' || ref.to === 'import' ? { label, ref } : { label }
  }

  private terms(expression: t.Node, frame: Frame, joins: Set<string>): Term[] {
    const { node, negated } = withoutNegation(expression)
    if (node.type === 'LogicalExpression') {
      // `!(a || b)` asks for both, so a negation inside makes the whole a mix.
      joins.add(negated ? `!${node.operator}` : node.operator)
      return [node.left, node.right].flatMap((side) => this.terms(side, frame, joins))
    }
    const range = this.recorder.source.range(node)
    const known = node.type === 'BinaryExpression' ? OPERATORS.get(node.operator) : undefined
    if (node.type === 'BinaryExpression' && known) {
      const [op, opposite] = known
      return [
        withPolarity(
          {
            op,
            left: this.operand(node.left, frame),
            right: this.operand(node.right, frame),
            range
          },
          opposite !== negated
        )
      ]
    }
    return [withPolarity({ op: 'truthy', left: this.operand(node, frame), range }, negated)]
  }
}

function withPolarity({ negated: _negated, ...term }: Term, negated: boolean): Term {
  return negated ? { ...term, negated } : term
}

/** The numbers in a constant or in the members of a table of constants. */
function heldNumbers(value: t.Node): [string, number][] {
  const own = constantNumber(value)
  if (own !== null) {
    return [['', own]]
  }
  if (value.type !== 'ObjectExpression') {
    return []
  }
  return value.properties.flatMap((property): [string, number][] => {
    if (property.type !== 'ObjectProperty') {
      return []
    }
    const name = keyName(property.key, property.computed)
    const number = constantNumber(property.value)
    return name === null || number === null ? [] : [[name, number]]
  })
}

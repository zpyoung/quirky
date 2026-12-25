import type { ConditionView, OperandView } from '../behavior/behavior-contract'

const OPPOSITE: Record<string, string> = { '===': '!==', '==': '!=', '<': '>=', '>': '<=' }

/** A value as the source names it. Text is only known by its digest, so it reads as a gap. */
export function operandCode(operand: OperandView): string {
  switch (operand.is) {
    case 'number':
      return operand.label ?? String(operand.value)
    case 'constant':
      return operand.value
    case 'name':
    case 'call':
      return operand.label
    default:
      return '…'
  }
}

function termCode({ op, negated, left, right }: ConditionView['terms'][number]): string {
  if (op === 'truthy' || !right) {
    return `${negated ? '!' : ''}${operandCode(left)}`
  }
  const opposite = OPPOSITE[op]
  const code = `${operandCode(left)} ${negated && opposite ? opposite : op} ${operandCode(right)}`
  return negated && !opposite ? `!(${code})` : code
}

/** A condition as code. `if (a) return` before a step reads `!a`, because that is when it runs. */
export function conditionCode({
  kind,
  runsWhen,
  join,
  terms,
  termsOmitted
}: ConditionView): string {
  const [only, ...others] = terms
  if (!only) {
    return kind
  }
  const joiner = join === 'any' ? ' || ' : join === 'mixed' ? ' … ' : ' && '
  const joined = [...terms.map(termCode), ...(termsOmitted ? ['…'] : [])].join(joiner)
  if (runsWhen === 'fails') {
    const { negated, ...term } = only
    return others.length === 0
      ? termCode(negated ? term : { ...term, negated: true })
      : `!(${joined})`
  }
  return others.length > 0 && join !== 'all' ? `(${joined})` : joined
}

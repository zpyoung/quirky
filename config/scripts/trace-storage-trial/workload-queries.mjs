import { inScope, literal } from './pattern-query.mjs'

const STEP_COLUMNS = 'kind, phase, node, name, operation, outcome, file'
const COUNTS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens']

/** The rows of one attempt's tool calls, edits and checks, oldest first. */
export const stepRowsQuery = (scope, { run, attempt }, { events }) =>
  `select ${STEP_COLUMNS} from ${events}
where ${inScope(scope)} and run = ${literal(run)} and attempt = ${literal(attempt)}
  and kind in ('tool', 'edit', 'check') and replayed = 0
order by position`

const onlyKnown = (values) => {
  const known = new Set(values.filter((value) => typeof value === 'string'))
  return known.size === 1 ? [...known][0] : null
}

export function stepsFromRows(rows) {
  const nodes = new Map()
  for (const row of rows) {
    nodes.set(row.node, [...(nodes.get(row.node) ?? []), row])
  }
  return [...nodes].map(([node, own]) => ({
    node,
    type: own[0].kind,
    name: onlyKnown(own.map(({ name }) => name)),
    operation: onlyKnown(own.map(({ operation }) => operation)),
    file: own[0].file ?? null,
    outcome: onlyKnown(own.map(({ outcome }) => outcome))
  }))
}

/** What each session spent on each model. A replayed answer was paid for once. */
export const costQuery = (scope, { events }) =>
  `select session, model, currency, count(*) as requests,
  ${COUNTS.map((name) => `sum(${name}) as ${name}`).join(', ')},
  sum(cost_micros) as cost_micros,
  count(*) - count(output_tokens) as without_tokens, count(*) - count(cost_micros) as without_cost
from ${events}
where ${inScope(scope)} and kind = 'usage' and replayed = 0 and (charge is null or charge = 'new')
group by session, model, currency`

const amount = (value) => (value === null || value === undefined ? 0 : Number(value))
const text = (value) => value ?? null

export function sortCosts(costs) {
  const keyOf = ({ session, model, currency }) => JSON.stringify([session, model, currency])
  return costs.toSorted((left, right) => (keyOf(left) < keyOf(right) ? -1 : 1))
}

export const costsFromRows = (rows) =>
  sortCosts(
    rows.map((row) => ({
      session: row.session,
      model: text(row.model),
      currency: text(row.currency),
      requests: amount(row.requests),
      inputTokens: amount(row.input_tokens),
      outputTokens: amount(row.output_tokens),
      cacheReadTokens: amount(row.cache_read_tokens),
      cacheWriteTokens: amount(row.cache_write_tokens),
      costMicros: amount(row.cost_micros),
      withoutTokens: amount(row.without_tokens),
      withoutCost: amount(row.without_cost)
    }))
  )

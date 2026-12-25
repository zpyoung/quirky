import { literal } from './pattern-query.mjs'
import { diffSteps } from './attempt-step-diff.mjs'
import { sortMatches } from './trajectory-pattern-matcher.mjs'
import { costsFromRows } from './workload-queries.mjs'

/** What Quirky's export can't be asked, said before anything is measured. */
export const UNSUPPORTED_BY_THE_EXPORT = {
  workloads: {
    reconstruction:
      "A span merges the events of one piece of work, so the contract's events, revisions and receipts can't be read back."
  },
  questions: {
    bashSuccessNext:
      'A span leaves out which sequences never arrived, so nothing proves that two steps were next to each other.'
  }
}

const EXPORTED = "attributes->'service.name' = 'quirky-observe'"
const of = (row, name) => row.attributes[name]
const nodeOf = (row) => `tool:${of(row, 'gen_ai.tool.call.id')}`
const lastOf = (row) => of(row, 'quirky.sequence.last') ?? of(row, 'quirky.sequence')

/** The same questions as `stored-trajectory.mjs` answers, asked of the spans that Quirky exports. */
export function readExportedSpans(database, collection) {
  const own = `${EXPORTED} and attributes->'quirky.collection' = ${literal(collection)}`
  const rowsOf = (where) => database.query(`select * from spans where ${own} and ${where}`)
  const placed = (row, nodes) => ({
    run: of(row, 'quirky.run'),
    attempt: of(row, 'quirky.attempt'),
    nodes
  })
  const steps = ({ name, outcome }) =>
    rowsOf(`tool_name = ${literal(name)} and attributes->'quirky.outcome' = ${literal(outcome)}`)
  const sameAttempt = (left, right) => left.trace_id === right.trace_id

  async function match(pattern) {
    if (pattern.kind === 'call') {
      return (await steps(pattern.step)).map((row) => placed(row, [nodeOf(row)]))
    }
    if (pattern.kind === 'linked') {
      const { run, attempt } = pattern.parent
      const parents = await rowsOf(
        `attributes->'quirky.run' = ${literal(run)} and attributes->'quirky.attempt' = ${literal(attempt)} and attributes->'quirky.event' in ('launch', 'settlement')`
      )
      const forks = await rowsOf(`attributes->'quirky.origin' = 'fork'`)
      return forks
        .filter((row) =>
          of(row, 'otel.links').some(({ trace_id: trace }) =>
            parents.some((parent) => parent.trace_id === trace)
          )
        )
        .map((row) => placed(row, []))
    }
    const [first, second] = [await steps(pattern.first), await steps(pattern.second)]
    const isPair =
      pattern.kind === 'retry'
        ? (a, b) => of(b, 'quirky.retry_of') === a.span_id
        : (a, b) => of(b, 'quirky.sequence') > lastOf(a)
    return first.flatMap((a) =>
      second
        .filter((b) => sameAttempt(a, b) && isPair(a, b))
        .map((b) => placed(a, [nodeOf(a), nodeOf(b)]))
    )
  }

  async function stepsOf({ run, attempt }) {
    const rows = await rowsOf(
      `attributes->'quirky.run' = ${literal(run)} and attributes->'quirky.attempt' = ${literal(attempt)} and attributes->'quirky.event' in ('tool', 'edit', 'check')`
    )
    return rows
      .toSorted((a, b) => of(a, 'quirky.sequence') - of(b, 'quirky.sequence'))
      .map((row) => ({
        // An edit's own event ID isn't exported, so its place in the source names it.
        node:
          of(row, 'quirky.event') === 'tool' ? nodeOf(row) : `edit@${of(row, 'quirky.sequence')}`,
        type: of(row, 'quirky.event'),
        name: of(row, 'gen_ai.tool.name') ?? null,
        operation: null,
        file: of(row, 'quirky.edit.file') ?? null,
        outcome: of(row, 'quirky.outcome') ?? null
      }))
  }

  return {
    match: async (pattern) => sortMatches(await match(pattern)),
    diff: async (first, second) => diffSteps(await stepsOf(first), await stepsOf(second)),
    async costs() {
      const rows = await rowsOf(
        `attributes->'quirky.event' = 'usage' and (attributes->'quirky.charge' is null or attributes->'quirky.charge' <> 'replayed')`
      )
      const groups = Map.groupBy(rows, (row) =>
        JSON.stringify([
          of(row, 'gen_ai.conversation.id'),
          modelOf(row),
          of(row, 'quirky.cost.currency') ?? null
        ])
      )
      return costsFromRows(
        [...groups].map(([key, group]) => {
          const [session, model, currency] = JSON.parse(key)
          const sum = (name) => group.reduce((total, row) => total + Number(of(row, name) ?? 0), 0)
          const without = (name) => group.filter((row) => of(row, name) === undefined).length
          return {
            session,
            model,
            currency,
            requests: group.length,
            input_tokens: sum('gen_ai.usage.input_tokens'),
            output_tokens: sum('gen_ai.usage.output_tokens'),
            cache_read_tokens: sum('gen_ai.usage.cache_read.input_tokens'),
            cache_write_tokens: sum('gen_ai.usage.cache_creation.input_tokens'),
            cost_micros: sum('quirky.cost.micros'),
            without_tokens: without('gen_ai.usage.output_tokens'),
            without_cost: without('quirky.cost.micros')
          }
        })
      )
    }
  }
}

const modelOf = (row) =>
  of(row, 'gen_ai.request.model') === undefined
    ? null
    : [of(row, 'gen_ai.provider.name') ?? '', of(row, 'gen_ai.request.model')].join('/')

import { canonicalJson } from '../../../src/packages/plugin-sdk/canonical-json.js'
import { isTrajectoryUnknown } from '../../../src/packages/plugin-sdk/trajectory.js'

/** Column order is the insert order of every engine. */
export const EVENT_COLUMNS = {
  project: 'text',
  host: 'text',
  id: 'text',
  revision: 'integer',
  position: 'integer',
  session: 'text',
  run: 'text',
  attempt: 'text',
  kind: 'text',
  phase: 'text',
  node: 'text',
  stream: 'text',
  sequence: 'nullable integer',
  name: 'nullable text',
  operation: 'nullable text',
  outcome: 'nullable text',
  retry_of: 'nullable text',
  replayed: 'integer',
  linked_to: 'nullable text',
  file: 'nullable text',
  model: 'nullable text',
  charge: 'nullable text',
  input_tokens: 'nullable integer',
  output_tokens: 'nullable integer',
  cache_read_tokens: 'nullable integer',
  cache_write_tokens: 'nullable integer',
  currency: 'nullable text',
  cost_micros: 'nullable integer',
  body: 'text'
}
export const DELIVERY_COLUMNS = {
  project: 'text',
  host: 'text',
  source: 'text',
  epoch: 'text',
  sequence: 'integer'
}

const LINKED = ['fork', 'reset', 'retry', 'child']
const known = (value) => (value === undefined || isTrajectoryUnknown(value) ? null : value)

function outcomeOf(event) {
  return event.type === 'check' ? event.status : known(event.outcome)
}

/** What a cost rollup adds up. Without a known value a column is null, never zero. */
function usageColumns({ type, model, charge, tokens, cost }) {
  const isUsage = type === 'usage'
  const paid = isUsage ? known(cost) : null
  const count = (name) => (isUsage ? known(tokens[name]) : null)
  return {
    model: isUsage && known(model) ? modelName(model) : null,
    charge: isUsage ? known(charge) : null,
    input_tokens: count('input'),
    output_tokens: count('output'),
    cache_read_tokens: count('cacheRead'),
    cache_write_tokens: count('cacheWrite'),
    currency: paid?.currency ?? null,
    cost_micros: paid ? Number(paid.micros) : null
  }
}

export const modelName = ({ provider, id }) => [provider, id].map((part) => known(part)).join('/')

export const linkedTo = ({ host, run, attempt }) => [host, run, attempt].join('|')

export function eventRow(event, position) {
  const { scope, source } = event
  const recovery = known(event.recovery)
  const origin = LINKED.includes(event.origin?.kind) ? event.origin : null
  return {
    project: scope.project,
    host: scope.host,
    id: event.id,
    revision: event.revision,
    position,
    session: scope.session,
    run: scope.run,
    attempt: scope.attempt,
    kind: event.type,
    phase: event.phase ?? 'only',
    node: event.type === 'tool' ? `tool:${event.call}` : `${event.type}:${event.id}`,
    stream: `${source.id}|${source.epoch}`,
    sequence: known(source.sequence),
    name: known(event.name) ?? event.check ?? null,
    operation: recovery?.operation ?? null,
    outcome: outcomeOf(event),
    retry_of: typeof event.retryOf === 'string' ? `tool:${event.retryOf}` : null,
    replayed: recovery?.replay === undefined ? 0 : 1,
    linked_to: origin ? linkedTo(origin.parent) : null,
    file: event.type === 'edit' ? known(event.file) : null,
    ...usageColumns(event),
    body: canonicalJson(event)
  }
}

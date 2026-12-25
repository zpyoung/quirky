import { canonicalJson } from '../../../src/packages/plugin-sdk/trajectory-canonical-json.js'
import { isTrajectoryUnknown } from '../../../src/packages/plugin-sdk/trajectory.js'

/** Column order is the insert order of every engine. */
export const EVENT_COLUMNS = {
  project: 'text',
  host: 'text',
  id: 'text',
  revision: 'integer',
  position: 'integer',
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
    body: canonicalJson(event)
  }
}

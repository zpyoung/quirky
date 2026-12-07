import { DECISION_REQUEST_ID_PREFIX } from '../../shared/fork-workstreams/workstream-decision-types'

export type OpenAsk = { workstreamId: string; decisionId: string }

const GENERATION_SEGMENT = /^r\d+$/

/** The first ask of a decision has no generation; each re-anchor needs a new one because the registry is idempotent on the request id. */
export function decisionRequestId(
  workstreamId: string,
  decisionId: string,
  generation = 0
): string {
  const base = [DECISION_REQUEST_ID_PREFIX, workstreamId, decisionId]
  return (generation > 0 ? [...base, `r${generation}`] : base).join(':')
}

export function parseDecisionRequestId(requestId: string): OpenAsk | null {
  const [prefix, workstreamId, decisionId, generation, ...rest] = requestId.split(':')
  const wellFormed =
    prefix === DECISION_REQUEST_ID_PREFIX &&
    workstreamId &&
    decisionId &&
    rest.length === 0 &&
    (generation === undefined || GENERATION_SEGMENT.test(generation))
  return wellFormed ? { workstreamId, decisionId } : null
}

export function parseGeneration(requestId: string): number {
  const segment = requestId.split(':')[3]
  return segment === undefined ? 0 : Number(segment.slice(1))
}

export function askNotificationId(askId: string): string {
  return `ask-pending-${askId}`
}

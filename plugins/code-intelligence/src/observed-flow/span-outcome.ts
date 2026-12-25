import type { ReadSpan } from '../observation/observation-contract'
import type { SpanOutcome } from './match-contract'

/** What the program said about the end of a span. One that never ended says nothing. */
export const outcomeOf = ({
  status,
  durationMicros
}: Pick<ReadSpan, 'status' | 'durationMicros'>): SpanOutcome =>
  status === 'unset' || typeof durationMicros !== 'number'
    ? 'unknown'
    : status === 'ok'
      ? 'reported_ok'
      : 'reported_error'

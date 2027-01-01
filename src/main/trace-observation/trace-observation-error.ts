import type { TraceObservationRefusal } from '../../shared/trace-observation'

export class TraceObservationError extends Error {
  constructor(readonly refusal: TraceObservationRefusal) {
    super(refusal)
    this.name = 'TraceObservationError'
  }
}

type GrantRefusal = TraceObservationError & {
  readonly refusal: Exclude<TraceObservationRefusal, 'storage_unavailable'>
}

/** The person's grant says no. Storage that can't be opened is a failure, not an answer. */
export function isGrantRefusal(error: unknown): error is GrantRefusal {
  return error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
}

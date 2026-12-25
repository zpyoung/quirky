import type { TraceObservationRefusal } from '../../shared/trace-observation'

export class TraceObservationError extends Error {
  constructor(readonly refusal: TraceObservationRefusal) {
    super(refusal)
    this.name = 'TraceObservationError'
  }
}

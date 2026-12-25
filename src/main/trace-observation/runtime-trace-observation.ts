import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { TraceObservationService } from './trace-observation-service'

const services = new WeakMap<QuirkyRuntimeService, TraceObservationService>()

export function getTraceObservation(
  runtime: QuirkyRuntimeService
): TraceObservationService | undefined {
  return services.get(runtime)
}

export function setTraceObservation(
  runtime: QuirkyRuntimeService,
  service: TraceObservationService
): void {
  services.set(runtime, service)
}

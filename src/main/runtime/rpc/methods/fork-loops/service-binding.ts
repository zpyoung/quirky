import type { AdaptiveLoopOperations } from '../../../../fork-loops/adaptive-loop-operations'
import type { LoopHistory } from '../../../../fork-loops/loop-history'
import type { LoopStartDrafts } from '../../../../fork-loops/loop-start-drafts'
import type { LoopService } from '../../../../fork-loops/loop-service'
import { LoopStoreError } from '../../../../fork-loops/loop-database'
import type { RuntimeConstructionServices } from '../../../construction/runtime-construction-services'

// keyed by the root runtime class so mixin layers below QuirkyRuntimeService can look it up
const loopServices = new WeakMap<RuntimeConstructionServices, LoopService>()

export function bindLoopService(runtime: RuntimeConstructionServices, service: LoopService): void {
  loopServices.set(runtime, service)
}

export function requireLoopService(runtime: RuntimeConstructionServices): LoopService {
  const service = loopServices.get(runtime)
  if (!service) {
    throw new LoopStoreError('loop_runtime_unavailable', 'Loops are unavailable on this runtime')
  }
  return service
}

const loopHistories = new WeakMap<RuntimeConstructionServices, LoopHistory>()

export function bindLoopHistory(runtime: RuntimeConstructionServices, history: LoopHistory): void {
  loopHistories.set(runtime, history)
}

export function unbindLoopHistory(runtime: RuntimeConstructionServices): void {
  loopHistories.delete(runtime)
}

/** Null before Loops starts and after it shut down. */
export function findLoopHistory(runtime: RuntimeConstructionServices): LoopHistory | null {
  return loopHistories.get(runtime) ?? null
}

const adaptiveLoopOperations = new WeakMap<
  RuntimeConstructionServices,
  Partial<AdaptiveLoopOperations>
>()

export function bindAdaptiveLoopOperations(
  runtime: RuntimeConstructionServices,
  operations: Partial<AdaptiveLoopOperations>
): void {
  adaptiveLoopOperations.set(runtime, operations)
}

export function requireAdaptiveLoopOperation<K extends keyof AdaptiveLoopOperations>(
  runtime: RuntimeConstructionServices,
  name: K
): AdaptiveLoopOperations[K] {
  const operation = adaptiveLoopOperations.get(runtime)?.[name]
  if (!operation) {
    throw new LoopStoreError(
      'loop_runtime_unavailable',
      `This host doesn't support loops:${name} yet`
    )
  }
  return operation
}

const loopStartDrafts = new WeakMap<RuntimeConstructionServices, LoopStartDrafts>()

export function bindLoopStartDrafts(
  runtime: RuntimeConstructionServices,
  drafts: LoopStartDrafts
): void {
  loopStartDrafts.set(runtime, drafts)
}

export function loopStartDraftsOf(runtime: RuntimeConstructionServices): LoopStartDrafts | null {
  return loopStartDrafts.get(runtime) ?? null
}

export function requireLoopStartDrafts(runtime: RuntimeConstructionServices): LoopStartDrafts {
  const drafts = loopStartDraftsOf(runtime)
  if (!drafts) {
    throw new LoopStoreError('loop_runtime_unavailable', 'Loops are unavailable on this runtime')
  }
  return drafts
}

import type { AdaptiveLoopOperations } from '../../../../fork-loops/adaptive-loop-operations'
import { loopCallerOf, type LoopCaller } from '../../../../fork-loops/loop-caller'
import type { LoopHistory } from '../../../../fork-loops/loop-history'
import { nestedCallerOf, type LoopNestedWork } from '../../../../fork-loops/loop-nested-work'
import type { LoopStartDrafts } from '../../../../fork-loops/loop-start-drafts'
import type { LoopService } from '../../../../fork-loops/loop-service'
import { LoopStoreError } from '../../../../fork-loops/loop-database'
import type { RpcContext } from '../../core'
import type { RuntimeConstructionServices } from '../../../construction/runtime-construction-services'
import type { LoopWorkCause } from '../../../../fork-loops/loop-nested-start'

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

const loopNestedWorks = new WeakMap<RuntimeConstructionServices, LoopNestedWork>()

export function bindLoopNestedWork(
  runtime: RuntimeConstructionServices,
  nestedWork: LoopNestedWork
): void {
  loopNestedWorks.set(runtime, nestedWork)
}

export function unbindLoopNestedWork(runtime: RuntimeConstructionServices): void {
  loopNestedWorks.delete(runtime)
}

/** Null where Loops doesn't run, so nothing there is started for a loop. */
export function findLoopNestedWork(runtime: RuntimeConstructionServices): LoopNestedWork | null {
  return loopNestedWorks.get(runtime) ?? null
}

/** The loop that pays for what this caller starts. Ask as soon as its request arrives. */
export function loopWorkCauseFor(context: RpcContext): LoopWorkCause | undefined {
  return findLoopNestedWork(context.runtime)?.causeOf(nestedCallerOf(context))
}

/** Who asked for a change to a loop, and which loop's agents started them. */
export function loopCallerFor(context: RpcContext): LoopCaller {
  const startedFor = findLoopNestedWork(context.runtime)?.startedFor(nestedCallerOf(context))
  return { ...loopCallerOf(context), ...(startedFor === undefined ? {} : { startedFor }) }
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

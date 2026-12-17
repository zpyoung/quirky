import type { LocalModuleAck } from '../../shared/local-modules/artifacts'
import type { LocalModuleDiagnostic } from '../../shared/local-modules/control'
import { failureOwner, type ActivatedGraph } from './activation'
import {
  bindingConflicts,
  sameRoot,
  type Binding,
  type BindingVersion,
  type Grant
} from './binding-state'
import { verifyLocalModuleRoot } from './build-host'
import { GraphPlanError } from './graph-plan'
import {
  RETRY,
  type Replacement,
  type RevisionActivation,
  type RevisionPublication
} from './revision-publication'
import { LocalModuleWorkerError } from './worker-router'

type Fault = { binding: Binding; diagnostic: LocalModuleDiagnostic; failedWorkerHash?: string }

type RecoveryActivation = RevisionActivation & {
  reset: () => void
  acknowledge: (
    windowId: number,
    ack: LocalModuleAck
  ) => { graph: ActivatedGraph; previous: ActivatedGraph | undefined; late: boolean } | undefined
}

export type BindingRecovery = {
  currentGeneration: () => () => boolean
  transact: <T>(
    current: () => boolean,
    operation: (valid: () => boolean) => Promise<T | typeof RETRY>
  ) => Promise<T | undefined>
  reset: () => void
  revokeBinding: (binding: Binding, diagnostic: LocalModuleDiagnostic) => void
  revokeRoot: (grant: Grant, error: unknown) => void
  acknowledge: (windowId: number, ack: LocalModuleAck) => void
  workerFailed: (error: LocalModuleWorkerError, hash: string) => void
  hasFault: (id: string) => boolean
  clearFaults: () => void
  readonly error: string | undefined
  clearError: () => void
}

type RecoveryOptions = {
  activation: RecoveryActivation
  bindings: Map<string, Binding>
  replacements: Map<string, Replacement>
  registrations: () => Iterable<Binding>
  closed: () => boolean
  clearBindings: (reason: string) => void
  recoverWindow: (windowId?: number) => void
  planWithout: RevisionPublication['planWithout']
  invalidate: (binding: Binding, reason: string, stopWatch?: boolean) => void
  dropReplacement: (id: string, reason: string) => void
  pin: (
    binding: Binding,
    version: BindingVersion | undefined,
    revision: number,
    diagnostic?: LocalModuleDiagnostic
  ) => void
}

export function describeError(error: unknown): LocalModuleDiagnostic {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof GraphPlanError) {
    return { message, moduleId: error.moduleId, importChain: error.importChain }
  }
  if (error instanceof LocalModuleWorkerError) {
    return { message, moduleId: error.moduleId }
  }
  return { message }
}

export function createBindingRecovery({
  activation,
  bindings,
  replacements,
  registrations,
  closed,
  clearBindings,
  recoverWindow,
  planWithout,
  invalidate,
  dropReplacement,
  pin
}: RecoveryOptions): BindingRecovery {
  const faults = new Map<string, Fault>()
  let resetEpoch = 0
  let safetyEpoch = 0
  let safetyRunning = false
  let recoveryError: string | undefined
  let commitTail = Promise.resolve()

  function currentGeneration(): () => boolean {
    const generation = resetEpoch
    return () => !closed() && generation === resetEpoch
  }

  function enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = commitTail.then(operation)
    commitTail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  async function transact<T>(
    current: () => boolean,
    operation: (valid: () => boolean) => Promise<T | typeof RETRY>
  ): Promise<T | undefined> {
    while (current()) {
      const result = await enqueue<T | typeof RETRY | undefined>(async () => {
        if (!current()) {
          return undefined
        }
        if (faults.size) {
          return RETRY
        }
        const fence = safetyEpoch
        try {
          return await operation(() => current() && fence === safetyEpoch)
        } catch (error) {
          if (!current()) {
            return undefined
          }
          if (fence !== safetyEpoch) {
            return RETRY
          }
          throw error
        }
      })
      if (result !== RETRY) {
        return result
      }
    }
    return undefined
  }

  function reset(): void {
    resetEpoch++
    safetyEpoch++
    clearBindings('Local modules were reset.')
    faults.clear()
    recoveryError = undefined
    activation.reset()
  }

  function recover(reason: string, windowId?: number): void {
    try {
      reset()
    } finally {
      recoveryError = `${reason} Use View → Reset Local Modules… to return to the installed renderer.`
      recoverWindow(windowId)
    }
  }

  async function compensate(fence: number, valid: () => boolean): Promise<void> {
    const graph = activation.current()
    const batch = new Map(faults)
    const versions = new Map(graph.versions)
    const excluded = new Set(batch.keys())
    for (const id of excluded) {
      versions.delete(id)
    }
    const restored = new Map(versions)
    for (const [id, { binding, diagnostic, failedWorkerHash }] of batch) {
      const previous = binding.previous
      if (
        binding.revoked ||
        !previous ||
        (failedWorkerHash !== undefined &&
          previous.build.modules.some(
            (module) => module.id === diagnostic.moduleId && module.hash === failedWorkerHash
          )) ||
        bindingConflicts(registrations(), previous.ids, id).length
      ) {
        continue
      }
      try {
        await verifyLocalModuleRoot(previous.grant.scope)
        restored.set(id, previous)
      } catch (error) {
        revokeRoot(previous.grant, error)
      }
      if (!valid() || safetyEpoch !== fence) {
        return
      }
    }
    const hasRetained = restored.size > versions.size
    let proposal
    try {
      proposal = planWithout(restored, new Set(excluded))
    } catch (error) {
      if (!hasRetained) {
        throw error
      }
      proposal = planWithout(versions, new Set(excluded))
    }
    if (hasRetained && proposal.versions === restored && proposal.removed.size > excluded.size) {
      try {
        const installed = planWithout(versions, new Set(excluded))
        if (installed.removed.size < proposal.removed.size) {
          proposal = installed
        }
      } catch (error) {
        if (!(error instanceof GraphPlanError)) {
          throw error
        }
      }
    }
    const primary = batch.values().next().value?.diagnostic
    await activation.apply(
      proposal.versions,
      proposal.plan,
      () => valid() && safetyEpoch === fence,
      (revision) => {
        for (const id of batch.keys()) {
          faults.delete(id)
        }
        for (const id of proposal.removed) {
          const binding = bindings.get(id)
          if (binding) {
            const fault = batch.get(id)
            pin(
              binding,
              proposal.versions.get(id),
              revision,
              fault?.diagnostic ?? {
                message: `Paused because this binding depends on quarantined or revoked code: ${primary?.message ?? 'local module failure'}`,
                moduleId: primary?.moduleId
              }
            )
          }
        }
      }
    )
  }

  function scheduleCompensation(): void {
    if (safetyRunning || !faults.size || closed()) {
      return
    }
    safetyRunning = true
    const valid = currentGeneration()
    void enqueue(async () => {
      while (valid() && faults.size) {
        const fence = safetyEpoch
        try {
          await compensate(fence, valid)
        } catch (error) {
          if (!valid()) {
            return
          }
          if (fence === safetyEpoch) {
            recover(`Could not restore the local module graph: ${describeError(error).message}`)
          }
        }
      }
    }).finally(() => {
      safetyRunning = false
      scheduleCompensation()
    })
  }

  function markFault(
    binding: Binding,
    diagnostic: LocalModuleDiagnostic,
    revoked: boolean,
    failedWorkerHash?: string
  ): void {
    binding.revoked ||= revoked
    binding.paused = !binding.revoked
    binding.diagnostics = [diagnostic]
    invalidate(binding, diagnostic.message, binding.revoked)
    dropReplacement(binding.id, diagnostic.message)
    if (binding.active) {
      faults.set(binding.id, { binding, diagnostic, failedWorkerHash })
      safetyEpoch++
    }
  }

  function revokeBinding(binding: Binding, diagnostic: LocalModuleDiagnostic): void {
    markFault(binding, diagnostic, true)
    scheduleCompensation()
  }

  function revokeRoot(grant: Grant, error: unknown): void {
    const diagnostic = describeError(error)
    for (const { binding, original } of replacements.values()) {
      if (sameRoot(grant, binding.grant)) {
        original.diagnostics = [diagnostic]
        dropReplacement(binding.id, diagnostic.message)
        safetyEpoch++
      }
    }
    for (const binding of bindings.values()) {
      if (binding.previous && sameRoot(grant, binding.previous.grant)) {
        binding.previous = undefined
        safetyEpoch++
      }
      if (!binding.revoked && sameRoot(grant, binding.grant)) {
        markFault(binding, diagnostic, true)
        safetyEpoch++
      }
    }
    scheduleCompensation()
  }

  function quarantine(
    id: string,
    version: BindingVersion,
    diagnostic: LocalModuleDiagnostic,
    failedWorkerHash?: string
  ): void {
    const binding = bindings.get(id)
    if (binding?.previous === version) {
      binding.previous = undefined
      safetyEpoch++
    }
    if (!binding || binding.active !== version || faults.has(id)) {
      return
    }
    markFault(binding, diagnostic, false, failedWorkerHash)
    scheduleCompensation()
  }

  function acknowledge(windowId: number, ack: LocalModuleAck): void {
    const applied = activation.acknowledge(windowId, ack)
    if (!applied || !ack.error || ack.deferred) {
      return
    }
    const { graph, previous, late } = applied
    const owner = failureOwner(graph, previous, late, ack.failedId)
    const current = activation.current()
    if (owner) {
      const version = graph.versions.get(owner)
      if (version) {
        quarantine(owner, version, { message: ack.error, moduleId: ack.failedId })
        return
      }
    }
    if (
      current === graph ||
      [...graph.versions].some(([id, version]) => current.versions.get(id) === version)
    ) {
      recover(
        `A local module window could not apply revision ${ack.revision}: ${ack.error}`,
        windowId
      )
    }
  }

  function workerFailed(error: LocalModuleWorkerError, hash: string): void {
    const graph = activation.current()
    const id = graph.owners.get(error.moduleId)
    const version = id ? graph.versions.get(id) : undefined
    if (
      id &&
      version &&
      graph.plan.modules.some((module) => module.id === error.moduleId && module.hash === hash)
    ) {
      quarantine(id, version, describeError(error), hash)
      return
    }
    for (const binding of bindings.values()) {
      if (
        binding.previous?.build.modules.some(
          (module) => module.id === error.moduleId && module.hash === hash
        )
      ) {
        binding.previous = undefined
        safetyEpoch++
      }
    }
  }

  return {
    currentGeneration,
    transact,
    reset,
    revokeBinding,
    revokeRoot,
    acknowledge,
    workerFailed,
    hasFault: (id: string) => faults.has(id),
    clearFaults: () => faults.clear(),
    get error() {
      return recoveryError
    },
    clearError() {
      recoveryError = undefined
    }
  }
}

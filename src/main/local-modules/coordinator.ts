import type { LocalModuleSnapshot } from '../../shared/local-modules/artifacts'
import type { LocalModuleDiagnostic, LocalModuleStatus } from '../../shared/local-modules/control'
import { createActivation } from './activation'
import type { LocalModuleWindowEntry } from '../../shared/local-modules/activation-plan'
import type {
  ActivationConsent,
  ActivationExecutors,
  ActivationSafetyCheck
} from './activation-executors'
import { createArtifactStore } from './artifact-store'
import { createBindingBuildQueue } from './binding-build-queue'
import { createBindingRecovery } from './binding-recovery'
import { bindingStatus, type Binding, type BindingVersion } from './binding-state'
import { createBuildHost, type LocalModuleBuildHost } from './build-host'
import { createCoordinatorCommands } from './coordinator-commands'
import { createRevisionPublication, type Replacement } from './revision-publication'
import { setWorkerFailureHandler } from './worker-router'

export type LocalModuleCoordinatorOptions = {
  instance: string
  enabled: () => boolean
  available: () => boolean
  mode: (enabled: boolean) => Promise<void>
  approve: (root: string, selection: string, ids: string[], impacted: string[]) => Promise<boolean>
  publish: (snapshot: LocalModuleSnapshot) => void
  windows: () => LocalModuleStatus['windows']
  recover: (windowId?: number) => void
  /** Native consent for plans beyond a compatible refresh; absent means such plans cannot apply. */
  consent?: ActivationConsent
  /** Unsaved-work check for the windows a plan affects, run before consent and again at commit. */
  safety?: ActivationSafetyCheck
  executors?: ActivationExecutors
  /** Reloads windows whose booted protected code was revoked; see createActivation. */
  reboot?: (entries: readonly LocalModuleWindowEntry[]) => void
}

export function createLocalModuleCoordinator(options: LocalModuleCoordinatorOptions) {
  const bindings = new Map<string, Binding>()
  const replacements = new Map<string, Replacement>()
  let buildHost: LocalModuleBuildHost | undefined
  let epoch = 0
  let closed = false
  const isClosed = () => closed

  const activation = createActivation({
    artifacts: createArtifactStore(
      (id) => buildHost?.readInstalledArtifact(id),
      () => buildHost?.readStylesMetadata()
    ),
    windows: options.windows,
    reboot: options.reboot,
    publish(snapshot) {
      options.publish(snapshot)
      builds.retryBlockedBindings()
    }
  })
  const publication = createRevisionPublication({
    activation,
    bindings,
    replacements,
    registrations,
    host,
    invalidate,
    settle
  })
  const recovery = createBindingRecovery({
    activation,
    bindings,
    replacements,
    registrations,
    closed: isClosed,
    clearBindings,
    recoverWindow: (windowId) => options.recover(windowId),
    planWithout: publication.planWithout,
    invalidate,
    dropReplacement,
    pin
  })
  const builds = createBindingBuildQueue({
    activation,
    host,
    closed: isClosed,
    enabled: () => options.enabled(),
    registered,
    registrations,
    replacements,
    dropReplacement,
    settle,
    recovery,
    commitBuild: publication.commitBuild
  })
  const commands = createCoordinatorCommands({
    options,
    activation,
    bindings,
    replacements,
    registrations,
    host,
    nextEpoch: () => ++epoch,
    status,
    invalidate,
    dropReplacement,
    pin,
    publication,
    recovery,
    builds
  })

  function host(): LocalModuleBuildHost {
    return (buildHost ??= createBuildHost())
  }

  function* registrations(): Iterable<Binding> {
    yield* bindings.values()
    for (const { binding } of replacements.values()) {
      yield binding
    }
  }

  function registered(binding: Binding): boolean {
    return bindings.get(binding.id) === binding || replacements.get(binding.id)?.binding === binding
  }

  function status(error = recovery.error): LocalModuleStatus {
    const graph = activation.current()
    const revision = graph.snapshot.revision
    const impacted = new Map<string, string[]>()
    for (const [moduleId, bindingIds] of graph.plan.bindingIdsByModule) {
      for (const bindingId of bindingIds) {
        const ids = impacted.get(bindingId)
        if (ids) {
          ids.push(moduleId)
        } else {
          impacted.set(bindingId, [moduleId])
        }
      }
    }
    return {
      instance: options.instance,
      available: options.available(),
      enabled: options.enabled(),
      revision,
      bindings: [...bindings.values()].map((binding) => ({
        ...bindingStatus(binding, revision, binding.pending || replacements.has(binding.id)),
        impactedModuleIds: impacted.get(binding.id)
      })),
      windows: activation.windowStatus(),
      error
    }
  }

  function settle(binding: Binding, error?: string): void {
    binding.pending = false
    binding.first?.resolve(error)
    binding.first = undefined
  }

  function invalidate(binding: Binding, reason: string, stopWatch = false): void {
    binding.epoch = ++epoch
    binding.staged = undefined
    publication.revokeBoot(binding.id)
    builds.clearBlocked(binding)
    clearTimeout(binding.timer)
    binding.timer = undefined
    if (stopWatch) {
      binding.stopWatch?.()
      binding.stopWatch = undefined
    }
    settle(binding, reason)
  }

  function dropReplacement(id: string, reason: string): void {
    const replacement = replacements.get(id)
    if (replacement) {
      replacements.delete(id)
      invalidate(replacement.binding, reason, true)
    }
  }

  function clearBindings(reason: string): void {
    for (const binding of registrations()) {
      invalidate(binding, reason, true)
    }
    commands.clearApprovals()
    replacements.clear()
    bindings.clear()
  }

  function pin(
    binding: Binding,
    version: BindingVersion | undefined,
    revision: number,
    diagnostic?: LocalModuleDiagnostic
  ): void {
    const changingGrant = version && version.grant !== binding.grant
    invalidate(
      binding,
      diagnostic?.message ?? 'Local module binding was rolled back.',
      Boolean(changingGrant)
    )
    binding.active = version
    binding.previous = undefined
    binding.activeRevision = binding.revoked ? undefined : revision
    binding.paused = !binding.revoked
    binding.diagnostics = diagnostic ? [diagnostic] : undefined
    if (changingGrant) {
      binding.grant = version.grant
      binding.ids = version.ids
      try {
        builds.watch(binding)
      } catch (error) {
        builds.watchFailed(binding, error)
      }
    }
  }

  setWorkerFailureHandler(recovery.workerFailed)

  return {
    command: commands.command,
    snapshot: activation.snapshot,
    acknowledge: recovery.acknowledge,
    disconnect: activation.disconnect,
    windowStatus: activation.windowStatus,
    /** The approved root of a live binding, for routes that rebuild its sources elsewhere. */
    sourceRoot: (bindingId: string) => {
      const binding = bindings.get(bindingId)
      return binding && !binding.revoked ? binding.grant.scope.root : undefined
    },
    dispose() {
      closed = true
      clearBindings('The local module coordinator was closed.')
      recovery.clearFaults()
      setWorkerFailureHandler(undefined)
      activation.dispose()
      buildHost?.dispose()
      buildHost = undefined
    }
  }
}

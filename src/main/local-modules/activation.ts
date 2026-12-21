import type {
  LocalModuleAck,
  LocalModuleBuild,
  LocalModuleGraph,
  LocalModuleSnapshot
} from '../../shared/local-modules/artifacts'
import type { LocalModuleWindowEntry } from '../../shared/local-modules/activation-plan'
import type { LocalModuleWindowStatus } from '../../shared/local-modules/control'
import type { LocalModuleArtifactStore } from './artifact-store'
import type { BindingVersion } from './binding-state'
import type { LocalModuleGraphPlan } from './graph-plan'
import { resetWorkers, stageWorkers } from './worker-router'

export type ActivatedGraph = {
  readonly snapshot: LocalModuleSnapshot
  readonly versions: ReadonlyMap<string, BindingVersion>
  readonly plan: LocalModuleGraphPlan
  readonly owners: ReadonlyMap<string, string>
}

const INITIAL_SNAPSHOT: LocalModuleSnapshot = { revision: 0, modules: [], chatOverride: false }
Object.freeze(INITIAL_SNAPSHOT.modules)
Object.freeze(INITIAL_SNAPSHOT)

const INSTALLED: ActivatedGraph = {
  snapshot: INITIAL_SNAPSHOT,
  versions: new Map(),
  plan: { modules: [], impacted: [], chatOverride: false, bindingIdsByModule: new Map() },
  owners: new Map()
}

type Offer = { graph: ActivatedGraph; sent: number }
type WindowLease = {
  active?: ActivatedGraph
  pending: Map<number, Offer>
  deliveryMs?: number
  error?: string
  errorRevision?: number
}

type ActivationOptions = {
  artifacts: LocalModuleArtifactStore
  windows: () => LocalModuleWindowStatus[]
  publish: (snapshot: LocalModuleSnapshot) => void
  /**
   * Reloads windows of these entries after their booted protected code was removed or replaced,
   * since a running window can only defer root changes and would otherwise keep revoked code.
   */
  reboot?: (entries: readonly LocalModuleWindowEntry[]) => void
}

type BootedEntry = {
  planId: string
  modules: ReadonlyMap<string, { kind: string; digest: string }>
}

/**
 * A booted document keeps what it evaluated at boot: a protected root that changed or disappeared,
 * or any booted overlay that was revoked, leaves it running code the current graph no longer has.
 */
function bootOutdated(booted: BootedEntry, plan: ActivatedGraph['plan']): boolean {
  const now = new Map(plan.modules.map((module) => [module.id, module.digest]))
  return [...booted.modules].some(
    ([id, { kind, digest }]) => !now.has(id) || (kind === 'root' && now.get(id) !== digest)
  )
}

export function createActivation({ artifacts, windows, publish, reboot }: ActivationOptions) {
  let current = INSTALLED
  const booted = new Map<LocalModuleWindowEntry, BootedEntry>()
  const leases = new Map<number, WindowLease>()

  function offer(windowId: number, graph: ActivatedGraph): WindowLease {
    let lease = leases.get(windowId)
    if (!lease) {
      lease = { pending: new Map() }
      leases.set(windowId, lease)
    }
    const revision = graph.snapshot.revision
    if (lease.active !== graph && !lease.pending.has(revision)) {
      lease.pending.set(revision, { graph, sent: performance.now() })
      if (lease.pending.size > 2) {
        for (const oldest of lease.pending.keys()) {
          lease.pending.delete(oldest)
          break
        }
      }
    }
    return lease
  }

  function snapshot(windowId?: number): LocalModuleSnapshot {
    if (windowId !== undefined) {
      artifacts.retain(windowId, current.snapshot.revision)
      offer(windowId, current)
    }
    return current.snapshot
  }

  function install(
    versions: ReadonlyMap<string, BindingVersion>,
    plan: LocalModuleGraphPlan,
    commitWorkers: () => void,
    commit?: (revision: number) => void,
    bootModules?: ReadonlySet<string>
  ): void {
    const revision = current.snapshot.revision + 1
    const owners = new Map<string, string>()
    for (const [bindingId, { build }] of versions) {
      for (const { id } of build.modules) {
        owners.set(id, bindingId)
      }
    }
    const participants = windows().map(({ id }) => id)
    const artifactSnapshot = artifacts.publish(
      revision,
      plan.modules,
      owners,
      plan.chatOverride,
      participants,
      plan.bootRoots
    )
    const replacedEntries: LocalModuleWindowEntry[] = []
    for (const [entry, state] of booted) {
      if (!plan.boot?.entries.includes(entry) && bootOutdated(state, plan)) {
        booted.delete(entry)
        replacedEntries.push(entry)
      }
    }
    if (plan.boot) {
      // only code the boot had to start pins the window; live overlays can still come and go
      const modules = new Map(
        plan.modules
          .filter(({ id, kind }) => !bootModules || bootModules.has(id) || kind === 'root')
          .map(({ id, kind, digest }) => [id, { kind, digest }])
      )
      for (const entry of plan.boot.entries) {
        booted.set(entry, { planId: plan.boot.planId, modules })
      }
    }
    // new windows of every booted entry must keep starting its generation after unrelated publications
    const plans: Partial<Record<LocalModuleWindowEntry, string>> = {}
    for (const [entry, { planId }] of booted) {
      plans[entry] = planId
    }
    const [first] = booted.values()
    const boot: LocalModuleSnapshot['boot'] = first && {
      planId: plan.boot?.planId ?? first.planId,
      entries: [...booted.keys()],
      plans
    }
    const published: LocalModuleSnapshot =
      plan.remount?.length || boot
        ? Object.freeze({
            ...artifactSnapshot,
            ...(plan.remount?.length ? { remount: plan.remount } : {}),
            ...(boot ? { boot } : {})
          })
        : artifactSnapshot
    commitWorkers()
    current = { snapshot: published, versions, plan, owners }
    if (replacedEntries.length > 0) {
      queueMicrotask(() => reboot?.(replacedEntries))
    }
    for (const id of participants) {
      offer(id, current)
    }
    commit?.(revision)
    publish(published)
  }

  async function apply(
    versions: ReadonlyMap<string, BindingVersion>,
    plan: LocalModuleGraphPlan,
    isCurrent: () => boolean,
    commit: (revision: number) => void,
    bootModules?: ReadonlySet<string>
  ): Promise<boolean> {
    const stage = await stageWorkers(plan.modules)
    let committed = false
    try {
      if (!isCurrent()) {
        return false
      }
      install(
        versions,
        plan,
        () => {
          stage.commit()
          committed = true
        },
        commit,
        bootModules
      )
      return true
    } finally {
      if (!committed) {
        stage.discard()
      }
    }
  }

  function acknowledge(windowId: number, ack: LocalModuleAck) {
    const lease = leases.get(windowId)
    const pending = lease?.pending.get(ack.revision)
    if (!lease || (!pending && (!ack.error || lease.active?.snapshot.revision !== ack.revision))) {
      return undefined
    }
    const previous = lease.active
    const graph = pending?.graph ?? previous
    if (!graph || (previous && previous.snapshot.revision > ack.revision)) {
      return undefined
    }
    if (pending) {
      lease.deliveryMs = performance.now() - pending.sent
      lease.pending.delete(ack.revision)
    }
    if (lease.errorRevision === undefined || ack.revision >= lease.errorRevision) {
      lease.error = ack.error
      lease.errorRevision = ack.error ? ack.revision : undefined
    }
    if (ack.installed || !ack.error) {
      lease.active = ack.installed ? INSTALLED : graph
      for (const revision of lease.pending.keys()) {
        if (revision <= ack.revision) {
          lease.pending.delete(revision)
        }
      }
    }
    artifacts.acknowledge(windowId, ack.revision, Boolean(ack.error), ack.installed)
    return { graph, previous, late: !pending }
  }

  function windowStatus(): LocalModuleWindowStatus[] {
    return windows().map((window) => {
      const lease = leases.get(window.id)
      const activeRevision = lease?.active?.snapshot.revision
      return {
        ...window,
        activeRevision,
        pendingRevision:
          activeRevision === current.snapshot.revision ? undefined : current.snapshot.revision,
        timing: lease?.deliveryMs === undefined ? undefined : { deliveryMs: lease.deliveryMs },
        error: lease?.error
      }
    })
  }

  return {
    current: () => current,
    snapshot,
    apply,
    acknowledge,
    windowStatus,
    reset() {
      if (current.versions.size) {
        install(INSTALLED.versions, INSTALLED.plan, resetWorkers)
      } else {
        resetWorkers()
      }
    },
    disconnect(windowId: number) {
      leases.delete(windowId)
      artifacts.disconnect(windowId)
    },
    dispose() {
      leases.clear()
      artifacts.dispose()
      resetWorkers()
      current = INSTALLED
      booted.clear()
    }
  }
}

export function failureOwner(
  graph: ActivatedGraph,
  previous: ActivatedGraph | undefined,
  late: boolean,
  moduleId: string | undefined
): string | undefined {
  const changed = new Set<string>()
  if (!late) {
    for (const [id, version] of graph.versions) {
      if (previous?.versions.get(id) !== version) {
        changed.add(id)
      }
    }
    for (const id of previous?.versions.keys() ?? []) {
      if (!graph.versions.has(id)) {
        changed.add(id)
      }
    }
  }
  if (!moduleId) {
    return changed.size === 1 ? changed.values().next().value : undefined
  }
  const owner = graph.owners.get(moduleId)
  if (owner && (late || changed.has(owner))) {
    return owner
  }
  const candidates = new Set(graph.plan.bindingIdsByModule.get(moduleId))
  if (!late) {
    for (const id of previous?.plan.bindingIdsByModule.get(moduleId) ?? []) {
      candidates.add(id)
    }
    for (const id of candidates) {
      if (!changed.has(id)) {
        candidates.delete(id)
      }
    }
  }
  return candidates.size === 1 ? candidates.values().next().value : undefined
}

export function readSetChanged(
  graph: LocalModuleGraph,
  base: LocalModuleGraphPlan,
  current: LocalModuleGraphPlan,
  build: LocalModuleBuild
): boolean {
  const before = new Map(base.modules.map((module) => [module.id, module]))
  const after = new Map(current.modules.map((module) => [module.id, module]))
  for (const { id } of build.modules) {
    const previous = before.get(id)
    const next = after.get(id)
    if (!previous || !next) {
      if (previous !== next) {
        return true
      }
      continue
    }
    if (previous.imports.length !== next.imports.length) {
      return true
    }
    for (const [index, { key }] of next.imports.entries()) {
      if (previous.imports[index]?.key !== key) {
        return true
      }
      const oldProvider = before.get(key)
      const newProvider = after.get(key)
      if (
        oldProvider?.hash !== newProvider?.hash ||
        (oldProvider?.digest ?? graph.modules[key]?.digest) !==
          (newProvider?.digest ?? graph.modules[key]?.digest)
      ) {
        return true
      }
    }
  }
  return false
}

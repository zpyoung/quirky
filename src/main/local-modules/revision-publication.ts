import type { LocalModuleActivationPlan } from '../../shared/local-modules/activation-plan'
import type { LocalModulePreview } from '../../shared/local-modules/control'
import { readSetChanged, type ActivatedGraph } from './activation'
import { describeAction } from './activation-executors'
import { planActivation } from './activation-planner'
import { bindingConflicts, sameVersion, type Binding, type BindingVersion } from './binding-state'
import { verifyLocalModuleRoot, type LocalModuleBuildHost } from './build-host'
import { GraphPlanError, planGraph, type LocalModuleGraphPlan } from './graph-plan'

export type Replacement = { binding: Binding; original: Binding; expectedRevision: number }

export const RETRY = Symbol('retry after compensation')

export type RevisionActivation = {
  current: () => ActivatedGraph
  apply: (
    versions: ReadonlyMap<string, BindingVersion>,
    plan: LocalModuleGraphPlan,
    isCurrent: () => boolean,
    commit: (revision: number) => void,
    bootModules?: ReadonlySet<string>
  ) => Promise<boolean>
}

type RemovalPlan = {
  versions: Map<string, BindingVersion>
  plan: LocalModuleGraphPlan
  removed: Set<string>
  blocker: GraphPlanError | undefined
}

type BuildOutcome = 'done' | 'recompile' | typeof RETRY

export type RevisionPublication = {
  plan: (versions: ReadonlyMap<string, BindingVersion>) => LocalModuleGraphPlan
  /** Overlays approved for a boot, by module ID and digest. */
  bootApproved: () => ReadonlyMap<string, string>
  /**
   * Approves these modules' bytes in the version, after a window boot started them. Returns an
   * undo that puts back exactly the approvals the binding held before.
   */
  approveBoot: (
    bindingId: string,
    version: BindingVersion,
    moduleIds: ReadonlySet<string>
  ) => () => void
  revokeBoot: (bindingId: string) => void
  activationPlan: (
    versions: ReadonlyMap<string, BindingVersion>,
    graph?: ActivatedGraph
  ) => LocalModuleActivationPlan
  planWithout: (versions: Map<string, BindingVersion>, removed: Set<string>) => RemovalPlan
  commitBuild: (
    binding: Binding,
    base: ActivatedGraph,
    version: BindingVersion,
    valid: () => boolean
  ) => Promise<BuildOutcome>
}

export function checkOverlap(
  conflicts: NonNullable<LocalModulePreview['conflicts']>,
  claimant: string
): void {
  const conflict = conflicts[0]
  if (conflict) {
    throw new GraphPlanError(
      `${conflict.moduleId} is selected by both binding ${conflict.bindingId} and ${claimant}.`,
      conflict.moduleId,
      [conflict.moduleId],
      [conflict.bindingId]
    )
  }
}

type PublicationOptions = {
  activation: RevisionActivation
  bindings: Map<string, Binding>
  replacements: Map<string, Replacement>
  registrations: () => Iterable<Binding>
  host: () => LocalModuleBuildHost
  invalidate: (binding: Binding, reason: string, stopWatch?: boolean) => void
  settle: (binding: Binding, error?: string) => void
}

export function createRevisionPublication({
  activation,
  bindings,
  replacements,
  registrations,
  host,
  invalidate,
  settle
}: PublicationOptions): RevisionPublication {
  const bootApprovals = new Map<string, { digest: string; bindingId: string }>()

  function bootApproved(): ReadonlyMap<string, string> {
    return new Map([...bootApprovals].map(([id, { digest }]) => [id, digest]))
  }

  function approveBoot(
    bindingId: string,
    version: BindingVersion,
    moduleIds: ReadonlySet<string>
  ): () => void {
    const prior = [...bootApprovals].filter(([, approval]) => approval.bindingId === bindingId)
    for (const { id, digest } of version.build.modules) {
      if (moduleIds.has(id)) {
        bootApprovals.set(id, { digest, bindingId })
      }
    }
    return () => {
      revokeBoot(bindingId)
      for (const [id, approval] of prior) {
        bootApprovals.set(id, approval)
      }
    }
  }

  function revokeBoot(bindingId: string): void {
    for (const [id, approval] of bootApprovals) {
      if (approval.bindingId === bindingId) {
        bootApprovals.delete(id)
      }
    }
  }

  function plan(versions: ReadonlyMap<string, BindingVersion>) {
    const builds = new Map([...versions].map(([id, { build }]) => [id, build]))
    return planGraph(host().graph, builds, { bootApproved: bootApproved() })
  }

  function activationPlan(
    versions: ReadonlyMap<string, BindingVersion>,
    graph = activation.current()
  ): LocalModuleActivationPlan {
    return planActivation({
      graph: host().graph,
      revision: graph.snapshot.revision,
      versions: new Map(
        [...versions].map(([id, { build }]) => [id, { build, epoch: build.epoch }])
      ),
      active: new Map([...graph.versions].map(([id, { build }]) => [id, build])),
      bootApproved: bootApproved()
    })
  }

  function stage(
    binding: Binding,
    version: BindingVersion,
    staged: LocalModuleActivationPlan
  ): BuildOutcome {
    const deciding = staged.groups.find((group) => group.action === staged.action)
    binding.staged = { version, plan: staged }
    binding.diagnostics = [
      {
        message:
          `${deciding?.reason ?? ''} Apply plan ${staged.id} to ${describeAction(staged.action)}, or keep the current version.`.trim(),
        moduleId: deciding?.moduleIds[0],
        importChain: deciding?.chain.length ? deciding.chain : undefined
      }
    ]
    settle(binding)
    return 'done'
  }

  function planWithout(versions: Map<string, BindingVersion>, removed: Set<string>) {
    let blocker: GraphPlanError | undefined
    while (true) {
      try {
        return { versions, plan: plan(versions), removed, blocker }
      } catch (error) {
        if (!(error instanceof GraphPlanError)) {
          throw error
        }
        blocker ??= error
        const remaining = versions.size
        for (const id of error.dependentBindingIds) {
          if (versions.delete(id)) {
            removed.add(id)
          }
        }
        if (versions.size === remaining) {
          throw error
        }
      }
    }
  }

  async function commitBuild(
    binding: Binding,
    base: ActivatedGraph,
    version: BindingVersion,
    valid: () => boolean
  ): Promise<BuildOutcome> {
    const started = performance.now()
    const graph = activation.current()
    const replacement = replacements.get(binding.id)
    const replacing = replacement?.binding === binding ? replacement : undefined
    if (
      replacing &&
      (graph.snapshot.revision !== replacing.expectedRevision ||
        bindings.get(binding.id) !== replacing.original)
    ) {
      throw new Error('The local module revision changed before replacement. Preview again.')
    }
    await verifyLocalModuleRoot(binding.grant.scope)
    if (!valid()) {
      return RETRY
    }
    checkOverlap(
      bindingConflicts(registrations(), version.ids, binding.id),
      `binding ${binding.id}`
    )
    if (!replacing && sameVersion(binding.active, version)) {
      binding.staged = undefined
      binding.diagnostics = undefined
      settle(binding)
      return 'done'
    }
    const versions = new Map(graph.versions)
    versions.set(binding.id, version)
    let proposed: LocalModuleGraphPlan | undefined
    let refusal: GraphPlanError | undefined
    try {
      proposed = plan(versions)
    } catch (error) {
      if (!(error instanceof GraphPlanError) || replacing) {
        throw error
      }
      if (base !== graph) {
        return 'recompile'
      }
      refusal = error
    }
    if (base !== graph && proposed) {
      const original = new Map(base.versions)
      original.set(binding.id, version)
      try {
        if (readSetChanged(host().graph, plan(original), proposed, version.build)) {
          return 'recompile'
        }
      } catch (error) {
        if (error instanceof GraphPlanError) {
          return 'recompile'
        }
        throw error
      }
    }
    if (!replacing) {
      const staged = activationPlan(versions, graph)
      if (!staged.automatic) {
        return stageAfterCompatible(binding, version, staged, refusal, valid, started)
      }
    }
    if (!proposed) {
      throw refusal ?? new Error('The local module graph could not be planned.')
    }
    const applied = await activation.apply(versions, proposed, valid, (revision) => {
      binding.staged = undefined
      if (replacing) {
        replacements.delete(binding.id)
        bindings.set(binding.id, binding)
        invalidate(replacing.original, 'Local module source was replaced.', true)
      }
      binding.previous = replacing ? replacing.original.active : binding.active
      binding.active = version
      binding.activeRevision = revision
      binding.commitMs = performance.now() - started
      binding.diagnostics = undefined
      settle(binding)
    })
    return applied ? 'done' : RETRY
  }

  /**
   * Publishes the binding's compatible groups now and stages the rest, so an edit that needs
   * approval never holds back an unrelated compatible edit in the same binding.
   */
  async function stageAfterCompatible(
    binding: Binding,
    version: BindingVersion,
    staged: LocalModuleActivationPlan,
    refusal: GraphPlanError | undefined,
    valid: () => boolean,
    started: number
  ): Promise<BuildOutcome> {
    const blocked = staged.groups.find(({ action }) => action === 'blocked')
    if (blocked) {
      throw (
        refusal ??
        new GraphPlanError(blocked.reason, blocked.moduleIds[0], blocked.chain, blocked.owners)
      )
    }
    const compatible = new Set(
      staged.groups
        .filter(({ action }) => action === 'refresh')
        .flatMap(({ moduleIds }) => moduleIds)
    )
    const live = new Map((binding.active?.build.modules ?? []).map((entry) => [entry.id, entry]))
    const next = new Set(version.build.modules.map(({ id }) => id))
    const modules = [
      ...version.build.modules.flatMap((entry) => {
        if (compatible.has(entry.id)) {
          return [entry]
        }
        const kept = live.get(entry.id)
        return kept ? [kept] : []
      }),
      // restorations still awaiting approval keep their live overlay
      ...[...live.values()].filter(({ id }) => !next.has(id) && !compatible.has(id))
    ]
    const partial: BindingVersion = { ...version, build: { ...version.build, modules } }
    if (compatible.size > 0 && !sameVersion(binding.active, partial)) {
      const versions = new Map(activation.current().versions)
      versions.set(binding.id, partial)
      let proposed: LocalModuleGraphPlan | undefined
      try {
        proposed = plan(versions)
      } catch (error) {
        if (!(error instanceof GraphPlanError)) {
          throw error
        }
      }
      if (proposed) {
        const applied = await activation.apply(versions, proposed, valid, (revision) => {
          binding.previous = binding.active
          binding.active = partial
          binding.activeRevision = revision
          binding.commitMs = performance.now() - started
        })
        if (!applied) {
          return RETRY
        }
        const versionsAfter = new Map(activation.current().versions)
        versionsAfter.set(binding.id, version)
        staged = activationPlan(versionsAfter)
        if (staged.automatic) {
          return RETRY
        }
      }
    }
    return stage(binding, version, staged)
  }

  return {
    plan,
    bootApproved,
    approveBoot,
    revokeBoot,
    activationPlan,
    planWithout,
    commitBuild
  }
}

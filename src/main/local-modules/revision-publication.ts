import type { LocalModulePreview } from '../../shared/local-modules/control'
import { readSetChanged, type ActivatedGraph } from './activation'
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
    commit: (revision: number) => void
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
  function plan(versions: ReadonlyMap<string, BindingVersion>) {
    const builds = new Map([...versions].map(([id, { build }]) => [id, build]))
    return planGraph(host().graph, builds)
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
      binding.diagnostics = undefined
      settle(binding)
      return 'done'
    }
    const versions = new Map(graph.versions)
    versions.set(binding.id, version)
    let proposed
    try {
      proposed = plan(versions)
    } catch (error) {
      if (base !== graph && error instanceof GraphPlanError) {
        return 'recompile'
      }
      throw error
    }
    if (base !== graph) {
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
    const applied = await activation.apply(versions, proposed, valid, (revision) => {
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

  return { plan, planWithout, commitBuild }
}

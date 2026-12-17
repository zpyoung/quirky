import type { LocalModuleCompiledEntry } from '../../shared/local-modules/artifacts'
import { describeError, type BindingRecovery } from './binding-recovery'
import {
  bindingConflicts,
  matchIds,
  sameScannedFiles,
  validateBuild,
  type Binding
} from './binding-state'
import {
  LocalModuleRootLostError,
  verifyLocalModuleRoot,
  type LocalModuleBuildHost
} from './build-host'
import { GraphPlanError } from './graph-plan'
import { isSourceImportKey, resolveImportKey } from './module-resolution'
import {
  checkOverlap,
  type Replacement,
  type RevisionActivation,
  type RevisionPublication
} from './revision-publication'
import { readSources, rescan, type LocalModuleSelection } from './selection'

type LinkBlock = { keys: string[]; claim?: string; fingerprint: string }

const SAVE_COALESCE_MS = 35

export type BindingBuildQueue = {
  watch: (binding: Binding) => void
  watchFailed: (binding: Binding, error: unknown) => void
  scheduleBuild: (binding: Binding, immediate: boolean, scanned?: LocalModuleSelection) => void
  retryBlockedBindings: () => void
  clearBlocked: (binding: Binding) => void
}

type BuildQueueOptions = {
  activation: Pick<RevisionActivation, 'current'>
  host: () => LocalModuleBuildHost
  closed: () => boolean
  enabled: () => boolean
  registered: (binding: Binding) => boolean
  registrations: () => Iterable<Binding>
  replacements: ReadonlyMap<string, Replacement>
  dropReplacement: (id: string, reason: string) => void
  settle: (binding: Binding, error?: string) => void
  recovery: Pick<BindingRecovery, 'revokeRoot' | 'revokeBinding' | 'transact'>
  commitBuild: RevisionPublication['commitBuild']
}

export function createBindingBuildQueue({
  activation,
  host,
  closed,
  enabled,
  registered,
  registrations,
  replacements,
  dropReplacement,
  settle,
  recovery,
  commitBuild
}: BuildQueueOptions): BindingBuildQueue {
  const blocked = new Map<Binding, LinkBlock>()

  function watch(binding: Binding): void {
    const grant = binding.grant
    const stopWatch = host().watch(
      grant.scope.root,
      binding.watchId,
      (scope) => {
        if (binding.grant === grant) {
          scheduleBuild(binding, false, scope)
        }
      },
      (error) => {
        if (registered(binding) && binding.grant === grant) {
          recovery.revokeRoot(grant, error)
        }
      },
      grant.scope
    )
    if (registered(binding) && !binding.revoked && binding.grant === grant) {
      binding.stopWatch = stopWatch
    } else {
      stopWatch()
    }
  }

  function blockFingerprint(
    binding: Binding,
    block: Pick<LinkBlock, 'claim' | 'keys'>,
    overlays: ReadonlyMap<string, LocalModuleCompiledEntry>
  ): string {
    if (block.claim) {
      return bindingConflicts(registrations(), [block.claim], binding.id)
        .map(({ bindingId }) => bindingId)
        .sort()
        .join(',')
    }
    const installed = host().graph.modules
    return block.keys
      .map((key) => {
        const provider = resolveImportKey(
          { spec: key, key, names: [] },
          (id) => overlays.has(id) || Object.hasOwn(installed, id)
        )
        return (
          provider &&
          `${provider}:${overlays.get(provider)?.hash ?? installed[provider]?.digest ?? ''}`
        )
      })
      .join(',')
  }

  function retryBlockedBindings(): void {
    if (!blocked.size) {
      return
    }
    const overlays = new Map(activation.current().plan.modules.map((module) => [module.id, module]))
    for (const [binding, block] of blocked) {
      if (block.fingerprint !== blockFingerprint(binding, block, overlays)) {
        scheduleBuild(binding, false)
      }
    }
  }

  function buildFailed(binding: Binding, error: unknown, attempted = activation.current()): void {
    const diagnostic = describeError(error)
    const replacement = replacements.get(binding.id)
    if (replacement?.binding === binding) {
      replacement.original.diagnostics = [diagnostic]
      dropReplacement(binding.id, diagnostic.message)
    } else {
      binding.diagnostics = [diagnostic]
      if (error instanceof GraphPlanError) {
        const keys = error.importChain?.slice(1).filter(isSourceImportKey) ?? []
        const claim =
          error.importChain?.length === 1 &&
          error.dependentBindingIds.some((id) => id !== binding.id)
            ? error.moduleId
            : undefined
        if (keys.length || claim) {
          const overlays = new Map(attempted.plan.modules.map((module) => [module.id, module]))
          const fingerprint = claim
            ? [...error.dependentBindingIds].sort().join(',')
            : blockFingerprint(binding, { keys }, overlays)
          blocked.set(binding, { keys, claim, fingerprint })
        }
      }
      settle(binding, diagnostic.message)
      retryBlockedBindings()
    }
  }

  function watchFailed(binding: Binding, error: unknown): void {
    if (error instanceof LocalModuleRootLostError) {
      recovery.revokeRoot(binding.grant, error)
    } else if (replacements.get(binding.id)?.binding === binding) {
      buildFailed(binding, error)
    } else {
      recovery.revokeBinding(binding, describeError(error))
    }
  }

  function scheduleBuild(
    binding: Binding,
    immediate: boolean,
    scanned?: LocalModuleSelection
  ): void {
    if (closed() || !registered(binding) || binding.paused || binding.revoked) {
      return
    }
    blocked.delete(binding)
    const sourceEpoch = binding.epoch
    const sequence = ++binding.sequence
    binding.pending = true
    clearTimeout(binding.timer)
    const run = () => {
      binding.timer = undefined
      void buildBinding(binding, sourceEpoch, sequence, scanned)
    }
    if (immediate) {
      run()
    } else {
      binding.timer = setTimeout(run, SAVE_COALESCE_MS)
    }
  }

  async function buildBinding(
    binding: Binding,
    sourceEpoch: number,
    sequence: number,
    scanned: LocalModuleSelection | undefined
  ): Promise<void> {
    const grant = binding.grant
    const current = () =>
      !closed() &&
      enabled() &&
      registered(binding) &&
      binding.epoch === sourceEpoch &&
      binding.sequence === sequence
    while (current()) {
      const base = activation.current()
      let attempted = base
      const started = performance.now()
      try {
        const scope = scanned ?? (await rescan(grant.scope))
        scanned = undefined
        if (!current()) {
          return
        }
        const ids = matchIds(scope)
        checkOverlap(bindingConflicts(registrations(), ids, binding.id), `binding ${binding.id}`)
        binding.ids = ids
        const sources = await readSources(scope)
        if (!current()) {
          return
        }
        const input = {
          bindingId: binding.id,
          epoch: sourceEpoch,
          sequence,
          baseRevision: base.snapshot.revision,
          sources
        }
        const build = await host().build(input, grant.scope.root, binding.watchId)
        if (!current()) {
          return
        }
        validateBuild(input, build)
        binding.compileMs = performance.now() - started
        const latest = await rescan(scope)
        if (!current()) {
          return
        }
        if (!sameScannedFiles(scope, latest)) {
          sequence = ++binding.sequence
          scanned = latest
          continue
        }
        const version = { grant, build, ids }
        const outcome = await recovery.transact(current, (valid) => {
          attempted = activation.current()
          return commitBuild(binding, base, version, valid)
        })
        if (outcome !== 'recompile' || !current()) {
          return
        }
        sequence = ++binding.sequence
      } catch (error) {
        if (!current()) {
          return
        }
        try {
          if (error instanceof LocalModuleRootLostError) {
            throw error
          }
          await verifyLocalModuleRoot(grant.scope)
        } catch (loss) {
          if (current()) {
            recovery.revokeRoot(grant, loss)
          }
          return
        }
        if (current()) {
          buildFailed(binding, error, attempted)
        }
        return
      }
    }
  }

  return {
    watch,
    watchFailed,
    scheduleBuild,
    retryBlockedBindings,
    clearBlocked(binding: Binding) {
      blocked.delete(binding)
    }
  }
}

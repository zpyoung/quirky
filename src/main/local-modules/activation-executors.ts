import type {
  LocalModuleActivationAction,
  LocalModuleActivationGroup,
  LocalModuleActivationPlan,
  LocalModuleWindowEntry
} from '../../shared/local-modules/activation-plan'
import type { LocalModuleBuild } from '../../shared/local-modules/artifacts'

/**
 * What an executor receives for one approved plan. `isCurrent` turns false as soon as the plan is
 * stale, superseded or the coordinator closes; executors must stop before any irreversible step.
 */
export type ActivationExecution = {
  plan: LocalModuleActivationPlan
  groups: readonly LocalModuleActivationGroup[]
  builds: ReadonlyMap<string, LocalModuleBuild>
  isCurrent: () => boolean
  /**
   * Publishes the planned versions as the next live revision. `remount` names modules whose
   * identity may reset; `bootEntries` admits approved protected overlays for those entries' next
   * boot. Routes that never touch the live graph, such as an isolated build, do not call it.
   */
  commit: ActivationCommit
}

export type ActivationCommitOptions = {
  remount?: string[]
  bootEntries?: LocalModuleWindowEntry[]
}

/** Executors either finish or explain why the route was refused; a refusal leaves live code untouched. */
export type ActivationOutcome =
  | {
      ok: true
      revision?: number
      /** False once the committed versions are no longer live, such as after a window quarantined them. */
      live?: () => boolean
      /**
       * Puts only the candidate binding back on the version, staged plan and boot approvals it had
       * before this commit, as a boot of the same entries. Resolves the restored revision, or
       * undefined when the binding moved on and there is nothing to restore.
       */
      restore?: (reason: string) => Promise<number | undefined>
    }
  | { ok: false; reason: string }

export type ActivationCommit = (options?: ActivationCommitOptions) => Promise<ActivationOutcome>

export type ActivationExecutor = (execution: ActivationExecution) => Promise<ActivationOutcome>

/** Routes beyond the in-place refresh. A route without an executor is reported as unavailable. */
export type ActivationExecutors = Partial<
  Record<Exclude<LocalModuleActivationAction, 'refresh' | 'blocked'>, ActivationExecutor>
>

/** Asks the human, natively, for the consent a plan lists. Never satisfied by a CLI or renderer. */
export type ActivationConsent = (plan: LocalModuleActivationPlan) => Promise<boolean>

/** Asks each affected window whether the plan can proceed without losing unsaved work. */
export type ActivationSafetyCheck = (plan: LocalModuleActivationPlan) => Promise<string[]>

export function unavailableRoute(action: LocalModuleActivationAction): ActivationOutcome {
  return {
    ok: false,
    reason: `This installed build cannot ${describeAction(action)} yet; keep the current version.`
  }
}

export function describeAction(action: LocalModuleActivationAction): string {
  switch (action) {
    case 'refresh':
      return 'refresh in place'
    case 'remount':
      return 'remount the affected views'
    case 'replace-service':
      return 'replace the affected service'
    case 'reload-windows':
      return 'reload the affected windows'
    case 'isolated-build':
      return 'open an isolated build'
    case 'blocked':
      return 'apply this change'
  }
}

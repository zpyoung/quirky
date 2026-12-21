import type {
  LocalModuleActivationPlan,
  LocalModuleWindowEntry
} from '../../shared/local-modules/activation-plan'
import type { LocalModuleWindowStatus } from '../../shared/local-modules/control'
import type { ActivationExecutor, ActivationSafetyCheck } from './activation-executors'
import type { LocalModuleTransitionScope } from './transition'

const DEFAULT_ACK_TIMEOUT_MS = 20_000
const DEFAULT_POLL_MS = 100

export type WindowSafetyCheckDeps = {
  /** Connected local-module documents; `id` is the web contents id every other dep takes. */
  windowStatus(): LocalModuleWindowStatus[]
  /** Asks those windows what unsaved work they hold. Empty means nothing blocks; never throws. */
  inspect(windowIds: readonly number[], scope?: LocalModuleTransitionScope): Promise<string[]>
}

export type BootFailure = { windowId: number; revision: number; error: string }

export type BootObservation = {
  /** Failures in arrival order, so the first one explains the attempt. */
  failures(): readonly BootFailure[]
  dispose(): void
}

type Confirmation = { failed: number[]; error?: string }

export type GuardedBootDeps = {
  windowStatus(): LocalModuleWindowStatus[]
  /**
   * Checkpoints recoverable state in the windows and holds their input. Rejects with the blockers
   * if any window cannot release state. The returned release is called once, after the reload.
   */
  checkpoint(windowIds: readonly number[]): Promise<() => void>
  /**
   * Reloads exactly these windows through the path mode switching uses, so the bootstrap selects
   * the committed candidate before app code runs. Rejects if a window vetoes the unload.
   */
  reload(windowIds: readonly number[]): Promise<void>
  /** False once a window has closed; a closed window is not waited for. */
  isWindowOpen(windowId: number): boolean
  /**
   * Watches these windows' authenticated acknowledgements until `dispose`. A failure it reports is
   * withheld from ordinary recovery, so the attempt can restore only its own candidate.
   */
  observe(windowIds: readonly number[]): BootObservation
  /**
   * Loads the installed renderer in these windows without overriding an unload veto, and clears
   * every binding. Called at most once per attempt, after the restore could not start them.
   */
  recover(windowIds: readonly number[]): void
  /** Defaults to 20 seconds. */
  ackTimeoutMs?: number
  pollMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

function entriesFor(
  plan: LocalModuleActivationPlan,
  action: LocalModuleActivationPlan['action']
): Set<LocalModuleWindowEntry> {
  const matching = plan.groups.filter((group) => group.action === action)
  const groups = matching.length > 0 ? matching : plan.groups
  return new Set(groups.flatMap((group) => group.windows))
}

function affectedWindows(
  windows: readonly LocalModuleWindowStatus[],
  entries: ReadonlySet<LocalModuleWindowEntry>
): number[] {
  // a plan that names no entry cannot prove any window unaffected
  return windows
    .filter(({ entry }) => entries.size === 0 || (entry !== undefined && entries.has(entry)))
    .map(({ id }) => id)
}

/**
 * Safety gate for routes that reset window state. Remount keeps the document, so only unsaved
 * input blocks it; reload-windows needs the full mode-switch checklist. Returns blocker messages.
 */
export function createWindowSafetyCheck({
  windowStatus,
  inspect
}: WindowSafetyCheckDeps): ActivationSafetyCheck {
  return async (plan) => {
    if (plan.action !== 'remount' && plan.action !== 'reload-windows') {
      return []
    }
    const ids = affectedWindows(windowStatus(), entriesFor(plan, plan.action))
    if (ids.length === 0) {
      return []
    }
    return inspect(ids, plan.action === 'remount' ? 'drafts' : undefined)
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Executor for `reload-windows`. Checkpoints the affected windows, publishes the revision with
 * boot entries, reloads only those windows and waits for each to report the revision active.
 * On failure it puts only the candidate binding back on its previous version, reloads those
 * windows onto it once, and loads the installed renderer in any that still cannot start. A
 * refusal before the commit leaves the live graph untouched.
 */
export function createGuardedBootExecutor(deps: GuardedBootDeps): ActivationExecutor {
  const timeoutMs = deps.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))

  async function unconfirmed(
    windowIds: readonly number[],
    revision: number,
    observation: BootObservation
  ): Promise<Confirmation> {
    const deadline = now() + timeoutMs
    let waiting = [...windowIds]
    for (;;) {
      const failure = observation
        .failures()
        .find(({ windowId, revision: failed }) => failed >= revision && waiting.includes(windowId))
      const status = deps.windowStatus()
      waiting = waiting.filter((id) => {
        if (!deps.isWindowOpen(id)) {
          return false
        }
        const window = status.find((candidate) => candidate.id === id)
        return !window || window.error !== undefined || (window.activeRevision ?? -1) < revision
      })
      const statusError = status.find(({ id, error }) => waiting.includes(id) && error)?.error
      const error = failure?.error ?? statusError
      if (waiting.length === 0) {
        return { failed: [] }
      }
      if (error !== undefined) {
        return { failed: waiting, error }
      }
      if (now() >= deadline) {
        return {
          failed: waiting,
          error: 'A reloaded window did not start on the new code in time.'
        }
      }
      await sleep(pollMs)
    }
  }

  async function start(
    windowIds: readonly number[],
    revision: number,
    observation: BootObservation
  ): Promise<Confirmation> {
    try {
      await deps.reload(windowIds)
    } catch (error) {
      return { failed: [...windowIds], error: message(error) }
    }
    return unconfirmed(windowIds, revision, observation)
  }

  async function recoverCandidate(
    windowIds: readonly number[],
    failure: Confirmation,
    restore: ((reason: string) => Promise<number | undefined>) | undefined,
    observation: BootObservation
  ): Promise<{ ok: false; reason: string }> {
    const first = failure.error ?? 'A reloaded window could not start the new code.'
    console.warn(`[local modules] window boot failed: ${first}`)
    let restored: number | undefined
    try {
      restored = await restore?.(first)
    } catch (error) {
      console.warn(`[local modules] could not restore the previous version: ${message(error)}`)
    }
    // every window that ran or tried the candidate restarts once on the restored version
    const retry = restored === undefined ? failure : await start(windowIds, restored, observation)
    if (retry.failed.length === 0) {
      return { ok: false, reason: `${first} The previous version was restored.` }
    }
    if (retry !== failure) {
      console.warn(`[local modules] the restored version did not start: ${retry.error ?? ''}`)
    }
    deps.recover(retry.failed)
    return {
      ok: false,
      reason: `${first} Local module bindings were cleared and the previous version was restored as the installed renderer.`
    }
  }

  return async ({ plan, isCurrent, commit }) => {
    const stale = 'The plan changed before the windows were reloaded; review the current plan.'
    if (!isCurrent()) {
      return { ok: false, reason: stale }
    }
    const windowIds = affectedWindows(deps.windowStatus(), entriesFor(plan, 'reload-windows'))
    if (windowIds.length === 0) {
      return { ok: false, reason: 'No open window runs the affected entries.' }
    }
    const release = await deps.checkpoint(windowIds).catch((error: unknown) => error)
    if (typeof release !== 'function') {
      return { ok: false, reason: message(release) }
    }
    const observation = deps.observe(windowIds)
    try {
      if (!isCurrent()) {
        return { ok: false, reason: stale }
      }
      const entries = [...entriesFor(plan, 'reload-windows')]
      const committed = await commit({ bootEntries: entries.length > 0 ? entries : undefined })
      if (!committed.ok) {
        return committed
      }
      const outcome =
        committed.revision === undefined
          ? {
              failed: windowIds,
              error:
                'The new revision was not reported, so the reloaded windows could not be verified.'
            }
          : await start(windowIds, committed.revision, observation)
      if (outcome.failed.length > 0) {
        return await recoverCandidate(windowIds, outcome, committed.restore, observation)
      }
      if (committed.live?.() === false) {
        // the windows confirmed a newer revision that no longer carries the approved candidate
        return {
          ok: false,
          reason: 'A window rejected the new code, so the previous version was restored.'
        }
      }
      return { ok: true, revision: committed.revision }
    } finally {
      observation.dispose()
      release()
    }
  }
}

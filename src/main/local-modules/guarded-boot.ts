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
  /** Revokes the candidate behind these bindings so the live graph returns to the last good one. */
  rollback(bindingIds: readonly string[]): Promise<void>
  /** Returns one window to a working document, loading the stock renderer if it must. Called at most once per window. */
  recover(windowId: number): void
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

/**
 * Executor for `reload-windows`. Checkpoints the affected windows, publishes the revision with
 * boot entries, reloads only those windows and waits for each to report the revision active.
 * On failure it revokes the candidate and recovers each unconfirmed window once, never reloading
 * again. A refusal before the commit leaves the live graph untouched.
 */
export function createGuardedBootExecutor(deps: GuardedBootDeps): ActivationExecutor {
  const timeoutMs = deps.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))

  async function unconfirmed(windowIds: readonly number[], revision: number): Promise<number[]> {
    const deadline = now() + timeoutMs
    let waiting = [...windowIds]
    for (;;) {
      const status = deps.windowStatus()
      waiting = waiting.filter((id) => {
        if (!deps.isWindowOpen(id)) {
          return false
        }
        const window = status.find((candidate) => candidate.id === id)
        return !window || window.error !== undefined || (window.activeRevision ?? -1) < revision
      })
      const failed = waiting.filter((id) => status.find((window) => window.id === id)?.error)
      if (waiting.length === 0) {
        return []
      }
      if (failed.length > 0 || now() >= deadline) {
        return waiting
      }
      await sleep(pollMs)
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
      return { ok: false, reason: release instanceof Error ? release.message : String(release) }
    }
    try {
      if (!isCurrent()) {
        return { ok: false, reason: stale }
      }
      const entries = [...entriesFor(plan, 'reload-windows')]
      const committed = await commit({ bootEntries: entries.length > 0 ? entries : undefined })
      if (!committed.ok) {
        return committed
      }
      const revision = committed.revision
      const bindingIds = plan.sources.map(({ bindingId }) => bindingId)
      let failed: number[]
      let reason: string
      if (revision === undefined) {
        failed = windowIds
        reason = 'The new revision was not reported, so the reloaded windows could not be verified.'
      } else {
        try {
          await deps.reload(windowIds)
          failed = await unconfirmed(windowIds, revision)
          reason =
            'A reloaded window did not start on the new code in time; the previous version was restored.'
        } catch (error) {
          failed = windowIds
          reason = `${error instanceof Error ? error.message : String(error)} The previous version was restored.`
        }
      }
      if (failed.length === 0) {
        if (committed.live?.() === false) {
          // the windows confirmed a newer revision that no longer carries the approved candidate
          return {
            ok: false,
            reason: 'A window rejected the new code, so the previous version was restored.'
          }
        }
        return { ok: true, revision }
      }
      await deps.rollback(bindingIds).catch(() => undefined)
      for (const id of failed) {
        try {
          deps.recover(id)
        } catch {
          // recovery of one window must not stop the others
        }
      }
      return { ok: false, reason }
    } finally {
      release()
    }
  }
}

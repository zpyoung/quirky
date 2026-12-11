import type {
  BrowserGuestIdleDiscardRequest,
  BrowserGuestIdleDiscardToken,
  BrowserGuestVisibilityReport
} from '../../shared/browser-guest-discard-protection'
import {
  readBrowserMemorySaverPolicy,
  type BrowserMemorySaverPolicy
} from '../../shared/browser-memory-saver'
import type { SystemMemoryLevel } from '../memory/system-memory-pressure'

// A refused page, or one that never answered, is looked at again after this long.
export const IDLE_DISCARD_RETRY_MS = 30 * 60_000
const REQUEST_REPLY_TIMEOUT_MS = 20_000
const MAX_PENDING_REQUESTS = 4
// Under critical memory pressure a page hidden this long goes before its Memory Saver hours are up.
export const URGENT_HIDDEN_MS = 10 * 60_000
const PRESSURE_CHECK_MS = 60_000

type IdleEpisode = {
  rendererId: number
  guestId: number
  generation: number
  visible: boolean | null
  hiddenAt: number | null
  notBefore: number
  attempt: number
  urgent: boolean
  urgentRefused: boolean
  pending: boolean
  send: (request: BrowserGuestIdleDiscardRequest) => void
}

export type BrowserPageIdleDiscardSources = {
  now: () => number
  awake: () => boolean
  memoryLevel: () => SystemMemoryLevel
  /** The main-process half of the protection check; the renderer vetoes the rest. */
  canFree: (browserPageId: string, guestId: number) => boolean
}

/** Main owns the deadlines: it learns each page's visibility from its pane and asks the pane to free it. */
export function createBrowserPageIdleDiscard(sources: BrowserPageIdleDiscardSources) {
  const pages = new Map<string, IdleEpisode>()
  const replyTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let policy = readBrowserMemorySaverPolicy(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let pressureTimer: ReturnType<typeof setInterval> | undefined

  const isWaiting = (episode: IdleEpisode): episode is IdleEpisode & { hiddenAt: number } =>
    episode.visible === false && episode.hiddenAt !== null && !episode.pending
  const dueAt = (episode: IdleEpisode & { hiddenAt: number }): number =>
    Math.max(episode.hiddenAt + policy.idleMs, episode.notBefore)
  const pendingCount = (): number => {
    let count = 0
    for (const episode of pages.values()) {
      count += episode.pending ? 1 : 0
    }
    return count
  }
  const clearReplyTimer = (pageId: string): void => {
    clearTimeout(replyTimers.get(pageId))
    replyTimers.delete(pageId)
  }
  const settle = (pageId: string, episode: IdleEpisode, refused: boolean): void => {
    clearReplyTimer(pageId)
    const wasUrgent = episode.urgent
    episode.pending = false
    episode.urgent = false
    if (!refused) {
      return
    }
    if (wasUrgent) {
      // The page keeps its normal Memory Saver deadline.
      episode.urgentRefused = true
    } else {
      episode.notBefore = sources.now() + IDLE_DISCARD_RETRY_MS
    }
  }
  const dispatch = (pageId: string, episode: IdleEpisode, urgent: boolean): void => {
    episode.pending = true
    episode.urgent = urgent
    episode.attempt += 1
    const attempt = episode.attempt
    const reply = setTimeout(() => {
      if (pages.get(pageId) === episode && episode.pending && episode.attempt === attempt) {
        settle(pageId, episode, true)
        schedule()
      }
    }, REQUEST_REPLY_TIMEOUT_MS)
    reply.unref?.()
    replyTimers.set(pageId, reply)
    try {
      episode.send({
        browserPageId: pageId,
        webContentsId: episode.guestId,
        generation: episode.generation,
        visible: false,
        policyToken: { rendererId: episode.rendererId, generation: episode.generation, attempt }
      })
    } catch {
      settle(pageId, episode, true)
    }
  }
  const pump = (): void => {
    timer = undefined
    if (policy.enabled && sources.awake()) {
      const now = sources.now()
      for (const [pageId, episode] of pages) {
        if (pendingCount() >= MAX_PENDING_REQUESTS) {
          break
        }
        if (!isWaiting(episode) || dueAt(episode) > now) {
          continue
        }
        if (sources.canFree(pageId, episode.guestId)) {
          dispatch(pageId, episode, false)
        } else {
          episode.notBefore = now + IDLE_DISCARD_RETRY_MS
        }
      }
    }
    schedule()
  }
  const checkPressure = (): void => {
    if (!policy.enabled || !sources.awake() || pendingCount() > 0) {
      return
    }
    let oldest: [string, IdleEpisode & { hiddenAt: number }] | undefined
    for (const [pageId, episode] of pages) {
      if (
        isWaiting(episode) &&
        !episode.urgentRefused &&
        (!oldest || episode.hiddenAt < oldest[1].hiddenAt)
      ) {
        oldest = [pageId, episode]
      }
    }
    // The memory level is read last so healthy memory costs one comparison per check.
    if (
      !oldest ||
      oldest[1].hiddenAt + URGENT_HIDDEN_MS > sources.now() ||
      sources.memoryLevel() !== 'critical'
    ) {
      return
    }
    if (sources.canFree(oldest[0], oldest[1].guestId)) {
      dispatch(oldest[0], oldest[1], true)
      schedule()
    } else {
      oldest[1].urgentRefused = true
    }
  }
  function schedule(): void {
    clearTimeout(timer)
    timer = undefined
    let next = Number.POSITIVE_INFINITY
    let hidden = 0
    for (const episode of pages.values()) {
      if (isWaiting(episode)) {
        hidden += 1
        next = Math.min(next, dueAt(episode))
      }
    }
    const watchPressure = policy.enabled && hidden > 0
    if (watchPressure && pressureTimer === undefined) {
      pressureTimer = setInterval(checkPressure, PRESSURE_CHECK_MS)
      pressureTimer.unref?.()
    } else if (!watchPressure && pressureTimer !== undefined) {
      clearInterval(pressureTimer)
      pressureTimer = undefined
    }
    if (
      !Number.isFinite(next) ||
      !policy.enabled ||
      !sources.awake() ||
      pendingCount() >= MAX_PENDING_REQUESTS
    ) {
      return
    }
    timer = setTimeout(pump, Math.max(1_000, next - sources.now()))
    timer.unref?.()
  }
  const matches = (
    pageId: string,
    guestId: number,
    token: BrowserGuestIdleDiscardToken
  ): IdleEpisode | undefined => {
    const episode = pages.get(pageId)
    return episode &&
      episode.pending &&
      episode.guestId === guestId &&
      episode.rendererId === token.rendererId &&
      episode.generation === token.generation &&
      episode.attempt === token.attempt
      ? episode
      : undefined
  }

  return {
    /** Returns whether the report changed what main knows. */
    report(
      report: BrowserGuestVisibilityReport,
      rendererId: number,
      send: IdleEpisode['send']
    ): boolean {
      const previous = pages.get(report.browserPageId)
      const sameGuest =
        previous?.rendererId === rendererId && previous.guestId === report.webContentsId
      if (previous && sameGuest && report.generation < previous.generation) {
        return false
      }
      if (
        previous &&
        sameGuest &&
        previous.generation === report.generation &&
        previous.visible === report.visible
      ) {
        return false
      }
      const visible = report.visible
      const keepsEpisode = sameGuest && previous?.visible === visible
      clearReplyTimer(report.browserPageId)
      pages.set(report.browserPageId, {
        rendererId,
        guestId: report.webContentsId,
        generation: report.generation,
        visible,
        hiddenAt: keepsEpisode
          ? (previous?.hiddenAt ?? null)
          : visible === false
            ? sources.now()
            : null,
        notBefore: keepsEpisode ? (previous?.notBefore ?? 0) : 0,
        attempt: previous?.attempt ?? 0,
        urgent: false,
        urgentRefused: keepsEpisode && previous?.urgentRefused === true,
        pending: false,
        send
      })
      schedule()
      return true
    },
    refuse(pageId: string, guestId: number, token: BrowserGuestIdleDiscardToken): void {
      const episode = matches(pageId, guestId, token)
      if (episode) {
        settle(pageId, episode, true)
        schedule()
      }
    },
    accept(request: BrowserGuestIdleDiscardRequest, commit: () => boolean): boolean {
      const { browserPageId, webContentsId, policyToken } = request
      const episode = matches(browserPageId, webContentsId, policyToken)
      if (!episode || !policy.enabled || !sources.awake()) {
        return false
      }
      if (!sources.canFree(browserPageId, webContentsId) || !commit()) {
        settle(browserPageId, episode, true)
        schedule()
        return false
      }
      clearReplyTimer(browserPageId)
      pages.delete(browserPageId)
      schedule()
      return true
    },
    /** The page's guest is gone, whether it was freed or its tab closed. */
    close(pageId: string, guestId?: number): void {
      if (guestId !== undefined && pages.get(pageId)?.guestId !== guestId) {
        return
      }
      clearReplyTimer(pageId)
      pages.delete(pageId)
      schedule()
    },
    getVisibility(pageId: string): boolean | null {
      return pages.get(pageId)?.visible ?? null
    },
    configure(next: BrowserMemorySaverPolicy): void {
      policy = next
      schedule()
    },
    /** The Mac woke: deadlines that fell due while it slept are looked at again. */
    wake: schedule,
    dispose(): void {
      clearTimeout(timer)
      clearInterval(pressureTimer)
      for (const reply of replyTimers.values()) {
        clearTimeout(reply)
      }
      replyTimers.clear()
      pages.clear()
    }
  }
}

export type BrowserPageIdleDiscard = ReturnType<typeof createBrowserPageIdleDiscard>

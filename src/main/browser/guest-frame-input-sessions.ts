import type { WebContents } from 'electron'
import { withTimeout } from '../../shared/promise-timeout-fallback'

// Why: Quirky attaches its own CDP sessions to a guest's cross-site frames to deliver agent input
// there (see guest-focused-frame-route.ts). This file owns those sessions: one per frame target,
// adopted even when the attach answers late, and hidden from the agent's CDP client.

export type GuestSessionCdpSender = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string
) => Promise<unknown>
export type GuestFrameTarget = Pick<WebContents, 'id'> & Partial<Pick<WebContents, 'mainFrame'>>
export type CrossSiteFrameTargets = ReadonlyMap<string, string | null>

// Why: a page paused in a debugger or blocked on a dialog never answers; input must not wait on it.
const PAGE_PROBE_TIMEOUT_MS = 500
// Why: the target list changes only when frames come and go; one lookup serves a burst of keys.
const TARGET_LIST_TTL_MS = 1_000
const PAGE_SESSION_ATTACH_TIMEOUT_MS = 8_000
const PAGE_SESSION_ATTACH_TIMED_OUT = Symbol('page-session-attach-timed-out')

type FrameSessions = {
  sessionIdByTargetId: Map<string, string>
  ownedSessionIds: Set<string>
  emulatedSessionIds: Set<string>
  attachByTargetId: Map<string, Promise<string | null>>
  pendingPageAttaches: Map<string, number>
  crossSiteTargets: { ids: CrossSiteFrameTargets; at: number } | null
}

const frameSessionsByGuest = new WeakMap<GuestFrameTarget, FrameSessions>()

function frameSessionsFor(webContents: GuestFrameTarget): FrameSessions {
  let sessions = frameSessionsByGuest.get(webContents)
  if (!sessions) {
    sessions = {
      sessionIdByTargetId: new Map(),
      ownedSessionIds: new Set(),
      emulatedSessionIds: new Set(),
      attachByTargetId: new Map(),
      pendingPageAttaches: new Map(),
      crossSiteTargets: null
    }
    frameSessionsByGuest.set(webContents, sessions)
  }
  return sessions
}

export function readRecord(value: unknown, key: string): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || !(key in value)) {
    return null
  }
  const field: unknown = Object.getOwnPropertyDescriptor(value, key)?.value
  return field !== null && typeof field === 'object' && !Array.isArray(field)
    ? Object.fromEntries(Object.entries(field))
    : null
}

export function readString(value: Record<string, unknown> | null, key: string): string | null {
  const field = value?.[key]
  return typeof field === 'string' ? field : null
}

export type Settled<T> = { outcome: 'ok'; value: T } | { outcome: 'failed' | 'timeout' }

/** Settles a page request within the probe timeout, telling a rejection from a slow page. */
export async function settle<T>(request: Promise<T>): Promise<Settled<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request.then(
        (value): Settled<T> => ({ outcome: 'ok', value }),
        (): Settled<T> => ({ outcome: 'failed' })
      ),
      new Promise<Settled<T>>((resolve) => {
        timer = setTimeout(() => resolve({ outcome: 'timeout' }), PAGE_PROBE_TIMEOUT_MS)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Resolves to `fallback` when the page rejects or does not answer within the probe timeout. */
export async function settleWithin<T>(request: Promise<T>, fallback: T): Promise<T> {
  const settled = await settle(request)
  return settled.outcome === 'ok' ? settled.value : fallback
}

/**
 * True for debugger traffic that belongs to Quirky's own frame sessions; the CDP proxy keeps it
 * from the agent's client, which never asked for those sessions.
 */
export function isQuirkyFrameSessionTraffic(
  webContents: WebContents,
  method: string,
  params: Record<string, unknown> | undefined,
  sessionId: string | undefined
): boolean {
  const sessions = frameSessionsByGuest.get(webContents)
  if (!sessions) {
    return false
  }
  if (sessionId && sessions.ownedSessionIds.has(sessionId)) {
    return true
  }
  if (method !== 'Target.attachedToTarget' && method !== 'Target.detachedFromTarget') {
    return false
  }
  const eventSessionId = readString(params ?? null, 'sessionId')
  const targetId = readString(readRecord(params, 'targetInfo'), 'targetId')
  const owned = eventSessionId !== null && sessions.ownedSessionIds.has(eventSessionId)
  if (method === 'Target.detachedFromTarget' && eventSessionId) {
    forgetFrameSession(webContents, eventSessionId)
    sessions.ownedSessionIds.delete(eventSessionId)
  }
  // Why: Chromium reports Quirky's attach before answering it, while the attach is still in flight.
  return (
    owned ||
    (targetId !== null &&
      (sessions.attachByTargetId.has(targetId) || sessions.pendingPageAttaches.has(targetId)))
  )
}

export function forgetFrameSession(webContents: GuestFrameTarget, sessionId: string): void {
  const sessions = frameSessionsFor(webContents)
  sessions.emulatedSessionIds.delete(sessionId)
  for (const [targetId, cached] of sessions.sessionIdByTargetId) {
    if (cached === sessionId) {
      sessions.sessionIdByTargetId.delete(targetId)
    }
  }
}

export function forgetGuestFrameSessions(webContents: GuestFrameTarget): void {
  frameSessionsByGuest.delete(webContents)
}

/** Quirky's session on a frame target; concurrent callers share one attach, and a late one is kept. */
export async function frameSessionFor(
  webContents: GuestFrameTarget,
  send: GuestSessionCdpSender,
  targetId: string
): Promise<string | null> {
  const sessions = frameSessionsFor(webContents)
  const cached = sessions.sessionIdByTargetId.get(targetId)
  if (cached) {
    return cached
  }
  let attach = sessions.attachByTargetId.get(targetId)
  if (!attach) {
    attach = send('Target.attachToTarget', { targetId, flatten: true })
      .then((attached) => {
        const sessionId = readString(
          attached !== null && typeof attached === 'object'
            ? Object.fromEntries(Object.entries(attached))
            : null,
          'sessionId'
        )
        if (sessionId) {
          // Why: owned even if this caller gave up waiting, so its events stay hidden.
          sessions.ownedSessionIds.add(sessionId)
          sessions.sessionIdByTargetId.set(targetId, sessionId)
        }
        return sessionId
      })
      .catch(() => null)
      .finally(() => sessions.attachByTargetId.delete(targetId))
    sessions.attachByTargetId.set(targetId, attach)
  }
  return await settleWithin(attach, null)
}

function cachedCrossSiteFrameTargets(sessions: FrameSessions): CrossSiteFrameTargets | undefined {
  const cache = sessions.crossSiteTargets
  return cache && Date.now() - cache.at < TARGET_LIST_TTL_MS ? cache.ids : undefined
}

export async function crossSiteFrameTargets(
  webContents: GuestFrameTarget,
  send: GuestSessionCdpSender,
  { refresh }: { refresh: boolean }
): Promise<CrossSiteFrameTargets> {
  const sessions = frameSessionsFor(webContents)
  const cached = refresh ? undefined : cachedCrossSiteFrameTargets(sessions)
  if (cached) {
    return cached
  }
  const response = await settleWithin(
    send('Target.getTargets', { filter: [{ type: 'iframe' }] }),
    null
  )
  const infos =
    response !== null && typeof response === 'object' && 'targetInfos' in response
      ? Object.getOwnPropertyDescriptor(response, 'targetInfos')?.value
      : null
  const ids = new Map<string, string | null>()
  if (!Array.isArray(infos)) {
    return ids
  }
  for (const info of infos) {
    if (
      info !== null &&
      typeof info === 'object' &&
      info.type === 'iframe' &&
      typeof info.targetId === 'string'
    ) {
      ids.set(info.targetId, typeof info.parentFrameId === 'string' ? info.parentFrameId : null)
    }
  }
  for (const [targetId, sessionId] of sessions.sessionIdByTargetId) {
    if (!ids.has(targetId)) {
      sessions.sessionIdByTargetId.delete(targetId)
      sessions.emulatedSessionIds.delete(sessionId)
    }
  }
  sessions.crossSiteTargets = { ids, at: Date.now() }
  return ids
}

export async function isCrossSiteFrameTarget(
  webContents: GuestFrameTarget,
  send: GuestSessionCdpSender,
  frameId: string
): Promise<boolean> {
  return (
    cachedCrossSiteFrameTargets(frameSessionsFor(webContents))?.has(frameId) === true ||
    (await crossSiteFrameTargets(webContents, send, { refresh: true })).has(frameId)
  )
}

/** Sends input on a frame session with focus emulation on, enabled once per session. */
export async function sendFrameSessionInput(
  webContents: GuestFrameTarget,
  send: GuestSessionCdpSender,
  sessionId: string,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const sessions = frameSessionsFor(webContents)
  if (!sessions.emulatedSessionIds.has(sessionId)) {
    // Why: editors that check document.hasFocus() need it. Retried once and recorded only on
    // success; input is sent either way, as a frame failing twice is navigating and loses it anyway.
    const enable = (): Promise<boolean> =>
      send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).then(
        () => true,
        () => false
      )
    if ((await enable()) || (await enable())) {
      sessions.emulatedSessionIds.add(sessionId)
    }
  }
  return await send(method, params, sessionId)
}

export async function attachQuirkyPageSession(
  webContents: WebContents,
  send: GuestSessionCdpSender
): Promise<string> {
  const info = await withTimeout(
    send('Target.getTargetInfo', {}),
    PAGE_SESSION_ATTACH_TIMEOUT_MS,
    null
  )
  const targetId = readString(readRecord(info, 'targetInfo'), 'targetId')
  if (!targetId) {
    throw new Error('The page has no CDP target.')
  }
  const sessions = frameSessionsFor(webContents)
  // Chromium emits the attach event before answering the command.
  sessions.pendingPageAttaches.set(targetId, (sessions.pendingPageAttaches.get(targetId) ?? 0) + 1)
  const attaching = send('Target.attachToTarget', { targetId, flatten: true })
    .then((result) => {
      const sessionId = readString(
        result !== null && typeof result === 'object'
          ? Object.fromEntries(Object.entries(result))
          : null,
        'sessionId'
      )
      if (sessionId) {
        sessions.ownedSessionIds.add(sessionId)
      }
      return sessionId
    })
    .catch(() => null)
    .finally(() => {
      const count = sessions.pendingPageAttaches.get(targetId) ?? 0
      if (count <= 1) {
        sessions.pendingPageAttaches.delete(targetId)
      } else {
        sessions.pendingPageAttaches.set(targetId, count - 1)
      }
    })
  const sessionId = await withTimeout<string | null | typeof PAGE_SESSION_ATTACH_TIMED_OUT>(
    attaching,
    PAGE_SESSION_ATTACH_TIMEOUT_MS,
    PAGE_SESSION_ATTACH_TIMED_OUT
  )
  if (sessionId === PAGE_SESSION_ATTACH_TIMED_OUT) {
    void attaching.then((late) => {
      if (late) {
        return detachQuirkyPageSession(webContents, send, late)
      }
      return undefined
    })
    throw new Error('Timed out opening another CDP session for the page.')
  }
  if (!sessionId) {
    throw new Error('The page refused another CDP session.')
  }
  return sessionId
}

export function releaseQuirkyPageSession(webContents: WebContents, sessionId: string): void {
  frameSessionsByGuest.get(webContents)?.ownedSessionIds.delete(sessionId)
}

export async function detachQuirkyPageSession(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string
): Promise<void> {
  await send('Target.detachFromTarget', { sessionId }).catch(() => {})
  releaseQuirkyPageSession(webContents, sessionId)
}

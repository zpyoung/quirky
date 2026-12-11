/**
 * Electron never writes cookies without an expiry to a partition's cookie database, so sites that
 * sign in with one sign out on every restart. Quirky restores its tabs on launch, so it keeps each
 * partition's session cookies itself: sealed on disk, put back before the restored tabs load.
 */
import { session, type Cookie, type Session } from 'electron'
import {
  canSealSessionCookies,
  hasSessionCookieClearMarker,
  hasSessionCookieSnapshotFile,
  readSessionCookieSnapshot,
  removeSessionCookieClearMarker,
  removeSessionCookieSnapshot,
  sessionCookieSnapshotPath,
  writeSessionCookieClearMarker,
  writeSessionCookieSnapshot,
  type SavedSessionCookie
} from './browser-session-cookie-snapshot-file'
import { openCookieClearStore, readSessionCookieIdentities } from './browser-cookie-clear-store'

// Chromium commits its own cookie store about this often.
const SAVE_DELAY_MS = 30_000
// A sign-out or a user clear is written soon, so a crash cannot bring the cookie back.
const REMOVAL_SAVE_DELAY_MS = 1_000

type SessionCookieTracker = {
  partition: string
  filePath: string
  target: Session
  /** Settles once the saved file is read and put back; saves and the quit write wait on it. */
  restored: Promise<void>
  reading: boolean
  /** An unread file is left exactly as it is: nothing is saved over cookies we could not read. */
  fileUnread: boolean
  savedKey: string
  /** Saved cookies the jar refused; kept in every write until a site sets its own. */
  unrestored: SavedSessionCookie[]
  timer: ReturnType<typeof setTimeout> | null
  writes: Promise<void>
  stopListening: () => void
}

const trackers = new Map<string, SessionCookieTracker>()
let quitting = false

function scopeKey(cookie: SavedSessionCookie): string {
  return JSON.stringify([
    cookie.name,
    cookie.domain.replace(/^\./, '').toLowerCase(),
    cookie.path,
    cookie.hostOnly,
    cookie.partitionKey?.topLevelSite,
    cookie.partitionKey?.hasCrossSiteAncestor
  ])
}

function snapshotKey(cookies: readonly SavedSessionCookie[]): string {
  return JSON.stringify(
    cookies
      .map((cookie) => [
        scopeKey(cookie),
        cookie.value,
        cookie.sameSite,
        cookie.secure,
        cookie.httpOnly
      ])
      .sort((left, right) => (String(left[0]) < String(right[0]) ? -1 : 1))
  )
}

function isPersistentPartition(partition: string): boolean {
  return partition.startsWith('persist:')
}

async function readLiveSessionCookies(
  tracker: SessionCookieTracker
): Promise<SavedSessionCookie[]> {
  const live = await readSessionCookieIdentities(tracker.target)
  const liveKeys = new Set(live.map(scopeKey))
  // A site that set its own copy has settled the cookie the jar once refused.
  tracker.unrestored = tracker.unrestored.filter((cookie) => !liveKeys.has(scopeKey(cookie)))
  return [...live, ...tracker.unrestored]
}

function isCurrent(tracker: SessionCookieTracker): boolean {
  return trackers.get(tracker.partition) === tracker
}

function enqueueWrite<T>(tracker: SessionCookieTracker, write: () => Promise<T>): Promise<T> {
  const next = tracker.writes.then(write, write)
  tracker.writes = next.then(
    () => {},
    () => {}
  )
  return next
}

async function writeIfChanged(
  tracker: SessionCookieTracker,
  cookies: readonly SavedSessionCookie[]
): Promise<void> {
  const key = snapshotKey(cookies)
  if (key === tracker.savedKey || !isCurrent(tracker) || !(await canSealSessionCookies())) {
    return
  }
  if (await writeSessionCookieSnapshot(tracker.filePath, cookies, () => isCurrent(tracker))) {
    tracker.savedKey = key
  }
}

function canWrite(tracker: SessionCookieTracker): boolean {
  return !tracker.reading && !tracker.fileUnread && isCurrent(tracker)
}

async function save(tracker: SessionCookieTracker): Promise<void> {
  tracker.timer = null
  await tracker.restored
  if (quitting || !canWrite(tracker)) {
    return
  }
  try {
    await enqueueWrite(tracker, async () => {
      if (!quitting && canWrite(tracker)) {
        await writeIfChanged(tracker, await readLiveSessionCookies(tracker))
      }
    })
  } catch {
    console.warn('[browser-session-cookies] Save failed')
  }
}

function scheduleSave(tracker: SessionCookieTracker, delayMs: number): void {
  if (quitting || !isCurrent(tracker)) {
    return
  }
  // A pending slow save is pulled forward by a removal, never pushed back.
  if (tracker.timer) {
    if (delayMs >= SAVE_DELAY_MS) {
      return
    }
    clearTimeout(tracker.timer)
  }
  tracker.timer = setTimeout(() => void save(tracker), delayMs)
  tracker.timer.unref?.()
}

async function restoreCookies(
  tracker: SessionCookieTracker,
  saved: readonly SavedSessionCookie[]
): Promise<void> {
  if (!isCurrent(tracker)) {
    return
  }
  // A cookie the jar already holds is newer than the file: a restored tab or an import beat us to it.
  const partitioned = saved.some((cookie) => cookie.partitionKey)
  const present = new Set((await readSessionCookieIdentities(tracker.target, true)).map(scopeKey))
  const store = partitioned ? openCookieClearStore(tracker.target) : null
  try {
    for (const cookie of saved) {
      if (!isCurrent(tracker)) {
        return
      }
      if (present.has(scopeKey(cookie))) {
        continue
      }
      const url = `${cookie.secure ? 'https' : 'http'}://${cookie.domain.replace(/^\./, '')}${cookie.path}`
      try {
        if (store) {
          await store.writeCookieIdentity({ ...cookie, url })
          continue
        }
        await tracker.target.cookies.set({
          url,
          name: cookie.name,
          value: cookie.value,
          ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
          path: cookie.path,
          secure: cookie.secure,
          httpOnly: cookie.httpOnly,
          sameSite: cookie.sameSite
        })
      } catch {
        tracker.unrestored.push(cookie)
      }
    }
  } finally {
    store?.dispose()
  }
}

async function readAndRestore(tracker: SessionCookieTracker): Promise<void> {
  try {
    if (await hasSessionCookieClearMarker(tracker.filePath)) {
      if (await hasSessionCookieSnapshotFile(tracker.filePath)) {
        // A full clear ran while the snapshot was unread: honor the marker without deleting the file.
        tracker.fileUnread = true
        return
      }
      await removeSessionCookieClearMarker(tracker.filePath).catch(() => {})
    }
    const snapshot = await readSessionCookieSnapshot(tracker.filePath)
    if (snapshot === null) {
      tracker.fileUnread = true
      console.warn(
        '[browser-session-cookies] Could not read saved cookies for',
        tracker.partition,
        '- keeping the file'
      )
      return
    }
    tracker.savedKey = snapshotKey(snapshot)
    if (snapshot.length > 0) {
      await restoreCookies(tracker, snapshot)
    }
  } catch {
    // The file may still be fine; never replace it after a failed launch restore.
    tracker.fileUnread = true
    console.warn('[browser-session-cookies] Restore failed')
  } finally {
    tracker.reading = false
  }
}

function track(partition: string): SessionCookieTracker {
  const existing = trackers.get(partition)
  if (existing) {
    return existing
  }
  const target = session.fromPartition(partition)
  const onChanged = (
    _event: Electron.Event,
    cookie: Cookie,
    cause: string,
    removed: boolean
  ): void => {
    if (cookie.session !== true) {
      return
    }
    const tracker = trackers.get(partition)
    if (tracker) {
      scheduleSave(
        tracker,
        removed && cause !== 'overwrite' && cause !== 'expired-overwrite'
          ? REMOVAL_SAVE_DELAY_MS
          : SAVE_DELAY_MS
      )
    }
  }
  target.cookies.on('changed', onChanged)
  const tracker: SessionCookieTracker = {
    partition,
    filePath: sessionCookieSnapshotPath(partition),
    target,
    restored: Promise.resolve(),
    reading: true,
    fileUnread: false,
    savedKey: snapshotKey([]),
    unrestored: [],
    timer: null,
    writes: Promise.resolve(),
    stopListening: () => target.cookies.off('changed', onChanged)
  }
  trackers.set(partition, tracker)
  tracker.restored = readAndRestore(tracker)
  return tracker
}

/** Starts tracking the partition and puts its saved session cookies back; safe to call again. */
export function restoreBrowserSessionCookiesForPartition(partition: string): Promise<void> {
  if (!isPersistentPartition(partition)) {
    return Promise.resolve()
  }
  const existing = trackers.get(partition)
  if (existing) {
    return existing.restored
  }
  if (quitting) {
    return Promise.resolve()
  }
  try {
    return track(partition).restored
  } catch (error) {
    console.warn('[browser-session-cookies] Tracking failed for', partition, error)
    return Promise.resolve()
  }
}

export async function restoreBrowserSessionCookies(partitions: readonly string[]): Promise<void> {
  await Promise.all(partitions.map(restoreBrowserSessionCookiesForPartition))
}

/** The partition's storage is gone for good: so are its saved sign-ins, and nothing may rewrite them. */
export async function forgetBrowserSessionCookies(partition: string): Promise<void> {
  try {
    const tracker = trackers.get(partition)
    if (tracker) {
      trackers.delete(partition)
      clearTimeout(tracker.timer ?? undefined)
      tracker.stopListening()
      await tracker.restored
      await tracker.writes
    }
    const filePath = sessionCookieSnapshotPath(partition)
    await removeSessionCookieSnapshot(filePath)
    await removeSessionCookieClearMarker(filePath)
  } catch (error) {
    console.warn('[browser-session-cookies] Could not remove saved cookies:', error)
  }
}

async function flushPartitionCookieStore(partition: string): Promise<void> {
  await session.fromPartition(partition)?.cookies?.flushStore?.()
}

/**
 * Runs a full cookie clear durably: awaits any in-flight launch restore first, flushes Chromium's
 * cookie store, and persists the clear immediately so a crash right after cannot restore cleared
 * cookies. An unreadable snapshot is never deleted or rewritten — a sibling `.cleared` marker
 * suppresses future restores instead.
 */
export async function clearWithSessionCookieSnapshotReset<T>(
  partition: string,
  clear: () => Promise<T>
): Promise<T> {
  if (!isPersistentPartition(partition)) {
    const result = await clear()
    await flushPartitionCookieStore(partition)
    return result
  }
  await restoreBrowserSessionCookiesForPartition(partition)
  const tracker = trackers.get(partition)
  if (!tracker) {
    const result = await clear()
    await flushPartitionCookieStore(partition)
    return result
  }
  return enqueueWrite(tracker, async () => {
    clearTimeout(tracker.timer ?? undefined)
    tracker.timer = null
    const result = await clear()
    await tracker.target.cookies?.flushStore?.()
    tracker.unrestored = []
    if (!isCurrent(tracker)) {
      return result
    }
    if (tracker.fileUnread) {
      await writeSessionCookieClearMarker(tracker.filePath)
    } else {
      await writeSessionCookieSnapshot(tracker.filePath, [], () => isCurrent(tracker))
      tracker.savedKey = snapshotKey([])
    }
    clearTimeout(tracker.timer ?? undefined)
    tracker.timer = null
    return result
  })
}

/**
 * Runs a partial cookie clear (e.g. Google-only) durably: awaits launch restore, flushes Chromium's
 * store, and rewrites the snapshot without the cleared cookies while keeping other sites' sign-ins.
 * Returns `persisted: false` when the snapshot could not be read or updated so callers don't report
 * a durable clear.
 */
export async function clearPartialWithSessionCookieSnapshot<T>(
  partition: string,
  options: {
    match: (cookie: SavedSessionCookie) => boolean
    shouldPersist?: (result: T) => boolean
  },
  clear: () => Promise<T>
): Promise<{ result: T; persisted: boolean }> {
  const shouldPersist = options.shouldPersist ?? (() => true)
  if (!isPersistentPartition(partition)) {
    const result = await clear()
    await flushPartitionCookieStore(partition)
    return { result, persisted: shouldPersist(result) }
  }
  await restoreBrowserSessionCookiesForPartition(partition)
  const tracker = trackers.get(partition)
  if (!tracker) {
    const result = await clear()
    await flushPartitionCookieStore(partition)
    return { result, persisted: shouldPersist(result) }
  }
  return enqueueWrite(tracker, async () => {
    clearTimeout(tracker.timer ?? undefined)
    tracker.timer = null
    const result = await clear()
    if (!shouldPersist(result)) {
      return { result, persisted: false }
    }
    await tracker.target.cookies?.flushStore?.()
    if (!isCurrent(tracker)) {
      return { result, persisted: false }
    }
    if (tracker.fileUnread) {
      return { result, persisted: false }
    }
    const { match } = options
    tracker.unrestored = tracker.unrestored.filter((cookie) => !match(cookie))
    try {
      const remaining = await readLiveSessionCookies(tracker)
      const key = snapshotKey(remaining)
      if (key !== tracker.savedKey) {
        if (remaining.length > 0 && !(await canSealSessionCookies())) {
          return { result, persisted: false }
        }
        if (
          !(await writeSessionCookieSnapshot(tracker.filePath, remaining, () => isCurrent(tracker)))
        ) {
          return { result, persisted: false }
        }
        tracker.savedKey = key
      }
    } catch {
      console.warn('[browser-session-cookies] Partial clear save failed')
      return { result, persisted: false }
    }
    clearTimeout(tracker.timer ?? undefined)
    tracker.timer = null
    return { result, persisted: true }
  })
}

/** Final save on quit: the live jar is the truth, so a cookie removed or rotated this run stays gone. */
export async function flushBrowserSessionCookiesOnQuit(): Promise<void> {
  quitting = true
  await Promise.all(
    [...trackers.values()].map(async (tracker) => {
      clearTimeout(tracker.timer ?? undefined)
      tracker.timer = null
      try {
        await tracker.writes
        // A file still being read, or one that could not be read, is left as it is.
        if (!canWrite(tracker)) {
          return
        }
        await enqueueWrite(tracker, async () =>
          writeIfChanged(tracker, await readLiveSessionCookies(tracker))
        )
      } catch {
        console.warn('[browser-session-cookies] Final save failed')
      }
    })
  )
}

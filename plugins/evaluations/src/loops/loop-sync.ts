import { z } from 'zod'
import type { BackgroundStep } from '../section-commands'
import { loopRecordSchema } from './loop-record'
import { StoredLoops, type StoredLoop } from './loop-store'

const MINUTE_MS = 60_000
/** The host reads several tables for every loop it lists. */
const LIST_EVERY_MS = 5 * MINUTE_MS
const OPEN_EVERY_MS = 5 * MINUTE_MS
const UNREADABLE_EVERY_MS = 60 * MINUTE_MS
const PAGE = 50
const LIST_RESTARTS = 2
const GAP_MS = 60 * MINUTE_MS
const GAPS_KEPT = 20

/** None of these says which loops exist, so nothing is deleted. */
const PROBLEMS = [
  'scope_denied',
  'project_unavailable',
  'loop_history_unavailable',
  'unsupported_contract'
]

export type LoopHistoryPort = {
  list(input: {
    projectKey: string
    cursor?: string
    limit?: number
  }): Promise<{ items: { id: string; revision: string }[]; cursor: string | null }>
  read(input: { projectKey: string; id: string }): Promise<unknown>
}

type SyncInput = {
  loops: StoredLoops
  history: LoopHistoryPort
  projectKey: string
  now(): number
  deadline: number
}

const says = (error: unknown, code: string): boolean =>
  error instanceof Error && error.message.includes(code)

function problemOf(error: unknown): string {
  const known = PROBLEMS.find((code) => says(error, code))
  if (!known) {
    console.error('Could not read the history of loops', error)
  }
  return known ?? 'loop_history_failed'
}

type Listing = {
  startedAt: number
  /** What each loop's stored record should have. */
  revisions: Map<string, string>
  cursor?: string
}

/** A long list goes on here in the next pass. Losing it only means listing from the start again. */
const unfinished = new Map<string, Listing>()

async function goOnListing(
  { history, projectKey, now, deadline }: SyncInput,
  begun: Listing | undefined
): Promise<{ listing: Listing; isComplete: boolean }> {
  let listing: Listing = begun ?? { startedAt: now(), revisions: new Map() }
  let restarts = 0
  while (now() < deadline) {
    const { cursor, revisions } = listing
    try {
      const page = await history.list({ projectKey, limit: PAGE, ...(cursor ? { cursor } : {}) })
      for (const { id, revision } of page.items) {
        revisions.set(id, revision)
      }
      if (page.cursor === null) {
        return { listing, isComplete: true }
      }
      listing.cursor = page.cursor
    } catch (error) {
      if (!says(error, 'cursor_expired') || restarts === LIST_RESTARTS) {
        throw error
      }
      restarts += 1
      listing = { startedAt: now(), revisions: new Map() }
    }
  }
  return { listing, isComplete: false }
}

function isDue(stored: StoredLoop | undefined, revision: string, now: number): boolean {
  if (!stored) {
    return true
  }
  const age = now - stored.readAt
  if (stored.revision === revision) {
    return stored.isUnreadable ? age >= UNREADABLE_EVERY_MS : stored.summary === null
  }
  return stored.summary?.state !== 'open' || age >= OPEN_EVERY_MS
}

/** Returns the revision that is stored now. */
async function readLoop(
  { loops, history, projectKey, now }: SyncInput,
  id: string,
  listed: string
): Promise<string> {
  try {
    const summary = loopRecordSchema.parse(await history.read({ projectKey, id }))
    loops.saveRead(id, summary.revision, summary, now())
    return summary.revision
  } catch (error) {
    if (error instanceof z.ZodError || says(error, 'loop_unreadable')) {
      loops.saveRead(id, listed, null, now())
    } else if (!says(error, 'loop_not_found')) {
      throw error
    }
    return listed
  }
}

/** Each record is saved as it arrives, so a crash or a full budget only leaves some for later. */
async function readAll(input: SyncInput): Promise<void> {
  const { loops, projectKey, now, deadline } = input
  const begun = unfinished.get(projectKey)
  unfinished.delete(projectKey)
  if (!loops.isObserving()) {
    return
  }
  const startedAt = now()
  const earlier = loops.sync()
  let completeAt = earlier?.completeAt ?? null
  let gaps = earlier?.gaps ?? []
  let isPartial = true
  let waiting = earlier?.waiting ?? 0
  let problem: string | null = null
  try {
    // half of the time, so that a long list can't keep every record waiting
    const { listing, isComplete } = await goOnListing(
      { ...input, deadline: startedAt + (deadline - startedAt) / 2 },
      begun
    )
    const { revisions } = listing
    isPartial = !isComplete
    if (isComplete) {
      loops.keepOnly(new Set(revisions.keys()))
      if (completeAt !== null && listing.startedAt - completeAt > GAP_MS) {
        gaps = [...gaps, { from: completeAt, to: listing.startedAt }].slice(-GAPS_KEPT)
      }
      completeAt = listing.startedAt
    }
    const stored = new Map(loops.list().map((loop) => [loop.loopId, loop]))
    const readAt = (id: string): number => stored.get(id)?.readAt ?? 0
    const due = [...revisions]
      .filter(([id, revision]) => isDue(stored.get(id), revision, startedAt))
      .sort(([a], [b]) => readAt(a) - readAt(b))
    waiting = due.length
    for (const [id, revision] of due) {
      if (now() >= deadline) {
        break
      }
      revisions.set(id, await readLoop(input, id, revision))
      waiting -= 1
    }
    if (isPartial) {
      unfinished.set(projectKey, listing)
    }
  } catch (error) {
    problem = problemOf(error)
  }
  loops.saveSync({ checkedAt: startedAt, completeAt, isPartial, waiting, gaps, problem })
}

const syncing = new Map<string, Promise<void>>()

/** One pass at a time for each project, whether the panel or the job asks. */
export function syncLoops(input: SyncInput): Promise<void> {
  const { projectKey } = input
  const known = syncing.get(projectKey)
  if (known) {
    return known
  }
  const pass = readAll(input).finally(() => {
    if (syncing.get(projectKey) === pass) {
      syncing.delete(projectKey)
    }
  })
  syncing.set(projectKey, pass)
  return pass
}

export const loopSteps: BackgroundStep = {
  async run(context, projects, withProjectDb, deadline) {
    for (const [index, projectKey] of projects.entries()) {
      const now = Date.now()
      if (now >= deadline) {
        return
      }
      const share = now + (deadline - now) / (projects.length - index)
      await withProjectDb(projectKey, async (db) => {
        const loops = new StoredLoops(db, projectKey)
        const last = loops.sync()
        const isBehind = last?.problem === null && (last.isPartial || last.waiting > 0)
        if (!last || isBehind || now - last.checkedAt >= LIST_EVERY_MS) {
          const { loopHistory: history } = context
          await syncLoops({ loops, history, projectKey, now: Date.now, deadline: share })
        }
      })
    }
  },
  reset() {
    syncing.clear()
    unfinished.clear()
  }
}

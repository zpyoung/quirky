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
  /** Moves up to now when a person's read waits for this pass. */
  deadline: number
  /** A person waits for this, so nothing that changed or couldn't be read waits for its turn. */
  isAsked?: boolean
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
  input: SyncInput,
  until: number,
  begun: Listing | undefined
): Promise<{ listing: Listing; isComplete: boolean }> {
  const { history, projectKey, now } = input
  let listing: Listing = begun ?? { startedAt: now(), revisions: new Map() }
  let restarts = 0
  while (now() < Math.min(until, input.deadline)) {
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

function isDue(
  stored: StoredLoop | undefined,
  revision: string,
  { now, askedAt }: { now: number; askedAt: number | null }
): boolean {
  if (!stored) {
    return true
  }
  const age = now - stored.readAt
  if (stored.revision === revision) {
    return stored.isUnreadable
      ? age >= UNREADABLE_EVERY_MS || (askedAt !== null && stored.readAt < askedAt)
      : stored.summary === null
  }
  return askedAt !== null || stored.summary?.state !== 'open' || age >= OPEN_EVERY_MS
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

/**
 * Each record is saved as it arrives, so a crash or a full budget only leaves some for later.
 * Returns whether a whole list from after `askedAt` is still missing.
 */
async function readPass(input: SyncInput, askedAt: number | null): Promise<boolean> {
  const { loops, projectKey, now } = input
  const begun = unfinished.get(projectKey)
  unfinished.delete(projectKey)
  if (!loops.isObserving()) {
    return false
  }
  const startedAt = now()
  const earlier = loops.sync()
  let completeAt = earlier?.completeAt ?? null
  let gaps = earlier?.gaps ?? []
  let isPartial = true
  let waiting = earlier?.waiting ?? 0
  let problem: string | null = null
  let isBehind = false
  try {
    // half of the time, so that a long list can't keep every record waiting
    const until = startedAt + (input.deadline - startedAt) / 2
    const { listing, isComplete } = await goOnListing(input, until, begun)
    const { revisions } = listing
    isPartial = !isComplete
    isBehind = isPartial || (askedAt !== null && listing.startedAt < askedAt)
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
      .filter(([id, revision]) => isDue(stored.get(id), revision, { now: startedAt, askedAt }))
      .sort(([a], [b]) => readAt(a) - readAt(b))
    waiting = due.length
    for (const [id, revision] of due) {
      if (now() >= input.deadline) {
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
  return isBehind && problem === null
}

/** A person's read goes on with the job's list, then lists again what may have changed since. */
async function readAll(input: SyncInput): Promise<void> {
  const askedAt = input.isAsked ? input.now() : null
  let isBehind = await readPass(input, askedAt)
  while (askedAt !== null && isBehind && input.now() < input.deadline) {
    isBehind = await readPass(input, askedAt)
  }
}

type Pass = { input: SyncInput; hasBegun: boolean; done: Promise<void> }

const syncing = new Map<string, Pass>()

/**
 * One pass at a time for each project, whether the panel or the job asks. A person's read shares
 * only a pass that hasn't begun, because one under way may have listed a loop before it changed. It
 * ends a pass of the job, and waits for one of another press.
 */
export function syncLoops(asked: SyncInput): Promise<void> {
  const input = { ...asked }
  const { projectKey, now } = input
  const last = syncing.get(projectKey)
  if (last && !(input.isAsked && last.hasBegun)) {
    return last.done
  }
  const budget = input.deadline - now()
  const follow = () => {
    pass.hasBegun = true
    input.deadline = now() + budget
    return readAll(input)
  }
  if (last && !last.input.isAsked) {
    last.input.deadline = now()
  }
  const pass: Pass = { input, hasBegun: !last, done: Promise.resolve() }
  pass.done = (last ? last.done.then(follow, follow) : readAll(input)).finally(() => {
    if (syncing.get(projectKey) === pass) {
      syncing.delete(projectKey)
    }
  })
  syncing.set(projectKey, pass)
  return pass.done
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

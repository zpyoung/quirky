import type { Context, WorkEvidenceHead } from '@quirky/plugin-sdk'
import type { BackgroundStep } from '../section-commands'
import type { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { expireTraces, WorkEvidenceStore } from './work-evidence-store'
import { workRecord } from './work-record'

/** What one read may ask the host for. */
const READ_LIMIT = 10
const HOLDING_LIMIT = 1000

type Host = Pick<Context, 'workEvidence'>
type Clock = { now: () => number; deadline: number }

export type ImportOutcome = 'complete' | 'more' | 'unavailable' | 'paused' | 'nothing'

class Unavailable extends Error {}

/**
 * The host's list also says what to erase, so this asks while anything is held, even when paused, and
 * until the host has heard that nothing is.
 */
async function pass(
  host: Host,
  store: WorkEvidenceStore,
  projectKey: string,
  isObserving: () => boolean,
  { now, deadline }: Clock
): Promise<ImportOutcome> {
  const isReading = () => store.importState().following && isObserving()
  const outcomeUnread = () =>
    isReading() ? 'more' : store.importState().following ? 'paused' : 'nothing'
  const reading = isReading()
  const held = store.revisions('chat')
  if (!reading && held.size === 0 && ['never', 'ok'].includes(store.importState().state)) {
    return outcomeUnread()
  }
  const named = new Set<string>()
  const wanted: WorkEvidenceHead[] = []
  let withheld = 0
  let holding: string[]
  let cursor: string | undefined
  do {
    holding = store.collections()
    // The host takes a collection that isn't named as deleted, so what can't be named has to go.
    store.dropCollections(holding.splice(HOLDING_LIMIT))
    const page = await host.workEvidence.list({ projectKey, holding, cursor })
    if (page.state === 'unavailable') {
      throw new Unavailable()
    }
    store.dropCollections(page.drop)
    for (const head of page.records) {
      named.add(head.id)
      if (reading && held.get(head.id) !== head.revision) {
        wanted.push(head)
      }
    }
    withheld = page.withheld
    cursor = page.cursor ?? undefined
  } while (cursor !== undefined)

  const queue = wanted.map(({ id }) => id)
  let unreadable = 0
  while (queue.length > 0) {
    if (now() >= deadline) {
      store.noteHeard(holding, now())
      return 'more'
    }
    const ids = queue.splice(0, READ_LIMIT)
    const answer = await host.workEvidence.read({ projectKey, ids })
    if (answer.state === 'unavailable') {
      throw new Unavailable()
    }
    // Someone can have turned this off during the read.
    if (!isReading()) {
      return outcomeUnread()
    }
    for (const { record, revision } of answer.records) {
      const read = workRecord.safeParse(record)
      if (read.success && ids.includes(read.data.id)) {
        store.save(read.data, revision, now())
      } else {
        unreadable += 1
      }
    }
    answer.gone.forEach((id) => named.delete(id))
    if (answer.rest.length === ids.length) {
      throw new Unavailable()
    }
    queue.unshift(...answer.rest)
  }
  // Someone can have deleted everything during the list too.
  const isWhole = reading && isReading()
  store.completePass(named, {
    told: holding,
    withheld,
    unreadable: isWhole ? unreadable : null,
    at: now()
  })
  if (isWhole) {
    return 'complete'
  }
  const isUnheard = store.importState().state === 'unchecked'
  return isUnheard && store.revisions('chat').size === 0
    ? pass(host, store, projectKey, isObserving, { now, deadline })
    : outcomeUnread()
}

const passes = new Map<string, Promise<ImportOutcome>>()

/** One pass at a time for each project, whether the panel or the job asks. */
export function importWork(
  host: Host,
  db: EvaluationsDb,
  projectKey: string,
  clock: Clock
): Promise<ImportOutcome> {
  const running = passes.get(projectKey)
  if (running) {
    return running
  }
  const store = new WorkEvidenceStore(db, projectKey)
  const observations = new RunObservations(db)
  const isObserving = () => observations.observation(projectKey).observing
  const started = pass(host, store, projectKey, isObserving, clock)
    .catch((error: unknown) => {
      if (error instanceof Unavailable) {
        store.noteCheck('unavailable', clock.now())
        return 'unavailable' as const
      }
      store.noteCheck('failed', clock.now())
      throw error
    })
    .finally(() => passes.delete(projectKey))
  passes.set(projectKey, started)
  return started
}

export const workImportStep: BackgroundStep = {
  async run(context, projects, withProjectDb, deadline) {
    for (const [index, projectKey] of projects.entries()) {
      const now = Date.now()
      if (now >= deadline) {
        return
      }
      const share = now + (deadline - now) / (projects.length - index)
      try {
        await withProjectDb(projectKey, async (db) => {
          expireTraces(db, Date.now())
          await importWork(context, db, projectKey, { now: Date.now, deadline: share })
        })
      } catch (error) {
        console.error('Could not import work', projectKey, error)
      }
    }
  },
  reset: () => passes.clear()
}

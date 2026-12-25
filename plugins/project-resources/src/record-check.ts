import type { ResourceContext } from './approved-projects'
import { askForRecord, type HeldRecord, type RecordAnswer } from './record-provider'
import type { ResourceEntry, ResourceSource } from './resource-entry'
import { healthOf, type Health } from './source-health'

/** Reads that one provider can have open at once, over every check that runs in this worker. */
const OPEN_READS = 2
const READ_MS = 5000
/** Leaves room to store the answers before the command runs out of time. */
const ALL_READS_MS = 12_000
/** One failure can be about one record. Two in a row are about the provider. */
const FAILURES_TO_STOP = 2

type RecordSource = Extract<ResourceSource, { kind: 'record' }>
export type RecordSubject = { entry: ResourceEntry; source: RecordSource }
/** Null for a record that nobody was asked about. */
export type RecordHealth = Map<string, Health | null>
export type ProviderReport = { pluginKey: string; failed: boolean }

const openReads = new Map<string, number>()

function healthOfRecord(sourceRevision: string | null, held: HeldRecord): Health {
  const { revision, supersededBy } = held
  const seen = {
    coverage: sourceRevision !== null && revision !== null ? 'revision' : 'presence',
    observedRevision: revision
  } as const
  if (supersededBy) {
    const successor = { id: supersededBy.id, name: supersededBy.title }
    return healthOf('superseded', null, { ...seen, successor })
  }
  return seen.coverage === 'revision' && sourceRevision !== revision
    ? healthOf('changed', 'edited', seen)
    : healthOf('current', null, seen)
}

/** A read that takes too long still counts as open until its provider really ends it. */
async function readRecord(
  context: ResourceContext,
  projectKey: string,
  { pluginKey, recordType: type, recordId: id }: RecordSource
): Promise<RecordAnswer> {
  openReads.set(pluginKey, (openReads.get(pluginKey) ?? 0) + 1)
  const answer = askForRecord(context, projectKey, { pluginKey, type, id }).finally(() =>
    openReads.set(pluginKey, (openReads.get(pluginKey) ?? 1) - 1)
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<RecordAnswer>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'failed' }), READ_MS)
  })
  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

async function readFromProvider(
  context: ResourceContext,
  projectKey: string,
  pluginKey: string,
  subjects: RecordSubject[],
  found: RecordHealth
): Promise<ProviderReport | null> {
  const queue = [...subjects]
  const deadline = Date.now() + ALL_READS_MS
  let failures = 0
  let answered = false
  let off = false
  const isDone = () => off || failures >= FAILURES_TO_STOP || Date.now() >= deadline
  const readNext = async () => {
    while (!isDone() && (openReads.get(pluginKey) ?? 0) < OPEN_READS) {
      const subject = queue.shift()
      if (!subject) {
        return
      }
      const { id, binding } = subject.entry
      const answer = await readRecord(context, projectKey, subject.source)
      switch (answer.state) {
        case 'found':
          answered = true
          failures = 0
          found.set(id, healthOfRecord(binding.sourceRevision, answer))
          break
        case 'missing':
          answered = true
          failures = 0
          found.set(id, healthOf('missing'))
          break
        case 'failed':
          failures += 1
          found.set(id, healthOf('unknown', 'no_answer'))
          break
        case 'denied':
          off = true
          await requireOwnGrant(context, projectKey)
          queue.unshift(subject)
          break
        case 'off':
          off = true
          queue.unshift(subject)
      }
    }
  }
  await Promise.all(Array.from({ length: OPEN_READS }, readNext))
  for (const { entry } of queue) {
    found.set(entry.id, off ? healthOf('inaccessible', 'provider_off') : null)
  }
  if (!answered && !off && failures === 0) {
    return null
  }
  return { pluginKey, failed: failures >= FAILURES_TO_STOP || !(answered || off) }
}

/** A provider refuses this plugin for its own grant or for ours. Losing ours ends the check. */
async function requireOwnGrant({ projects }: ResourceContext, projectKey: string): Promise<void> {
  if (!(await projects.catalog()).approved.includes(projectKey)) {
    throw new Error('scope_denied')
  }
}

/** `waiting` names the providers that failed too recently to be asked again. */
export async function checkRecords(
  context: ResourceContext,
  projectKey: string,
  subjects: RecordSubject[],
  waiting: ReadonlySet<string>
): Promise<{ found: RecordHealth; providers: ProviderReport[] }> {
  const found: RecordHealth = new Map()
  const byProvider = Map.groupBy(subjects, ({ source }) => source.pluginKey)
  const providers = await Promise.all(
    [...byProvider].map(([pluginKey, held]) => {
      if (!waiting.has(pluginKey)) {
        return readFromProvider(context, projectKey, pluginKey, held, found)
      }
      held.forEach(({ entry }) => found.set(entry.id, null))
      return null
    })
  )
  return { found, providers: providers.filter((report) => report !== null) }
}

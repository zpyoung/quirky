import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

/** A part of the real traces as Observe stored them, delivery by delivery. */
export const readObservedPart = (part) =>
  JSON.parse(
    gunzipSync(readFileSync(path.join(import.meta.dirname, `${part}.json.gz`))).toString('utf8')
  )

export const scopeOf = (batches) => {
  const { project, host } = batches[0][0].scope
  return { project, host }
}

/** Everything that names one session's own things. Tools, models and files stay the same. */
const OWN_IDS = new Set([
  'attempt',
  'call',
  'epoch',
  'id',
  'inference',
  'parentSpan',
  'retryOf',
  'run',
  'session',
  'span',
  'turn'
])

/** The same sessions as if they had happened again: equal work under identifiers of its own. */
export function repeatSessions(batches, copy) {
  if (copy === 0) {
    return batches
  }
  const renamed = (value) =>
    `fp:${createHash('sha256').update(`${copy}|${value}`).digest('hex').slice(0, 32)}`
  const visit = (value, name, holder) => {
    if (typeof value === 'string') {
      const isOwn = OWN_IDS.has(name) && holder !== 'model' && holder !== 'source.id'
      return isOwn && value.startsWith('fp:') ? renamed(value) : value
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return value
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        visit(entry, key, name === 'source' && key === 'id' ? 'source.id' : name)
      ])
    )
  }
  return batches.map((batch) => batch.map((event) => visit(event)))
}

/** Another project with the very same identifiers, which only its name tells apart. */
export const twinProject = (batches) => {
  const { project } = scopeOf(batches)
  const twin = `fp:${createHash('sha256').update(`twin|${project}`).digest('hex').slice(0, 32)}`
  return batches.map((batch) =>
    batch.map((event) => ({ ...event, scope: { ...event.scope, project: twin } }))
  )
}

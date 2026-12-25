import { z } from 'zod'
import { subjectReferenceSchema, type Association, type AssociationTarget } from './association'
import { requireSubject } from './association-commands'
import type { Collection } from './collection'
import { forPairedReader, readableBy } from './paired-text'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import type { ResourceEntry } from './resource-entry'
import { providedRead, providedWrite } from './provided-command'
import { expectedRevision, id, operationId, pageInput, type Command } from './scoped-command'
import { fold, wordsOf } from './search-text'
import { healthForReader } from './source-health'
import { localNoteSchema, purposeSchema, refuseCredentials } from './user-text'

const MAX_CANDIDATES = 50
/** A request can answer 64 KB. This many of the longest summaries still fit. */
const MAX_LISTED = 20
const MAX_NOTE = 300

/** Its owner checked that it exists, because this plugin can't ask back during a request. */
const target = z.strictObject({
  hostId: z.string().min(1).max(256),
  id: z.string().min(1).max(256)
})
type ConsumerTarget = z.infer<typeof target>
const listInput = z.strictObject({
  target,
  limit: z.int().min(1).max(MAX_LISTED).default(MAX_LISTED),
  cursor: pageInput.cursor,
  /** The host names the asking plugin, so only that plugin knows who will read the answer. */
  forPairedDevice: z.boolean().default(false)
})
const candidatesInput = z.strictObject({
  target,
  query: z.string().trim().max(200).default('')
})
const linkInput = z.strictObject({
  operationId,
  subject: subjectReferenceSchema,
  target: target.extend({ name: z.string().trim().min(1).max(500) }),
  purpose: purposeSchema,
  note: localNoteSchema.nullable()
})
const unlinkInput = z.strictObject({ operationId, target, id, expectedRevision })

/** Which kind of record each consumer owns. It can only link its own. */
const OWNED_KINDS: Readonly<Record<string, AssociationTarget['kind']>> = {
  'quirky.workstreams': 'workstream'
}

function ownedTarget(consumer: string, { hostId, id: targetId }: ConsumerTarget) {
  const kind = OWNED_KINDS[consumer]
  if (!kind) {
    throw new Error('scope_denied')
  }
  return { hostId, id: targetId, kind, namespace: consumer }
}

const describeResource = ({ id: resourceId, user, source, visibility }: ResourceEntry) => ({
  kind: 'resource',
  id: resourceId,
  name: user.label ?? source.name,
  sourceKind: source.kind,
  visibility
})
/** A collection can hold resources that only people may use, so it is never shown as shared. */
const describeCollection = ({ id: collectionId, name, size }: Collection) => ({
  kind: 'collection',
  id: collectionId,
  name,
  size,
  visibility: 'people'
})

function shortened(note: string | null): string | null {
  const points = [...(note ?? '')]
  return points.length > MAX_NOTE ? `${points.slice(0, MAX_NOTE).join('')}…` : note
}

/** What the last check found, for its owner to judge. Null for a collection or before any check. */
function lastCheck({ health }: Stores, { kind, id: subjectId }: Association['subject']) {
  const found = kind === 'resource' ? health.of([subjectId]).get(subjectId) : undefined
  return found ? { state: found.state, reason: found.reason, checkedAt: found.checkedAt } : null
}

function summaryOf(stores: Stores, association: Association, forPairedDevice = false) {
  const { resources, collections } = stores
  const {
    version,
    id: linkId,
    subject,
    purpose,
    note,
    revision,
    createdAt,
    updatedAt
  } = association
  const health = lastCheck(stores, subject)
  const summary = {
    version,
    id: linkId,
    /** A person linked it. Use that was only observed or verified never gets this. */
    basis: 'linked',
    subject:
      subject.kind === 'resource'
        ? describeResource(resources.require(subject.id))
        : describeCollection(collections.require(subject.id)),
    purpose,
    note: shortened(forPairedDevice && note ? readableBy({ kind: 'paired-device' }, note) : note),
    health: forPairedDevice && health ? healthForReader(health) : health,
    revision,
    createdAt,
    updatedAt
  }
  return forPairedDevice ? forPairedReader(summary) : summary
}

const route = <T>(name: string, schema: z.ZodType<T>) => ({ name, version: 1, schema })

/** What other plugins can ask about their own records. No answer holds an absolute path or a handle. */
export const associationProvider: Readonly<Record<string, Command>> = {
  'provide.associations.list': providedRead(route('associations.list', listInput), (call) => {
    const { associations, input, consumer } = call
    const page = associations.ofTarget(ownedTarget(consumer, input.target), input)
    return {
      ...page,
      items: page.items.map((association) => summaryOf(call, association, input.forPairedDevice))
    }
  }),
  /** What can still be linked, newest first. More than one page means the query is too broad. */
  'provide.associations.candidates': providedRead(
    route('associations.candidates', candidatesInput),
    ({ resources, collections, associations, index, input, consumer }) => {
      const owned = ownedTarget(consumer, input.target)
      const words = wordsOf(input.query)
      const linked = new Set(associations.subjectsOf(owned))
      const candidates = [
        ...collections
          .list()
          .filter(({ name }) => words.every((word) => fold(name).includes(word)))
          .map((collection) => ({
            id: collection.id,
            describe: () => describeCollection(collection)
          })),
        ...index
          .having(words, null)
          .toSorted((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
          .map((resource) => ({
            id: resource.id,
            describe: () => describeResource(resources.require(resource.id))
          }))
      ].filter((candidate) => !linked.has(candidate.id))
      return {
        items: candidates.slice(0, MAX_CANDIDATES).map(({ describe }) => describe()),
        total: candidates.length
      }
    }
  ),
  'provide.associations.link': providedWrite(
    route('associations.link', linkInput),
    (call) => {
      const { associations, input, consumer } = call
      refuseCredentials(input.purpose, input.note)
      requireSubject(call, input.subject)
      const owned = { ...ownedTarget(consumer, input.target), name: input.target.name }
      return associations.link(input.subject, owned, input)
    },
    (call, { subjectId }) => ({
      association: summaryOf(call, call.associations.require(subjectId))
    })
  ),
  'provide.associations.unlink': providedWrite(
    route('associations.unlink', unlinkInput),
    ({ associations, input, consumer }) => {
      const owned = ownedTarget(consumer, input.target)
      const { target: linked } = associations.require(input.id)
      if (
        linked.namespace !== owned.namespace ||
        linked.kind !== owned.kind ||
        linked.hostId !== owned.hostId ||
        linked.id !== owned.id
      ) {
        throw new ReferenceRefusal('not_found')
      }
      associations.remove(input.id, input.expectedRevision)
      return { subjectId: input.id, outcome: 'removed' }
    },
    (_call, { subjectId }) => ({ id: subjectId })
  )
}

import { z } from 'zod'
import type { Collection } from './collection'
import type { Stores } from './project-stores'
import {
  expectedRevision,
  id,
  operationId,
  pageInput,
  PlacementsChanged,
  projectKey,
  readCommand,
  writeCommand,
  type Command
} from './scoped-command'
import {
  collectionNameSchema,
  labelSchema,
  localNoteSchema,
  purposeSchema,
  refuseCredentials
} from './user-text'
import { startedFor } from './search-commands'
import { healthOfEntries, visibleTo } from './visible-entry'

const change = { projectKey, operationId, id, expectedRevision }
const listInput = z.strictObject({ projectKey })
const readInput = z.strictObject({
  projectKey,
  id,
  ...pageInput,
  /** Answers with this member alone. */ only: id.optional()
})
const createInput = z.strictObject({ projectKey, operationId, name: collectionNameSchema })
const renameInput = z.strictObject({ ...change, name: collectionNameSchema })
const removeInput = z.strictObject(change)
const deleteInput = z.strictObject({
  ...change,
  /** The links the user was shown. Any other one stops the removal. */
  confirmedAssociations: z.array(id).max(100).optional()
})
const addInput = z.strictObject({
  ...change,
  members: z
    .array(
      z.strictObject({
        resourceId: id,
        purpose: purposeSchema,
        label: labelSchema.nullable().default(null),
        note: localNoteSchema.nullable().default(null)
      })
    )
    .min(1)
    .max(50)
})
const updateInput = z.strictObject({
  ...change,
  purpose: purposeSchema,
  label: labelSchema.nullable(),
  note: localNoteSchema.nullable()
})
const moveInput = z.strictObject({
  projectKey,
  operationId,
  id,
  /** The collection's revision, which covers its order. */
  expectedRevision,
  /** The membership to follow, or null to go first. */
  after: id.nullable()
})

const describeCollection = (
  { collections }: Stores,
  { subjectId }: { subjectId: string }
): { collection: Collection } => ({ collection: collections.require(subjectId) })
const describeRemoval = (_stores: Stores, { subjectId }: { subjectId: string }) => ({
  id: subjectId
})

export const collectionCommands: Readonly<Record<string, Command>> = {
  'collections.list': readCommand(listInput, ({ collections, associations, health }) => ({
    items: collections.list(),
    /** How many resources in the project need someone, on any page. */
    attention: health.attention(),
    /** What a search can be limited to. */
    workstreams: associations.workstreams()
  })),
  'collections.read': readCommand(readInput, (call) => {
    const { collections, resources, memberships, associations, uses, input, caller } = call
    const collection = collections.require(input.id)
    const page = input.only
      ? { items: memberships.among(collection.id, [input.only]), nextCursor: null }
      : memberships.list(collection, input)
    const resourceIds = page.items.map(({ resourceId }) => resourceId)
    const entries = resourceIds.map((resourceId) => resources.require(resourceId))
    return {
      collection,
      items: page.items.map((membership, index) => ({
        membership,
        entry: visibleTo(caller, entries[index]!)
      })),
      health: healthOfEntries(call, entries),
      placements: memberships.placements(resourceIds),
      associations: associations.placesOf([collection.id, ...resourceIds]),
      inherited: associations.inheritedPlacesOf(resourceIds),
      starts: startedFor(caller, uses.startsOf(resourceIds)),
      nextCursor: page.nextCursor
    }
  }),
  'collections.create': writeCommand(
    'collections.create',
    createInput,
    ({ collections, input }) => {
      refuseCredentials(input.name)
      return { subjectId: collections.create(input.name), outcome: 'created' }
    },
    describeCollection
  ),
  'collections.rename': writeCommand(
    'collections.rename',
    renameInput,
    ({ collections, input }) => {
      refuseCredentials(input.name)
      collections.rename(input.id, input.expectedRevision, input.name)
      return { subjectId: input.id, outcome: 'renamed' }
    },
    describeCollection
  ),
  'collections.delete': writeCommand(
    'collections.delete',
    deleteInput,
    ({ collections, associations, input }) => {
      const links = associations.placesOf([input.id])
      if (links.some((link) => !input.confirmedAssociations?.includes(link.id))) {
        collections.requireRevision(input.id, input.expectedRevision)
        throw new PlacementsChanged([], links)
      }
      collections.remove(input.id, input.expectedRevision)
      return { subjectId: input.id, outcome: 'deleted' }
    },
    describeRemoval
  ),
  'collections.add': writeCommand(
    'collections.add',
    addInput,
    ({ resources, memberships, input }) => {
      for (const { resourceId, purpose, label, note } of input.members) {
        refuseCredentials(purpose, label, note)
        resources.require(resourceId)
      }
      memberships.add(input.id, input.expectedRevision, input.members)
      return { subjectId: input.id, outcome: 'added' }
    },
    (call, receipt) => ({
      ...describeCollection(call, receipt),
      memberships: call.memberships.among(
        receipt.subjectId,
        call.input.members.map(({ resourceId }) => resourceId)
      )
    })
  ),
  'memberships.update': writeCommand(
    'memberships.update',
    updateInput,
    ({ memberships, input }) => {
      const { purpose, label, note } = input
      refuseCredentials(purpose, label, note)
      memberships.update(input.id, input.expectedRevision, { purpose, label, note })
      return { subjectId: input.id, outcome: 'updated' }
    },
    ({ memberships }, { subjectId }) => ({ membership: memberships.require(subjectId) })
  ),
  'memberships.move': writeCommand(
    'memberships.move',
    moveInput,
    ({ memberships, input }) => {
      memberships.move(input.id, input.expectedRevision, input.after)
      return { subjectId: input.id, outcome: 'moved' }
    },
    (call, { subjectId }) =>
      describeCollection(call, { subjectId: call.memberships.require(subjectId).collectionId })
  ),
  'memberships.remove': writeCommand(
    'memberships.remove',
    removeInput,
    ({ memberships, input }) => {
      memberships.remove(input.id, input.expectedRevision)
      return { subjectId: input.id, outcome: 'removed' }
    },
    describeRemoval
  )
}

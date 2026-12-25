import { z } from 'zod'
import { associationCommands } from './association-commands'
import { captureCommands } from './capture-commands'
import { collectionCommands } from './collection-commands'
import { fileCommands } from './file-commands'
import { isFile, refusalToSave } from './file-reference-state'
import { ReferenceRefusal } from './reference-refusal'
import { fileTargetSchema, resolveTarget, resourceTargetSchema } from './resource-target'
import {
  expectedRevision,
  id,
  operationId,
  pageInput,
  PlacementsChanged,
  preparedWriteCommand,
  projectKey,
  readCommand,
  writeCommand,
  type Command,
  type Stores
} from './scoped-command'
import { visibilitySchema } from './resource-entry'
import {
  assumptionSchema,
  descriptionSchema,
  labelSchema,
  purposeSchema,
  refuseCredentials,
  sourceRevisionSchema
} from './user-text'
import { searchCommands } from './search-commands'
import { visibleTo } from './visible-entry'

const listInput = z.strictObject({
  projectKey,
  ...pageInput,
  /** Answers with this one alone. */ only: id.optional()
})
// A default on a new field would change the digest that identifies a retry from before it existed.
const saveInput = z.strictObject({
  projectKey,
  operationId,
  target: resourceTargetSchema,
  label: labelSchema.nullable().default(null),
  /** Also adds it at the end of a collection, or saves nothing. */
  addTo: z.strictObject({ collectionId: id, expectedRevision, purpose: purposeSchema }).optional()
})
const change = { projectKey, operationId, id, expectedRevision }
const renameInput = z.strictObject({
  ...change,
  /** Null goes back to the name taken from the source. */
  label: labelSchema.nullable()
})
const annotateInput = z.strictObject({
  ...change,
  description: descriptionSchema.nullable(),
  assumption: assumptionSchema.nullable(),
  sourceRevision: sourceRevisionSchema.nullable()
})
const relinkInput = z.strictObject({ ...change, target: fileTargetSchema })
const pinInput = z.strictObject({ ...change, pinned: z.boolean() })
const shareInput = z.strictObject({ ...change, visibility: visibilitySchema })
const unlinkInput = z.strictObject({
  ...change,
  /** The memberships the user was shown. Any other one stops the removal. */
  confirmedMemberships: z.array(id).max(100).optional(),
  /** The links the user was shown, in the same way. */
  confirmedAssociations: z.array(id).max(100).optional()
})

const describeEntry = ({ resources }: Stores, { subjectId }: { subjectId: string }) => ({
  entry: resources.require(subjectId)
})

export const resourceCommands: Readonly<Record<string, Command>> = {
  ...associationCommands,
  ...captureCommands,
  ...collectionCommands,
  ...fileCommands,
  ...searchCommands,
  'resources.list': readCommand(
    listInput,
    ({ resources, memberships, associations, input, caller }) => {
      const { items, nextCursor } = input.only
        ? { items: [resources.require(input.only)], nextCursor: null }
        : resources.list(input)
      const ids = items.map((entry) => entry.id)
      return {
        items: items.map((entry) => visibleTo(caller, entry)),
        placements: memberships.placements(ids),
        associations: associations.placesOf(ids),
        nextCursor
      }
    }
  ),
  'resources.save': preparedWriteCommand(
    'save',
    saveInput,
    refusalToSave,
    ({ resources, memberships, input, catalog, prepared: refusal }) => {
      refuseCredentials(input.label, input.addTo?.purpose ?? null)
      const source = resolveTarget(input.target, catalog, input.projectKey)
      if (refusal) {
        throw refusal
      }
      const receipt = resources.save({
        source,
        label: input.label,
        provenance: { savedFrom: 'desktop' }
      })
      if (input.addTo) {
        const { collectionId, purpose } = input.addTo
        memberships.add(collectionId, input.addTo.expectedRevision, [
          { resourceId: receipt.subjectId, purpose, label: null, note: null }
        ])
      }
      return receipt
    },
    ({ resources }, { subjectId }) => {
      const entry = resources.find(subjectId)
      if (!entry) {
        throw new ReferenceRefusal('already_removed')
      }
      return { entry }
    }
  ),
  'resources.rename': writeCommand(
    'rename',
    renameInput,
    ({ resources, input }) => {
      refuseCredentials(input.label)
      resources.edit(input, { user: { label: input.label } })
      return { subjectId: input.id, outcome: 'renamed' }
    },
    describeEntry
  ),
  'resources.relink': preparedWriteCommand(
    'relink',
    relinkInput,
    refusalToSave,
    ({ resources, input, catalog, prepared: refusal }) => {
      if (!isFile(resources.requireRevision(input.id, input.expectedRevision).source)) {
        throw new ReferenceRefusal('invalid_argument')
      }
      const source = resolveTarget(input.target, catalog, input.projectKey)
      if (refusal) {
        throw refusal
      }
      resources.relink(input, source)
      return { subjectId: input.id, outcome: 'relinked' }
    },
    describeEntry
  ),
  'resources.annotate': writeCommand(
    'annotate',
    annotateInput,
    ({ resources, input }) => {
      const { description, assumption, sourceRevision } = input
      refuseCredentials(description, assumption, sourceRevision)
      const empty = description === null && assumption === null && sourceRevision === null
      resources.edit(input, {
        guidance: empty
          ? null
          : { description, assumption, sourceRevision, author: 'desktop', editedAt: Date.now() }
      })
      return { subjectId: input.id, outcome: 'annotated' }
    },
    describeEntry
  ),
  'resources.pin': writeCommand(
    'pin',
    pinInput,
    ({ resources, input }) => {
      resources.edit(input, { pinnedAt: input.pinned ? Date.now() : null })
      return { subjectId: input.id, outcome: input.pinned ? 'pinned' : 'unpinned' }
    },
    describeEntry
  ),
  'resources.share': writeCommand(
    'share',
    shareInput,
    ({ resources, input }) => {
      resources.edit(input, { visibility: input.visibility })
      return { subjectId: input.id, outcome: input.visibility === 'agents' ? 'shared' : 'kept' }
    },
    describeEntry
  ),
  'resources.unlink': writeCommand(
    'unlink',
    unlinkInput,
    ({ resources, collections, memberships, associations, input }) => {
      resources.requireRevision(input.id, input.expectedRevision)
      const placements = memberships.placements([input.id])
      const links = associations.placesOf([input.id])
      const confirmed = new Set([
        ...(input.confirmedMemberships ?? []),
        ...(input.confirmedAssociations ?? [])
      ])
      if (
        placements.some(({ membershipId }) => !confirmed.has(membershipId)) ||
        links.some((link) => !confirmed.has(link.id))
      ) {
        throw new PlacementsChanged(placements, links)
      }
      resources.remove(input.id)
      placements.forEach(({ collectionId }) => collections.touch(collectionId))
      return { subjectId: input.id, outcome: 'unlinked' }
    },
    (_call, { subjectId }) => ({ id: subjectId })
  )
}

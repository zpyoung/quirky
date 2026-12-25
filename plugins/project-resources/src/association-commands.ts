import { z } from 'zod'
import { subjectReferenceSchema, targetKindSchema, WORKSTREAMS } from './association'
import {
  associationFor,
  describeTargets,
  openWorkstreams,
  placesIn,
  placeTarget,
  workstreamTarget
} from './association-target'
import { openOrigin } from './captured-origin'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import {
  expectedRevision,
  hostCommand,
  id,
  operationId,
  pageInput,
  preparedWriteCommand,
  projectKey,
  writeCommand,
  type Command
} from './scoped-command'
import { localNoteSchema, purposeSchema, refuseCredentials } from './user-text'

const change = { projectKey, operationId, id, expectedRevision }
const text = { purpose: purposeSchema, note: localNoteSchema.nullable() }
const listInput = z.strictObject({ projectKey, subject: subjectReferenceSchema, ...pageInput })
const targetsInput = z.strictObject({ projectKey })
const linkInput = z.strictObject({
  projectKey,
  operationId,
  subject: subjectReferenceSchema,
  /** In this project. A resource used by another project is saved and linked there on its own. */
  target: z.strictObject({ kind: targetKindSchema, id: z.string().min(1).max(4110) }),
  ...text
})
const updateInput = z.strictObject({ ...change, ...text })
const unlinkInput = z.strictObject(change)
const openInput = z.strictObject({ projectKey, id })

export function requireSubject(
  { resources, collections }: Stores,
  { kind, id: subjectId }: z.infer<typeof subjectReferenceSchema>
): void {
  if (kind === 'resource') {
    resources.require(subjectId)
  } else {
    collections.require(subjectId)
  }
}

export const describeAssociation = (
  { associations }: Stores,
  { subjectId }: { subjectId: string }
) => ({ association: associations.require(subjectId) })

export const associationCommands: Readonly<Record<string, Command>> = {
  /** What one resource or collection is linked to, and whether each of those is still there. */
  'associations.list': hostCommand(
    listInput,
    'read',
    (call) => {
      requireSubject(call, call.input.subject)
      const { associations, input, catalog, caller } = call
      return { page: associations.ofSubject(input.subject, input), catalog, caller }
    },
    async (context, { page, catalog, caller }, input) => {
      const described = await describeTargets(context, input.projectKey, page.items, catalog)
      return {
        ...page,
        items: described.map(({ association, state }) => ({
          association: associationFor(caller, association),
          state
        }))
      }
    }
  ),
  /** What can be linked now. `workstreams` is null when that plugin didn't answer. */
  'associations.targets': hostCommand(
    targetsInput,
    'desktop',
    ({ catalog, input }) => placesIn(catalog, input.projectKey),
    async (context, places, input) => {
      const named = ({ id: targetId, name }: { id: string; name: string }) => ({
        id: targetId,
        name
      })
      return {
        places: places.map((place) => ({ kind: place.kind, ...named(place) })),
        workstreams: (await openWorkstreams(context, input.projectKey))?.items.map(named) ?? null
      }
    }
  ),
  'associations.link': preparedWriteCommand(
    'associations.link',
    linkInput,
    async (context, input) =>
      input.target.kind === 'workstream'
        ? workstreamTarget(context, input.projectKey, input.target.id)
        : null,
    (call) => {
      const { associations, input, catalog, prepared } = call
      refuseCredentials(input.purpose, input.note)
      requireSubject(call, input.subject)
      const target = prepared ?? placeTarget(catalog, input.projectKey, input.target)
      if (target instanceof ReferenceRefusal) {
        throw target
      }
      return associations.link(input.subject, target, input)
    },
    describeAssociation
  ),
  'associations.update': writeCommand(
    'associations.update',
    updateInput,
    ({ associations, input }) => {
      refuseCredentials(input.purpose, input.note)
      associations.update(input.id, input.expectedRevision, input)
      return { subjectId: input.id, outcome: 'updated' }
    },
    describeAssociation
  ),
  'associations.unlink': writeCommand(
    'associations.unlink',
    unlinkInput,
    ({ associations, input }) => {
      associations.remove(input.id, input.expectedRevision)
      return { subjectId: input.id, outcome: 'removed' }
    },
    (_call, { subjectId }) => ({ id: subjectId })
  ),
  /** Shows a linked Workstream in its own panel. */
  'associations.open': hostCommand(
    openInput,
    'desktop',
    ({ associations, input }) => associations.require(input.id).target,
    async (context, { kind, id: targetId }, input) => {
      if (kind !== 'workstream' || !targetId) {
        throw new ReferenceRefusal('invalid_argument')
      }
      const origin = { kind: 'record', pluginKey: WORKSTREAMS, type: kind, id: targetId } as const
      return openOrigin(context, input.projectKey, origin)
    }
  )
}

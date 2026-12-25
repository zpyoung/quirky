import { z } from 'zod'
import { capturedSource, confirmCapture, readableDraft } from './captured-source'
import { ReferenceRefusal } from './reference-refusal'
import { visibilitySchema } from './resource-entry'
import {
  expectedRevision,
  hostCommand,
  id,
  operationId,
  preparedWriteCommand,
  projectKey,
  type Command
} from './scoped-command'
import { labelSchema, purposeSchema, refuseCredentials } from './user-text'

const captureId = z.uuid()
const readInput = z.strictObject({ projectKey, captureId })
const saveInput = z
  .strictObject({
    projectKey,
    operationId,
    captureId,
    title: labelSchema,
    /** Why it is worth keeping. A collection shows it as its own purpose. */
    purpose: purposeSchema.nullable(),
    visibility: visibilitySchema,
    /** The user's own decision. Without it only the reference is saved. */
    keepText: z.boolean(),
    addTo: z.strictObject({ collectionId: id, expectedRevision }).nullable()
  })
  .refine(({ addTo, purpose }) => addTo === null || purpose !== null)

/** The review of something the user picked elsewhere in the app. */
export const captureCommands: Readonly<Record<string, Command>> = {
  'captures.review': hostCommand(
    readInput,
    'desktop',
    () => null,
    async ({ captures }, _read, input) => {
      const answer = await captures.read(input)
      if (answer.status === 'gone') {
        throw new ReferenceRefusal('capture_gone')
      }
      return { draft: readableDraft(answer.draft) }
    }
  ),
  'captures.save': preparedWriteCommand(
    'capture',
    saveInput,
    confirmCapture,
    ({ resources, memberships, input, catalog, prepared }) => {
      if (prepared instanceof ReferenceRefusal) {
        throw prepared
      }
      const { title, purpose, visibility, addTo } = input
      refuseCredentials(purpose)
      const { source, excerpt } = capturedSource(prepared, input, catalog, input.projectKey)
      const { draft } = prepared
      const receipt = resources.save({
        source,
        label: title === source.name ? null : title,
        provenance: {
          savedFrom: 'desktop',
          capturedFrom: draft.source.kind,
          ...(input.keepText && draft.excerpt ? { excerptShortened: draft.excerpt.shortened } : {})
        },
        excerpt,
        visibility,
        guidance:
          purpose === null || addTo
            ? null
            : {
                description: purpose,
                assumption: null,
                sourceRevision: null,
                author: 'desktop',
                editedAt: Date.now()
              }
      })
      if (addTo && purpose !== null) {
        memberships.add(addTo.collectionId, addTo.expectedRevision, [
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
  )
}

import type { FileReference } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { fileRefusal, isFile, referenceTo } from './file-reference-state'
import { ReferenceRefusal } from './reference-refusal'
import { normalizeRelativePath } from './relative-path'
import { openOrigin, originOf } from './captured-origin'
import { fileItemSchema } from './resource-entry'
import { hostCommand, id, operationId, projectKey, type Command } from './scoped-command'
import { checkoutsOf } from './source-check'
import { fileHealth } from './source-health'

const workspaceKey = z.string().regex(/^(worktree|folder):./)
const line = z.int().positive()
const pickInput = z.strictObject({ projectKey, operationId, item: fileItemSchema })
const describeInput = z.strictObject({
  projectKey,
  workspaceKey,
  path: z.string(),
  lines: z
    .strictObject({ start: line, end: line })
    .refine(({ start, end }) => start <= end)
    .optional()
})
const openInput = z.strictObject({
  projectKey,
  id,
  /** The checkout to use when more than one has the path. */
  workspaceKey: workspaceKey.optional()
})

export const fileCommands: Readonly<Record<string, Command>> = {
  /** Shows the native chooser. Ask again with the same operation ID while it answers `choosing`. */
  'files.pick': hostCommand(
    pickInput,
    'desktop',
    () => null,
    async ({ fileReferences }, _read, input) => {
      const picked = await fileReferences.pick(input)
      if (picked.status !== 'picked') {
        return picked
      }
      const { item, name, place } = picked
      return place.kind === 'external'
        ? {
            status: 'picked',
            target: { kind: 'external-item', handle: place.handle, name, item },
            checkout: null
          }
        : {
            status: 'picked',
            target: {
              kind: 'workspace-path',
              workspaceKey: place.workspaceId,
              path: place.path,
              item
            },
            checkout: name
          }
    }
  ),
  /** Tells what an editor location is now, with the digest that a save of its lines needs. */
  'files.describe': hostCommand(
    describeInput,
    'desktop',
    () => null,
    async ({ fileReferences }, _read, input) => {
      const { lines, workspaceKey: workspaceId } = input
      const path = normalizeRelativePath(input.path)
      const reference: FileReference = {
        place: { kind: 'workspace', workspaceId, path },
        item: 'file',
        ...(lines ? { lines } : {})
      }
      const { results } = await fileReferences.inspect({
        projectKey: input.projectKey,
        references: [reference]
      })
      const result = results[0]
      if (result?.state !== 'available') {
        throw fileRefusal(result)
      }
      return {
        target: {
          kind: 'workspace-path',
          workspaceKey: workspaceId,
          path,
          item: 'file',
          ...(result.lines ? { lines: result.lines } : {})
        },
        checkout: checkoutsOf(result)[0]?.name ?? null
      }
    }
  ),
  'resources.open': hostCommand(
    openInput,
    'desktop',
    ({ resources, bindings, input }) => {
      const { source, binding } = resources.require(input.id)
      if (!isFile(source)) {
        return { origin: originOf(source) }
      }
      const reference = referenceTo(source, bindings.sightingOf(input.id))
      if (!reference) {
        throw new ReferenceRefusal('invalid_argument')
      }
      const { place } = reference
      return {
        compared: binding.sourceRevision !== null,
        reference:
          input.workspaceKey !== undefined && place.kind === 'project'
            ? {
                ...reference,
                place: {
                  kind: 'workspace' as const,
                  workspaceId: input.workspaceKey,
                  path: place.path
                }
              }
            : reference
      }
    },
    async (context, { origin, reference, compared }, input) => {
      if (origin) {
        return openOrigin(context, input.projectKey, origin)
      }
      const { opened, result } = await context.fileReferences.open({
        projectKey: input.projectKey,
        reference
      })
      const { state, reason } = fileHealth(result, compared)
      return { opened, state, reason }
    }
  )
}

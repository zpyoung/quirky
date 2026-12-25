import type { FileReference, FileReferenceInspection } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { fileRefusal, isFile, referenceTo, repairFor } from './file-reference-state'
import { ReferenceRefusal } from './reference-refusal'
import { normalizeRelativePath } from './relative-path'
import { openOrigin, originOf } from './captured-origin'
import { fileItemSchema } from './resource-entry'
import { hostCommand, id, operationId, projectKey, type Command } from './scoped-command'

const MAX_CHECKED = 50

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
const checkInput = z.strictObject({ projectKey, ids: z.array(id).min(1).max(MAX_CHECKED) })
const openInput = z.strictObject({
  projectKey,
  id,
  /** The checkout to use when more than one has the path. */
  workspaceKey: workspaceKey.optional()
})

const checkoutsOf = ({ workspaces }: FileReferenceInspection) =>
  workspaces?.map(({ workspaceId, name }) => ({ workspaceKey: workspaceId, name })) ?? []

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
  'resources.check': hostCommand(
    checkInput,
    'read',
    ({ resources, input, caller }) => ({
      canRepair: caller.kind === 'desktop',
      files: input.ids.flatMap((entryId) => {
        const source = resources.find(entryId)?.source
        const reference = source && isFile(source) ? referenceTo(source) : null
        return reference ? [{ id: entryId, reference }] : []
      })
    }),
    async ({ fileReferences }, { canRepair, files }, { projectKey: key }) => {
      const inspect = async (references: FileReference[]) =>
        references.length > 0
          ? (await fileReferences.inspect({ projectKey: key, references })).results
          : []
      const found = (await inspect(files.map(({ reference }) => reference))).map(
        (result, index) => ({ ...files[index]!, result })
      )
      if (!canRepair) {
        return {
          states: found.map(({ id: entryId, result: { state } }) => ({
            id: entryId,
            // Which checkout to open is a question for the desktop. To a reader it is simply there.
            state: state === 'ambiguous' ? 'available' : state
          }))
        }
      }
      const lost = found.flatMap(({ id: entryId, reference, result }) =>
        result.state === 'missing' && reference.place.kind === 'workspace'
          ? [
              {
                id: entryId,
                reference: {
                  ...reference,
                  place: { kind: 'project' as const, path: reference.place.path }
                }
              }
            ]
          : []
      )
      const elsewhere = new Map(
        (await inspect(lost.map(({ reference }) => reference))).map((result, index) => [
          lost[index]!.id,
          result
        ])
      )
      return {
        states: found.map(({ id: entryId, result }) => ({
          id: entryId,
          state: result.state,
          reason: result.reason ?? null,
          repair: repairFor(result, elsewhere.get(entryId)),
          lines: result.lines ?? null,
          checkouts: result.state === 'ambiguous' ? checkoutsOf(result) : []
        }))
      }
    }
  ),
  'resources.open': hostCommand(
    openInput,
    'desktop',
    ({ resources, input }) => {
      const { source } = resources.require(input.id)
      if (!isFile(source)) {
        return { origin: originOf(source) }
      }
      const reference = referenceTo(source)
      if (!reference) {
        throw new ReferenceRefusal('invalid_argument')
      }
      const { place } = reference
      return {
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
    async (context, { origin, reference }, input) => {
      if (origin) {
        return openOrigin(context, input.projectKey, origin)
      }
      const { opened, result } = await context.fileReferences.open({
        projectKey: input.projectKey,
        reference
      })
      return { opened, state: result.state, reason: result.reason ?? null }
    }
  )
}

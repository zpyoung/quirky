import { frozenInputLabel } from '@quirky/plugin-sdk/handoff'
import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { CapturedText, FrozenInput } from './frozen-input'
import { captureText, workspaceOf } from './frozen-input-capture'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import type { ResourceEntry } from './resource-entry'
import { belongsToScope } from './resource-target'
import {
  CopyIsPartial,
  expectedRevision,
  id,
  operationId,
  pageInput,
  preparedWriteCommand,
  projectKey,
  readCommand,
  writeCommand,
  type Command
} from './scoped-command'
import { placeNameOf, withdrawalsOf } from './start-checks'
import { titleFor } from './start-prompt'
import { RevisionConflict } from './store/revision-conflict'
import type { RecordedUse } from './store/frozen-input-store'
import { refuseCredentials } from './user-text'

const MAX_NAMED_USES = 20

const freezeInput = z.strictObject({
  projectKey,
  operationId,
  id,
  expectedBindingRevision: expectedRevision,
  /** The checkout to read a project file from. */
  workspaceId: z.string().min(1).max(4110).optional(),
  /** How many files the user agreed to leave out. */
  accept: z.strictObject({ omitted: z.int().positive() }).optional()
})
const listInput = z.strictObject({ projectKey, resourceId: id.optional(), ...pageInput })
const readInput = z.strictObject({ projectKey, id })
const deleteInput = z.strictObject({ projectKey, operationId, id })

type Asked = { catalog: ProjectCatalog; input: { projectKey: string }; caller: Invocation }

/** Only what agents may use, and only while it still points where the user saw it point. */
function requireCopyable(
  { resources }: Pick<Stores, 'resources'>,
  input: { id: string; expectedBindingRevision: number }
): ResourceEntry {
  const entry = resources.require(input.id)
  if (entry.visibility !== 'agents') {
    throw new ReferenceRefusal('people_only')
  }
  if (entry.binding.revision !== input.expectedBindingRevision) {
    throw new RevisionConflict(entry)
  }
  return entry
}

const usedBy = (uses: RecordedUse[]) => ({
  loops: uses.filter(({ kind }) => kind === 'loop').length,
  runs: uses.filter(({ kind }) => kind === 'pipeline-run').length
})

/** A device learns that a copy exists, and nothing that says what is in it or where it came from. */
function viewFor({ caller, catalog, input }: Asked, copy: FrozenInput, uses: RecordedUse[]) {
  const { label, state, capturedAt, expiresAt } = copy
  if (caller.kind !== 'desktop') {
    return { label, state, capturedAt, expiresAt, usedBy: usedBy(uses) }
  }
  return {
    ...copy,
    workspaceName: placeNameOf(catalog, input.projectKey, copy.source.workspace),
    usedBy: usedBy(uses),
    uses: uses
      .toSorted((a, b) => b.lastAt - a.lastAt)
      .slice(0, MAX_NAMED_USES)
      .map(({ inputId: _shown, ...use }) => use)
  }
}

function describeCopy(call: Asked & Pick<Stores, 'inputs'>, { subjectId }: { subjectId: string }) {
  const { inputs, catalog, input } = call
  const copy = inputs.require(subjectId, withdrawalsOf(catalog, input.projectKey))
  return { copy: viewFor(call, copy, inputs.usesOf([subjectId])) }
}

const total = (omitted: Record<string, number>) =>
  Object.values(omitted).reduce((sum, count) => sum + count, 0)

export const frozenInputCommands: Readonly<Record<string, Command>> = {
  'inputs.freeze': preparedWriteCommand(
    'freeze',
    freezeInput,
    // Runs again on a retry, so what goes wrong here only counts when nothing was saved before.
    async (context, input, inStore): Promise<{ captured: CapturedText } | { problem: unknown }> => {
      try {
        const { entry, workspaceId } = await inStore((call) => {
          const found = requireCopyable(call, input)
          const chosen = workspaceOf(found.source, input.workspaceId)
          if (chosen !== undefined && !belongsToScope(call.catalog, input.projectKey, chosen)) {
            throw new ReferenceRefusal('unknown_workspace')
          }
          return { entry: found, workspaceId: chosen }
        })
        const request = { projectKey: input.projectKey, workspaceId }
        return { captured: await captureText(context, entry, request) }
      } catch (problem) {
        return { problem }
      }
    },
    (call) => {
      const { inputs, input, catalog, prepared } = call
      if ('problem' in prepared) {
        throw prepared.problem
      }
      // Checked again, because someone could keep it to people while it was read.
      const entry = requireCopyable(call, input)
      const { captured } = prepared
      // It outlives the text and reaches devices, so it never holds a snippet's own words.
      const label = frozenInputLabel(titleFor(entry, false)) ?? entry.id
      refuseCredentials(label, captured.text)
      const omitted = captured.source.coverage?.omitted ?? {}
      if (total(omitted) > 0 && input.accept?.omitted !== total(omitted)) {
        throw new CopyIsPartial(omitted)
      }
      return inputs.save(entry, { ...captured, label }, withdrawalsOf(catalog, input.projectKey))
    },
    describeCopy
  ),
  'inputs.list': readCommand(listInput, (call) => {
    const { inputs, input, catalog } = call
    const page = inputs.list(input, withdrawalsOf(catalog, input.projectKey))
    const uses = Map.groupBy(inputs.usesOf(page.items.map((copy) => copy.id)), (use) => use.inputId)
    return {
      ...page,
      items: page.items.map((copy) => viewFor(call, copy, uses.get(copy.id) ?? []))
    }
  }),
  'inputs.read': readCommand(readInput, ({ inputs, input, catalog, caller }) => {
    if (caller.kind !== 'desktop') {
      throw new Error('scope_denied')
    }
    const { state } = inputs.require(input.id, withdrawalsOf(catalog, input.projectKey))
    return { id: input.id, state, text: inputs.textOf(input.id) }
  }),
  'inputs.delete': writeCommand(
    'freeze-delete',
    deleteInput,
    ({ inputs, input, catalog }) => {
      const { id: subjectId } = inputs.require(input.id, withdrawalsOf(catalog, input.projectKey))
      inputs.delete(subjectId)
      return { subjectId, outcome: 'deleted' }
    },
    describeCopy
  )
}

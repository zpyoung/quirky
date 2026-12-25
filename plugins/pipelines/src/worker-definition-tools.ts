import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { explainPipeline } from './domain/pipeline-explanation'
import {
  definitionChangeInputs,
  prepareDefinitionChange,
  type DefinitionChangeAction
} from './library/definition-change'
import type { DefinitionLibrary } from './library/definition-library'

const id = { type: 'string', description: 'The pipeline id from definitions_list.' }
const expectedRevision = {
  type: 'integer',
  description: 'The revision definitions_get returned. A newer saved revision refuses the change.'
}

const OWNER_REVIEWED_TOOLS = [
  {
    name: 'definitions_save',
    description:
      'Save new YAML for a pipeline as its next revision. Send the whole file, changed from the rawYaml definitions_get returned so its comments stay. Invalid YAML is refused with each problem.',
    inputSchema: {
      type: 'object',
      required: ['id', 'expectedRevision', 'yaml'],
      properties: {
        id,
        expectedRevision,
        yaml: { type: 'string' },
        summary: { type: 'string', description: 'One line for the revision history.' }
      }
    }
  },
  {
    name: 'definitions_archive',
    description: 'Archive a pipeline so it starts no new runs. definitions_restore brings it back.',
    inputSchema: {
      type: 'object',
      required: ['id', 'expectedRevision'],
      properties: { id, expectedRevision }
    }
  },
  {
    name: 'definitions_restore',
    description:
      'Save an earlier revision from definitions_revisions as the newest one. It also brings an archived pipeline back.',
    inputSchema: {
      type: 'object',
      required: ['id', 'expectedRevision', 'targetRevision'],
      properties: { id, expectedRevision, targetRevision: { type: 'integer' } }
    }
  }
]

export const DEFINITION_CHANGE_TOOLS = [
  {
    name: 'definitions_create',
    description:
      'Create a pipeline definition from a starter template, or as a copy of another pipeline. A new pipeline is never a default until it is edited.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'The new id: lowercase letters, digits, "-" and "_".' },
        name: { type: 'string' },
        starter: { type: 'string', enum: ['feature', 'bug-fix', 'blank'] },
        copyFrom: { type: 'string', description: 'Copy this pipeline id instead of a starter.' },
        copyRevision: { type: 'integer', description: "The copied pipeline's current revision." }
      }
    }
  },
  ...OWNER_REVIEWED_TOOLS,
  {
    name: 'definitions_preview',
    description:
      'Say what definitions_create, definitions_save, definitions_archive or definitions_restore would change with this input, or why it would be refused. Saves nothing.',
    inputSchema: {
      type: 'object',
      required: ['action', 'input'],
      properties: {
        action: { type: 'string', enum: Object.keys(definitionChangeInputs) },
        input: { type: 'object' }
      }
    }
  }
]

const isChangeAction = (name: string | undefined): name is DefinitionChangeAction =>
  name !== undefined && Object.hasOwn(definitionChangeInputs, name)

/** Agents and scripts reach tools without an approval card, so they never get the owner's edits. */
export function mayUseTool(context: Context, name: string | undefined): boolean {
  const caller = context.invocation?.kind
  return (
    caller === 'avatar' ||
    caller === 'desktop' ||
    !OWNER_REVIEWED_TOOLS.some((tool) => tool.name === name)
  )
}

/** Runs a definition change or its preview, or returns null for any other tool. */
export function runDefinitionChangeTool(
  context: Context,
  library: DefinitionLibrary,
  projectKey: string,
  name: string | undefined,
  args: unknown
) {
  if (name === 'definitions_preview') {
    const { action, input } = z
      .strictObject({
        action: z.string().refine(isChangeAction, 'must be an action that changes a definition'),
        input: z.unknown()
      })
      .parse(args)
    const change = prepareDefinitionChange(library, projectKey, action, input)
    return {
      ok: true,
      value: { title: change.title, recordId: change.id, lines: change.lines }
    }
  }
  if (!isChangeAction(name)) {
    return null
  }
  const { invocation } = context
  return {
    ok: true,
    value: prepareDefinitionChange(library, projectKey, name, args).save(
      invocation?.kind === 'avatar' ? 'avatar' : (invocation?.subject ?? 'tool')
    )
  }
}

/** One definition with the problems the whole library sees in it, and what it does in plain terms. */
export function readDefinition(library: DefinitionLibrary, projectKey: string, id: string) {
  const stored = library
    .list(projectKey, { includeArchived: true })
    .find((entry) => entry.id === id)
  return stored
    ? {
        ...stored,
        explanation: stored.definition
          ? explainPipeline(stored.definition, library.getTierOverrides(projectKey))
          : null,
        repositoryTestCommands: library.testCommands.list(projectKey)
      }
    : null
}

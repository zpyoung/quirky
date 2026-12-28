import { z } from 'zod'
import { pipelineCommands } from '../domain/pipeline-commands'
import {
  PIPELINE_ID_REGEX,
  validateLibraryDefaults,
  type PipelineDefinition,
  type PipelineValidationIssue
} from '../domain/pipeline-schema'
import { changedYamlLines, parsePipelineYaml } from '../domain/pipeline-yaml'
import type { DefinitionLibrary, StoredDefinition } from './definition-library'
import { LibraryError } from './library-error'
import { newDefinitionYaml } from './new-definition-yaml'

const revision = z.number().int().positive()

export const definitionChangeInputs = {
  definitions_create: z.object({
    id: z.string().min(1),
    name: z.string().max(128).optional(),
    starter: z.enum(['feature', 'bug-fix', 'blank']).optional(),
    copyFrom: z.string().min(1).optional(),
    copyRevision: revision.optional()
  }),
  definitions_save: z.strictObject({
    id: z.string().min(1),
    expectedRevision: revision,
    yaml: z.string().min(1),
    summary: z.string().trim().min(1).max(200).optional()
  }),
  definitions_archive: z.strictObject({ id: z.string().min(1), expectedRevision: revision }),
  definitions_restore: z.strictObject({
    id: z.string().min(1),
    expectedRevision: revision,
    targetRevision: revision
  })
}

export type DefinitionChangeAction = keyof typeof definitionChangeInputs

export type DefinitionChange = {
  id: string
  title: string
  /** What the change does, in full: YAML differences, commands, defaults and what runs keep. */
  lines: string[]
  save(actor: string): StoredDefinition
}

const YAML_MAX_CHARS = 64 * 1024
const YAML_MAX_LINES = 2000
const ISSUES_SHOWN = 10
const RUNS_LINE = 'Runs already started keep the revision they started with.'

function requireComparable(yaml: string): void {
  if (yaml.length > YAML_MAX_CHARS || yaml.split('\n').length > YAML_MAX_LINES) {
    throw new LibraryError(
      'invalid_definition',
      'This YAML is too long to compare. Change it in the Pipelines library.'
    )
  }
}

function invalid(issues: readonly PipelineValidationIssue[]): LibraryError {
  const shown = issues
    .slice(0, ISSUES_SHOWN)
    .map((issue) =>
      [issue.stageId && `stage "${issue.stageId}"`, issue.field, issue.message]
        .filter(Boolean)
        .join(': ')
    )
  const more = issues.length - shown.length
  return new LibraryError(
    'invalid_definition',
    [...shown, ...(more > 0 ? [`and ${more} more problems`] : [])].join('; '),
    { issues }
  )
}

function currentDefinition(
  library: DefinitionLibrary,
  projectKey: string,
  id: string,
  expectedRevision: number
): StoredDefinition {
  const current = library.get(projectKey, id)
  if (!current) {
    throw new LibraryError('not_found', `Pipeline "${id}" not found.`)
  }
  if (current.revision !== expectedRevision) {
    throw new LibraryError(
      'revision_conflict',
      `Pipeline "${id}" is at revision ${current.revision}, not ${expectedRevision}. Read it again with definitions_get, then prepare the change from that version.`
    )
  }
  if (current.externalEditDetected) {
    throw new LibraryError(
      'external_edit_conflict',
      `The file of pipeline "${id}" was edited outside Quirky. The owner must review that edit in the Pipelines library first.`
    )
  }
  requireComparable(current.rawYaml)
  return current
}

function changeInput<Input>(schema: z.ZodType<Input>, input: unknown): Input {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw new LibraryError('invalid_definition', z.prettifyError(parsed.error))
  }
  return parsed.data
}

/** Applies the checks a saved pipeline must pass, including that no other pipeline holds its defaults. */
export function validated(
  library: DefinitionLibrary,
  projectKey: string,
  id: string,
  rawYaml: string
): PipelineDefinition {
  requireComparable(rawYaml)
  const { definition, issues } = parsePipelineYaml(id, rawYaml)
  if (!definition || issues.length > 0) {
    throw invalid(issues)
  }
  const conflicts = validateLibraryDefaults([
    { id, definition },
    ...library.list(projectKey).filter((entry) => entry.id !== id)
  ]).get(id)
  if (conflicts?.length) {
    throw invalid(conflicts)
  }
  return definition
}

function yamlLines(before: string, after: string): string[] {
  const changed = changedYamlLines(before, after)
  if (changed.length === 0) {
    return [before === after ? 'No change.' : 'Only line endings change.']
  }
  return before.includes('\r') === after.includes('\r')
    ? changed
    : [...changed, 'Line endings change too.']
}

function commandLines(
  before: PipelineDefinition | null,
  after: PipelineDefinition | null
): string[] {
  const was = pipelineCommands(before)
  const will = pipelineCommands(after)
  const lines = [...new Set([...was.keys(), ...will.keys()])].flatMap((where) => {
    const old = was.get(where)
    const next = will.get(where)
    return old === next
      ? []
      : [
          ...(old === undefined ? [] : [`- ${where}: ${old}`]),
          ...(next === undefined ? [] : [`+ ${where}: ${next}`])
        ]
  })
  return lines.length > 0 ? lines : ['No change.']
}

/** `before` and `after` are the issue types the pipeline is the default for while it is in the library. */
function defaultLines(
  library: DefinitionLibrary,
  projectKey: string,
  id: string,
  before: readonly string[],
  after: readonly string[]
): string[] {
  const lines = [
    ...before
      .filter((kind) => !after.includes(kind))
      .map((kind) => {
        const next = library
          .list(projectKey)
          .find((entry) => entry.id !== id && entry.defaultFor.includes(kind))
        return `- ${kind} issues: "${id}" stops being the default, ${next ? `and "${next.id}" becomes it` : 'and no pipeline replaces it'}`
      }),
    ...after
      .filter((kind) => !before.includes(kind))
      .map((kind) => `+ ${kind} issues: "${id}" becomes the default, where there was none`),
    ...after.filter((kind) => before.includes(kind)).map((kind) => `${kind} issues: still "${id}"`)
  ]
  return lines.length > 0 ? lines : ['No change. This pipeline is not a default.']
}

function changeLines(input: {
  headline: string
  yaml: string[]
  commands: string[]
  defaults: string[]
}): string[] {
  return [
    input.headline,
    '',
    'YAML changes:',
    ...input.yaml,
    '',
    'Commands it runs:',
    ...input.commands,
    '',
    'Default pipeline for new work:',
    ...input.defaults,
    '',
    RUNS_LINE
  ]
}

function prepareCreate(
  library: DefinitionLibrary,
  projectKey: string,
  input: z.infer<typeof definitionChangeInputs.definitions_create>
): DefinitionChange {
  const { id, name, copyFrom } = input
  if (!PIPELINE_ID_REGEX.test(id)) {
    throw new LibraryError(
      'invalid_id',
      `Invalid pipeline id "${id}". Use lowercase letters, digits, "-" and "_".`
    )
  }
  if (library.get(projectKey, id)) {
    throw new LibraryError('already_exists', `Pipeline "${id}" already exists.`)
  }
  library.requireUnusedFile(projectKey, id)
  if (copyFrom !== undefined && (input.starter !== undefined || input.copyRevision === undefined)) {
    throw new LibraryError(
      'invalid_definition',
      'To copy a pipeline, send copyFrom with its current revision as copyRevision, and leave out starter.'
    )
  }
  const source =
    copyFrom === undefined
      ? null
      : currentDefinition(library, projectKey, copyFrom, input.copyRevision ?? 0)
  const starter = input.starter ?? 'blank'
  const start = { id, name, starter, ...(source === null ? {} : { copyOf: source.rawYaml }) }
  const rawYaml = newDefinitionYaml(start)
  const definition = validated(library, projectKey, id, rawYaml)
  return {
    id,
    title: definition.name,
    lines: changeLines({
      headline:
        source === null
          ? `Creates pipeline "${id}" from the ${starter} starter.`
          : `Creates pipeline "${id}" as a copy of "${source.id}" at revision ${source.revision}. Its differences from that pipeline:`,
      yaml:
        source === null
          ? rawYaml.split(/\r?\n/).map((line) => `+${line}`)
          : yamlLines(source.rawYaml, rawYaml),
      commands: commandLines(null, definition),
      defaults: defaultLines(library, projectKey, id, [], definition.defaultFor)
    }),
    save: (actor) => library.create(projectKey, { ...start, actor })
  }
}

function prepareSave(
  library: DefinitionLibrary,
  projectKey: string,
  input: z.infer<typeof definitionChangeInputs.definitions_save>
): DefinitionChange {
  const { id, yaml, expectedRevision, summary } = input
  const current = currentDefinition(library, projectKey, id, expectedRevision)
  if (current.archivedAt !== null) {
    throw new LibraryError('not_found', `Pipeline "${id}" is archived. Restore it before editing.`)
  }
  if (yaml === current.rawYaml) {
    throw new LibraryError('no_change', `Pipeline "${id}" already has this YAML.`)
  }
  const definition = validated(library, projectKey, id, yaml)
  return {
    id,
    title: definition.name,
    lines: changeLines({
      headline: `Edits pipeline "${id}" at revision ${current.revision}. Saving it makes revision ${current.revision + 1}.`,
      yaml: yamlLines(current.rawYaml, yaml),
      commands: commandLines(current.definition, definition),
      defaults: defaultLines(library, projectKey, id, current.defaultFor, definition.defaultFor)
    }),
    save: (actor) =>
      library.saveYaml(projectKey, { id, rawYaml: yaml, expectedRevision, actor, summary })
  }
}

function prepareArchive(
  library: DefinitionLibrary,
  projectKey: string,
  input: z.infer<typeof definitionChangeInputs.definitions_archive>
): DefinitionChange {
  const { id, expectedRevision } = input
  const current = currentDefinition(library, projectKey, id, expectedRevision)
  if (current.archivedAt !== null) {
    throw new LibraryError('no_change', `Pipeline "${id}" is already archived.`)
  }
  return {
    id,
    title: current.name,
    lines: changeLines({
      headline: `Archives pipeline "${id}" at revision ${current.revision}. It can't start new runs until it is restored.`,
      yaml: ['No change.'],
      commands: ['No change.'],
      defaults: defaultLines(library, projectKey, id, current.defaultFor, [])
    }),
    save: (actor) => library.archive(projectKey, { id, expectedRevision, actor })
  }
}

function prepareRestore(
  library: DefinitionLibrary,
  projectKey: string,
  input: z.infer<typeof definitionChangeInputs.definitions_restore>
): DefinitionChange {
  const { id, expectedRevision, targetRevision } = input
  const current = currentDefinition(library, projectKey, id, expectedRevision)
  const target = library
    .listRevisions(projectKey, id)
    .find((entry) => entry.revision === targetRevision)
  if (!target) {
    throw new LibraryError('not_found', `Revision ${targetRevision} of "${id}" not found.`)
  }
  const archived = current.archivedAt !== null
  if (!archived && target.rawYaml === current.rawYaml) {
    throw new LibraryError(
      'no_change',
      `Pipeline "${id}" already matches revision ${targetRevision}.`
    )
  }
  const definition = validated(library, projectKey, id, target.rawYaml)
  return {
    id,
    title: definition.name,
    lines: changeLines({
      headline: `Restores ${archived ? 'archived ' : ''}pipeline "${id}" to revision ${targetRevision}, saved as revision ${current.revision + 1}. ${archived ? 'It can start new runs again.' : `It is at revision ${current.revision} now.`}`,
      yaml: yamlLines(current.rawYaml, target.rawYaml),
      commands: commandLines(archived ? null : current.definition, definition),
      defaults: defaultLines(
        library,
        projectKey,
        id,
        archived ? [] : current.defaultFor,
        definition.defaultFor
      )
    }),
    save: (actor) =>
      library.restoreRevision(projectKey, { id, targetRevision, expectedRevision, actor })
  }
}

/**
 * Checks a change against the library as it is now and says what it would do, without saving it.
 * `save` goes through the library's own revision checks, so the preview and the write can't differ.
 */
export function prepareDefinitionChange(
  library: DefinitionLibrary,
  projectKey: string,
  action: DefinitionChangeAction,
  input: unknown
): DefinitionChange {
  switch (action) {
    case 'definitions_create':
      return prepareCreate(
        library,
        projectKey,
        changeInput(definitionChangeInputs.definitions_create, input)
      )
    case 'definitions_save':
      return prepareSave(
        library,
        projectKey,
        changeInput(definitionChangeInputs.definitions_save, input)
      )
    case 'definitions_archive':
      return prepareArchive(
        library,
        projectKey,
        changeInput(definitionChangeInputs.definitions_archive, input)
      )
    case 'definitions_restore':
      return prepareRestore(
        library,
        projectKey,
        changeInput(definitionChangeInputs.definitions_restore, input)
      )
  }
}

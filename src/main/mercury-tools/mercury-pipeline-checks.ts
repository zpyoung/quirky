// The checks every pipeline proposal passes before anyone sees it: the YAML must be a valid
// pipeline beside the rest of the library, it may not add a command Quirky doesn't already run,
// and it may not leave an issue kind without its default pipeline.

import { PIPELINE_STARTER_VALUES } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineLibraryEntry
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { starterYamlFor } from '../../shared/fork-workstreams/pipeline-starters'
import {
  parsePipelineYaml,
  validatePipelineLibrary
} from '../../shared/fork-workstreams/pipeline-yaml'
import type {
  PipelineDefaultReplacement,
  PipelineSnapshot
} from '../fork-workstreams/pipeline-store'
import { MercuryToolRefusal } from './mercury-tool-contract'

/** Refuses YAML that fails to parse or that the library would reject beside the others. */
export function checkLibrary(
  library: readonly PipelineLibraryEntry[],
  id: string,
  rawYaml: string,
  replacement: PipelineDefaultReplacement | null
): void {
  const parsed = parsePipelineYaml(id, rawYaml)
  const candidate: PipelineLibraryEntry = {
    id,
    filePath: '',
    rawYaml,
    valid: parsed.definition !== null && parsed.issues.length === 0,
    definition: parsed.definition,
    issues: parsed.issues,
    updatedAt: ''
  }
  const others = library
    .filter((entry) => entry.id !== id && entry.id !== replacement?.id)
    .concat(replacement === null ? [] : [libraryEntry(replacement.id, replacement.rawYaml)])
  const checked = validatePipelineLibrary([...others, candidate]).find((entry) => entry.id === id)
  if (!checked?.valid || checked.issues.length > 0) {
    throw new MercuryToolRefusal('invalid_args', `The YAML for ${id} is not a valid pipeline.`, {
      issues: (checked?.issues ?? parsed.issues).map((issue) => issue.message)
    })
  }
}

function libraryEntry(id: string, rawYaml: string): PipelineLibraryEntry {
  const parsed = parsePipelineYaml(id, rawYaml)
  return {
    id,
    filePath: '',
    rawYaml,
    valid: parsed.definition !== null,
    definition: parsed.definition,
    issues: parsed.issues,
    updatedAt: ''
  }
}

/** A supervisor may move commands Quirky already runs but never introduce one. */
export function checkCommands(
  library: readonly PipelineLibraryEntry[],
  before: string,
  after: string
): void {
  const trusted = new Set([
    ...library.flatMap((entry) => commandsOf(entry.definition)),
    ...commandsOf(parsePipelineYaml('trusted', before).definition),
    ...PIPELINE_STARTER_VALUES.flatMap((starter) =>
      commandsOf(parsePipelineYaml('starter', starterYamlFor(starter, 'starter', 's')).definition)
    )
  ])
  const added = commandsOf(parsePipelineYaml('candidate', after).definition).filter(
    (command) => !trusted.has(command)
  )
  if (added.length > 0) {
    throw new MercuryToolRefusal(
      'executable_trust',
      'A new gate or skip command is added only by your owner in the pipeline editor.',
      { commands: added }
    )
  }
}

function commandsOf(definition: PipelineDefinition | null): string[] {
  return (definition?.stages ?? []).flatMap((stage) => [
    ...(stage.gate.kind === 'evidence' && stage.gate.command ? [stage.gate.command] : []),
    ...stage.skipConditions.flatMap((condition) =>
      condition.kind === 'shell' ? [condition.command] : []
    )
  ])
}

/** An edit may not drop an issue kind it is the only default for; archive moves defaults. */
export function checkDefaultsKept(snapshot: PipelineSnapshot, id: string, rawYaml: string): void {
  const before = definitionOf(snapshot)?.defaultFor ?? []
  const after = parsePipelineYaml(id, rawYaml).definition?.defaultFor ?? []
  const dropped = before.filter((kind) => !after.includes(kind))
  if (dropped.length > 0) {
    throw new MercuryToolRefusal(
      'not_permitted',
      `${id} is the only default for ${dropped.join(', ')}; archive it with a replacementId instead.`
    )
  }
}

export function definitionOf(snapshot: PipelineSnapshot): PipelineDefinition | null {
  const text = snapshot.rawYaml ?? snapshot.archivedYaml
  return text === null ? null : parsePipelineYaml(snapshot.id, text).definition
}

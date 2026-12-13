// Pipelines as Mercury supervisors read and propose them. Every write goes through PipelineStore,
// the same store the pipeline editor saves through, and checks the file's revision inside the
// store's serialized queue. Runs keep the copy of the definition they started with.

import { z } from 'zod'
import { PIPELINE_STARTER_VALUES } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineRun
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { starterYamlFor } from '../../shared/fork-workstreams/pipeline-starters'
import {
  applyPipelinePatchToYaml,
  isValidPipelineId,
  parsePipelineYaml,
  validatePipelineLibrary
} from '../../shared/fork-workstreams/pipeline-yaml'
import type {
  PipelineDefaultReplacement,
  PipelineRevisionWrite,
  PipelineSnapshot,
  PipelineStore
} from '../fork-workstreams/pipeline-store'
import {
  MercuryToolRefusal,
  type MercuryApplyResult,
  type MercuryProposalOperation,
  type MercuryProposalPlan,
  type MercuryProposalTarget,
  type MercuryRecovery,
  type MercuryResourceRead
} from './mercury-tool-contract'
import { mercuryTextDiff } from './mercury-text-diff'

export type MercuryPipelinePort = {
  store: Pick<
    PipelineStore,
    'list' | 'snapshot' | 'archived' | 'writeAt' | 'archiveAt' | 'unarchiveAt'
  >
  /** Every workstream's pipeline run, for the references a change shows. */
  runs(): Promise<{ workstreamId: string; run: PipelineRun }[]>
}

/** What a pipeline write applies; every pipeline operation and rollback has this shape. */
type PipelineChange =
  /** `before` is the text at the base revision, so a resumed apply can still name its rollback. */
  | { action: 'write'; rawYaml: string; before: string | null }
  | { action: 'archive'; replacement: PipelineDefaultReplacement | null }
  | { action: 'unarchive'; replacement: PipelineDefaultReplacement | null }

const PipelineId = z
  .string()
  .min(1)
  .refine(isValidPipelineId, 'A pipeline id is lowercase letters, digits and dashes.')
const Revision = z.string().min(1).describe('The revision quirky_pipeline_get returned.')
const Yaml = z.string().min(1).max(200_000).describe('The complete pipeline YAML.')

const replacementSchema = z
  .object({ id: PipelineId, revision: z.string(), rawYaml: z.string() })
  .strict()
const changeSchema = z.discriminatedUnion('action', [
  z
    .object({ action: z.literal('write'), rawYaml: z.string(), before: z.string().nullable() })
    .strict(),
  z.object({ action: z.literal('archive'), replacement: replacementSchema.nullable() }).strict(),
  z.object({ action: z.literal('unarchive'), replacement: replacementSchema.nullable() }).strict()
])

const getArgs = z.object({ id: PipelineId }).strict()
const createArgs = z
  .object({
    id: PipelineId,
    name: z.string().trim().min(1).max(120),
    rawYaml: Yaml.optional(),
    starter: z.enum(PIPELINE_STARTER_VALUES).optional()
  })
  .strict()
  .refine((args) => (args.rawYaml === undefined) !== (args.starter === undefined), {
    message: 'Give either rawYaml or starter.'
  })
const cloneArgs = z
  .object({ sourceId: PipelineId, id: PipelineId, name: z.string().trim().min(1).max(120) })
  .strict()
const editArgs = z.object({ id: PipelineId, baseRevision: Revision, rawYaml: Yaml }).strict()
const archiveArgs = z
  .object({
    id: PipelineId,
    baseRevision: Revision,
    replacementId: PipelineId.optional().describe(
      'The pipeline that becomes the default for the issue kinds this one is the default for.'
    )
  })
  .strict()
const unarchiveArgs = z.object({ id: PipelineId, baseRevision: Revision }).strict()

export function mercuryPipelineReads(port: MercuryPipelinePort): MercuryResourceRead[] {
  return [
    {
      name: 'pipeline_list',
      description: 'List the pipelines with their default issue kinds, validity and revisions.',
      roles: ['avatar'],
      args: z.object({}).strict(),
      read: async () => {
        const library = await port.store.list()
        return {
          pipelines: library.map((entry) => ({
            id: entry.id,
            name: entry.definition?.name ?? entry.id,
            valid: entry.valid,
            defaultFor: entry.definition?.defaultFor ?? [],
            stages: entry.definition?.stages.map((stage) => stage.id) ?? []
          })),
          archived: await port.store.archived()
        }
      }
    },
    {
      name: 'pipeline_get',
      description:
        "Read one pipeline's YAML, validation issues and revision, with what references it: the issue kinds it is the default for and the runs that keep their own copy.",
      roles: ['avatar'],
      args: getArgs,
      read: async (_caller, args) => {
        const id = String(args.id)
        const snapshot = await port.store.snapshot(id)
        if (snapshot.rawYaml === null && snapshot.archivedYaml === null) {
          throw new MercuryToolRefusal('not_found', `No pipeline ${id} exists.`)
        }
        const text = snapshot.rawYaml ?? snapshot.archivedYaml ?? ''
        const parsed = parsePipelineYaml(id, text)
        return {
          id,
          archived: snapshot.rawYaml === null,
          rawYaml: text,
          issues: parsed.issues,
          revision: snapshot.revision,
          references: await references(port, id, parsed.definition)
        }
      }
    }
  ]
}

export function mercuryPipelineOperations(port: MercuryPipelinePort): MercuryProposalOperation[] {
  const shared = {
    roles: ['avatar'] as const,
    replan: async (
      _caller: unknown,
      planTarget: MercuryProposalTarget,
      payload: Record<string, unknown>
    ) =>
      planChange(
        port,
        planTarget.id,
        await port.store.snapshot(planTarget.id),
        await refreshed(port, planTarget.id, readChange(payload))
      ),
    apply: (
      _actor: unknown,
      proposalTarget: MercuryProposalTarget,
      base: string,
      payload: Record<string, unknown>
    ) => applyChange(port, proposalTarget, base, payload),
    recover: (
      proposalTarget: MercuryProposalTarget,
      base: string,
      payload: Record<string, unknown>
    ) => recoverChange(port, proposalTarget, base, payload)
  }
  return [
    {
      ...shared,
      name: 'pipeline_create',
      description:
        'Propose a new pipeline from complete YAML or a starter. Inside a plan, an existing pipeline with this id is kept instead.',
      args: createArgs,
      existing: async (_caller, args) => {
        const snapshot = await port.store.snapshot(String(args.id))
        return snapshot.rawYaml === null
          ? null
          : {
              target: target(snapshot.id),
              revision: snapshot.revision,
              record: { id: snapshot.id }
            }
      },
      plan: async (_caller, args) => {
        const id = String(args.id)
        const snapshot = await port.store.snapshot(id)
        if (snapshot.rawYaml !== null) {
          throw new MercuryToolRefusal('invalid_args', `Pipeline ${id} already exists; edit it.`)
        }
        const rawYaml =
          typeof args.rawYaml === 'string'
            ? args.rawYaml
            : starterYamlFor(
                z.enum(PIPELINE_STARTER_VALUES).parse(args.starter),
                id,
                String(args.name)
              )
        return planChange(port, id, snapshot, { action: 'write', rawYaml, before: null })
      }
    },
    {
      ...shared,
      name: 'pipeline_clone',
      description: 'Propose a copy of an existing pipeline under a new id and name.',
      args: cloneArgs,
      plan: async (_caller, args) => {
        const source = await port.store.snapshot(String(args.sourceId))
        const parsed = source.rawYaml === null ? null : parsePipelineYaml(source.id, source.rawYaml)
        if (source.rawYaml === null || !parsed?.definition) {
          throw new MercuryToolRefusal('not_found', `No valid pipeline ${source.id} exists.`)
        }
        const id = String(args.id)
        const snapshot = await port.store.snapshot(id)
        if (snapshot.rawYaml !== null) {
          throw new MercuryToolRefusal('invalid_args', `Pipeline ${id} already exists.`)
        }
        const definition: PipelineDefinition = {
          ...parsed.definition,
          id,
          name: String(args.name),
          defaultFor: []
        }
        const rawYaml = applyPipelinePatchToYaml(source.rawYaml, definition)
        return planChange(port, id, snapshot, { action: 'write', rawYaml, before: null })
      }
    },
    {
      ...shared,
      name: 'pipeline_edit',
      description:
        "Propose replacing a pipeline's complete YAML. The proposal shows the exact diff; runs already started keep their own copy.",
      args: editArgs,
      plan: async (_caller, args) => {
        const snapshot = await current(port, String(args.id), String(args.baseRevision))
        return planChange(port, snapshot.id, snapshot, {
          action: 'write',
          rawYaml: String(args.rawYaml),
          before: snapshot.rawYaml
        })
      }
    },
    {
      ...shared,
      name: 'pipeline_archive',
      description:
        'Propose archiving a pipeline. One that is the default for an issue kind needs replacementId, which takes over those kinds in the same step.',
      args: archiveArgs,
      plan: async (_caller, args) => {
        const id = String(args.id)
        const snapshot = await current(port, id, String(args.baseRevision))
        const kinds = definitionOf(snapshot)?.defaultFor ?? []
        const replacementId = typeof args.replacementId === 'string' ? args.replacementId : null
        const replacement =
          replacementId === null ? null : await takeOver(port, replacementId, id, kinds)
        return planChange(port, id, snapshot, { action: 'archive', replacement })
      }
    },
    {
      ...shared,
      name: 'pipeline_unarchive',
      description: 'Propose bringing an archived pipeline back into the library.',
      args: unarchiveArgs,
      plan: async (_caller, args) => {
        const snapshot = await current(port, String(args.id), String(args.baseRevision))
        return planChange(port, snapshot.id, snapshot, { action: 'unarchive', replacement: null })
      }
    }
  ]
}

async function current(
  port: MercuryPipelinePort,
  id: string,
  baseRevision: string
): Promise<PipelineSnapshot> {
  const snapshot = await port.store.snapshot(id)
  if (snapshot.rawYaml === null && snapshot.archivedYaml === null) {
    throw new MercuryToolRefusal('not_found', `No pipeline ${id} exists.`)
  }
  if (snapshot.revision !== baseRevision) {
    throw new MercuryToolRefusal(
      'stale_revision',
      'The pipeline changed since that revision; read it again.',
      { revision: snapshot.revision }
    )
  }
  return snapshot
}

/** The replacement's YAML with `kinds` added to its defaults. */
async function takeOver(
  port: MercuryPipelinePort,
  replacementId: string,
  archivedId: string,
  kinds: PipelineDefinition['defaultFor']
): Promise<PipelineDefaultReplacement> {
  const snapshot = await port.store.snapshot(replacementId)
  const definition = definitionOf(snapshot)
  if (snapshot.rawYaml === null || definition === null || replacementId === archivedId) {
    throw new MercuryToolRefusal('not_found', `No valid pipeline ${replacementId} can take over.`)
  }
  const next = applyPipelinePatchToYaml(snapshot.rawYaml, {
    ...definition,
    defaultFor: [...new Set([...definition.defaultFor, ...kinds])]
  })
  return { id: replacementId, revision: snapshot.revision, rawYaml: next }
}

/** A replayed change is planned against the pipeline, and any replacement, as they are now. */
async function refreshed(
  port: MercuryPipelinePort,
  id: string,
  change: PipelineChange
): Promise<PipelineChange> {
  if (change.action === 'write') {
    return { ...change, before: (await port.store.snapshot(id)).rawYaml }
  }
  if (change.replacement === null) {
    return change
  }
  const snapshot = await port.store.snapshot(change.replacement.id)
  return { ...change, replacement: { ...change.replacement, revision: snapshot.revision } }
}

function readChange(payload: Record<string, unknown>): PipelineChange {
  const parsed = changeSchema.safeParse(payload)
  if (!parsed.success) {
    throw new MercuryToolRefusal('invalid_args', 'That pipeline change no longer validates.')
  }
  return parsed.data
}

/** Validates the change against the whole library and builds what the reviewer sees. */
async function planChange(
  port: MercuryPipelinePort,
  id: string,
  snapshot: PipelineSnapshot,
  change: PipelineChange
): Promise<MercuryProposalPlan> {
  const library = await port.store.list()
  const before = snapshot.rawYaml ?? ''
  const diff: string[] = []
  const permissionChanges: string[] = []
  const affected = [`pipeline ${id}`]
  if (change.action === 'write') {
    checkLibrary(library, id, change.rawYaml, null)
    checkCommands(library, before, change.rawYaml)
    checkDefaultsKept(snapshot, id, change.rawYaml)
    if (change.rawYaml === before) {
      return emptyPlan(id, snapshot)
    }
    diff.push(snapshot.rawYaml === null ? `Create ${id}.yaml:` : `Edit ${id}.yaml:`)
    diff.push(...mercuryTextDiff(before, change.rawYaml))
  } else if (change.action === 'archive') {
    if (snapshot.rawYaml === null) {
      return emptyPlan(id, snapshot)
    }
    const kinds = definitionOf(snapshot)?.defaultFor ?? []
    if (kinds.length > 0 && change.replacement === null) {
      throw new MercuryToolRefusal(
        'not_permitted',
        `${id} is the default for ${kinds.join(', ')}; name a replacementId to take it over.`
      )
    }
    diff.push(`Archive ${id}.yaml; it leaves the library and can be brought back.`)
  } else {
    if (snapshot.archivedYaml === null) {
      return emptyPlan(id, snapshot)
    }
    checkLibrary(library, id, snapshot.archivedYaml, change.replacement)
    diff.push(`Bring ${id}.yaml back from the archive.`)
  }
  if (change.action !== 'write' && change.replacement !== null) {
    const replaced = library.find((entry) => entry.id === change.replacement?.id)
    affected.push(`pipeline ${change.replacement.id}`)
    diff.push(`Edit ${change.replacement.id}.yaml:`)
    diff.push(...mercuryTextDiff(replaced?.rawYaml ?? '', change.replacement.rawYaml))
    permissionChanges.push(`${change.replacement.id} becomes the default for its new issue kinds`)
  }
  const runs = (await port.runs()).filter(
    ({ run }) => run.pipelineId === id && run.status === 'running'
  )
  if (runs.length > 0) {
    affected.push(`${runs.length} running workstream(s) keep the copy of ${id} they started with`)
  }
  return {
    target: target(id),
    baseRevision: snapshot.revision,
    payload: change,
    summary: `${change.action === 'write' ? (snapshot.rawYaml === null ? 'create' : 'edit') : change.action} the pipeline ${id}`,
    affected,
    permissionChanges,
    diff,
    projected: { id }
  }
}

function emptyPlan(id: string, snapshot: PipelineSnapshot): MercuryProposalPlan {
  return {
    target: target(id),
    baseRevision: snapshot.revision,
    payload: {},
    summary: `change nothing on ${id}`,
    affected: [],
    permissionChanges: [],
    diff: []
  }
}

/** Refuses YAML that fails to parse or that the library would reject beside the others. */
function checkLibrary(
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
function checkCommands(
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
function checkDefaultsKept(snapshot: PipelineSnapshot, id: string, rawYaml: string): void {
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

function definitionOf(snapshot: PipelineSnapshot): PipelineDefinition | null {
  const text = snapshot.rawYaml ?? snapshot.archivedYaml
  return text === null ? null : parsePipelineYaml(snapshot.id, text).definition
}

async function references(
  port: MercuryPipelinePort,
  id: string,
  definition: PipelineDefinition | null
) {
  const runs = (await port.runs()).filter(({ run }) => run.pipelineId === id)
  return {
    defaultFor: definition?.defaultFor ?? [],
    runs: runs.map(({ workstreamId, run }) => ({
      workstreamId,
      pipelineRunId: run.id,
      status: run.status,
      pinned:
        definition !== null && sameDefinition(run.definition, definition) ? 'current' : 'older'
    }))
  }
}

function sameDefinition(a: PipelineDefinition, b: PipelineDefinition): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

async function applyChange(
  port: MercuryPipelinePort,
  proposalTarget: MercuryProposalTarget,
  baseRevision: string,
  payload: Record<string, unknown>
): Promise<MercuryApplyResult> {
  const parsed = changeSchema.safeParse(payload)
  if (proposalTarget.kind !== 'pipeline' || !parsed.success) {
    return { state: 'refused', reason: 'The proposed change no longer validates.' }
  }
  const id = proposalTarget.id
  const change = parsed.data
  const before = await port.store.snapshot(id)
  const replaced =
    change.action === 'write' || change.replacement === null
      ? null
      : await port.store.snapshot(change.replacement.id)
  let written: PipelineRevisionWrite
  try {
    written =
      change.action === 'write'
        ? await port.store.writeAt(id, baseRevision, change.rawYaml)
        : change.action === 'archive'
          ? await port.store.archiveAt(id, baseRevision, change.replacement)
          : await port.store.unarchiveAt(id, baseRevision, change.replacement)
  } catch (error) {
    return { state: 'refused', reason: error instanceof Error ? error.message : String(error) }
  }
  if (written.state === 'stale') {
    const fresh = await planChange(port, id, await port.store.snapshot(id), change).catch(
      () => null
    )
    return { state: 'stale', revision: written.revision, freshDiff: fresh?.diff ?? [] }
  }
  return {
    state: 'applied',
    revision: written.revision,
    rollback: rollbackOf(before, change, replaced)
  }
}

/** The change that puts the pipeline, and any replacement it edited, back as they were. */
function rollbackOf(
  before: PipelineSnapshot,
  change: PipelineChange,
  replaced: PipelineSnapshot | null
): Record<string, unknown> {
  const replacement =
    replaced === null || replaced.rawYaml === null
      ? null
      : { id: replaced.id, revision: replaced.revision, rawYaml: replaced.rawYaml }
  if (change.action === 'write') {
    return before.rawYaml === null
      ? { action: 'archive', replacement: null }
      : { action: 'write', rawYaml: before.rawYaml, before: change.rawYaml }
  }
  return change.action === 'archive'
    ? { action: 'unarchive', replacement }
    : { action: 'archive', replacement }
}

async function recoverChange(
  port: MercuryPipelinePort,
  proposalTarget: MercuryProposalTarget,
  baseRevision: string,
  payload: Record<string, unknown>
): Promise<MercuryRecovery> {
  const change = changeSchema.safeParse(payload)
  if (!change.success) {
    return { state: 'unknown', reason: 'The proposed change no longer validates.' }
  }
  const snapshot = await port.store.snapshot(proposalTarget.id)
  if (snapshot.revision === baseRevision) {
    return { state: 'not_applied' }
  }
  const done =
    change.data.action === 'write'
      ? snapshot.rawYaml === change.data.rawYaml
      : change.data.action === 'archive'
        ? snapshot.rawYaml === null && snapshot.archivedYaml !== null
        : snapshot.rawYaml !== null && snapshot.archivedYaml === null
  const rollback: Record<string, unknown> | null =
    change.data.action === 'write'
      ? change.data.before === null
        ? { action: 'archive', replacement: null }
        : { action: 'write', rawYaml: change.data.before, before: change.data.rawYaml }
      : change.data.replacement !== null
        ? null
        : { action: change.data.action === 'archive' ? 'unarchive' : 'archive', replacement: null }
  if (!done || rollback === null) {
    return { state: 'unknown', reason: 'Quirky stopped while writing this; read the pipeline.' }
  }
  return { state: 'applied', result: { state: 'applied', revision: snapshot.revision, rollback } }
}

function target(id: string): MercuryProposalTarget {
  return { kind: 'pipeline', id }
}

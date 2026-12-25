import type { Invocation } from '@quirky/plugin-sdk'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import {
  chooseTab,
  continueRun,
  describeNow,
  hasTimeToOpen,
  openPending,
  retryStep,
  startTerminal,
  statusOf,
  workOn,
  type PresetWork
} from './preset-dispatch'
import { requireSameBindings } from './preset-gate'
import { placesFor, requirePlace } from './preset-place'
import {
  digestOfPreview,
  isBlocked,
  resolveSteps,
  savedSteps,
  type ResolvedStep
} from './preset-resolution'
import { describeRun } from './preset-results'
import { ReferenceRefusal } from './reference-refusal'
import {
  expectedRevision,
  hostCommand,
  id,
  operationId,
  projectKey,
  readCommand,
  steppedCommand,
  writeCommand,
  type Call,
  type Command,
  type InStore
} from './scoped-command'
import { placesToStart, withdrawalsOf } from './start-checks'
import { isUnresolved } from './start-progress'
import type { PresetRun } from './store/preset-run-store'
import { labelSchema } from './user-text'
import { visibleTo } from './visible-entry'
import { presetFields, requireSavable, type Preset, type PresetStep } from './workspace-preset'

const place = z.string().min(1).max(4110)
const runId = z.string().regex(/^run_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)

const listInput = z.strictObject({ projectKey })
const readInput = z.strictObject({ projectKey, id })
const saveInput = z
  .strictObject({
    projectKey,
    operationId,
    /** Absent for a new one. */
    id: id.optional(),
    expectedRevision: expectedRevision.optional(),
    ...presetFields
  })
  .refine((input) => (input.id === undefined) === (input.expectedRevision === undefined))
const deleteInput = z.strictObject({ projectKey, operationId, id, expectedRevision })
const previewInput = z.strictObject({ projectKey, presetId: id, place })
const openInput = z.strictObject({
  projectKey,
  runId,
  presetId: id,
  revision: expectedRevision,
  place,
  /** Of exactly what the person reviewed. */
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})
const runInput = z.strictObject({ projectKey, runId })
const resumeInput = z
  .strictObject({
    projectKey,
    runId,
    /** One step to try again. Absent to go on with the ones that were never tried. */
    stepId: id.optional(),
    /** For a tab that shows another page now: accept it, or open the page beside it. */
    choice: z.enum(['use', 'open']).optional()
  })
  .refine(({ stepId, choice }) => stepId !== undefined || choice === undefined)
const terminalInput = z.strictObject({
  projectKey,
  runId,
  stepId: id,
  reviewed: z.strictObject({ workspaceId: place, title: labelSchema })
})

type PreviewInput = z.infer<typeof previewInput>
type OpenInput = z.infer<typeof openInput>
type ResumeInput = z.infer<typeof resumeInput>
type TerminalInput = z.infer<typeof terminalInput>

/** One entry for each preset and workspace that something is being opened in. */
const opening = new Map<string, { asked: string; work: Promise<object> }>()

/** The same request joins the one under way. Any other waits, so no step is asked for twice. */
async function oneAtATime(
  where: string,
  asked: string,
  work: () => Promise<object>
): Promise<object> {
  for (let other = opening.get(where); other; other = opening.get(where)) {
    if (other.asked === asked) {
      return other.work
    }
    await other.work.catch(() => null)
  }
  const mine = { asked, work: work().finally(() => opening.delete(where)) }
  opening.set(where, mine)
  return mine.work
}

const whereOf = (project: string, presetId: string, workspaceKey: string): string =>
  JSON.stringify([project, presetId, workspaceKey])

/** A preset, a place and everything saved about both, from one moment. */
function readForPreview(
  call: Pick<Call<unknown>, 'resources' | 'bindings' | 'starts' | 'presets' | 'presetSlots'> &
    Pick<Call<unknown>, 'catalog' | 'caller'>,
  input: PreviewInput
) {
  const { catalog, caller, presets } = call
  const preset = presets.find(input.presetId)
  if (!preset) {
    throw new ReferenceRefusal('not_found')
  }
  const workspace = requirePlace({ caller, catalog, projectKey: input.projectKey }, input.place)
  const where = { presetId: preset.id, workspaceKey: workspace.id }
  return {
    preset,
    workspace,
    caller,
    saved: savedSteps(call, where, preset.definition.steps),
    withdrawals: withdrawalsOf(catalog, input.projectKey),
    names: new Map(placesToStart(catalog, input.projectKey).map(({ id: key, name }) => [key, name]))
  }
}
type Previewed = ReturnType<typeof readForPreview>

const digestFor = (
  { preset, workspace, withdrawals }: Omit<Previewed, 'saved' | 'names'>,
  steps: ResolvedStep[]
): string =>
  digestOfPreview({
    presetId: preset.id,
    revision: preset.revision,
    workspaceKey: workspace.id,
    withdrawals,
    steps
  })

/** A paired device only draws the row, so it gets nothing that names the step or its source. */
function stepFor({ kind }: Pick<Invocation, 'kind'>, step: PresetStep) {
  if (kind === 'desktop') {
    return step
  }
  if (step.kind === 'resource') {
    return { kind: step.kind, required: step.required }
  }
  const { id: _id, ...shown } = step
  return shown
}

function describeRow({ caller, names }: Previewed, resolved: ResolvedStep) {
  const { step, entry, outcome, reason, notes, agentName } = resolved
  const source = entry?.source
  return {
    step: stepFor(caller, step),
    entry: entry && visibleTo(caller, entry),
    outcome,
    reason,
    notes,
    agentName,
    /** Where the file is instead. Null too when that workspace is gone. */
    otherWorkspace:
      reason === 'other_workspace' && source?.kind === 'workspace-path'
        ? (names.get(source.workspaceKey ?? '') ?? null)
        : null
  }
}

async function preview(
  context: ResourceContext,
  input: PreviewInput,
  inStore: InStore<PreviewInput>
): Promise<object> {
  const read = await inStore((call) => readForPreview(call, input))
  const { caller, preset, workspace, saved } = read
  const where = { projectKey: input.projectKey, workspaceId: workspace.id }
  const { neverOpened, steps } = await resolveSteps(context, where, saved)
  const shown = {
    presetId: preset.id,
    name: preset.name,
    workspaceName: workspace.name,
    neverOpened,
    isBlocked: isBlocked({ steps }),
    toOpen: steps.filter(({ outcome }) => outcome === 'open' || outcome === 'show').length,
    steps: steps.map((resolved) => describeRow(read, resolved))
  }
  return caller.kind === 'desktop'
    ? {
        ...shown,
        revision: preset.revision,
        digest: digestFor(read, steps),
        /** Names this preview, so a second press opens nothing more. */
        runId: `run_${randomUUID()}`
      }
    : shown
}

const isSameRun = (run: PresetRun, input: OpenInput): boolean =>
  run.presetId === input.presetId &&
  run.presetRevision === input.revision &&
  run.workspaceKey === input.place &&
  run.digest === input.digest

/** Saves the run in one piece, so an interrupted one can be continued. */
async function openReviewed(work: PresetWork, input: OpenInput): Promise<void> {
  const { context, inStore } = work
  const { presetId, revision } = input
  const readReviewed = (call: Call<unknown>): Previewed => {
    const read = readForPreview(call, input)
    if (read.preset.revision !== revision) {
      throw new ReferenceRefusal('preset_changed')
    }
    return read
  }
  /** Null once this run was saved. */
  const read = await inStore((call) => {
    const run = call.presetRuns.find(input.runId)
    if (run && !isSameRun(run, input)) {
      throw new ReferenceRefusal('operation_reused')
    }
    if (!run && !call.presets.find(presetId)) {
      throw new ReferenceRefusal('preset_changed')
    }
    return run ? null : readReviewed(call)
  })
  if (!read) {
    return
  }
  if (!hasTimeToOpen(work)) {
    throw new ReferenceRefusal('start_unavailable')
  }
  const where = { projectKey: input.projectKey, workspaceId: read.workspace.id }
  const resolution = await resolveSteps(context, where, read.saved)
  if (resolution.neverOpened) {
    throw new ReferenceRefusal('workspace_not_opened')
  }
  if (digestFor(read, resolution.steps) !== input.digest) {
    throw new ReferenceRefusal('preset_changed')
  }
  if (isBlocked(resolution)) {
    throw new ReferenceRefusal('preset_blocked')
  }
  const results = resolution.steps.map((resolved) => ({
    ...statusOf(resolved),
    stepId: resolved.step.id,
    bindingRevision: resolved.entry?.binding.revision ?? null
  }))
  await inStore((call) => {
    const { preset, workspace, withdrawals } = readReviewed(call)
    if (withdrawals !== read.withdrawals) {
      throw new ReferenceRefusal('preset_changed')
    }
    requireSameBindings(call, preset.definition, results)
    call.presetRuns.create(
      {
        id: input.runId,
        presetId,
        presetRevision: revision,
        definition: preset.definition,
        workspaceKey: workspace.id,
        workspaceName: workspace.name,
        digest: input.digest,
        withdrawals
      },
      results
    )
  })
  const pending = resolution.steps.filter((_step, at) => results[at]?.status === 'pending')
  await openPending(work, input.runId, pending)
}

function open(context: ResourceContext, input: OpenInput, inStore: InStore<OpenInput>) {
  const work = workOn(context, input.projectKey, inStore)
  const where = whereOf(input.projectKey, input.presetId, input.place)
  const asked = JSON.stringify([input.revision, input.digest])
  return oneAtATime(where, asked, async () => {
    await openReviewed(work, input)
    return describeNow(work, input.runId)
  })
}

async function resume(
  context: ResourceContext,
  input: ResumeInput,
  inStore: InStore<ResumeInput>
): Promise<object> {
  const { stepId, choice } = input
  const work = workOn(context, input.projectKey, inStore)
  const where = await inStore(({ presetRuns }) => {
    const run = presetRuns.find(input.runId)
    if (!run) {
      throw new ReferenceRefusal('preset_changed')
    }
    return whereOf(input.projectKey, run.presetId, run.workspaceKey)
  })
  const asked = JSON.stringify([input.runId, stepId ?? null, choice ?? null])
  return oneAtATime(where, asked, async () => {
    if (hasTimeToOpen(work)) {
      const step = { projectKey: input.projectKey, runId: input.runId, stepId: stepId ?? '' }
      await (choice
        ? chooseTab(work, step, choice)
        : stepId
          ? retryStep(work, step)
          : continueRun(work, input.runId))
    }
    return describeNow(work, input.runId)
  })
}

/** Terminals being started, so a second press of the same button joins the first. */
const starting = new Map<string, Promise<object>>()

function start(
  context: ResourceContext,
  input: TerminalInput,
  inStore: InStore<TerminalInput>
): Promise<object> {
  const button = JSON.stringify([input.projectKey, input.runId, input.stepId, input.reviewed])
  const pressed = starting.get(button)
  if (pressed) {
    return pressed
  }
  const work = workOn(context, input.projectKey, inStore)
  const started = startTerminal(work, input, input.reviewed)
    .then(() => describeNow(work, input.runId))
    .finally(() => starting.delete(button))
  starting.set(button, started)
  return started
}

/** Terminals and agents of this preset that may be open somewhere, for before it is deleted. */
function unresolvedOf(
  { presetSlots, starts, catalog, input }: Call<{ projectKey: string }>,
  preset: Preset
) {
  const places = new Map(placesToStart(catalog, input.projectKey).map((one) => [one.id, one.name]))
  return presetSlots.ofPreset(preset.id).flatMap(({ workspaceKey, slots }) =>
    preset.definition.steps.flatMap((step) => {
      const slot = slots.get(step.id)
      const workspaceName = places.get(workspaceKey)
      if (!slot || workspaceName === undefined || step.kind === 'resource') {
        return []
      }
      const begun = slot.startId ? starts.find(slot.startId) : null
      const isOpen =
        step.kind === 'terminal' ? slot.state !== 'held' : !!begun && isUnresolved(begun)
      return isOpen ? [{ step, workspaceName }] : []
    })
  )
}

export const presetCommands: Readonly<Record<string, Command>> = {
  'presets.list': readCommand(listInput, ({ presets, presetRuns, input, catalog, caller }) => {
    const items = presets.list()
    const revisions = new Map(items.map(({ id: presetId, revision }) => [presetId, revision]))
    const places = placesFor({ caller, catalog, projectKey: input.projectKey })
    const canStillGoOn = (run: PresetRun) =>
      revisions.get(run.presetId) === run.presetRevision &&
      run.withdrawals === withdrawalsOf(catalog, input.projectKey) &&
      places.some((one) => one.place === run.workspaceKey)
    return {
      items: items.map(({ id: presetId, name, revision, definition }) => ({
        id: presetId,
        name,
        revision,
        entries: definition.steps.length
      })),
      places,
      ...(caller.kind === 'desktop'
        ? {
            /** Those that stopped before the end. Nothing goes on with them by itself. */
            unfinished: presetRuns
              .unfinished()
              .filter(canStillGoOn)
              .map(({ id: unfinishedId, presetId, workspaceKey, workspaceName }) => ({
                runId: unfinishedId,
                presetId,
                place: workspaceKey,
                workspaceName
              }))
          }
        : {})
    }
  }),
  'presets.read': hostCommand(
    readInput,
    'desktop',
    (call) => {
      const { presets, resources, input } = call
      const preset = presets.find(input.id)
      if (!preset) {
        throw new ReferenceRefusal('not_found')
      }
      return {
        preset,
        /** Those that are still saved, for their names. */
        entries: preset.definition.steps.flatMap((step) => {
          const entry = step.kind === 'resource' ? resources.find(step.resourceId) : null
          return entry ? [entry] : []
        }),
        unresolved: unresolvedOf(call, preset)
      }
    },
    async (_context, value) => value
  ),
  'presets.save': writeCommand(
    'presets.save',
    saveInput,
    ({ presets, resources, input }) => {
      const { name, definition } = input
      const before =
        input.id !== undefined && input.expectedRevision !== undefined
          ? presets.requireRevision(input.id, input.expectedRevision)
          : null
      requireSavable({ name, definition }, before?.definition ?? null, (resourceId) =>
        resources.find(resourceId)
      )
      if (!before) {
        return { subjectId: presets.create({ name, definition }), outcome: 'created' }
      }
      presets.update(before.id, before.revision, { name, definition })
      return { subjectId: before.id, outcome: 'updated' }
    },
    ({ presets }, { subjectId }) => {
      const preset = presets.find(subjectId)
      if (!preset) {
        throw new ReferenceRefusal('not_found')
      }
      return { preset }
    }
  ),
  /** Its tabs, terminals and agents stay as they are. */
  'presets.delete': writeCommand(
    'presets.delete',
    deleteInput,
    ({ presets, input }) => {
      presets.remove(input.id, input.expectedRevision)
      return { subjectId: input.id, outcome: 'deleted' }
    },
    (_call, { subjectId }) => ({ id: subjectId })
  ),
  /** Asks what opening it would do, and changes nothing. */
  'presets.preview': steppedCommand(previewInput, preview, 'read'),
  /** Opens files, pages and dashboards. Terminals and agents wait for their own review. */
  'presets.open': steppedCommand(openInput, open),
  'presets.resume': steppedCommand(resumeInput, resume),
  'presets.startTerminal': steppedCommand(terminalInput, start),
  'presets.run': hostCommand(
    runInput,
    'desktop',
    (call) => describeRun(call, call.input.projectKey, call.input.runId),
    async (_context, value) => value
  )
}

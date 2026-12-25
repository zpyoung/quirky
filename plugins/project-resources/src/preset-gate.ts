import type { ProjectCatalog } from '@quirky/plugin-sdk'
import type { ResourceContext } from './approved-projects'
import {
  isBlocked,
  resolveSteps,
  savedSteps,
  type Resolution,
  type ResolvedStep
} from './preset-resolution'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import { placesToStart, withdrawalsOf } from './start-checks'
import type { PresetRun, RunStep } from './store/preset-run-store'

type PresetCall = Pick<
  Stores,
  'resources' | 'bindings' | 'starts' | 'presets' | 'presetSlots' | 'presetRuns'
> & { catalog: ProjectCatalog }
/** Opens the store for a moment, after checking the grant again. */
export type ReadPresets = <R>(work: (call: PresetCall) => R) => Promise<R>

/** The run, but only while everything it was reviewed with still stands. */
export function requireCurrentRun(
  { presets, presetRuns, catalog }: Pick<PresetCall, 'presets' | 'presetRuns' | 'catalog'>,
  projectKey: string,
  runId: string
): PresetRun {
  const run = presetRuns.find(runId)
  if (
    !run ||
    presets.find(run.presetId)?.revision !== run.presetRevision ||
    withdrawalsOf(catalog, projectKey) !== run.withdrawals ||
    !placesToStart(catalog, projectKey).some(({ id }) => id === run.workspaceKey)
  ) {
    throw new ReferenceRefusal('preset_changed')
  }
  return run
}

/**
 * In each transaction that lets something be sent, because the store may have changed since the look
 * before it. `ownStep` is left to a caller that says itself what became of it.
 */
export function requireSameBindings(
  { resources }: Pick<PresetCall, 'resources'>,
  { steps }: PresetRun['definition'],
  results: Pick<RunStep, 'stepId' | 'bindingRevision'>[],
  ownStep?: string
): void {
  for (const step of steps) {
    if (step.kind !== 'resource' || !step.required || step.id === ownStep) {
      continue
    }
    const entry = resources.find(step.resourceId)
    if (!entry) {
      throw new ReferenceRefusal('preset_blocked')
    }
    const reviewed = results.find(({ stepId }) => stepId === step.id)
    if (entry.binding.revision !== reviewed?.bindingRevision) {
      throw new ReferenceRefusal('preset_changed')
    }
  }
}

/** Open or shown, and still what was asked for. */
export const isReady = ({ status, reason }: Pick<RunStep, 'status' | 'reason'>): boolean =>
  status === 'opened' || status === 'shown' || (status === 'reused' && reason !== 'elsewhere')

export type RunLook = Pick<Resolution, 'neverOpened'> & {
  run: PresetRun
  /** What was saved about each step before anyone was asked. */
  results: Map<string, RunStep>
  steps: Map<string, ResolvedStep>
}

/** Everything that the run requires as it is now, together with the steps the caller names. */
export async function lookAtRun(
  context: ResourceContext,
  { projectKey, runId, also = [] }: { projectKey: string; runId: string; also?: string[] },
  inStore: ReadPresets
): Promise<RunLook> {
  const { run, saved, results } = await inStore((call) => {
    const run = requireCurrentRun(call, projectKey, runId)
    const steps = run.definition.steps.filter(({ id, required }) => required || also.includes(id))
    return {
      run,
      saved: savedSteps(call, run, steps),
      results: new Map(call.presetRuns.stepsOf(runId).map((step) => [step.stepId, step]))
    }
  })
  const { neverOpened, steps } =
    saved.length === 0
      ? { neverOpened: false, steps: [] }
      : await resolveSteps(context, { projectKey, workspaceId: run.workspaceKey }, saved)
  return { run, results, neverOpened, steps: new Map(steps.map((step) => [step.step.id, step])) }
}

/** `forStart` is for a terminal or an agent, which come after everything that is required. */
export function requirePassed({ results, steps }: RunLook, forStart: boolean): void {
  const required = [...steps.values()].filter(({ step }) => step.required)
  if (isBlocked({ steps: required })) {
    throw new ReferenceRefusal('preset_blocked')
  }
  for (const { step, entry } of required) {
    const result = results.get(step.id)
    if (step.kind !== 'resource') {
      continue
    }
    if (entry?.binding.revision !== result?.bindingRevision) {
      throw new ReferenceRefusal('preset_changed')
    }
    if (forStart && !(result && isReady(result))) {
      throw new ReferenceRefusal('preset_blocked')
    }
  }
}

/**
 * Runs before a preset sends anything. A saved result says nothing about now, so everything that is
 * required is looked at again.
 */
export async function passGate(
  context: ResourceContext,
  { forStart, ...asked }: { projectKey: string; runId: string; forStart: boolean; also?: string[] },
  inStore: ReadPresets
): Promise<RunLook> {
  const look = await lookAtRun(context, asked, inStore)
  requirePassed(look, forStart)
  return look
}

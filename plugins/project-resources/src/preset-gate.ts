import type { ProjectCatalog } from '@quirky/plugin-sdk'
import type { ResourceContext } from './approved-projects'
import { isBlocked, resolveSteps, savedSteps } from './preset-resolution'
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

/** Open or shown, and still what was asked for. */
const isReady = ({ status, reason }: Pick<RunStep, 'status' | 'reason'>): boolean =>
  status === 'opened' || status === 'shown' || (status === 'reused' && reason !== 'elsewhere')

/**
 * Runs before a preset sends anything. A saved result says nothing about now, so everything that is
 * required is looked at again. `forStart` is for a terminal or an agent, which come last.
 */
export async function passGate(
  context: ResourceContext,
  { projectKey, runId, forStart }: { projectKey: string; runId: string; forStart: boolean },
  inStore: ReadPresets
): Promise<void> {
  const { workspaceKey, required, results } = await inStore((call) => {
    const run = requireCurrentRun(call, projectKey, runId)
    const steps = run.definition.steps.filter((step) => step.required)
    return {
      workspaceKey: run.workspaceKey,
      required: savedSteps(call, run, steps),
      results: new Map(call.presetRuns.stepsOf(runId).map((step) => [step.stepId, step]))
    }
  })
  if (required.length === 0) {
    return
  }
  const resolution = await resolveSteps(
    context,
    { projectKey, workspaceId: workspaceKey },
    required
  )
  if (isBlocked(resolution)) {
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

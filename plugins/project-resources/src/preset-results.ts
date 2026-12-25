import type { Invocation, ProjectCatalog } from '@quirky/plugin-sdk'
import { isReady, requireCurrentRun } from './preset-gate'
import type { RunReason, RunStatus } from './preset-outcome'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import { describeStart, isUnresolved, REMEMBERED_FOR_MS } from './start-progress'
import type { PresetRun, RunStep } from './store/preset-run-store'
import type { PresetSlot } from './store/preset-slot-store'
import type { StartRow } from './store/start-store'
import { visibleTo } from './visible-entry'
import type { PresetStep } from './workspace-preset'

/** Operations that this worker is waiting for. Any other saved `sending` lost its answer. */
export const sending = new Set<string>()
export const isBeingSent = (slot: PresetSlot | null | undefined): boolean =>
  slot?.operationId ? sending.has(slot.operationId) : false

/** Later than this, the host may have forgotten that the terminal was closed. */
export const isTooOld = ({ sentAt }: PresetSlot): boolean => Date.now() - sentAt > REMEMBERED_FOR_MS

type Result = { status: RunStatus; reason: RunReason | null }

/** An agent has the status of its start, whichever run it was reviewed in. */
function agentResult(
  { status, reason }: RunStep,
  slot: PresetSlot | undefined,
  start: StartRow | null,
  run: PresetRun
): Result {
  const saved = { status, reason }
  if (!slot || !start) {
    return saved
  }
  const isOwn = start.presetRunId === run.id
  if (isUnresolved(start)) {
    return isOwn
      ? { status: 'unknown', reason: null }
      : { status: 'skipped', reason: 'start_unresolved' }
  }
  const wasOpen = reason === 'start_unresolved'
  if (start.status !== 'applied' || start.worker === 'stopped') {
    return isOwn || wasOpen || status === 'reused' ? { status: 'review', reason: null } : saved
  }
  if (isOwn) {
    return { status: 'started', reason: null }
  }
  // One from before this run was looked at then. A later one took the step's place since.
  return wasOpen || slot.sentAt > run.createdAt ? { status: 'reused', reason: null } : saved
}

function resultOf(
  result: RunStep,
  step: PresetStep,
  slot: PresetSlot | undefined,
  start: StartRow | null,
  run: PresetRun
): Result {
  if (step.kind === 'agent') {
    return agentResult(result, slot, start, run)
  }
  const { status, reason } = result
  return { status: status === 'sending' && !isBeingSent(slot) ? 'unknown' : status, reason }
}

function canTryAgain(step: PresetStep, { status, reason }: Result, slot?: PresetSlot): boolean {
  if (reason === 'preset_changed' || reason === 'deleted') {
    return false
  }
  if (status === 'unknown') {
    return step.kind === 'resource' || (step.kind === 'terminal' && !!slot && !isTooOld(slot))
  }
  return (
    ['skipped', 'missing', 'failed'].includes(status) &&
    !(step.kind === 'agent' && reason === 'start_unresolved')
  )
}

/** A start that ended in its preview never took the step's slot, so the slot can't name it. */
function shownStart(
  { starts }: Pick<Stores, 'starts'>,
  run: PresetRun,
  stepId: string,
  held: StartRow | null
): StartRow | null {
  const ended = starts.lastEnded(run.id, stepId)
  return ended && (!held || ended.createdAt >= held.createdAt) ? ended : held
}

type Call = Pick<Stores, 'resources' | 'starts' | 'presets' | 'presetSlots' | 'presetRuns'> & {
  catalog: ProjectCatalog
  caller: Invocation
}

const isCurrent = (call: Call, projectKey: string, runId: string): boolean => {
  try {
    requireCurrentRun(call, projectKey, runId)
    return true
  } catch (error) {
    if (error instanceof ReferenceRefusal) {
      return false
    }
    throw error
  }
}

/** Desktop only, because it names the workspace by its path. */
export function describeRun(call: Call, projectKey: string, runId: string) {
  const { presetRuns, presets, presetSlots, resources, starts, caller } = call
  const run = presetRuns.find(runId)
  const preset = run && presets.find(run.presetId)
  if (!run || !preset) {
    throw new ReferenceRefusal('preset_changed')
  }
  const results = presetRuns.stepsOf(runId)
  const slots = presetSlots.of(run)
  const steps = run.definition.steps.flatMap((step) => {
    const saved = results.find(({ stepId }) => stepId === step.id)
    if (!saved) {
      return []
    }
    const slot = slots.get(step.id)
    const start = slot?.startId ? starts.find(slot.startId) : null
    const result = resultOf(saved, step, slot, start, run)
    const entry = step.kind === 'resource' ? resources.find(step.resourceId) : null
    const shown = result.status === 'review' ? shownStart(call, run, step.id, start) : start
    return [
      {
        step,
        entry: entry && visibleTo(caller, entry),
        ...result,
        canTryAgain: canTryAgain(step, result, slot),
        /** Nobody can check it any more, so only a new run offers another one. */
        isTooOld:
          step.kind === 'terminal' && result.status === 'unknown' && !!slot && isTooOld(slot),
        start: shown && describeStart(caller, shown)
      }
    ]
  })
  const isDone = ({ status, reason }: Result) => isReady({ status, reason }) || status === 'started'
  return {
    runId,
    presetId: run.presetId,
    name: preset.name,
    workspaceId: run.workspaceKey,
    workspaceName: run.workspaceName,
    /** False once the preset, the project's approval or the workspace changed. */
    isCurrent: isCurrent(call, projectKey, runId),
    /** False while something wasn't tried yet, so the panel that opened it goes on. */
    isComplete: steps.every(({ status }) => status !== 'pending'),
    /** Whether a terminal or an agent can be started now. */
    canStart: steps.every(
      (row) => row.step.kind !== 'resource' || !row.step.required || isReady(row)
    ),
    done: steps.filter(isDone).length,
    total: steps.length,
    steps
  }
}

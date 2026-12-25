import type { ResourceContext } from './approved-projects'
import { passGate, requireCurrentRun, requireSameBindings, type ReadPresets } from './preset-gate'
import { ReferenceRefusal } from './reference-refusal'
import type { StartTarget } from './start-draft'
import type { PresetSlot } from './store/preset-slot-store'
import type { StartRow } from './store/start-store'

type Link = { runId: string; stepId: string }
type Asked = { projectKey: string; link: Link }
/** What the step held when everything was looked at. Nothing else may take it before the claim. */
export type SeenSlot = { slot: PresetSlot | null }

export const linkOf = ({ presetRunId, presetStepId }: StartRow): Link | null =>
  presetRunId !== null && presetStepId !== null
    ? { runId: presetRunId, stepId: presetStepId }
    : null

/** Refuses an agent while anything the preset requires is missing, or while an earlier one stands. */
export async function lookForAgent(
  context: ResourceContext,
  { projectKey, link, startId }: Asked & { startId: string | null },
  inStore: ReadPresets
): Promise<SeenSlot> {
  const { runId, stepId } = link
  const look = await passGate(
    context,
    { projectKey, runId, forStart: true, also: [stepId] },
    inStore
  )
  const found = look.steps.get(stepId)
  if (found?.step.kind !== 'agent') {
    throw new ReferenceRefusal('preset_changed')
  }
  const { slot, outcome, reason } = found
  // Send again repeats the start that the step holds already.
  const isOwn = startId !== null && slot?.startId === startId
  if (!isOwn && reason === 'start_unresolved') {
    throw new ReferenceRefusal('start_unresolved')
  }
  if (!isOwn && outcome === 'reuse') {
    throw new ReferenceRefusal('preset_changed')
  }
  return { slot }
}

/** The step names its agent, so another one can't be started in its place. */
export function requireLinked(
  call: Parameters<Parameters<ReadPresets>[0]>[0],
  { projectKey, link }: Asked,
  {
    target,
    workspaceId,
    agent
  }: { target: StartTarget; workspaceId: string | null; agent: string | null }
): void {
  const run = requireCurrentRun(call, projectKey, link.runId)
  const step = run.definition.steps.find(({ id }) => id === link.stepId)
  if (
    step?.kind !== 'agent' ||
    step.target !== target ||
    step.agent !== agent ||
    run.workspaceKey !== workspaceId
  ) {
    throw new ReferenceRefusal('invalid_argument')
  }
}

/** In the transaction that sends the start, so of two starts for one step only one is sent. */
export function claimForAgent(
  call: Parameters<Parameters<ReadPresets>[0]>[0],
  { projectKey, link, startId }: Asked & { startId: string },
  { slot }: SeenSlot
): void {
  const run = requireCurrentRun(call, projectKey, link.runId)
  requireSameBindings(call, run.definition, call.presetRuns.stepsOf(run.id))
  if (!call.presetSlots.claimForStart(run, link.stepId, slot, startId)) {
    throw new ReferenceRefusal('preset_changed')
  }
}

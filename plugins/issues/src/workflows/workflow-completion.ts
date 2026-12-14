import { readDefinition } from './workflow-definitions'
import { WORKFLOW_ACTOR, runOrigin, writeTx, type EngineContext } from './workflow-engine-context'
import { launcherFor } from './workflow-launch-reconcile'
import type { WorkStatus } from './workflow-launch-ports'
import {
  insertEvent,
  listStepsInStates,
  readRun,
  updateStep,
  type StepRow
} from './workflow-run-rows'
import { recordWorkEnded } from './workflow-step-outcomes'

export type CompletionFilter = { workstreamId?: string; botItemId?: string }

function matches(step: StepRow, filter: CompletionFilter): boolean {
  const { resource } = step
  if (!resource) {
    return false
  }
  if (filter.workstreamId !== undefined) {
    return resource.kind !== 'bot-item' && resource.workstreamId === filter.workstreamId
  }
  if (filter.botItemId !== undefined) {
    return resource.kind === 'bot-item' && resource.itemId === filter.botItemId
  }
  return true
}

function applyStatus(ctx: EngineContext, step: StepRow, status: WorkStatus): void {
  const db = ctx.store.connection()
  const run = readRun(db, step.runId)
  if (!run) {
    return
  }
  writeTx(ctx, runOrigin(db, run, step.stepId), (scope, fx) => {
    if (status.state !== 'running') {
      recordWorkEnded(scope, fx, step.runId, step.stepId, null, status)
      return
    }
    const name = readDefinition(scope.db, run.workflowUid, run.workflowRev).name
    const attention = status.attention
    if (attention !== null && step.needsAttention === null) {
      updateStep(scope, step, { needs_attention: 'stuck-pipeline' })
      insertEvent(scope, {
        projectKey: run.projectKey,
        issueUid: run.issueUid,
        runId: run.id,
        workflowUid: run.workflowUid,
        stepId: step.stepId,
        kind: 'needs-attention',
        actor: WORKFLOW_ACTOR,
        summary: `${name} needs attention: ${attention}`
      })
      fx.attention((port) =>
        port.notify({
          title: `${name} needs attention`,
          body: attention,
          to: ['desktop', 'mobile'],
          attentionKey: `stuck:${run.id}:${step.stepId}`
        })
      )
    } else if (attention === null && step.needsAttention === 'stuck-pipeline') {
      updateStep(scope, step, { needs_attention: null })
      scope.touch(run.projectKey)
    }
  })
}

/**
 * Asks each active step's launcher how its work is going. A finished status ends the step and
 * frees its slot; a stuck one sets Needs attention, keeps the slot, and clears when it recovers.
 * Returns how many steps ended.
 */
export async function pollActiveSteps(
  ctx: EngineContext,
  filter: CompletionFilter = {}
): Promise<number> {
  const ports = ctx.ports()
  if (!ports) {
    return 0
  }
  let ended = 0
  for (const step of listStepsInStates(ctx.store.connection(), ['active'])) {
    if (!step.plan || !step.resource || !matches(step, filter)) {
      continue
    }
    const launcher = launcherFor(ports, step.plan.action)
    if (!launcher) {
      continue
    }
    try {
      const status = await launcher.status(step.resource)
      applyStatus(ctx, step, status)
      ended += status.state === 'running' ? 0 : 1
    } catch (error) {
      ctx.log(`could not read the status of ${step.runId}/${step.stepId}`, error)
    }
  }
  return ended
}

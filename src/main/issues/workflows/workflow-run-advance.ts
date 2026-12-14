import { WORKFLOW_END_STEP } from '../../../shared/issues/workflows/workflow-types'
import { readDefinition } from './workflow-definitions'
import { SYSTEM_ORIGIN, writeTx, type EngineContext } from './workflow-engine-context'
import { endRun } from './workflow-run-finish'
import { listRunsInStates, readRun } from './workflow-run-rows'
import { enterStartWork } from './workflow-start-gates'
import { runConditionStep, runIssueActionStep, runNotifyStep } from './workflow-step-actions'
import { enterWait } from './workflow-waits'

const MAX_HOPS_PER_RUN = 100

/**
 * Executes the cursor step of one `advancing` run, then the next, until the run stops
 * advancing: it reached work or a wait, was held, ended, or its plan went stale. Each step is
 * one transaction unless it launches work. Returns whether anything moved.
 */
export async function advanceRun(ctx: EngineContext, runId: string): Promise<boolean> {
  const db = ctx.store.connection()
  let progressed = false
  for (let hop = 0; hop < MAX_HOPS_PER_RUN; hop += 1) {
    const run = readRun(db, runId)
    if (!run || run.state !== 'advancing') {
      return progressed
    }
    const stepId = run.cursorStepId
    const step = stepId
      ? readDefinition(db, run.workflowUid, run.workflowRev).steps[stepId]
      : undefined
    if (!stepId || stepId === WORKFLOW_END_STEP || !step) {
      writeTx(ctx, SYSTEM_ORIGIN, (scope, fx) =>
        endRun(
          scope,
          fx,
          runId,
          stepId === WORKFLOW_END_STEP ? 'done' : 'failed',
          stepId === WORKFLOW_END_STEP
            ? null
            : `step ${stepId ?? '(none)'} is missing from the workflow`
        )
      )
      return true
    }
    let moved: boolean
    switch (step.type) {
      case 'condition':
        runConditionStep(ctx, run, stepId, step)
        moved = true
        break
      case 'issue_action':
        runIssueActionStep(ctx, run, stepId, step)
        moved = true
        break
      case 'notify':
        runNotifyStep(ctx, run, stepId, step)
        moved = true
        break
      case 'wait':
        moved = await enterWait(ctx, run, stepId, step)
        break
      case 'action':
        moved = await enterStartWork(ctx, runId)
        break
    }
    if (!moved) {
      return progressed
    }
    progressed = true
  }
  return progressed
}

/** Advances every `advancing` run in creation order; a run that throws is logged and skipped. */
export async function advanceRuns(ctx: EngineContext): Promise<number> {
  const runs = listRunsInStates(ctx.store.connection(), ['advancing'])
  let progressed = 0
  for (const run of runs) {
    try {
      progressed += (await advanceRun(ctx, run.id)) ? 1 : 0
    } catch (error) {
      ctx.log(`could not advance run ${run.id}`, error)
    }
  }
  return progressed
}

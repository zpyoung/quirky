import type { Context } from '@quirky/plugin-sdk'
import type { RecoveryOutcome, RecoveryState } from '@quirky/plugin-sdk/recovery-state'
import { z } from 'zod'
import { BackgroundTickClock } from './engine/background-tick-clock'
import { recoverRun } from './engine/run-recovery-actions'
import { RunRecoveryGuard } from './engine/run-recovery-guard'
import { describeRunRecovery } from './engine/run-recovery-state'
import type { PipelineRunRecord } from './engine/run-state'
import type { PipelineRunStore } from './engine/run-store'
import { createRequestScopePort } from './engine/scope-port'
import { readStageWaitStatus, type StageWait } from './engine/stage-wait-status'
import { buildRuntimeCoordinators, type OpenedPluginContext } from './worker-providers'

/** What one worker remembers between its calls. A new worker starts without it. */
export class RunRecoveryMemory {
  readonly clock = new BackgroundTickClock()
  readonly guard = new RunRecoveryGuard()
}

/** One run, who its question waits on and why it waits, all as saved after that question was read. */
export async function readRunRecovery(
  context: Context,
  runs: PipelineRunStore,
  projectKey: string,
  runId: string,
  { clock }: RunRecoveryMemory
): Promise<{
  run: PipelineRunRecord | null
  wait: StageWait | null
  recovery: RecoveryState | null
}> {
  const read = await readStageWaitStatus(
    createRequestScopePort(context),
    runs.getRun(projectKey, runId)
  )
  const run = runs.getRun(projectKey, runId)
  return {
    run,
    wait: read.state === 'read' ? read.wait : null,
    recovery:
      run &&
      describeRunRecovery(runs, run, {
        caller: context.invocation?.kind,
        wait: read,
        clock,
        nowMs: Date.now()
      })
  }
}

const recoverRequest = z.strictObject({
  runId: z.string().min(1),
  itemId: z.string().min(1).max(200),
  version: z.string().min(1).max(200),
  action: z.enum(['reconcile', 'cancel', 'retry'])
})

/** One action on one item of a run, for the panel and the agent tool alike. */
export function recoverRunFromRequest(
  context: Context,
  opened: OpenedPluginContext,
  projectKey: string,
  rawInput: unknown,
  { clock, guard }: RunRecoveryMemory
): Promise<RecoveryOutcome> {
  const command = recoverRequest.parse(rawInput)
  const { engine, scope } = buildRuntimeCoordinators(context, opened)
  const caller = context.invocation?.kind
  return recoverRun({ runs: opened.runs, engine, scope, clock, guard, caller }, projectKey, command)
}

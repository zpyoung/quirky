import type { Context } from '@quirky/plugin-sdk'
import type { RecoveryState } from '@quirky/plugin-sdk/recovery-state'
import type { BackgroundTickClock } from './engine/background-tick-clock'
import { describeRunRecovery } from './engine/run-recovery-state'
import type { PipelineRunRecord } from './engine/run-state'
import type { PipelineRunStore } from './engine/run-store'
import { createRequestScopePort } from './engine/scope-port'
import { readStageWaitStatus, type StageWait } from './engine/stage-wait-status'

/** One run, who its question waits on and why it waits, all as saved after that question was read. */
export async function readRunRecovery(
  context: Context,
  runs: PipelineRunStore,
  projectKey: string,
  runId: string,
  clock: BackgroundTickClock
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

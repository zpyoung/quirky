import type { PipelineRunRecord } from './run-state'
import type { PipelineRunStore } from './run-store'

/** Counts an answer that arrived again after it was applied. The revision stays, as nothing moved. */
export function noteDuplicateAnswer(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  decisionId: string
): void {
  const isSettled = Object.values(run.stages).some(({ decisions }) =>
    decisions.some((entry) => entry.decisionId === decisionId && entry.state === 'settled')
  )
  // a run from before the count can't say how many it missed.
  if (isSettled && run.duplicateSignals !== undefined) {
    run.duplicateSignals += 1
    runs.commitRun(run, run.revision)
  }
}

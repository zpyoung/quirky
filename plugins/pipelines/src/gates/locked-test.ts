import type { PipelineStage } from '../domain/pipeline-schema'
import type { PipelineRunRecord } from '../engine/run-state'
import { sha256Hex } from '../store/pipelines-db'

/** Hands the reproduction test, as it was run, to the next stage. */
export function lockDeclaredTest(run: PipelineRunRecord, stage: PipelineStage): void {
  if (stage.gate.kind !== 'evidence' || stage.gate.check !== 'test-fails-now') {
    return
  }
  const state = run.stages[stage.id]!
  const declared = state.declaredTest
  const next = run.definition.stages[run.definition.stages.findIndex((s) => s.id === stage.id) + 1]
  if (!next || declared?.contents === undefined) {
    return
  }
  const result = state.gateResults.findLast((entry) => entry.memberKey === declared.memberKey)
  const commitOid = state.startingCommitByMember[declared.memberKey] ?? result?.inputFingerprint
  // the fix gate reruns the test at this commit, so without one there is nothing to lock.
  if (!result || !commitOid) {
    return
  }
  run.stages[next.id]!.lockedTest = {
    memberKey: declared.memberKey,
    hostId: result.hostId,
    command: declared.command,
    testFilePath: declared.testFilePath,
    commitOid,
    contentsSha256: sha256Hex(declared.contents),
    contents: declared.contents
  }
}

/** True when the reproduction stage was approved or skipped, so no test may have been locked. */
export function reproductionWaivedWithoutTest(
  run: PipelineRunRecord,
  stage: PipelineStage
): boolean {
  const previous =
    run.definition.stages[run.definition.stages.findIndex((s) => s.id === stage.id) - 1]
  if (previous?.gate.kind !== 'evidence' || previous.gate.check !== 'test-fails-now') {
    return false
  }
  const state = run.stages[previous.id]
  return state?.status === 'skipped' || state?.passedBy === 'approved'
}

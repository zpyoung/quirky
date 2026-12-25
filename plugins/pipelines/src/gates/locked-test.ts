import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { DeclaredTest, LockedTest, PipelineRunRecord } from '../engine/run-state'
import { sha256Hex } from '../store/pipelines-db'

export function lockTest(
  declared: DeclaredTest,
  contents: string,
  members: readonly Pick<ScopeMember, 'memberKey' | 'hostId'>[],
  startingCommitByMember: Record<string, string>
): LockedTest {
  return {
    memberKey: declared.memberKey,
    hostId: members.find((member) => member.memberKey === declared.memberKey)?.hostId ?? 'local',
    command: declared.command,
    testFilePath: declared.testFilePath,
    commitOid: startingCommitByMember[declared.memberKey] ?? '',
    contentsSha256: sha256Hex(contents),
    contents
  }
}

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
  run.stages[next.id]!.lockedTest = lockTest(declared, declared.contents, [result], {
    [declared.memberKey]: commitOid
  })
}

import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { StageRunState } from '../engine/run-state'

/** The members a gate needs a result from: a locked-test gate runs only on the test's workspace. */
export function gateExpectedMembers(
  stage: PipelineStage,
  stageState: StageRunState,
  members: readonly ScopeMember[]
): readonly ScopeMember[] {
  if (stage.gate.kind !== 'evidence') {
    return members
  }
  const test =
    stage.gate.check === 'test-fails-now'
      ? stageState.declaredTest
      : stage.gate.check === 'fails-at-base-passes-now'
        ? stageState.lockedTest
        : null
  return test ? members.filter((member) => member.memberKey === test.memberKey) : members
}

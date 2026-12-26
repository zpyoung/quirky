import { redactLoopAttemptText } from '../../shared/fork-loops/loop-attempt'
import type { RubricAssessment } from '../../shared/fork-loops/rubric-assessment'
import {
  judgeBinaryForAgent,
  rubricAssessorBinary
} from '../../shared/fork-loops/loop-judge-support'
import type { CollectedRubricArtifact } from './loop-rubric-artifacts'
import type { LoopRubricMeasurementArgs } from './loop-rubric-assessor'
import type { RubricJudgmentDraft, StoredRubricCall } from './loop-rubric-store'

/** A judgment as it is stored: the host's outcome and a redacted line of the assessor's words. */
export function judgmentDraft(
  args: Pick<LoopRubricMeasurementArgs, 'loop' | 'signalId' | 'rubric' | 'objectiveRevision'>,
  assessment: RubricAssessment,
  artifacts: readonly CollectedRubricArtifact[],
  calls: readonly StoredRubricCall[]
): RubricJudgmentDraft {
  const { rubric } = args.rubric
  const names = new Map(rubric.criteria.map(({ id, name }) => [id, name]))
  const pathOf = (artifactId: string): string | undefined => {
    const selected = args.rubric.artifacts.find((artifact) => artifact.id === artifactId)
    return selected && 'path' in selected ? selected.path : undefined
  }
  return {
    signalId: args.signalId,
    rubricId: rubric.id,
    rubricRevision: rubric.revision,
    objectiveRevision: args.objectiveRevision,
    outcome: assessment.outcome,
    reasons: assessment.reasons,
    criteria: assessment.criteria.map(({ judgments, ...result }) => {
      const typical = judgments.find(
        ({ status, score }) => status === result.status && score !== null
      )
      return {
        ...result,
        name: names.get(result.id) ?? result.id,
        score: typical?.score ?? null,
        rationale: redactLoopAttemptText(typical?.rationale ?? null),
        evidence: typical?.evidence ?? []
      }
    }),
    artifacts: artifacts.map(({ id, kind, digest, unavailable }) => ({
      id,
      kind,
      digest,
      unavailable,
      path: pathOf(id)
    })),
    assessor: {
      binary:
        rubricAssessorBinary(args.loop.agent, args.loop.config.adaptive?.assessor) ??
        judgeBinaryForAgent(args.loop.agent),
      model: calls.findLast(({ model }) => model !== null)?.model ?? null
    },
    callIds: calls.map(({ id }) => id)
  }
}

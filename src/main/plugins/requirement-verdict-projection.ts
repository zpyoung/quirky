import { z } from 'zod'
import {
  REQUIREMENT_VERDICT_LIMITS,
  VERDICT_REASON,
  type JudgedRequirements
} from '../../shared/plugins/requirement-verdicts'
import type { LiveRequirementVerification } from '../fork-heimdall-objective/live-requirement-verification'
import {
  requirementEvidenceId,
  type RequirementVerdictRecord
} from '../fork-heimdall-objective/objective-store-requirement-verification'
import { projectRequirementEvidence } from '../fork-heimdall-objective/requirement-evidence-projection'

const ReviewedTextSchema = z.object({ requirementRevision: z.string() })

/**
 * What a plugin may know about each verdict. Every field is named, so the reviewer's words, evidence
 * and identity stay in Heimdall.
 */
export function judgedRequirements(
  { approved, state, records, coverage }: LiveRequirementVerification,
  requirementId?: string
): JudgedRequirements {
  const asked = approved.requirements
    .map(({ id }) => id)
    .filter((id) => requirementId === undefined || id === requirementId)
  const recordOf = new Map(records.map((record) => [requirementEvidenceId(record), record]))
  const inputDigests = new Map(state.requirements.map((entry) => [entry.id, entry.inputDigest]))
  const requirements = projectRequirementEvidence(state, records, new Set(asked)).entries.map(
    ({ id, digest, required, verdict, recorded, applicability, reasons, evidenceId, tested }) => ({
      id,
      digest,
      required,
      planned: coverage?.requirements.get(id)?.state ?? null,
      verdict,
      recorded,
      late: evidenceId !== null && recordOf.get(evidenceId)?.late === true,
      applicability,
      reasons: reasons
        .map((reason) => (VERDICT_REASON.test(reason) ? reason : 'unknown'))
        .slice(0, REQUIREMENT_VERDICT_LIMITS.reasons),
      inputDigest: inputDigests.get(id) ?? null,
      evidenceId,
      tested: tested && {
        inputDigest: tested.inputDigest,
        testDigest: tested.testDigest,
        verifierDigest: tested.verifierDigest,
        environment: tested.environment,
        observedAtMs: tested.observedAtMs
      }
    })
  )
  if (requirementId === undefined) {
    return { requirements }
  }
  const [shown] = requirements
  const earlier = shown
    ? records.filter(
        (record) =>
          record.requirementId === shown.id && requirementEvidenceId(record) !== shown.evidenceId
      )
    : []
  const entries = earlier
    .slice(0, REQUIREMENT_VERDICT_LIMITS.earlier)
    .map((record) => earlierReview(record, shown?.digest))
  return { requirements, history: { entries, earlierOmitted: earlier.length - entries.length } }
}

function earlierReview(record: RequirementVerdictRecord, currentText: string | undefined) {
  const reviewed = ReviewedTextSchema.safeParse(record.result).data
  return {
    evidenceId: requirementEvidenceId(record),
    recorded: record.verdict,
    late: record.late,
    aboutCurrentText: reviewed !== undefined && reviewed.requirementRevision === currentText,
    observedAtMs: record.observedAtMs
  }
}

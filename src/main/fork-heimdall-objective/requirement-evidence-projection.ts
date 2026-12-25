import { z } from 'zod'
import type { RequirementEvidenceView } from '../../shared/fork-heimdall-objective/requirement-evidence'
import type { RequirementVerificationState } from '../../shared/fork-heimdall-objective/requirement-verification'
import {
  requirementEvidenceId,
  type RequirementVerdictRecord
} from './objective-store-requirement-verification'

const TestedResultSchema = z.object({
  member: z.object({ key: z.string(), host: z.string() }),
  input: z.object({ manifest: z.string().optional() }),
  testDigest: z.string().nullable(),
  configDigest: z.string().nullable(),
  environment: z.string().nullable()
})

function testedBy(record: RequirementVerdictRecord) {
  const parsed = TestedResultSchema.safeParse(record.result)
  return parsed.success
    ? {
        member: parsed.data.member,
        inputDigest: parsed.data.input.manifest ?? null,
        testDigest: parsed.data.testDigest,
        verifierDigest: parsed.data.configDigest,
        environment: parsed.data.environment,
        observedAtMs: record.observedAtMs
      }
    : null
}

/** `visibleIds` is the approved scope the caller may read; every other ID answers like an unknown one. */
export function projectRequirementEvidence(
  state: RequirementVerificationState,
  records: readonly RequirementVerdictRecord[],
  visibleIds: ReadonlySet<string>,
  evidenceId?: string
): RequirementEvidenceView {
  const byEvidenceId = new Map(
    records
      .filter(({ requirementId }) => visibleIds.has(requirementId))
      .map((record) => [requirementEvidenceId(record), record])
  )
  const detail = evidenceId === undefined ? undefined : byEvidenceId.get(evidenceId)
  return {
    version: state.version,
    approvedRevision: state.approvedRevision,
    asOfMs: state.asOfMs,
    entries: state.requirements
      .filter(({ id }) => visibleIds.has(id))
      .map((entry) => {
        const record = entry.evidenceId === null ? undefined : byEvidenceId.get(entry.evidenceId)
        return {
          id: entry.id,
          digest: entry.digest,
          required: entry.required,
          verdict: entry.verdict,
          recorded: entry.recorded,
          applicability: entry.applicability,
          reasons: entry.reasons,
          evidenceId: entry.evidenceId,
          tested: record ? testedBy(record) : null
        }
      }),
    detail:
      evidenceId !== undefined && detail
        ? {
            evidenceId,
            requirementId: detail.requirementId,
            recorded: detail.verdict,
            reason: detail.reason,
            evidence: detail.evidence
          }
        : null
  }
}

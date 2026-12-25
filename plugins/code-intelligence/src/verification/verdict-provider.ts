import type { ApprovedRequirementsContext, RequirementVerdict } from '@quirky/plugin-sdk'
import { hostRefusal } from '../mapping/mapping-answer'
import type { ObligationQuestion } from '../mapping/mapping-contract'
import type { ApprovedScope } from '../mapping/requirement-provider'
import type { IndexContext } from '../refresh/index-context'
import {
  isVerified,
  proofFindingId,
  proofReasons,
  type Coverage,
  type RequirementProof,
  type Verification
} from './verification-contract'

type VerifierAnswer = Extract<
  Awaited<ReturnType<ApprovedRequirementsContext['verdicts']>>,
  { state: 'ok' }
>

/** What the owner's verifier says about the workspace now. Null when it can't be asked. */
export async function askVerifier(
  { approvedRequirements }: Pick<IndexContext, 'approvedRequirements'>,
  projectKey: string,
  { objectiveId, requirementId }: ObligationQuestion
): Promise<VerifierAnswer | null> {
  try {
    const answer = await approvedRequirements.verdicts({
      projectKey,
      objectiveId,
      ...(requirementId === undefined ? {} : { requirementId })
    })
    return answer.state === 'ok' ? answer : null
  } catch (error) {
    // Links and changes stay useful without a verdict, but not without a grant.
    if (hostRefusal(error)) {
      throw error
    }
    return null
  }
}

export type JoinedVerdicts = {
  verification: Verification
  /** By requirement. With one that was asked for, only that one. */
  proofs: Map<string, RequirementProof>
}

function verificationOf(answer: VerifierAnswer | null, workspaceId: string): Verification {
  if (!answer) {
    return { state: 'unavailable', hasResults: null, asOfMs: null, workspaceRead: null }
  }
  const { asOfMs, workspaceRead } = answer
  return {
    state:
      answer.workspaceId === null
        ? 'workspace_gone'
        : answer.workspaceId === workspaceId
          ? 'read'
          : 'other_workspace',
    hasResults: workspaceRead !== 'not_needed',
    asOfMs,
    workspaceRead
  }
}

function coverageOf(verdict: RequirementVerdict): Coverage | null {
  const { reasons, applicability } = verdict
  if (isVerified(verdict)) {
    return null
  }
  if (contradictionIn(verdict)) {
    return 'contradicted'
  }
  if (reasons.includes('missing_result')) {
    return 'no_result'
  }
  if (reasons.includes('workspace_unreadable')) {
    return 'verification_unavailable'
  }
  return applicability === 'stale' ? 'result_stale' : 'result_unavailable'
}

function contradictionIn({ applicability, verdict }: RequirementVerdict) {
  return applicability === 'not-certifying' && (verdict === 'partial' || verdict === 'missing')
    ? verdict
    : null
}

type Named = { objectiveId: string; requirementId: string; digest: string }

function proofOf(named: Named, verdict: RequirementVerdict): RequirementProof {
  const { id: _id, digest: _digest, required: _required, ...judged } = verdict
  const coverage = coverageOf(verdict)
  return {
    findingId: proofFindingId(named, { coverage, inputDigest: judged.inputDigest }),
    verified: coverage === null,
    contradicted: contradictionIn(verdict),
    coverage,
    why: proofReasons(verdict),
    ...judged
  }
}

/** Nothing about the workspace that was asked about. Whether a task was planned doesn't depend on it. */
function unproven(named: Named, planned: RequirementProof['planned']): RequirementProof {
  const coverage = 'verification_unavailable'
  return {
    findingId: proofFindingId(named, { coverage, inputDigest: null }),
    verified: false,
    contradicted: null,
    coverage,
    why: [],
    planned,
    verdict: 'unverified',
    recorded: null,
    late: false,
    applicability: 'unavailable',
    reasons: [],
    inputDigest: null,
    evidenceId: null,
    tested: null
  }
}

/**
 * Puts each verdict beside the approved words it was made for, and nowhere else. Null when the
 * verifier spoke about another approval than the one that was read.
 */
export function joinVerdicts(
  answer: VerifierAnswer | null,
  scope: ApprovedScope,
  { workspaceId, requirementId }: { workspaceId: string; requirementId: string | undefined }
): JoinedVerdicts | null {
  const { objectiveId } = scope
  if (answer && (answer.objectiveId !== objectiveId || answer.revision !== scope.revision)) {
    return null
  }
  const verification = verificationOf(answer, workspaceId)
  const verdicts = new Map(answer?.requirements.map((verdict) => [verdict.id, verdict]))
  const proofs = new Map<string, RequirementProof>()
  for (const { id, digest } of scope.requirements) {
    if (requirementId !== undefined && id !== requirementId) {
      continue
    }
    const verdict = verdicts.get(id)
    if (answer && verdict?.digest !== digest) {
      return null
    }
    const named = { objectiveId, requirementId: id, digest }
    proofs.set(
      id,
      verdict && verification.state === 'read'
        ? {
            ...proofOf(named, verdict),
            ...(answer?.history && requirementId !== undefined ? { history: answer.history } : {})
          }
        : unproven(named, verdict?.planned ?? null)
    )
  }
  return { verification, proofs }
}

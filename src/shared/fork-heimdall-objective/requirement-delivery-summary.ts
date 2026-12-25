import type {
  ObjectiveDetailRequirement,
  ObjectiveDetailRequirements
} from './requirement-contract'
import {
  unverifiedRequirementEntry,
  type RequirementVerificationEntry
} from './requirement-verification'

export type RequirementProgress = { required: number; planned: number; verified: number | null }

/** Planned and verified are counted apart. `verified` is null when the host cannot verify. */
export function requirementProgress({
  requirements,
  verification
}: ObjectiveDetailRequirements): RequirementProgress {
  const required = requirements.filter((requirement) => requirement.required)
  return {
    required: required.length,
    planned: required.filter(({ coverage }) => coverage === 'planned').length,
    verified: verification
      ? verification.requirements.filter(
          (entry) =>
            entry.verdict === 'met' &&
            required.some(({ id, digest }) => id === entry.id && digest === entry.digest)
        ).length
      : null
  }
}

export function requirementVerificationEntry(
  { verification }: Pick<ObjectiveDetailRequirements, 'verification'>,
  requirement: Pick<ObjectiveDetailRequirement, 'id' | 'digest' | 'required'>
): RequirementVerificationEntry | null {
  return verification
    ? (verification.requirements.find(
        ({ id, digest }) => id === requirement.id && digest === requirement.digest
      ) ?? unverifiedRequirementEntry(requirement))
    : null
}

/** Null for an objective without requirements, so its review body stays what it was. */
export function renderRequirementDeliverySummary(
  detail: ObjectiveDetailRequirements | undefined
): string | null {
  if (!detail) {
    return null
  }
  if (detail.status !== 'approved') {
    return '## Requirements\n\nRequirements were not checked on this host.'
  }
  const { required, planned, verified } = requirementProgress(detail)
  return [
    '## Requirements',
    '',
    `Approved revision ${detail.approvedRevision}. Planned: ${planned} of ${required} required. Independently verified: ${verified === null ? 'not available' : `${verified} of ${required} required`}.`,
    '',
    ...detail.requirements.map((requirement) => {
      const verdict = requirementVerificationEntry(detail, requirement)?.verdict ?? 'unverified'
      const optional = requirement.required ? '' : ' (optional)'
      return `- ${requirement.id}${optional}: ${requirement.excerpt.replaceAll(/\s+/gu, ' ')} [${requirement.coverage}; ${verdict}]`
    })
  ].join('\n')
}

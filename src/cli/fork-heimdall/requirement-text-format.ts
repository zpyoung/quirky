import type { ObjectiveRequirementsResult } from '../../shared/fork-heimdall-objective/requirement-api'
import type {
  ObjectiveDetailRequirements,
  RequirementRequestResult
} from '../../shared/fork-heimdall-objective/requirement-contract'

/** Coverage says a task is planned for each requirement, never that the work was proven. */
export function requirementCoverageLines(requirements: ObjectiveDetailRequirements): string[] {
  if (requirements.status === 'unsupported') {
    const reason =
      requirements.unsupportedReason === 'read-only-storage'
        ? 'its objective storage is read-only'
        : `it does not know contract version ${requirements.version}`
    return [`Requirements: UNSUPPORTED, coverage is not checked (${reason})`]
  }
  const scope =
    requirements.approvedRevision === null
      ? 'awaiting approval'
      : `approved revision ${requirements.approvedRevision}`
  const plan =
    requirements.planRevision === null
      ? 'no plan yet'
      : `plan revision ${requirements.planRevision}`
  const lines = [`Requirements (${requirements.mode}): ${scope}; ${plan}`]
  if (requirements.approvedRevision !== null && requirements.planRevision !== null) {
    lines.push(
      requirements.complete
        ? 'Planning coverage: every required requirement has a task'
        : `Planning coverage: INCOMPLETE, uncovered ${requirements.uncoveredIds.map((id) => (requirements.outdatedIds.includes(id) ? `${id} (outdated)` : id)).join(', ')}`
    )
  }
  if (requirements.sourceChanged) {
    lines.push(
      'The brief or imported plan changed after approval; the approved scope still applies'
    )
  }
  for (const requirement of requirements.requirements) {
    const flags = [requirement.kind, ...(requirement.required ? [] : ['optional'])].join(', ')
    const tasks = requirement.taskKeys.length > 0 ? ` -> ${requirement.taskKeys.join(', ')}` : ''
    lines.push(
      `- ${requirement.id} [${requirement.coverage}] (${flags}) ${requirement.excerpt}${tasks}`
    )
  }
  if (requirements.pending) {
    const { proposalId, reason, summary, reducedIds } = requirements.pending
    lines.push(`Proposal ${proposalId} awaits approval: ${reason}`, summary)
    if (reducedIds.length > 0) {
      lines.push(`It reduces approved scope: ${reducedIds.join(', ')}`)
    }
  }
  return lines
}

export function formatObjectiveRequirements({
  status,
  references
}: ObjectiveRequirementsResult): string {
  if (references === null) {
    switch (status) {
      case 'not-tracked':
        return 'This objective does not track requirements.'
      case 'unsupported':
        return 'The owning host cannot track requirements for this objective, so coverage is not checked.'
      case 'awaiting-approval':
        return 'No requirements are approved yet. Review the proposal with quirky heimdall objective.'
      case 'approved':
        return 'That requirement revision does not exist.'
    }
  }
  return [
    `Requirements revision ${references.approvalRevision}${references.current ? '' : ' (superseded by a later approval)'}`,
    ...references.entries.map((entry) => {
      const source = entry.source ? ` <${entry.source.kind} ${entry.source.itemId}>` : ''
      if (entry.state === 'retired') {
        return `- ${entry.id} [retired${entry.supersededBy ? `, replaced by ${entry.supersededBy}` : ''}]${source}`
      }
      const flags = [entry.kind, ...(entry.required ? [] : ['optional'])].join(', ')
      return `- ${entry.id} (${flags}) ${entry.intent ?? 'wording withheld'}${source}`
    })
  ].join('\n')
}

export function formatRequirementProposal(result: RequirementRequestResult): string {
  switch (result.status) {
    case 'proposed':
      return [
        `Proposed as ${result.proposalId}; nothing changes until it is approved.`,
        ...result.changes.map((change) => `- ${change.requirementId}: ${change.kind}`),
        ...(result.reducedIds.length > 0
          ? [`This reduces approved scope: ${result.reducedIds.join(', ')}`]
          : [])
      ].join('\n')
    case 'withdrawn':
      return `Withdrew proposal ${result.proposalId}`
    case 'refused':
      return `Requirement request refused (${result.reason}): ${result.detail}`
  }
}

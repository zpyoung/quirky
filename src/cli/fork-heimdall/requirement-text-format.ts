import type { ObjectiveRequirementsResult } from '../../shared/fork-heimdall-objective/requirement-api'
import type {
  ObjectiveDetailRequirements,
  RequirementRequestResult
} from '../../shared/fork-heimdall-objective/requirement-contract'
import type { RequirementEvidenceView } from '../../shared/fork-heimdall-objective/requirement-evidence'
import {
  requirementProgress,
  requirementVerificationEntry
} from '../../shared/fork-heimdall-objective/requirement-delivery-summary'
import { requirementRepairNeedsDecision } from '../../shared/fork-heimdall-objective/requirement-repair-history'
import type { RequirementVerificationEntry } from '../../shared/fork-heimdall-objective/requirement-verification'

/** The two are never merged: a planned requirement has a task, a verified one has current proof. */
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
  if (requirements.approvedRevision !== null) {
    lines.push(verifiedCoverageLine(requirements))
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
      `- ${requirement.id} [${requirement.coverage}] (${flags}) ${requirement.excerpt}${tasks}`,
      ...verdictLines(requirementVerificationEntry(requirements, requirement))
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

function verifiedCoverageLine(requirements: ObjectiveDetailRequirements): string {
  const { required, verified } = requirementProgress(requirements)
  return verified === null
    ? 'Verified coverage: NOT AVAILABLE, this host cannot verify requirements independently'
    : `Verified coverage: ${verified} of ${required} required requirements have a current independent pass`
}

function outdatedVerdict(
  entry: Pick<RequirementVerificationEntry, 'verdict' | 'recorded' | 'reasons'>
): string {
  return entry.verdict === 'unverified' &&
    entry.recorded !== null &&
    entry.recorded !== 'unverified'
    ? `; an earlier review said ${entry.recorded}, but ${entry.reasons.join(', ') || 'it no longer applies'}`
    : ''
}

function verdictLines(entry: RequirementVerificationEntry | null): string[] {
  if (!entry) {
    return []
  }
  const outdated = outdatedVerdict(entry)
  const reason = entry.reason && !outdated ? `: ${entry.reason}` : ''
  const { repairs } = entry
  const tried = [...new Set((repairs?.applied ?? []).flatMap(({ taskKeys }) => taskKeys))]
  return [
    `  verdict: ${entry.verdict}${outdated}${reason}`,
    ...(tried.length > 0 ? [`  corrections applied: ${tried.join(', ')}`] : []),
    ...(isConfirmedGap(entry) && requirementRepairNeedsDecision(repairs)
      ? ['  another correction needs approval']
      : [])
  ]
}

function isConfirmedGap({ verdict }: Pick<RequirementVerificationEntry, 'verdict'>): boolean {
  return verdict === 'partial' || verdict === 'missing'
}

function verificationHeader(view: RequirementEvidenceView | null | undefined): string {
  if (!view) {
    return 'Verification: NOT AVAILABLE, the owning host reports no independent results for this revision'
  }
  const required = view.entries.filter((entry) => entry.required)
  const met = required.filter(({ verdict }) => verdict === 'met')
  return `Verification: ${met.length} of ${required.length} required requirements have a current independent pass`
}

function evidenceLines(view: RequirementEvidenceView | null | undefined, id: string): string[] {
  const entry = view?.entries.find((candidate) => candidate.id === id)
  if (!entry) {
    return []
  }
  const evidence = entry.evidenceId === null ? '' : ` (evidence ${entry.evidenceId})`
  return [`  verdict: ${entry.verdict}${outdatedVerdict(entry)}${evidence}`]
}

function evidenceDetailLines({ detail }: RequirementEvidenceView): string[] {
  return detail
    ? [
        `Evidence for ${detail.requirementId}, recorded as ${detail.recorded}${detail.reason ? `: ${detail.reason}` : ''}`,
        ...detail.evidence.map(({ kind, ref }) => `- ${kind}: ${ref}`)
      ]
    : []
}

export function formatObjectiveRequirements({
  status,
  references,
  verification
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
    verificationHeader(verification),
    ...references.entries.flatMap((entry) => {
      const source = entry.source ? ` <${entry.source.kind} ${entry.source.itemId}>` : ''
      if (entry.state === 'retired') {
        return `- ${entry.id} [retired${entry.supersededBy ? `, replaced by ${entry.supersededBy}` : ''}]${source}`
      }
      const flags = [entry.kind, ...(entry.required ? [] : ['optional'])].join(', ')
      return [
        `- ${entry.id} (${flags}) ${entry.intent ?? 'wording withheld'}${source}`,
        ...evidenceLines(verification, entry.id)
      ]
    }),
    ...(verification ? evidenceDetailLines(verification) : [])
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

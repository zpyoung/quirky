import type { RequirementKind } from '../../shared/fork-heimdall-objective/requirement-contract'
import { REQUIREMENT_VERIFICATION_VERSION } from '../../shared/fork-heimdall-objective/requirement-verification'
import { promptRequirementText } from './requirement-planning-prompt'

export type RequirementReviewContext = {
  objectiveId: string
  approvedRevision: number
  requirements: readonly {
    id: string
    kind: RequirementKind
    text: string
    verification: string | null
    planned: readonly { taskKey: string; criterionIndex: number | null }[]
  }[]
}

export function requirementReviewSections({
  objectiveId,
  approvedRevision,
  requirements
}: RequirementReviewContext): string[] {
  return [
    `REQUIREMENTS TO VERIFY JSON (revision ${approvedRevision}):\n${JSON.stringify(
      requirements.map(({ text, verification, planned, ...requirement }) => ({
        ...requirement,
        text: promptRequirementText(text, objectiveId),
        ...(verification === null ? {} : { verification }),
        plannedIn: planned.map(({ taskKey, criterionIndex }) =>
          criterionIndex === null ? taskKey : `${taskKey}#${criterionIndex}`
        )
      }))
    )}`
  ]
}

export function requirementResultsContract({
  approvedRevision,
  requirements
}: RequirementReviewContext): string {
  return [
    `Also add one top-level key: "requirementResults":{"version":${REQUIREMENT_VERIFICATION_VERSION},"approvedRevision":${approvedRevision},"results":[{"id","verdict":"met"|"partial"|"missing"|"unverified","reason","evidence":[{"kind":"file"|"command"|"observation","ref"},...],"inputs"?:["src/**",...],"cause"?:"short-slug"},...]}.`,
    `Give exactly one result for each of ${requirements.map(({ id }) => id).join(', ')}, and for no other ID.`,
    'Judge each requirement on the integrated workspace as it is now: run the behaviour or read the code that delivers it. A passing task, a mapped task, or an implementer saying it is done is not evidence. Look for what is absent, such as duplicate effects on retry or an existing behaviour that no longer holds.',
    'met: you confirmed the whole requirement; evidence is required. partial: some of it works. missing: it does not work. unverified: you could not check it; say why. Never guess met.',
    'inputs: every path or glob the verdict depends on, including tests, fixtures and configuration you relied on. Leave it out when you are not sure, and the verdict then covers the whole workspace.',
    'cause: when several gaps share one root cause, give them the same slug.',
    'verdict and criteriaResults above still judge only the planned tasks. A requirement gap that no criterion covers belongs in requirementResults and does not by itself make verdict "block".'
  ].join('\n')
}

import type { ConsultationOption } from '../contracts/workstreams-scope-v2'
import type { Consultation, Requirement } from '../store/ownership-records'

const PATH_LIMIT = 12

export const OWNER_OPTIONS: ConsultationOption[] = [
  { id: 'approve', label: 'Approve' },
  { id: 'constrain', label: 'Approve with constraints' },
  { id: 'delegate', label: 'Hand to another domain' },
  { id: 'take', label: 'Take on part of the work' },
  { id: 'challenge', label: 'Challenge the design' }
]
export const PERSON_OPTIONS: ConsultationOption[] = [
  { id: 'approve', label: 'Approve', description: 'Anything you write is kept as a constraint.' },
  { id: 'hold', label: 'Hold the change' }
]

/** Facts only: which behavior, which files and who else is on it. */
export function describeRequirement(
  requirement: Requirement,
  behaviors: ReadonlyMap<string, string>
): string {
  const lines = requirement.items.map((item) => {
    const shown = item.paths.slice(0, PATH_LIMIT)
    const more = item.paths.length - shown.length
    const subject = item.mechanism
      ? `${item.mechanism} (${behaviors.get(item.mechanism) ?? 'unknown behavior'})`
      : 'Files in this domain'
    return [
      `- ${item.class}: ${subject}${item.reasons.length > 0 ? ` [${item.reasons.join(', ')}]` : ''}`,
      ...shown.map((path) => `  ${path}`),
      ...(more > 0 ? [`  and ${more} more`] : [])
    ].join('\n')
  })
  return [
    ...lines,
    ...(requirement.conflicts.length > 0
      ? [`Already being changed in: ${requirement.conflicts.join(', ')}`]
      : [])
  ].join('\n')
}

const ESCALATIONS: Record<string, string> = {
  no_answer: 'The domain owner did not answer in time.',
  no_owner_agent: 'No owner agent is set for this domain.',
  consultation_off: 'Waking owner agents was turned off.',
  owner_not_started: 'The owner agent could not be started.',
  owner_escalated: 'The domain owner asked for your decision.'
}

export function escalationText({ escalation, note }: Consultation): string {
  return [ESCALATIONS[escalation ?? ''], note].filter(Boolean).join(' ')
}

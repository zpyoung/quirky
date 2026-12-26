// What Quirky says about the owners of a change: to the agent, in the chat, and on its checklist.

import type { OwnershipAvailability } from '../../../shared/harness-bridge/ownership-contract'
import type { VerificationItem } from '../../../shared/verification-checklist'
import { standingOf, type OwnedDomain, type OwnershipReview } from './ownership-review'

/** How a domain's owner takes part. Only the last two hold the work. */
export type DomainMode = 'advice' | 'review-required' | 'exclusive'
/** `others` are the open changes in conflict with this one, by ID. */
export type ShownDomain = { domain: OwnedDomain; mode: DomainMode; others: Map<string, string> }

const SHOWN = 6
const shorten = (text: string, length: number): string =>
  text.length <= length ? text : `${text.slice(0, length - 1)}…`
const listed = (all: readonly string[], shown = SHOWN): string =>
  `${all
    .slice(0, shown)
    .map((each) => shorten(each.replace(/\.$/, ''), 300))
    .join('; ')}${all.length > shown ? `; and ${all.length - shown} more` : ''}`

const MODES: Record<DomainMode, string> = {
  advice: 'advice only',
  'review-required': 'needs a decision before this work counts as done',
  exclusive: 'only a specialist’s accepted edits may change its files'
}
const COVERED_BY: Record<string, string> = {
  rule: 'a standing rule covers this',
  decision: 'its owner or a person agreed',
  exception: 'a person made an exception'
}
const OBJECTIONS: Record<string, string> = {
  challenge: 'its owner objected',
  escalate: 'its owner left this to a person',
  hold: 'its owner wants this to wait',
  take: 'its owner wants to make this change itself'
}

/** One sentence without its capital and full stop. */
export function standingText(domain: OwnedDomain): string {
  const { coverage, consultation } = domain
  switch (standingOf(domain)) {
    case 'covered':
      return coverage.by
        .map(({ kind }) => COVERED_BY[kind] ?? 'it is covered')
        .filter((text, at, all) => all.indexOf(text) === at)
        .join(', and ')
    case 'waiting': {
      const who = consultation?.answerBy === 'domain-owner' ? 'its owner' : 'a person'
      return consultation?.blocked
        ? `the question for ${who} could not be sent (${consultation.blocked.replaceAll('_', ' ')})`
        : consultation?.overdue
          ? `${who} hasn’t answered in time, which approves nothing`
          : `${who} was asked and hasn’t answered yet`
    }
    case 'objected':
      return consultation?.answerBy === 'domain-owner'
        ? (OBJECTIONS[consultation.outcome ?? ''] ?? 'its owner didn’t agree')
        : 'a person didn’t agree'
    case 'outdated':
      return 'the approval was for earlier files and no longer counts'
    case 'needs-person':
      return coverage.reasons.includes('self_review')
        ? 'whoever agreed also wrote part of this, so a person has to decide'
        : 'only a person can decide this'
    case 'undecided':
      return coverage.reasons.includes('needs_person')
        ? 'only a person can decide this'
        : 'nobody has decided about this yet'
  }
}

/** For the agent. */
export function domainText({ domain, mode, others }: ShownDomain): string {
  const conflicts = domain.conflicts.map((id) => others.get(id) ?? id)
  return [
    `${domain.label} [${domain.domain}], ${MODES[mode]}: ${standingText(domain)}.`,
    ...(domain.constraints.length > 0 ? [`Keep to: ${listed(domain.constraints)}.`] : []),
    ...(conflicts.length > 0
      ? [`Another open change edits the same behavior: ${listed(conflicts)}.`]
      : [])
  ].join(' ')
}

/** For the chat, where a phone shows it too. */
export function noteText(shown: readonly ShownDomain[]): string {
  return shown
    .map(
      ({ domain, mode }) =>
        `${domain.label} (${mode === 'advice' ? 'advice' : mode === 'exclusive' ? 'exclusive' : 'review required'}): ${standingText(domain)}${
          domain.constraints.length > 0 ? `; keep to: ${listed(domain.constraints, 2)}` : ''
        }${domain.conflicts.length > 0 ? '; another open change edits the same behavior' : ''}.`
    )
    .join(' ')
}

const capital = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`
const item = (
  id: string,
  title: string,
  status: VerificationItem['status'],
  reason: string | null,
  note: string
): VerificationItem => ({
  id: `ownership:${id}`.slice(0, 200),
  title: shorten(title, 160),
  kind: 'policy',
  status,
  reason,
  note: shorten(capital(note), 200),
  evidence: []
})

const REASONS = {
  covered: null,
  waiting: 'ownership_waiting',
  objected: 'ownership_objection',
  outdated: 'ownership_outdated',
  'needs-person': 'ownership_needs_person',
  undecided: 'ownership_undecided'
} as const

/** What holds, or held, the work of a domain that needs a decision. */
export function decisionItem(domain: OwnedDomain): VerificationItem {
  const standing = standingOf(domain)
  return item(
    domain.domain,
    `${domain.label}: a decision on this change`,
    standing === 'covered'
      ? 'passed'
      : standing === 'objected'
        ? 'failed'
        : standing === 'outdated'
          ? 'stale'
          : 'unverified',
    REASONS[standing],
    `${standingText(domain)}.`
  )
}

const BEING_READ = 'Quirky is reading who owns the latest files.'

/** For a domain whose decision nobody can look up now. */
export const unreadableItem = (
  { domain, label }: { domain: string; label: string },
  isBeingRead: boolean
): VerificationItem =>
  item(
    domain,
    `${label}: a decision on this change`,
    isBeingRead ? 'unverified' : 'unavailable',
    isBeingRead ? 'ownership_being_read' : 'ownership_unreadable',
    isBeingRead
      ? BEING_READ
      : 'Quirky couldn’t find out whether its owner agrees, so it still holds this.'
  )

const UNREAD = {
  'being read': ['unverified', 'ownership_being_read', BEING_READ],
  files: [
    'unavailable',
    'ownership_unreadable',
    'Quirky couldn’t read all of the changes, and this project requires decisions on some of its areas.'
  ],
  owners: [
    'unavailable',
    'ownership_unreadable',
    'Quirky couldn’t find out whether an area of this change needs a decision, so it still holds this.'
  ]
} as const

/** For a change that may need a decision, while nobody can say on which area. */
export function unreadChangeItem(unread: keyof typeof UNREAD): VerificationItem {
  const [status, reason, note] = UNREAD[unread]
  return item('*', 'Ownership of this change', status, reason, note)
}

/** `outside` is null when the files couldn't be compared. */
export function exclusiveItem(
  { domain, label }: { domain: string; label: string },
  outside: readonly string[] | null | 'being read'
): VerificationItem {
  const title = `${label}: changed only by its specialists`
  const id = `exclusive:${domain}`
  if (outside === 'being read') {
    const note = 'Quirky is comparing its latest files with what the specialists left.'
    return item(id, title, 'unverified', 'ownership_being_read', note)
  }
  if (outside === null) {
    const note = 'Quirky couldn’t compare its files with what the specialists left.'
    return item(id, title, 'unavailable', 'ownership_unreadable', note)
  }
  return outside.length === 0
    ? item(id, title, 'passed', null, 'Nothing else changed its files.')
    : item(
        id,
        title,
        'failed',
        'ownership_outside_delegation',
        `Changed another way: ${outside.join(', ')}`
      )
}

type Missing = Extract<OwnershipAvailability, { status: 'unavailable' }>['reason']
const ORDINARY = 'Go on as you would without it.'
const MISSING: Record<Missing, string> = {
  'no-provider': 'The Ownership plugin isn’t installed here.',
  'not-enabled': 'The Ownership plugin is off.',
  'not-granted': 'The Ownership plugin isn’t granted to this project.',
  outdated: 'The Ownership plugin here is too old to answer a chat.',
  'no-workspace': 'Quirky has no workspace here to look up owners for.'
}
export const missingText = (reason: Missing): string => `${MISSING[reason]} ${ORDINARY}`

export function failedText(code: string): string {
  switch (code) {
    case 'no_map':
      return `Nobody has accepted an ownership map for this repository or folder yet. ${ORDINARY}`
    case 'scope_denied':
      return `The Ownership plugin can’t see this workspace. ${ORDINARY}`
    default:
      return `The Ownership plugin couldn’t answer (${code}). An area that needs a decision still needs one.`
  }
}

export function reviewText(
  shown: readonly ShownDomain[],
  review: OwnershipReview | null,
  questionsLeft: number
): string {
  if (shown.length === 0) {
    return 'No mapped owner is affected by what Quirky knows of this change. It looks again at the real files when you finish.'
  }
  const overlaps = review?.overlaps ?? []
  return [
    ...shown.map(domainText),
    ...(overlaps.length > 0
      ? [
          `Other open changes edit files of this one: ${listed(
            overlaps.map(({ title, paths }) => `“${title}” (${listed(paths, 3)})`)
          )}.`
        ]
      : []),
    ...(review?.unverified
      ? ['Quirky couldn’t read all of the changes, so this may be incomplete.']
      : []),
    ...(review?.phase === 'plan'
      ? ['This is about the plan. Each area is looked at again on the real files when you finish.']
      : []),
    `Quirky will send ${questionsLeft} more ${questionsLeft === 1 ? 'question' : 'questions'} for this chat today.`
  ].join('\n')
}

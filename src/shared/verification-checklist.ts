// The one checklist every chat surface draws: what a revision needs checked, what each check says
// about exactly that revision, and what is still open. The host writes it; clients only read it.

import { z } from 'zod'
import type {
  CompletionClaim,
  CompletionTrace,
  CompletionUpdate,
  CompletionWarning,
  CompletionWarningKind,
  VerificationChecklist,
  VerificationCorrection,
  VerificationCorrectionOutcome,
  VerificationItem,
  VerificationKind,
  VerificationStatus
} from '../packages/plugin-sdk/check-results'
import type { AgentJournalPlainStatusItem } from './agent-session-journal-types'

/** The host judges a chat's checks. Without it, a missing checklist says nothing about them. */
export const AGENT_SESSION_CHECKLIST_CAPABILITY = 'agent-session.checklist.v1' as const
export const VERIFICATION_CHECKS_PRESENTATION = 'verification-checks'
export const VERIFICATION_ITEM_LIMIT = 40
/** Why a check is pending that an automatic correction still works on. */
export const BEING_CORRECTED = 'being_corrected'

const KINDS = [
  'diagnostics',
  'tests',
  'ui',
  'mobile',
  'migration',
  'performance',
  'policy',
  'requirement'
] as const satisfies readonly VerificationKind[]
const STATUSES = [
  'passed',
  'failed',
  'pending',
  'skipped',
  'unavailable',
  'stale',
  'canceled',
  'unverified'
] as const satisfies readonly VerificationStatus[]

const CORRECTION_OUTCOMES = [
  'passed',
  'failed',
  'unconfirmed',
  'stopped',
  'not-started',
  'unknown',
  'withheld'
] as const satisfies readonly VerificationCorrectionOutcome[]

const WARNING_KINDS = [
  'contradicted',
  'stale',
  'missing',
  'pending',
  'unsupported'
] as const satisfies readonly CompletionWarningKind[]

export type {
  CompletionClaim,
  CompletionTrace,
  CompletionUpdate,
  CompletionWarning,
  CompletionWarningKind,
  VerificationChecklist,
  VerificationCorrection,
  VerificationItem,
  VerificationStatus
}

/** Most of each list a claim carries. */
export const CLAIM_LIST_LIMIT = 10

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const itemId = z.string().min(1).max(200)
const title = z.string().min(1).max(160)

const evidenceSchema = z.object({
  id: token,
  url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .optional()
})

const itemSchema = z.object({
  id: itemId,
  title,
  kind: z.enum(KINDS),
  runner: z.enum(['local', 'ci']).optional(),
  status: z.enum(STATUSES),
  reason: token.nullable(),
  note: z.string().min(1).max(200).optional(),
  evidence: z.array(evidenceSchema).max(4),
  before: z.enum(['failed', 'not-captured']).optional(),
  suggestedBy: z.array(token).max(8).optional()
})

const correctionSchema: z.ZodType<VerificationCorrection> = z.object({
  operationId: token.nullable(),
  remaining: z.number().int().nonnegative(),
  outcome: z.enum(CORRECTION_OUTCOMES),
  reason: token.nullable()
})

const evidenceIds = z.array(token).max(CLAIM_LIST_LIMIT)
const claimSchema: z.ZodType<CompletionClaim> = z.object({
  id: token,
  reported: z
    .array(
      z.object({ item: itemId, said: z.enum(['passed', 'failed', 'not-run']), evidence: token })
    )
    .max(CLAIM_LIST_LIMIT),
  observed: z
    .array(z.object({ evidence: token, outcome: z.enum(['succeeded', 'failed', 'unknown']) }))
    .max(CLAIM_LIST_LIMIT),
  trace: z.object({
    state: z.enum(['recorded', 'incomplete', 'off', 'unavailable']),
    evidence: evidenceIds
  }),
  warnings: z
    .array(
      z.object({
        item: itemId,
        kind: z.enum(WARNING_KINDS),
        reported: evidenceIds,
        observed: evidenceIds,
        verified: evidenceIds
      })
    )
    .max(VERIFICATION_ITEM_LIMIT),
  later: z
    .array(
      z.object({
        item: itemId,
        from: z.enum(STATUSES),
        to: z.enum(STATUSES),
        reason: token.nullable(),
        at: z.number().int().nonnegative(),
        evidence: evidenceIds
      })
    )
    .max(CLAIM_LIST_LIMIT)
})

export const verificationChecklistSchema: z.ZodType<VerificationChecklist> = z.object({
  version: z.literal(1),
  revision: token,
  input: z.object({ kind: token, id: token.nullable() }),
  checkedAt: z.number().int().nonnegative(),
  impact: z.enum(['known', 'unknown']),
  requirements: z.object({
    coverage: z.enum(['none', 'current', 'last-known']),
    revision: token.nullable()
  }),
  items: z.array(itemSchema).max(VERIFICATION_ITEM_LIMIT),
  omitted: z.number().int().nonnegative(),
  openCount: z.number().int().nonnegative(),
  superseded: z.boolean().optional(),
  // One a newer host words differently must not cost the whole list.
  correction: correctionSchema.optional().catch(undefined),
  claim: claimSchema.optional().catch(undefined)
})

/** A checklist this build can't read is dropped, and the row's own text stands in. */
export const VerificationChecklistField = verificationChecklistSchema.optional().catch(undefined)

export function readVerificationChecklist(value: unknown): VerificationChecklist | null {
  const read = verificationChecklistSchema.safeParse(value)
  return read.success ? read.data : null
}

const wireObject = z.record(z.string(), z.unknown())
/** One check's results and what they must match. Its reader judges them with the shared check-result
 *  contract, so nothing here says what they mean. */
export const checkEvidenceSchema = z.object({
  expected: wireObject,
  results: z.array(wireObject).max(16)
})

/** Only a pass on these inputs closes an item. */
export function isOpenVerificationItem(item: Pick<VerificationItem, 'status'>): boolean {
  return item.status !== 'passed'
}

export const VERIFICATION_STATUS_WORDS: Record<VerificationStatus, string> = {
  passed: 'passed',
  failed: 'failed',
  pending: 'running',
  skipped: 'skipped',
  unavailable: 'unavailable',
  stale: 'out of date',
  canceled: 'canceled',
  unverified: 'not verified'
}
const TEXT_ITEMS = 12

const CORRECTION_WORDS: Record<Exclude<VerificationCorrectionOutcome, 'withheld'>, string> = {
  passed: 'The failed checks passed after one automatic correction.',
  failed: 'Checks still fail after one automatic correction, so Quirky stopped there.',
  unconfirmed:
    'One automatic correction ran, but the checks it was for haven’t passed on the final files.',
  stopped: 'You stopped the automatic correction.',
  'not-started': 'The automatic correction didn’t run, because the agent ended its run without it.',
  unknown: 'Quirky can’t tell whether the automatic correction ran, and won’t send it again.'
}
const CAME_FIRST = 'The automatic correction didn’t run, because your stop or message came first.'
/** Where the reason says more than the outcome. */
const REASONED_WORDS: Readonly<Record<string, string>> = {
  'not-started:stopped': CAME_FIRST,
  'not-started:message-waiting': CAME_FIRST,
  'stopped:time-limit':
    'Quirky stopped the automatic correction, because this request reached its time limit.',
  'stopped:cost-limit':
    'Quirky stopped the automatic correction, because this request reached its cost limit.'
}
const WITHHELD_WORDS: Readonly<Record<string, string>> = {
  'message-waiting': 'because a message of yours was waiting',
  unchanged: 'because the same checks already failed on the same files',
  'time-limit': 'because this request reached the time limit for one',
  'cost-limit': 'because this request reached the cost limit for one',
  'cost-unknown': 'because it can’t tell what this request cost before the fresh start'
}

function correctionText({ outcome, reason }: VerificationCorrection): string {
  if (outcome !== 'withheld') {
    return REASONED_WORDS[`${outcome}:${reason}`] ?? CORRECTION_WORDS[outcome]
  }
  const why = WITHHELD_WORDS[reason ?? '']
  return `Quirky started no automatic correction${why ? `, ${why}` : ''}.`
}

/** Every open check has a warning, except a requirement whose checks have their own. */
function claimText({ warnings }: CompletionClaim): string | null {
  const count = warnings.length
  if (count === 0) {
    return null
  }
  return count === 1
    ? 'The agent finished, but 1 of them has no current independent pass.'
    : `The agent finished, but ${count} of them have no current independent pass.`
}

/** What a client that can't draw the card shows, and what is read aloud. */
function verificationChecklistText(checklist: VerificationChecklist): string {
  const { claim, correction, superseded } = checklist
  return [
    checksText(checklist),
    claim && !superseded ? claimText(claim) : null,
    correction ? correctionText(correction) : null
  ]
    .filter((text) => text !== null)
    .join(' ')
}

function checksText(checklist: VerificationChecklist): string {
  const open = checklist.items.filter(isOpenVerificationItem)
  const total = checklist.items.length + checklist.omitted
  const lead = checklist.superseded ? 'Earlier checks' : 'Checks'
  if (checklist.openCount === 0) {
    return total === 0 ? `${lead}: nothing left to check.` : `${lead}: all ${total} passed.`
  }
  const listed = open
    .slice(0, TEXT_ITEMS)
    .map((item) => `${item.title} (${VERIFICATION_STATUS_WORDS[item.status]})`)
    .join(', ')
  const rest = checklist.openCount - Math.min(open.length, TEXT_ITEMS)
  return [
    `${lead}: ${total - checklist.openCount} of ${total} passed. Open: ${listed}${rest > 0 ? `, and ${rest} more` : ''}.`,
    ...(checklist.impact === 'unknown' ? ['The changed files couldn’t be read.'] : [])
  ].join(' ')
}

export function verificationChecklistBody(
  checklist: VerificationChecklist
): AgentJournalPlainStatusItem {
  return {
    kind: 'status',
    presentation: VERIFICATION_CHECKS_PRESENTATION,
    text: verificationChecklistText(checklist),
    checklist
  }
}

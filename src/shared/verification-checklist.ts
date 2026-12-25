// The one checklist every chat surface draws: what a revision needs checked, what each check says
// about exactly that revision, and what is still open. The host writes it; clients only read it.

import { z } from 'zod'
import type {
  VerificationChecklist,
  VerificationItem,
  VerificationKind,
  VerificationStatus
} from '../packages/plugin-sdk/check-results'
import type { AgentJournalPlainStatusItem } from './agent-session-journal-types'

/** The host judges a chat's checks. Without it, a missing checklist says nothing about them. */
export const AGENT_SESSION_CHECKLIST_CAPABILITY = 'agent-session.checklist.v1' as const
export const VERIFICATION_CHECKS_PRESENTATION = 'verification-checks'
export const VERIFICATION_ITEM_LIMIT = 40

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

export type { VerificationChecklist, VerificationItem, VerificationStatus }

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
  superseded: z.boolean().optional()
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

/** What a client that can't draw the card shows, and what is read aloud. */
function verificationChecklistText(checklist: VerificationChecklist): string {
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

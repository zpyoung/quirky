// The Ownership plugin's answer about a change, and what it means for the work: which domains hold it
// and why. Only a rule, a settled decision or a person's exception ever covers one.

import { z } from 'zod'

const words = z.array(z.string())
const domainSchema = z.object({
  domain: z.string().min(1).max(200),
  label: z.string(),
  /** A person turned enforcement on for it. */
  enforced: z.boolean(),
  roots: words,
  /** Another one when the covered files, the mapping or a competing change moved on. */
  basis: z.string(),
  conflicts: words,
  items: z.array(z.object({ paths: words })),
  coverage: z.object({
    covered: z.boolean(),
    by: z.array(z.object({ kind: z.string(), reference: z.string() })),
    reasons: words
  }),
  constraints: words,
  consultation: z
    .object({
      answerBy: z.string(),
      outcome: z.string().nullable(),
      overdue: z.boolean(),
      blocked: z.string().nullable()
    })
    .nullable()
})
const answerSchema = z.object({
  domains: z.array(domainSchema),
  overlaps: z.array(z.object({ changeId: z.string(), title: z.string(), paths: words })),
  /** Whether a question starts an owner. If not, it goes to a person. */
  asksOwners: z.boolean(),
  /** Whether a decision is required on any domain of the project, touched or not. */
  enforces: z.boolean()
})
const reviewSchema = answerSchema.extend({
  changeId: z.string(),
  phase: z.enum(['plan', 'diff']),
  /** Why the real changes couldn't be read. */
  unverified: z.string().nullable(),
  held: z.boolean(),
  /** Only an answer about a change that can be closed says it. */
  status: z.string().optional(),
  closedByPerson: z.boolean().optional()
})
const targetsSchema = answerSchema.extend({
  /** The workspace's open change, whoever planned it. */
  change: z.object({ changeId: z.string(), phase: z.string() }).nullable()
})

export type OwnedDomain = z.infer<typeof domainSchema>
export type OwnershipReview = z.infer<typeof reviewSchema>

export const readReview = (value: unknown): OwnershipReview | null =>
  reviewSchema.safeParse(value).data ?? null
export const readTargets = (value: unknown): z.infer<typeof targetsSchema> | null =>
  targetsSchema.safeParse(value).data ?? null

export type DomainStanding =
  | 'covered'
  | 'waiting'
  /** Its owner or a person said no, wants the work, or can't decide. */
  | 'objected'
  /** Somebody agreed to earlier files. */
  | 'outdated'
  /** Whoever agreed wrote part of it, or it takes a person. */
  | 'needs-person'
  | 'undecided'

const AGREED: readonly (string | null | undefined)[] = ['approve', 'constrain']

export function standingOf({ coverage, consultation }: OwnedDomain): DomainStanding {
  if (coverage.covered) {
    return 'covered'
  }
  if (consultation) {
    const { outcome } = consultation
    return outcome === null ? 'waiting' : AGREED.includes(outcome) ? 'needs-person' : 'objected'
  }
  return coverage.reasons.includes('approval_outdated') ? 'outdated' : 'undecided'
}

/** Whether a root of the domain, a folder ending in `/` or an exact file, holds `path`. */
export const isUnder = (roots: readonly string[], path: string): boolean =>
  roots.some((root) => (root.endsWith('/') ? path.startsWith(root) : path === root))

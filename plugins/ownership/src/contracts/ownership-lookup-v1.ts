import type { OwnershipAnswer } from '@quirky/plugin-sdk/ownership'
import { z } from 'zod'

/** Published as `quirky.ownership` `lookup@1`. Changes to this shape need a new version. */
export const OWNERSHIP_LOOKUP_VERSION = 1

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const oid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const path = z.string().min(1).max(4096)

export const ownershipLookupQuery = z.strictObject({
  version: z.literal(1),
  /** The repository ID or folder ID from the project catalog. */
  memberKey: z.string().min(1).max(256),
  /** Null asks about the last baseline this host read. */
  commit: oid.nullable(),
  changes: z
    .array(
      z.strictObject({
        id: token,
        behavior: token.nullable(),
        paths: z.array(path).max(1000),
        contracts: z
          .array(
            z.strictObject({
              plugin: token,
              operation: token,
              version: z.number().int().positive()
            })
          )
          .max(64),
        newMechanism: z.strictObject({ rationale: z.string().min(1).max(2000) }).nullable()
      })
    )
    .min(1)
    .max(64)
})

const reference = z.strictObject({
  kind: z.enum(['rule', 'review-rule', 'decision']),
  id: token,
  domain: token,
  text: z.string().nullable()
})
export const ownershipLookupResult = z.discriminatedUnion('status', [
  /** The same for an unknown member, a revoked grant and a member with no accepted map. */
  z.strictObject({ version: z.literal(1), status: z.literal('denied') }),
  z.strictObject({
    version: z.literal(1),
    status: z.literal('unavailable'),
    reason: z.enum(['baseline_unread', 'malformed_query'])
  }),
  z.strictObject({
    version: z.literal(1),
    status: z.literal('answered'),
    /** What the answer was about. Cache it by these and drop it when any differs. */
    basis: z.strictObject({
      map: z.strictObject({ id: token, revision: z.number().int(), sourceRevision: oid }),
      commit: oid,
      grant: z.string().regex(/^[0-9a-f]{64}$/),
      /** The owners, rules and decisions in this answer. */
      records: z.string().regex(/^[0-9a-f]{64}$/)
    }),
    changes: z.array(
      z.strictObject({
        id: token,
        status: z.enum(['mapped', 'stale', 'ambiguous', 'unmapped', 'new']),
        /** Owners of the files, whatever behavior they hold. */
        owners: z.array(z.strictObject({ domain: token, label: z.string() })),
        matches: z.custom<MatchList>((value) => Array.isArray(value))
      })
    ),
    mechanisms: z.custom<MechanismList>((value) => Array.isArray(value)),
    references: z.array(reference).max(200)
  })
])

type Answered = Extract<OwnershipAnswer, { status: 'answered' }>
type MatchList = Answered['changes'][number]['matches']
type MechanismList = Answered['mechanisms']

export type OwnershipLookupQuery = z.infer<typeof ownershipLookupQuery>
export type OwnershipLookupResult = z.infer<typeof ownershipLookupResult>

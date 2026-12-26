import type { OwnershipMap } from '@quirky/plugin-sdk/ownership'
import { lookupOwnership } from '@quirky/plugin-sdk/ownership'
import { z } from 'zod'

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const oid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const path = z.string().min(1).max(4096)
const time = z.number().int().nonnegative()

/** The SDK owns the map format, so an empty lookup decides whether a value is one. */
export function isOwnershipMap(value: unknown): value is OwnershipMap {
  const scoped = z
    .looseObject({
      scope: z.looseObject({
        project: z.string(),
        member: z.looseObject({ key: z.string(), host: z.string() })
      })
    })
    .safeParse(value)
  if (!scoped.success) {
    return false
  }
  const { project, member } = scoped.data.scope
  const input = { kind: 'folder-manifest', manifest: '0'.repeat(64) }
  const { key, host } = member
  return (
    lookupOwnership(
      { version: 1, project, member: { key, host }, input, changes: [] },
      {
        map: value,
        grant: { id: 'format', revision: 'format', project, members: [{ key, host }] },
        snapshot: { input, files: {} }
      }
    ).status === 'answered'
  )
}

export const domainPathsSchema = z.strictObject({
  id: token,
  label: z.string().min(1).max(128),
  /** Path prefixes ending in `/`, or exact files. */
  roots: z.array(path).max(64),
  contracts: z.array(path).max(64)
})
export const domainSchema = domainPathsSchema.extend({
  /** The repository or folder its paths are in. */
  memberKey: z.string().min(1),
  enforced: z.boolean(),
  owner: z
    .strictObject({ agent: z.string().min(1).max(64), model: z.string().max(128).nullable() })
    .nullable()
})
export const settingsSchema = z.strictObject({
  domains: z.array(domainSchema).max(64),
  /** Off until someone turns it on after enough reviewed changes. */
  automaticConsultation: z.boolean(),
  consultationTurnedOn: z
    .strictObject({ actor: z.string(), at: time, reviewedChanges: z.number().int() })
    .nullable()
})

export const mapSchema = z.strictObject({
  state: z.enum(['proposed', 'adopted']),
  map: z.custom<OwnershipMap>(isOwnershipMap),
  memberKey: z.string().min(1),
  /** Final diffs start where a branch left this ref. A person accepts it with the map. */
  integrationRef: z.string().min(1).max(256).nullable(),
  domains: z.array(domainPathsSchema).max(64),
  path,
  actor: z.string(),
  at: time
})

const guidance = z.strictObject({ mechanism: token, digest })

export const ruleSchema = z.strictObject({
  id: token,
  domain: token,
  state: z.enum(['proposed', 'active', 'retired']),
  text: z.string().min(1).max(2000),
  paths: z.array(path).max(64),
  mechanisms: z.array(token).max(64),
  /** The mapped behaviors of the domain, as they read when a person accepted the rule. */
  basis: z.array(guidance),
  proposedBy: z.string(),
  decidedBy: z.string().nullable(),
  at: time
})

export const noteSchema = z.strictObject({
  id: token,
  domain: token,
  kind: z.enum(['invariant', 'decision', 'failure', 'constraint']),
  text: z.string().min(1).max(4000),
  basis: guidance.nullable(),
  sourceRevision: oid.nullable(),
  consultationId: token.nullable(),
  author: z.string(),
  at: time
})

const operation = z.strictObject({
  plugin: token,
  operation: token,
  version: z.number().int().positive()
})
export const plannedChangeSchema = z.strictObject({
  id: token,
  behavior: token.nullable(),
  paths: z.array(path).max(1000),
  contracts: z.array(operation).max(64),
  newMechanism: z.strictObject({ rationale: z.string().min(1).max(2000) }).nullable()
})

export const requirementClass = z.enum([
  'internal',
  'dependency',
  'mechanism',
  'contract',
  'competing',
  'unverified'
])
export const requirementItem = z.strictObject({
  class: requirementClass,
  mechanism: token.nullable(),
  paths: z.array(path),
  reasons: z.array(z.string()),
  planned: z.boolean()
})
export const requirementSchema = z.strictObject({
  domain: token,
  phase: z.enum(['plan', 'diff']),
  /** Changes with the covered files, the mapping and any competing writer. */
  basis: digest,
  items: z.array(requirementItem),
  /** Other open changes that write the same mechanism. */
  conflicts: z.array(token)
})

export const exceptionSchema = z.strictObject({
  domain: token,
  basis: digest,
  paths: z.array(path),
  actor: z.string(),
  reason: z.string().min(1).max(2000),
  at: time
})
export const candidateSchema = z.strictObject({
  base: oid,
  head: oid,
  tree: oid,
  files: z.array(z.strictObject({ path, oid: z.string() }))
})
export const verdictSchema = z.enum(['useful', 'false-objection', 'missed', 'clean'])
export const changeSchema = z.strictObject({
  id: token,
  title: z.string().min(1).max(200),
  memberKey: z.string(),
  workspaceId: z.string(),
  status: z.enum(['open', 'closed']),
  lead: z.strictObject({ subject: z.string(), session: z.string().nullable() }),
  /** Whoever wrote part of the change. None of them can approve it. */
  implementers: z.strictObject({ sessions: z.array(z.string()), domains: z.array(token) }),
  planned: z.array(plannedChangeSchema).max(64),
  /** Paths known from the plan and, once checked, from the diff. */
  phase: z.enum(['plan', 'diff']),
  candidate: candidateSchema.nullable(),
  /** Why the real diff couldn't be read. */
  unverified: z.string().nullable(),
  requirements: z.array(requirementSchema),
  exceptions: z.array(exceptionSchema),
  /** Which rule, decision or exception covered each version of the work. */
  authorizations: z.array(
    z.strictObject({
      domain: token,
      phase: z.enum(['plan', 'diff']),
      basis: digest,
      kind: z.enum(['rule', 'decision', 'exception']),
      reference: token,
      at: time
    })
  ),
  /** Every version of the work that a check held, or would have held in advisory mode. */
  held: z.array(
    z.strictObject({
      domain: token,
      basis: digest,
      reasons: z.array(z.string()),
      enforced: z.boolean(),
      at: time
    })
  ),
  checks: z.strictObject({ count: z.number().int(), milliseconds: z.number().int() }),
  assessment: z
    .strictObject({
      verdict: verdictSchema,
      minutes: z.number().min(0).max(100_000).nullable(),
      note: z.string().max(2000),
      actor: z.string(),
      at: time
    })
    .nullable(),
  createdAt: time,
  updatedAt: time
})

export const consultationSchema = z.strictObject({
  id: token,
  changeId: token,
  domain: token,
  phase: z.enum(['plan', 'diff']),
  basis: digest,
  /** The mapped behaviors this covers, as they read when it was asked. */
  agreed: z.array(guidance),
  workspaceId: z.string(),
  /** The next call to make survives a restart: every state ending in `-ing` is one still owed. */
  state: z.enum([
    'filing',
    'waiting-owner',
    'settling',
    'escalating',
    'waiting-person',
    'settled',
    'withdrawing',
    'withdrawn'
  ]),
  answerBy: z.enum(['domain-owner', 'owner']),
  question: z.strictObject({ title: z.string(), body: z.string() }),
  outcome: z
    .enum(['approve', 'constrain', 'delegate', 'take', 'challenge', 'escalate', 'hold'])
    .nullable(),
  constraints: z.array(z.string().min(1).max(1000)).max(32),
  note: z.string().max(4000).nullable(),
  delegatedTo: token.nullable(),
  delegatedFrom: token.nullable(),
  escalation: z.string().nullable(),
  answeredBy: z.string().nullable(),
  decisionId: z.string().nullable(),
  scopeId: z.string().nullable(),
  /** Why the question isn't in Workstreams yet. */
  blocked: z.string().nullable(),
  ownerSessionId: z.string().nullable(),
  deadlineAt: time,
  overdue: z.boolean(),
  filedAt: time,
  settledAt: time.nullable()
})

export const ownerSessionSchema = z.strictObject({ domain: token, at: time })
/** By change. Kept beside it, since earlier versions can't read a change with one more field. */
export const personalCloseSchema = z.strictObject({ actor: z.string(), at: time })

export type DomainPaths = z.infer<typeof domainPathsSchema>
export type Domain = z.infer<typeof domainSchema>
export type Settings = z.infer<typeof settingsSchema>
export type Guidance = z.infer<typeof guidance>
export type AdoptedMap = z.infer<typeof mapSchema>
export type Rule = z.infer<typeof ruleSchema>
export type Note = z.infer<typeof noteSchema>
export type PlannedChange = z.infer<typeof plannedChangeSchema>
export type RequirementItem = z.infer<typeof requirementItem>
export type Requirement = z.infer<typeof requirementSchema>
export type Candidate = z.infer<typeof candidateSchema>
export type Change = z.infer<typeof changeSchema>
export type Consultation = z.infer<typeof consultationSchema>
export type Verdict = z.infer<typeof verdictSchema>

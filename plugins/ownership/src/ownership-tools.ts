import { randomUUID } from 'node:crypto'
import { ownershipEvidencePaths } from '@quirky/plugin-sdk/ownership'
import { z } from 'zod'
import { readAffectedConsumers } from './consultation/affected-consumers'
import { advanceConsultations } from './consultation/consultation-flow'
import { answerAsOwner, bindOwnerSession } from './consultation/owner-answer'
import { ownerBriefing } from './consultation/owner-briefing'
import { ownershipLookupQuery } from './contracts/ownership-lookup-v1'
import {
  checkChange,
  consultationSummary,
  consultOn,
  planChange,
  reviewTargets
} from './coordination/change-review'
import { storedReview, type ChangeReview } from './coordination/change-summary'
import { OwnershipRefusal, type ReviewScope } from './coordination/review-scope'
import { guidanceOf } from './coordination/mapped-guidance'
import { closeChange, proposeMap, proposeRule } from './coordination/ownership-administration'
import { answerLookup } from './coordination/ownership-lookup-provider'
import { observeChange } from './repository/workspace-change'
import { resolveWorkspace } from './repository/workspace-members'
import {
  domainPathsSchema,
  noteSchema,
  plannedChangeSchema,
  type Domain,
  type PlannedChange
} from './store/ownership-records'
import type { ProjectLedger } from './store/project-ledger'

const SHOWN_PATHS = 40

const text = z.string().trim().min(1)
const workspaceId = z.string().min(1).max(512).optional()
const changes = z.array(plannedChangeSchema).min(1).max(64)
const consult = z
  .boolean()
  .default(true)
  .describe('false asks nobody, even with automatic consultation on')

/** Carries the whole review, so a held caller can see what to do about it. */
export class OwnershipHeld extends OwnershipRefusal {
  constructor(
    reasons: string,
    readonly review: ReturnType<typeof shorten>
  ) {
    super('ownership_held', `Held by ownership: ${reasons}`)
    this.name = 'OwnershipHeld'
  }
}

function target({ caller }: ReviewScope, workspace: string | undefined): string {
  const found = workspace ?? caller.workspaceId
  if (!found) {
    throw new OwnershipRefusal('workspace_required', 'Say which workspace this is about.')
  }
  return found
}

function configured(ledger: ProjectLedger, id: string): Domain {
  const domain = ledger.settings().domains.find((entry) => entry.id === id)
  if (!domain) {
    throw new OwnershipRefusal('unknown_domain', 'That domain is not set up in this project.')
  }
  return domain
}

/** Keeps a reply small enough for an agent. The counts still say how many files there are. */
function shorten<Review extends Pick<ChangeReview, 'domains'>>(review: Review) {
  return {
    ...review,
    domains: review.domains.map(({ requirement, ...rest }) => ({
      ...rest,
      basis: requirement.basis,
      conflicts: requirement.conflicts,
      items: requirement.items.map((item) => ({
        ...item,
        paths: item.paths.slice(0, SHOWN_PATHS),
        pathCount: item.paths.length
      }))
    }))
  }
}

async function lookUp(
  scope: ReviewScope,
  input: { workspaceId?: string | undefined; changes: PlannedChange[] }
) {
  const { ledger, context, catalog } = scope
  const member = resolveWorkspace(catalog, ledger.projectKey, target(scope, input.workspaceId))
  const adopted = member && ledger.adoptedMap(member.memberKey)
  if (!member || !adopted) {
    return { version: 1, status: 'denied' }
  }
  const observation = await observeChange(context, ledger.projectKey, member, {
    integrationRef: adopted.integrationRef,
    evidencePaths: ownershipEvidencePaths(adopted.map),
    plannedPaths: []
  })
  if (observation.state === 'unreadable') {
    return { version: 1, status: 'unavailable', reason: observation.reason }
  }
  const { baseline, evidence } = observation.change
  ledger.saveEvidence(member.memberKey, baseline, evidence)
  return answerLookup(ledger, catalog, {
    version: 1,
    memberKey: member.memberKey,
    commit: baseline,
    changes: input.changes
  })
}

function tool<Schema extends z.ZodType>(
  name: string,
  description: string,
  schema: Schema,
  run: (scope: ReviewScope, input: z.infer<Schema>) => unknown
) {
  return {
    name,
    description,
    inputSchema: z.toJSONSchema(schema, { io: 'input' }),
    call: async (scope: ReviewScope, input: unknown) => run(scope, schema.parse(input))
  }
}

export const OWNERSHIP_TOOLS = [
  tool(
    'ownership_map_propose',
    'Propose an ownership map file from a workspace. A person accepts it in the Ownership panel before anything uses it. integrationRef is the ref branches merge into. domains names the paths each domain owns; leave it out for the Issues, Pipelines and Workstreams map.',
    z.strictObject({
      path: text.max(4096),
      workspaceId,
      integrationRef: text.max(256).default('origin/main'),
      domains: z.array(domainPathsSchema).max(64).optional()
    }),
    (scope, input) =>
      proposeMap(
        scope.ledger,
        scope.context,
        scope.catalog,
        {
          ...input,
          workspaceId: target(scope, input.workspaceId),
          domains: input.domains ?? null,
          actor: scope.caller.subject
        },
        scope.ports.now()
      )
  ),
  tool(
    'ownership_lookup',
    'Ask which existing implementation owns a behavior, file or contract. Saves no change and asks nobody.',
    z.strictObject({ workspaceId, changes: ownershipLookupQuery.shape.changes }),
    lookUp
  ),
  tool(
    'ownership_plan',
    'Record what you are about to change, before you edit. Returns the affected owners, their constraints, open work on the same files in other worktrees, and anything a decision is needed on. Name each behavior by its ID or alias. Repeat it when the plan changes.',
    z.strictObject({ title: text.max(200), workspaceId, changes, consult }),
    async (scope, input) =>
      shorten(await planChange(scope, { ...input, workspaceId: target(scope, input.workspaceId) }))
  ),
  tool(
    'ownership_check',
    'Compare the real changes in a workspace, committed or not, with the plan. Finds owners the plan missed. Nothing is blocked. Run it before you ask for a review.',
    z.strictObject({ changeId: text.optional(), workspaceId, consult }),
    async (scope, input) => shorten(await checkChange(scope, input))
  ),
  tool(
    'ownership_targets',
    'Before you edit: who owns these files, and the rules, constraints and open work that apply to them. Answers from the last plan or check. Reads no file, saves nothing and asks nobody.',
    z.strictObject({ workspaceId, paths: z.array(text.max(4096)).min(1).max(64) }),
    (scope, { workspaceId: workspace, paths }) =>
      shorten(reviewTargets(scope, { workspaceId: target(scope, workspace), paths }))
  ),
  tool(
    'ownership_status',
    'The last known review of a change, with the answers that came in since. Reads no file and asks nobody.',
    z.strictObject({ changeId: text }),
    ({ ledger, catalog }, { changeId }) => {
      const change = ledger.changes.get(changeId)
      const review = change && storedReview(ledger, catalog, change)
      if (!change || !review) {
        throw new OwnershipRefusal('not_found', 'No change with that ID can be read here.')
      }
      return {
        ...shorten(review),
        status: change.status,
        closedByPerson: ledger.personalCloses.get(changeId) !== null
      }
    }
  ),
  tool(
    'ownership_gate',
    'The same check as a gate. Fails with ownership_held only when a domain with enforcement on is not covered, or when the changes cannot be read. Pass changeId from a pipeline.',
    z.strictObject({ changeId: text.optional(), workspaceId }),
    async (scope, input) => {
      const review = await checkChange(scope, input)
      if (review.held) {
        const held = review.unverified
          ? `the changes could not be read (${review.unverified})`
          : review.domains
              .filter(({ enforced, coverage }) => enforced && !coverage.covered)
              .map(({ label, coverage }) => `${label}: ${coverage.reasons.join(', ')}`)
              .join('; ')
        throw new OwnershipHeld(held, shorten(review))
      }
      return shorten(review)
    }
  ),
  tool(
    'ownership_consult',
    'Ask for the decisions a change still needs. Questions go to a person unless automatic consultation is on. Also use it to take an objection to a person. domains asks only those, all at once. The workspace has to be in a Workstream.',
    z.strictObject({
      changeId: text,
      domain: text.optional(),
      domains: z.array(text).min(1).max(64).optional(),
      context: text.max(2000).optional()
    }),
    async (scope, { domain, domains, ...input }) => ({
      consultations: await consultOn(scope, {
        ...input,
        domains: domain ? [...(domains ?? []), domain] : domains
      })
    })
  ),
  tool(
    'ownership_resume',
    'For a domain owner. Returns the rules, notes, earlier decisions, open changes and conflicts for a domain. Pass consultationId when you were asked a question: with Code Intelligence on, the answer then cites what depends on the code in question.',
    z.strictObject({ domain: text, consultationId: text.optional() }),
    async ({ ledger, ...scope }, input) => {
      const domain = configured(ledger, input.domain)
      const asked = input.consultationId ? ledger.consultations.get(input.consultationId) : null
      if (input.consultationId && asked?.domain !== domain.id) {
        throw new OwnershipRefusal('not_found', 'That question is not for this domain.')
      }
      if (asked) {
        bindOwnerSession({ ledger, ...scope }, asked)
      }
      return {
        ...ownerBriefing(ledger, domain, domain.memberKey),
        question: asked && { ...consultationSummary(asked), ...asked.question },
        affectedConsumers:
          asked && (await readAffectedConsumers(scope.context.requests, ledger, asked))
      }
    }
  ),
  tool(
    'ownership_answer',
    'For a domain owner. Answer the question you were asked, once. constrain needs constraints; delegate needs delegateTo; everything except approve and constrain needs a note.',
    z.strictObject({
      consultationId: text,
      outcome: z.enum(['approve', 'constrain', 'delegate', 'take', 'challenge', 'escalate']),
      constraints: z.array(text.max(1000)).max(16).default([]),
      note: text.max(2000).nullable().default(null),
      delegateTo: text.nullable().default(null)
    }),
    async (scope, input) => consultationSummary(await answerAsOwner(scope, input))
  ),
  tool(
    'ownership_note',
    'Keep an invariant, decision or past failure for a domain. Link a mechanism so the note is marked stale when its mapping changes. Never store credentials or private reasoning.',
    z.strictObject({
      domain: text,
      kind: z.enum(['invariant', 'decision', 'failure']),
      text: text.max(4000),
      mechanism: text.optional(),
      sourceRevision: noteSchema.shape.sourceRevision.optional()
    }),
    ({ ledger, caller, ports }, input) => {
      const domain = configured(ledger, input.domain)
      const mechanism = ledger
        .adoptedMap(domain.memberKey)
        ?.map.mechanisms.find((entry) => entry.id === input.mechanism && entry.domain === domain.id)
      if (input.mechanism && !mechanism) {
        throw new OwnershipRefusal('outside_domain', 'This domain does not own that behavior.')
      }
      const id = `note-${randomUUID()}`
      return ledger.notes.put(id, {
        id,
        domain: domain.id,
        kind: input.kind,
        text: input.text,
        basis: mechanism ? guidanceOf(mechanism) : null,
        sourceRevision: input.sourceRevision ?? null,
        consultationId: null,
        author: caller.subject,
        at: ports.now()
      })
    }
  ),
  tool(
    'ownership_rule_propose',
    'Propose a standing rule for routine edits. A person accepts it. It never covers a contract, a mapped writer or a second implementation.',
    z.strictObject({
      domain: text,
      text: text.max(2000),
      paths: z.array(text.max(4096)).max(64).default([]),
      mechanisms: z.array(text.max(128)).max(64).default([])
    }),
    ({ ledger, caller, ports }, input) =>
      proposeRule(ledger, { ...input, actor: caller.subject }, ports.now())
  ),
  tool(
    'ownership_close',
    'Close a change after it is merged or dropped. Its decisions are kept.',
    z.strictObject({ changeId: text }),
    async ({ ledger, ports }, { changeId }) => {
      closeChange(ledger, changeId, ports.now())
      await advanceConsultations(ledger, ports, changeId)
      return { changeId, status: 'closed' }
    }
  )
]

export const OWNERSHIP_INSTRUCTIONS = [
  'Ownership finds who already owns the code and behavior you are about to change. You stay responsible for delivering the whole change; an owner advises, sets constraints or takes a part.',
  'Working on a change: call ownership_plan before you edit, follow the returned constraints, and call ownership_check before you ask for a review. Both only advise. If a domain is not covered, change the plan or call ownership_consult. Questions are filed as Workstreams decisions, so the workspace has to be in a Workstream.',
  'stale, ambiguous and unmapped mean nobody knows. Read the code and ask; never treat them as permission. Work marked competing is a second version of something that exists, so use the listed owner instead or ask a person for an exception.',
  'A conflict means another open change was first to edit the same behavior. Use its result or ask a person who writes it.',
  'Any edit to the files a decision covered needs a new decision. Waiting, timeouts and silence never approve anything.',
  'Answering for a domain: call ownership_resume with the domain and consultationId, read the code, then call ownership_answer once. You cannot approve work you wrote or lead. affectedConsumers cites what depends on that code: evidence to read, never a reason to approve. When it is unavailable, go on without it.',
  'Never put credentials, transcripts or private reasoning in notes, constraints or questions.'
].join(' ')

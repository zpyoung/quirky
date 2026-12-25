import { z } from 'zod'
import {
  decisionReason,
  sha256Schema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { CALL_WINDOW_MS, PLAN_DOCUMENT } from '../experiments/experiment-run'
import type { EvaluationRecords, Send, StateKey } from '../records/evaluation-records'
import {
  authorizationProblems,
  prepareCommand,
  type HostFacts,
  type PreparedEvent,
  type ProposalCommand
} from './proposal-command-events'
import { foldProposal, proposalEventSchema } from './proposal-lifecycle'
import { proposalStatusSchema, type Proposal } from './proposal-record'
import { spentMicros } from './proposal-spend'
import {
  eventIdOf,
  loadProposal,
  proposalDigest,
  putEvent,
  putReceipt,
  readReceipt,
  saveProposal,
  type Operation
} from './proposal-store'
import { workRequestSchema, type WorkRequest } from './proposal-work-ports'

/** One operation ID is one request: a repeat gets the first answer, whatever happened since. */
export type CommandRequest = { operationId: string; expectedRevision: number }

/**
 * A person at this computer or its paired phone. Only the host may make one, from the panel action
 * or the answered question itself, and never from anything that a tool or an agent sent.
 */
const personSchema = z.strictObject({
  actor: z.strictObject({ kind: z.literal('user'), id: z.string().min(1).max(256) }),
  via: z.enum(['desktop-panel', 'owner-approval']),
  decidedAt: z.number().int().nonnegative()
})

export type Person = z.infer<typeof personSchema>

/** The `proposalDigest` of what the person had on screen. */
const shownDigest = sha256Schema
/** Read strictly, so a decision that names its own actor or asks for anything else is refused. */
const personDecisionSchema = z.discriminatedUnion('type', [
  z.strictObject({ shownDigest, type: z.literal('authorize'), budgetMicros: z.number() }),
  z.strictObject({ shownDigest, type: z.literal('dismiss'), reason: z.string() })
])

export type PersonDecision = z.infer<typeof personDecisionSchema>

const answerSchema = z.strictObject({
  revision: z.number().int().positive(),
  status: proposalStatusSchema
})

export type CommandAnswer =
  | (z.infer<typeof answerSchema> & {
      ok: true
      replayed: boolean
      /** Send it with `sendProposalWork` now. Lost with a crash, it is looked up a minute later. */
      work: WorkRequest | null
    })
  | { ok: false; reasons: DecisionReason[] }

const refuse = (code: string, subject: string | null = null): CommandAnswer => ({
  ok: false,
  reasons: [decisionReason(code, subject)]
})

type Current = { proposal: Proposal; sends: readonly Send[] }

/** The state, its event, the plan and the request for paid work are saved together, or not at all. */
function runOperation(
  records: EvaluationRecords,
  key: StateKey,
  { expectedRevision }: CommandRequest,
  { request, ...caller }: Omit<Operation, 'projectKey'>,
  now: number,
  prepare: (current: Current) => PreparedEvent | { reasons: DecisionReason[] }
): CommandAnswer {
  const { projectKey, stateId } = key
  const operation: Operation = {
    ...caller,
    projectKey,
    request: [stateId, expectedRevision, request]
  }
  return records.transaction(() => {
    const earlier = readReceipt(records, operation, answerSchema)
    if (earlier !== null) {
      return earlier === 'conflict'
        ? refuse('operation_conflict', caller.operationId)
        : { ok: true, replayed: true, work: null, ...earlier.answer }
    }
    const stored = loadProposal(records, key)
    if (stored === null) {
      return refuse('proposal_unknown', stateId)
    }
    if (stored.revision !== expectedRevision) {
      return refuse('state_changed', String(stored.revision))
    }
    const prepared = prepare({ proposal: stored.proposal, sends: records.sends(key) })
    if (!('event' in prepared)) {
      return { ok: false, reasons: prepared.reasons }
    }
    const parsed = proposalEventSchema.safeParse(prepared.event)
    if (!parsed.success) {
      return refuse('command_malformed', parsed.error.issues[0].path.join('.'))
    }
    const { proposal, outcome } = foldProposal(stored.proposal, parsed.data)
    const reasons = [...(outcome.ok ? [] : outcome.reasons), ...prepared.reasons]
    if (reasons.length > 0) {
      return { ok: false, reasons }
    }
    putEvent(records, projectKey, parsed.data)
    if (prepared.plan !== null) {
      const { digest, plan } = prepared.plan
      records.putDocument(projectKey, PLAN_DOCUMENT, digest, plan, now)
    }
    const work = prepared.work === null ? null : workRequestSchema.parse(prepared.work)
    if (work !== null) {
      records.addSend({
        key,
        operationId: work.operationId,
        kind: `proposal-${work.kind}`,
        subjectId: work.planDigest ?? work.objectiveDigest ?? stateId,
        request: work,
        at: now,
        dueAt: now + CALL_WINDOW_MS
      })
    }
    if (proposal.status === 'dismissed') {
      for (const send of records.sends(key).filter(({ status }) => status === 'running')) {
        records.moveSend(projectKey, send.operationId, 'running', {
          status: 'stopping',
          dueAt: now
        })
      }
    }
    const revision = saveProposal(records, projectKey, proposal, now)
    const answer = { revision, status: proposal.status }
    putReceipt(records, operation, answer, now)
    return { ok: true, replayed: false, work, ...answer }
  })
}

/** For the host and its own jobs. Only a person can authorize or dismiss, with `decideProposal`. */
export function applyProposalCommand(
  records: EvaluationRecords,
  key: StateKey,
  request: CommandRequest & { command: ProposalCommand },
  host: { actor: Actor; facts: HostFacts; now: number }
): CommandAnswer {
  const { operationId, command } = request
  const { actor, facts, now } = host
  const caller = { source: 'command', actor, operationId } as const
  const envelope = { eventId: eventIdOf(caller), actor, at: now }
  return runOperation(
    records,
    key,
    request,
    { ...caller, request: command, person: null },
    now,
    (current) => prepareCommand({ records, key, ...current, envelope, facts }, command)
  )
}

/** The person is an argument of its own, so nothing in the request can stand in for one. */
export function decideProposal(
  records: EvaluationRecords,
  key: StateKey,
  request: CommandRequest & { decision: PersonDecision },
  person: Person,
  now: number
): CommandAnswer {
  const marked = personSchema.safeParse(person)
  if (!marked.success) {
    return refuse('person_required')
  }
  const read = personDecisionSchema.safeParse(request.decision)
  if (!read.success) {
    return refuse('command_malformed', read.error.issues[0].path.join('.'))
  }
  const { operationId } = request
  const { shownDigest: seen, ...choice } = read.data
  const { actor, via, decidedAt } = marked.data
  const caller = { source: 'decision', actor, operationId } as const
  const envelope = { eventId: eventIdOf(caller), actor, at: decidedAt }
  const asked = { ...caller, request: [read.data, via], person: marked.data }
  return runOperation(records, key, request, asked, now, ({ proposal, sends }) => {
    const shown = proposalDigest(proposal)
    const isBudget = choice.type === 'authorize'
    return {
      event: isBudget
        ? { ...envelope, ...choice, spentMicros: spentMicros(sends) }
        : { ...envelope, ...choice },
      reasons: [
        ...(seen === shown ? [] : [decisionReason('shown_content_changed', shown)]),
        ...(decidedAt > now ? [decisionReason('decision_from_the_future')] : []),
        ...(isBudget
          ? authorizationProblems({ records, key, proposal, sends }, choice.budgetMicros)
          : [])
      ],
      plan: null,
      work: null
    }
  })
}

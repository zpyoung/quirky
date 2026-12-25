import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type Actor
} from '../evidence/evidence-records'
import type { EvaluationRecords, Send, StateKey } from '../records/evaluation-records'
import { proposalSchema, proposalStatusSchema, type Proposal } from './proposal-record'
import type { EvaluationsDb } from '../store/evaluations-db'
import { catalogEntries, catalogKey, putCatalogEntry, type RecordCatalog } from './record-catalog'

const PROPOSAL = 'proposal'
const EVENT_DOCUMENT = 'proposal-event'
const RECEIPT_DOCUMENT = 'proposal-receipt'

/** Nothing can happen to these any more, once their work has ended. */
const CLOSED: readonly Proposal['status'][] = ['dismissed', 'stale']

export const proposalCatalog = {
  name: 'proposals',
  entry: z.strictObject({
    id: tokenSchema,
    identity: sha256Schema,
    status: proposalStatusSchema
  })
} satisfies RecordCatalog<{ id: string }>

export type StoredProposal = {
  proposal: Proposal
  revision: number
  isOpen: boolean
  updatedAt: number
}

export function proposalKey(projectKey: string, proposalId: string): StateKey {
  return { projectKey, kind: PROPOSAL, stateId: proposalId }
}

export function loadProposal(records: EvaluationRecords, key: StateKey): StoredProposal | null {
  const stored = records.state(key)
  if (stored === null) {
    return null
  }
  const { state, revision, isOpen, updatedAt } = stored
  return { proposal: proposalSchema.parse(state), revision, isOpen, updatedAt }
}

/** What a person was shown. A decision about another content is refused. */
export function proposalDigest(proposal: Proposal): string {
  return canonicalDigest('proposal', proposal)
}

/** The proposals that a new one could repeat, or whose ID it would take. */
export function relatedProposals(
  records: EvaluationRecords,
  projectKey: string,
  { id, identity }: Pick<Proposal, 'id' | 'identity'>
): Proposal[] {
  return catalogEntries(records, projectKey, proposalCatalog)
    .filter((entry) => entry.id === id || entry.identity === identity)
    .flatMap((entry) => loadProposal(records, proposalKey(projectKey, entry.id))?.proposal ?? [])
}

/**
 * Call it inside a transaction, after changing the sends. A closed proposal stays open while its
 * work may still run, or nobody would stop that work.
 */
export function saveProposal(
  records: EvaluationRecords,
  projectKey: string,
  proposal: Proposal,
  now: number
): number {
  const { id, identity, status } = proposal
  const key = proposalKey(projectKey, id)
  const before = loadProposal(records, key)
  const isWorking = records.sends(key).some((send) => send.status !== 'closed')
  const isOpen = isWorking || !CLOSED.includes(status)
  if (before === null) {
    records.openState(key, { documentDigest: null, state: proposal, at: now })
  } else {
    records.saveState(key, before.revision, { state: proposal, isOpen, at: now })
  }
  if (before?.proposal.status !== status) {
    putCatalogEntry(records, projectKey, proposalCatalog, { id, identity, status }, now)
  }
  return (before?.revision ?? 0) + 1
}

/** Reloads and saves in one transaction, for steps that no command asked for. */
export function changeProposal<T>(
  records: EvaluationRecords,
  key: StateKey,
  now: number,
  change: (current: { proposal: Proposal; sends: readonly Send[]; revision: number }) => {
    proposal: Proposal
    result: T
  }
): T {
  return records.transaction(() => {
    const stored = loadProposal(records, key)
    if (stored === null) {
      throw new Error('proposal_unknown')
    }
    const { proposal: before, revision } = stored
    const { proposal, result } = change({ proposal: before, sends: records.sends(key), revision })
    const isWorking = records.sends(key).some(({ status }) => status !== 'closed')
    const hasClosed = stored.isOpen && !isWorking && CLOSED.includes(proposal.status)
    if (proposal !== before || hasClosed) {
      saveProposal(records, key.projectKey, proposal, now)
    }
    return result
  })
}

/** For when a list or some of what it names is gone. Call it in a transaction. */
export function relistProposals({ db }: Pick<EvaluationsDb, 'db'>, records: EvaluationRecords) {
  const { kind, stateId } = catalogKey('', proposalCatalog.name)
  const projects = db
    .prepare(
      `SELECT DISTINCT project_key FROM evaluation_states
       WHERE kind = ? OR (kind = ? AND state_id = ?)`
    )
    .all(PROPOSAL, kind, stateId)
  for (const row of projects) {
    const { project_key: projectKey } = z.object({ project_key: z.string() }).parse(row)
    const proposals = [
      ...records.openStates(projectKey, PROPOSAL),
      ...records.closedStates(projectKey, PROPOSAL)
    ].flatMap((key) => loadProposal(records, key) ?? [])
    records.removeState(catalogKey(projectKey, proposalCatalog.name))
    for (const { proposal, updatedAt } of proposals.toSorted(
      (left, right) => left.proposal.createdAt - right.proposal.createdAt
    )) {
      const { id, identity, status } = proposal
      putCatalogEntry(records, projectKey, proposalCatalog, { id, identity, status }, updatedAt)
    }
  }
}

type HistoryEntry = Proposal['history'][number]
type StoredEvent = { eventId: string; type: string; actor: Actor; at: number }

/** The history keeps only digests. This is the whole event, with every fact it was decided on. */
export function putEvent(
  records: EvaluationRecords,
  projectKey: string,
  event: StoredEvent
): string {
  const digest = canonicalDigest(EVENT_DOCUMENT, event)
  records.putDocument(projectKey, EVENT_DOCUMENT, digest, event, event.at)
  return digest
}

export function proposalEvent(
  records: EvaluationRecords,
  projectKey: string,
  { eventDigest }: Pick<HistoryEntry, 'eventDigest'>
): unknown {
  return records.document(projectKey, EVENT_DOCUMENT, eventDigest)
}

/** For a change that isn't one of the lifecycle's own events, such as added evidence. */
export function withHistoryEntry(
  records: EvaluationRecords,
  projectKey: string,
  proposal: Proposal,
  event: StoredEvent & { facts: unknown }
): Proposal {
  const eventDigest = putEvent(records, projectKey, event)
  const { eventId, type, actor, at } = event
  const { status, history } = proposal
  const entry = { eventId, eventDigest, type, actor, at, from: status, to: status }
  return { ...proposal, history: [...history, entry] }
}

/** One caller's own ID. Nobody can take or guess the ID of another caller's request. */
export type Caller = { source: 'draft' | 'command' | 'decision'; actor: Actor; operationId: string }

export type Operation = Caller & {
  projectKey: string
  /** Everything the caller asked for, without the time or what the host saw. */
  request: unknown
  /** Who decided it and how the host knew, for a person's decision. */
  person: unknown
}

const receiptSchema = z.strictObject({
  source: z.enum(['draft', 'command', 'decision']),
  actor: actorSchema,
  operationId: tokenSchema,
  requestDigest: sha256Schema,
  at: epochMsSchema,
  person: z.unknown(),
  answer: z.unknown()
})

const receiptKey = ({ source, actor, operationId }: Caller): string =>
  canonicalDigest(RECEIPT_DOCUMENT, [source, actor, operationId])

/** Leads to the receipt, and can't equal the ID of an event that the plugin adds itself. */
export function eventIdOf(caller: Caller): string {
  return `${caller.source}:${receiptKey(caller)}`
}

const requestDigest = ({ request }: Operation): string =>
  canonicalDigest('proposal-request', request)

/** Kept only for what was accepted, so a refused request may be tried again under its ID. */
export function putReceipt(
  records: EvaluationRecords,
  operation: Operation,
  answer: unknown,
  at: number
): void {
  const { projectKey, source, actor, operationId, person } = operation
  const receipt = {
    source,
    actor,
    operationId,
    requestDigest: requestDigest(operation),
    at,
    person,
    answer
  }
  records.putDocument(projectKey, RECEIPT_DOCUMENT, receiptKey(operation), receipt, at)
}

/** The stored answer of a repeat. `conflict` when the ID was used for another request. */
export function readReceipt<T>(
  records: EvaluationRecords,
  operation: Operation,
  answerSchema: z.ZodType<T>
): { answer: T } | 'conflict' | null {
  const { projectKey } = operation
  const stored = records.document(projectKey, RECEIPT_DOCUMENT, receiptKey(operation))
  if (stored === null) {
    return null
  }
  const receipt = receiptSchema.parse(stored)
  return receipt.requestDigest === requestDigest(operation)
    ? { answer: answerSchema.parse(receipt.answer) }
    : 'conflict'
}

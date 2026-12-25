import { z } from 'zod'
import {
  decisionReason,
  decisionReasonSchema,
  sha256Schema,
  tokenSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import type { EvaluationRecords } from '../records/evaluation-records'
import { putSnapshot, readSupport } from './analysis-record'
import { gateDraft, type DraftGateInput } from './draft-gate'
import { mergeProposal, type ProposalMerge } from './proposal-dedupe'
import type { Proposal, ProposalOrigin } from './proposal-record'
import {
  eventIdOf,
  putReceipt,
  readReceipt,
  relatedProposals,
  saveProposal,
  withHistoryEntry,
  type Operation
} from './proposal-store'
import { proposerFeedback } from './proposer-feedback'
import { snapshotDigest, type AnalysisSnapshot } from './run-observation'
import { reconcileSources } from './source-freshness'

/** All that an agent may send. Who it is and what the evidence says never come from here. */
const draftRequestSchema = z.strictObject({
  operationId: tokenSchema,
  findingId: sha256Schema,
  draft: z.unknown()
})

/** Read by the host when the request arrives, never taken from the request. */
export type DraftHost = Pick<
  DraftGateInput,
  'proposer' | 'origin' | 'parent' | 'candidate' | 'evidence' | 'protectedPaths' | 'now'
> & {
  /** The newest runs. A finding stays as it was, so what it rests on may have changed since. */
  observed: AnalysisSnapshot
}

const storedDraftSchema = z.strictObject({
  kind: z.enum(['new', 'merged', 'unchanged', 'dismissed-earlier']),
  proposalId: tokenSchema,
  reasons: z.array(decisionReasonSchema)
})

/** Safe for the agent that asked. It has no revision, because one would show that results came in. */
export type DraftAnswer =
  | (z.infer<typeof storedDraftSchema> & { ok: true })
  | { ok: false; kind: 'observation' | 'refused'; reasons: DecisionReason[] }

const refuse = (code: string, subject: string | null = null): DraftAnswer => ({
  ok: false,
  kind: 'refused',
  reasons: [decisionReason(code, subject)]
})

/** The reason of a dismissal may quote a sealed result, so the proposer gets what feedback gives. */
function reasonsForProposer({ kind, proposal, reasons }: ProposalMerge): DecisionReason[] {
  return kind === 'dismissed-earlier'
    ? [
        decisionReason(
          'dismissed_earlier',
          proposerFeedback(proposal).dismissalReason?.slice(0, 1024) ?? null
        )
      ]
    : reasons
}

type Draft = {
  eventId: string
  findingId: string
  origin: ProposalOrigin
  proposer: Actor
  incoming: Proposal
  observed: AnalysisSnapshot
}

function saveDraft(
  records: EvaluationRecords,
  projectKey: string,
  { eventId, findingId, origin, proposer, incoming, observed }: Draft,
  now: number
): DraftAnswer {
  const merge = mergeProposal(relatedProposals(records, projectKey, incoming), incoming)
  const { kind, proposal } = merge
  if (kind === 'id-conflict') {
    return { ok: false, kind: 'refused', reasons: merge.reasons }
  }
  const isStale = incoming.sources.some(({ state }) => state === 'stale')
  // a repeat without news changes nothing, or an agent could keep moving what a person reviews
  if (kind === 'new' || kind === 'merged') {
    const digest = isStale
      ? putSnapshot(records, projectKey, observed, now)
      : snapshotDigest(observed)
    const logged = withHistoryEntry(records, projectKey, proposal, {
      eventId,
      type: kind === 'new' ? 'draft' : 'evidence-merged',
      actor: proposer,
      at: now,
      facts: { findingId, origin, incoming, snapshotDigest: digest, asOf: observed.asOf }
    })
    saveProposal(records, projectKey, logged, now)
  }
  const reasons =
    kind === 'new' && isStale
      ? [decisionReason('evidence_stale', proposal.id)]
      : reasonsForProposer(merge)
  return { ok: true, kind, proposalId: proposal.id, reasons }
}

/** Turns a stored finding into an inactive proposal, or adds it to the one that says the same. */
export function draftProposal(
  records: EvaluationRecords,
  projectKey: string,
  input: unknown,
  host: DraftHost
): DraftAnswer {
  const parsed = draftRequestSchema.safeParse(input)
  if (!parsed.success) {
    return refuse('request_malformed', parsed.error.issues[0].path.join('.'))
  }
  const { operationId, findingId, draft } = parsed.data
  const { proposer, origin, observed, now } = host
  const operation: Operation = {
    source: 'draft',
    actor: proposer,
    operationId,
    projectKey,
    request: [findingId, draft ?? null, origin],
    person: null
  }
  return records.transaction(() => {
    const earlier = readReceipt(records, operation, storedDraftSchema)
    if (earlier !== null) {
      return earlier === 'conflict'
        ? refuse('operation_conflict', operationId)
        : { ok: true, ...earlier.answer }
    }
    const support = readSupport(records, projectKey, findingId)
    if (support === null) {
      return refuse('finding_unknown', findingId)
    }
    const gated = gateDraft({ ...host, draft, support })
    if (gated.kind !== 'draft') {
      return { ok: false, kind: gated.kind, reasons: gated.reasons }
    }
    const { proposal: incoming } = reconcileSources(gated.proposal, observed)
    const eventId = eventIdOf(operation)
    const draftToSave = { eventId, findingId, origin, proposer, incoming, observed }
    const answer = saveDraft(records, projectKey, draftToSave, now)
    if (answer.ok) {
      const { ok: _ok, ...stored } = answer
      putReceipt(records, operation, stored, now)
    }
    return answer
  })
}

import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import { evaluationVerdictSchema } from '../evidence/evaluation-verdict'
import { decisionReason, epochMsSchema, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { putSnapshot } from './analysis-record'
import type { Proposal } from './proposal-record'
import { workRequestSchema, type ProposalWork } from './proposal-work-ports'
import { changeProposal, loadProposal, proposalEvent, withHistoryEntry } from './proposal-store'
import { EVALUATIONS, foldAndRecord, settleProposalWork } from './proposal-work-settlement'
import type { AnalysisSnapshot } from './run-observation'
import { reconcileSources } from './source-freshness'
import { VERDICT_LIST_DOCUMENT } from './trial-plan-fit'

/** Where the experiment runner stores one result. It doesn't export the name. */
const VERDICT_DOCUMENT = 'verdict'

/** Reads the results of the active plan from the store, so nobody can hand in one of their own. */
function recordVerdicts(records: EvaluationRecords, key: StateKey, now: number): DecisionReason[] {
  const { projectKey } = key
  return changeProposal<DecisionReason[]>(records, key, now, ({ proposal: before, sends }) => {
    const active = before.links.planDigests.at(-1)
    // a result of a plan that this proposal isn't known to have run is somebody else's
    const isOwn = sends.some(
      ({ request, reference }) =>
        reference !== null && workRequestSchema.parse(request).planDigest === active
    )
    const listed =
      active === undefined || !isOwn
        ? null
        : records.document(projectKey, VERDICT_LIST_DOCUMENT, active)
    const known = new Set(before.links.verdicts.map(({ digest }) => digest))
    const problems: DecisionReason[] = []
    let proposal = before
    if (['testing', 'evaluated'].includes(before.status)) {
      for (const digest of z.array(z.string()).parse(listed ?? [])) {
        if (known.has(digest)) {
          continue
        }
        const verdict = evaluationVerdictSchema.parse(
          records.document(projectKey, VERDICT_DOCUMENT, digest)
        )
        const step = foldAndRecord(records, projectKey, proposal, {
          type: 'verdict',
          eventId: `verdict-${digest}`,
          actor: verdict.evaluator,
          at: now,
          verdict
        })
        proposal = step.proposal
        problems.push(...step.problems)
      }
    }
    return { proposal, result: problems }
  })
}

/** Work that hasn't started goes stale. Running work goes on, and the change is noted. */
export function noteCurrentParent(
  records: EvaluationRecords,
  key: StateKey,
  currentParent: string,
  now: number
): void {
  changeProposal(records, key, now, ({ proposal }) => {
    const event = {
      type: 'parent-changed',
      // once per status: work that was refused after a note has to go stale all the same
      eventId: `parent-${proposal.status}-${currentParent}`,
      actor: EVALUATIONS,
      at: now,
      currentParent
    } as const
    // an unchanged parent, a repeat and a closed proposal are all refused, and change nothing
    return {
      proposal: foldAndRecord(records, key.projectKey, proposal, event).proposal,
      result: null
    }
  })
}

/** Every open search is asked, so one that nobody launched in time doesn't hold its idea for good. */
function retireExpiredSearch(records: EvaluationRecords, key: StateKey, now: number): void {
  changeProposal(records, key, now, ({ proposal }) => {
    const event = {
      type: 'search-expired',
      eventId: 'search-expired',
      actor: EVALUATIONS,
      at: now
    } as const
    // refused, and so without effect, for every proposal but an unstarted search past its deadline
    return {
      proposal: foldAndRecord(records, key.projectKey, proposal, event).proposal,
      result: null
    }
  })
}

/** Each of these notes when the runs were read that it judged a source by. */
const JUDGED_BY_RUNS = ['draft', 'evidence-merged', 'evidence-reviewed']
const reviewedAtSchema = z.object({ facts: z.object({ asOf: epochMsSchema }) })

function reviewedAt(
  records: EvaluationRecords,
  projectKey: string,
  { history }: Proposal
): number | null {
  const entry = history.findLast(({ type }) => JUDGED_BY_RUNS.includes(type))
  return entry === undefined
    ? null
    : reviewedAtSchema.parse(proposalEvent(records, projectKey, entry)).facts.asOf
}

/**
 * Judges every source against newer runs. Evidence that no longer holds stays, but doesn't count.
 * An older read, such as from a step that overlapped, changes nothing.
 */
export function refreshEvidence(
  records: EvaluationRecords,
  key: StateKey,
  snapshot: AnalysisSnapshot,
  now: number
): DecisionReason[] {
  const { projectKey } = key
  const { asOf } = snapshot
  return changeProposal<DecisionReason[]>(records, key, now, ({ proposal, revision }) => {
    const last = reviewedAt(records, projectKey, proposal)
    if (last !== null && asOf < last) {
      return { proposal, result: [decisionReason('snapshot_outdated', String(last))] }
    }
    const { proposal: reconciled, reasons } = reconcileSources(proposal, snapshot)
    if (reconciled === proposal) {
      return { proposal, result: reasons }
    }
    const digest = putSnapshot(records, projectKey, snapshot, now)
    const next = withHistoryEntry(records, projectKey, reconciled, {
      eventId: `evidence-${canonicalDigest('evidence-review', [revision, digest])}`,
      type: 'evidence-reviewed',
      actor: EVALUATIONS,
      at: now,
      facts: {
        snapshotDigest: digest,
        asOf,
        sources: reconciled.sources.map(({ sourceId, state }) => ({ sourceId, state })),
        reasons
      }
    })
    return { proposal: next, result: reasons }
  })
}

/**
 * One step of the job: settles the paid work that is due, then takes in finished results. Call it
 * for every open proposal, also after a crash. `problems` are results the proposal had to refuse.
 */
export async function advanceProposal(
  records: EvaluationRecords,
  key: StateKey,
  work: ProposalWork,
  clock: { now(): number; deadline: number }
): Promise<{ isOpen: boolean; problems: DecisionReason[] }> {
  await settleProposalWork(records, key, work, clock)
  const problems = recordVerdicts(records, key, clock.now())
  retireExpiredSearch(records, key, clock.now())
  return { isOpen: loadProposal(records, key)?.isOpen ?? false, problems }
}

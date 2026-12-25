import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import { configurationDigest, type Actor, type DecisionReason } from '../evidence/evidence-records'
import { shortlistFreezeDigest, type ShortlistFreeze } from '../evidence/search-objective'
import { findRecorded, type RecordedStore } from '../experiments/attempt-recording'
import { draftPlan, openApprovedPlan } from '../experiments/experiment-approval'
import { experimentKey } from '../experiments/experiment-run'
import type { RecordedPlan } from '../experiments/recorded-plan'
import type { StateKey } from '../records/evaluation-records'
import { rolledBack } from '../records/rolled-back'
import { knownWithdrawal } from '../search/frontier-store'
import { candidateName, loadManualSearch, searchState } from '../search/manual-search'
import type { HostFacts } from './proposal-command-events'
import { applyProposalCommand, type CommandAnswer, type CommandRequest } from './proposal-commands'
import { parentDigestOf } from './proposal-record'
import { loadProposal, type StoredProposal } from './proposal-store'
import { workRequestSchema } from './proposal-work-ports'
import { costLimitOf } from './trial-plan-fit'

/** What the person who starts it has to see: it uses up the cases, and can't change afterwards. */
export type ComparisonPreview = {
  /** Start with this. It covers the setups and the cases that they will be compared on. */
  digest: string
  names: string[]
  /** For each name. The result of one that was withdrawn will not count. */
  withdrawals: ReturnType<typeof knownWithdrawal>[]
  cases: number
  families: number
  attempts: number
  limitMicros: number
  /** Any reason here refuses it. */
  reasons: DecisionReason[]
}

/** The search that this proposal started. Null while nobody knows whether it did. */
export function searchOf({ records }: RecordedStore, key: StateKey): string | null {
  return (
    records.sends(key).findLast(({ request }) => workRequestSchema.parse(request).kind === 'search')
      ?.reference ?? null
  )
}

type Ready = StoredProposal & { searchId: string; shortlist: ShortlistFreeze }

/** Null until its search has a frozen shortlist, and once that is being compared. */
function readyToCompare(store: RecordedStore, key: StateKey): Ready | null {
  const stored = loadProposal(store.records, key)
  const searchId = stored?.proposal.status === 'searching' ? searchOf(store, key) : null
  const shortlist = searchId === null ? null : (searchState(store, searchId)?.shortlist ?? null)
  return stored && searchId && shortlist ? { ...stored, searchId, shortlist } : null
}

/** On the terms of the search, so that nothing but the setups and the cases can differ. */
function comparisonFile(
  store: RecordedStore,
  { proposal, searchId, shortlist }: Ready,
  by: Actor
): RecordedPlan {
  const { value } = loadManualSearch(store, searchId)
  const { file } = value
  const { artifact: _artifact, name, definition } = file.baseline
  const arm = { contextPolicy: null, strategy: null }
  return {
    format: 'quirky.recorded-experiment',
    version: 1,
    name: file.name,
    purpose: 'shortlist',
    scope: 'pipeline',
    intendedChange: file.question,
    author: by,
    taskClass: file.taskClass,
    risk: file.risk,
    baseline: { ...arm, id: 'baseline', name, setup: name, definition },
    candidates: shortlist.candidates.map(({ id, configuration }) => ({
      ...arm,
      id,
      name: candidateName(value, id),
      // The whole setup can be longer than a plan may hold. The search keeps it under this name.
      setup: `${file.name}: ${candidateName(value, id)}`,
      definition: configuration.definition
    })),
    sharedSettings: file.sharedSettings,
    metrics: [
      ...file.metrics.map((metric) => ({ ...metric, role: 'primary' as const, caseKinds: null })),
      { id: 'cost', role: 'observed', tolerance: 0, limit: null, caseKinds: null }
    ],
    constraints: file.constraints,
    repetitions: file.repetitions,
    confidence: file.confidence,
    minimumEvidence: { units: file.minimumUnits, unitsByKind: {}, maximumOmittedShare: 0.2 },
    limits: { costMicros: file.limits.attemptCostMicros },
    trialTimeoutMs: file.trialTimeoutMs,
    maximumRepairs: 0,
    environment: file.environment,
    providers: file.providers,
    seed: proposal.id
  }
}

const comparisonId = ({ projectKey, stateId }: StateKey, operationId: string): string => {
  const digest = canonicalDigest('proposal-comparison', [projectKey, stateId, operationId])
  return `evaluations:comparison:${digest.slice(0, 40)}`
}

class Refused extends Error {
  constructor(readonly reasons: DecisionReason[]) {
    super('The comparison was refused.')
  }
}

type Host = { actor: Actor; facts: HostFacts; now: number }

/** Call it in a transaction: it registers the cases and takes the shortlist, or neither. */
function open(
  store: RecordedStore,
  key: StateKey,
  ready: Ready,
  { operationId, expectedRevision }: CommandRequest,
  host: Host
): { preview: ComparisonPreview; answer: CommandAnswer } {
  const { records, projectKey } = store
  const { actor, now } = host
  const file = comparisonFile(store, ready, actor)
  const drafted = draftPlan(store, file, shortlistFreezeDigest(ready.shortlist))
  const id = comparisonId(key, operationId)
  const plan = { ...drafted.draft, experimentId: experimentKey(projectKey, id).stateId }
  const answer = applyProposalCommand(
    records,
    key,
    {
      operationId,
      expectedRevision,
      command: { type: 'freeze-shortlist', shortlist: ready.shortlist, plan }
    },
    host
  )
  const refusals = answer.ok
    ? openApprovedPlan(store, { operationId: id, file, by: actor }, drafted, now)
    : answer.reasons
  const { digest, cases, families, attempts, reasons } = drafted
  return {
    answer,
    preview: {
      digest,
      names: file.candidates.map(({ name }) => name),
      withdrawals: ready.shortlist.candidates.map(({ configuration }) =>
        knownWithdrawal(records, projectKey, {
          basis: drafted.draft.basis,
          result: { configurationDigest: configurationDigest(configuration) }
        })
      ),
      cases,
      families,
      attempts,
      limitMicros: costLimitOf(drafted.draft),
      // Without a case, everything else that is missing only follows from that.
      reasons: cases === 0 ? reasons : [...reasons, ...refusals]
    }
  }
}

/** Does all of it and takes it back, so it shows exactly what a start would do now. */
export function previewComparison(
  store: RecordedStore,
  key: StateKey,
  { actor, now }: Pick<Host, 'actor' | 'now'>
): ComparisonPreview | null {
  const ready = readyToCompare(store, key)
  if (ready === null) {
    return null
  }
  // The start asks Pipelines whether it is still the same. That takes too long for a look.
  const facts = { currentParent: parentDigestOf(ready.proposal), searchAvailable: true }
  const request = { operationId: 'preview', expectedRevision: ready.revision }
  return rolledBack(store.records, () => open(store, key, ready, request, { actor, facts, now }))
    .preview
}

/**
 * Freezes the shortlist into one experiment on validation cases. The proposal, its request and the
 * experiment are saved together, so a crash leaves all of them or none, and a repeat finds them.
 */
export function startComparison(
  store: RecordedStore,
  key: StateKey,
  request: CommandRequest & { shownDigest: string },
  host: Host
): CommandAnswer {
  const { records, projectKey } = store
  try {
    return records.transaction(() => {
      const experimentId = experimentKey(projectKey, comparisonId(key, request.operationId)).stateId
      const stored = loadProposal(records, key)
      if (stored && findRecorded(store, experimentId)) {
        const { revision, proposal } = stored
        return { ok: true, revision, status: proposal.status, replayed: true, work: null }
      }
      const ready = readyToCompare(store, key)
      if (ready === null) {
        throw new DatasetProblem('shortlist_not_frozen')
      }
      const { preview, answer } = open(store, key, ready, request, host)
      if (preview.digest !== request.shownDigest) {
        throw new DatasetProblem('plan_changed')
      }
      if (preview.reasons.length > 0) {
        throw new Refused(preview.reasons)
      }
      return answer
    })
  } catch (error) {
    if (error instanceof Refused) {
      return { ok: false, reasons: error.reasons }
    }
    throw error
  }
}

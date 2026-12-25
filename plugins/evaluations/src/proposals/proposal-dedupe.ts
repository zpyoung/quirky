import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  decisionReason,
  type CandidateRef,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  mayHaveRun,
  parentDigestOf,
  SOURCE_LIMIT,
  type Proposal,
  type ProposalSource,
  type ProposedChange
} from './proposal-record'

type IdentityInput = Pick<Proposal, 'cohort' | 'change' | 'parent'>

export type ProposalMerge = {
  kind: 'new' | 'merged' | 'unchanged' | 'dismissed-earlier' | 'id-conflict'
  proposal: Proposal
  reasons: DecisionReason[]
}

const inOrder = (values: readonly unknown[]): string[] =>
  values.map((value) => canonicalJson(value)).sort()

function semanticChange(change: ProposedChange, parent: CandidateRef): unknown {
  switch (change.kind) {
    case 'direct': {
      const policy = change.candidate.configuration.contextPolicy?.digest ?? null
      const inherited = parent.configuration.contextPolicy?.digest ?? null
      return {
        contextPolicy: policy === inherited ? 'inherited' : policy,
        edits: inOrder(change.changes.map(({ path, kind, after }) => [path, kind, after]))
      }
    }
    case 'objective': {
      const { metrics, targetMetricId, constraints, allowedChanges } = change.objective
      return {
        target: targetMetricId,
        direction: metrics.find(({ id }) => id === targetMetricId)?.direction ?? null,
        limits: inOrder(metrics.flatMap(({ id, limit }) => (limit === null ? [] : [[id, limit]]))),
        constraints: inOrder(constraints),
        allowedChanges: [...new Set(inOrder(allowedChanges))]
      }
    }
    case 'product-code':
      return change.issueDraft
  }
}

/** Leaves out the parent's revision, the candidate's name, text, sources, proposer and budget: they don't change the improvement. */
export function proposalIdentity({ cohort, change, parent }: IdentityInput): string {
  return canonicalDigest('proposal-identity', {
    cohort,
    definition: parent.configuration.definition.id,
    kind: change.kind,
    change: semanticChange(change, parent)
  })
}

export function trialIdentity(proposal: IdentityInput): string | null {
  return proposal.change.kind === 'product-code'
    ? null
    : canonicalDigest('trial-identity', [proposalIdentity(proposal), parentDigestOf(proposal)])
}

function withMissing<T>(kept: readonly T[], added: readonly T[], keyOf: (entry: T) => string): T[] {
  const known = new Set(kept.map(keyOf))
  return [...kept, ...added.filter((entry) => !known.has(keyOf(entry)))]
}

/** On the parent of its first trial. A retry has an identity of its own. */
const isSameTrial = (
  { trialIdentity: trial, earlierTrials: [first] }: Proposal,
  incoming: Proposal
): boolean => (first?.trialIdentity ?? trial) === incoming.trialIdentity

/** An open match wins over a dismissed one. A tried one counts on its own parent, whatever came of it. */
function findMatch(existing: readonly Proposal[], incoming: Proposal): Proposal | undefined {
  const matches = existing.filter(({ identity }) => identity === incoming.identity)
  const open = matches.filter(
    (entry) => !mayHaveRun(entry) && !['dismissed', 'stale'].includes(entry.status)
  )
  return (
    matches.find((entry) => mayHaveRun(entry) && isSameTrial(entry, incoming)) ??
    open.find((entry) => isSameTrial(entry, incoming)) ??
    open[0] ??
    matches.find(({ status }) => status === 'dismissed')
  )
}

/** Adds the evidence of a repeated proposal to the first one. Its change and terms stay as reviewed. */
export function mergeProposal(existing: readonly Proposal[], incoming: Proposal): ProposalMerge {
  const match = findMatch(existing, incoming)
  if (match === undefined) {
    const namesake = existing.find(({ id }) => id === incoming.id)
    if (namesake !== undefined) {
      const reason = decisionReason('proposal_id_taken', namesake.id)
      return { kind: 'id-conflict', proposal: namesake, reasons: [reason] }
    }
    return { kind: 'new', proposal: incoming, reasons: [] }
  }
  const alreadyProposed: ProposalMerge = {
    kind: 'unchanged',
    proposal: match,
    reasons: [decisionReason('already_proposed', match.id)]
  }
  // one answer for all of these, because the proposer could tell a sealed result from two
  if (mayHaveRun(match) && isSameTrial(match, incoming)) {
    return alreadyProposed
  }
  if (match.status === 'dismissed') {
    const reason = decisionReason(
      'dismissed_earlier',
      match.dismissal?.reason.slice(0, 1024) ?? null
    )
    return { kind: 'dismissed-earlier', proposal: match, reasons: [reason] }
  }
  const parent = parentDigestOf(match)
  const arriving = incoming.sources.map((source): ProposalSource => ({
    ...source,
    state:
      source.state === 'stale'
        ? 'stale'
        : source.inputRevision === parent
          ? 'current'
          : 'incompatible-revision'
  }))
  const sources = withMissing(match.sources, arriving, ({ sourceId }) => sourceId)
  const added = sources.slice(match.sources.length)
  if (added.length === 0) {
    return alreadyProposed
  }
  if (sources.length > SOURCE_LIMIT) {
    return {
      kind: 'unchanged',
      proposal: match,
      reasons: [decisionReason('source_limit_reached', match.id)]
    }
  }
  return {
    kind: 'merged',
    proposal: {
      ...match,
      sources,
      confounders: withMissing(match.confounders, incoming.confounders, canonicalJson)
    },
    reasons: added.map(({ sourceId, state, evidenceIds }) =>
      decisionReason(
        state === 'current' ? 'source_added' : 'source_kept_apart',
        sourceId,
        evidenceIds
      )
    )
  }
}

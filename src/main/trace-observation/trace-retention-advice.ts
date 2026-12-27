// Shadow retention advice for a granted collection, shown on its cost report. The recommendation
// is computed from evidence up to the last compaction and compared with what actually happened
// after it. Nothing here changes live model inputs, and a revoked or closed collection never
// reaches this code: the grant check that admitted the read already refused it.

import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import {
  compareRetentionShadow,
  recommendRetention
} from '../../shared/adaptive-shadow/shadow-retention'
import type { TraceRetentionAdvice } from '../../shared/trace-cost'
import { shadowReplay } from './trace-shadow-replay'

export type RetentionAdviceInput = {
  events: readonly TrajectoryEvent[]
  /** The chat session these events were collected for; null for a whole project. */
  session: string | null
  /** Events the collection is missing, from its coverage. */
  coverageMissing: number
  /**
   * The grant was revoked or the collection expired since these events were collected.
   * No current recommendation may rest on them.
   */
  revoked?: boolean
  /**
   * Provenance of `pinEvidence`, all three required whenever it is present: the owner
   * control revision it was read at, when the owner attested it (ms epoch), and the
   * branch it was attested for as events carry it (fingerprinted). Evidence without
   * exact provenance is refused like absent evidence, never assumed current.
   */
  pinRevision?: number
  pinAsOfMs?: number
  pinBranch?: string | null
  /** Per-artifact pin/deny sets keyed by stored output handle, from their owner; see below. */
  pinEvidence?: { pinnedOutputs: ReadonlySet<string>; deniedOutputs: ReadonlySet<string> } | null
}

function knownString(value: Known<string | null> | undefined): string | null {
  return value === undefined || value === null || isTrajectoryUnknown(value) ? null : value
}

function knownNumber(value: Known<number> | undefined): number | null {
  return value === undefined || isTrajectoryUnknown(value) ? null : value
}

/** Millionths per million input tokens, derived from the window's own priced usage. */
function pricePerMillionInputMicros(events: readonly TrajectoryEvent[]): number | null {
  let micros = 0
  let tokens = 0
  let currency: string | null = null
  for (const event of events) {
    if (event.type !== 'usage' || isTrajectoryUnknown(event.cost)) {
      continue
    }
    if (currency === null) {
      currency = event.cost.currency
    }
    if (event.cost.currency !== currency) {
      return null
    }
    const input = knownNumber(event.tokens.input)
    const cost = Number(event.cost.micros)
    if (input !== null && input > 0 && Number.isSafeInteger(cost) && cost >= 0) {
      tokens += input
      micros += cost
    }
  }
  return tokens > 0 ? Math.ceil((micros * 1_000_000) / tokens) : null
}

function evictedOutputs(events: readonly TrajectoryEvent[]): Set<string> {
  const outputs = new Set<string>()
  for (const event of events) {
    const context = event.context
    if (context && !isTrajectoryUnknown(context)) {
      for (const output of context.request?.evicted ?? []) {
        outputs.add(output)
      }
    }
  }
  return outputs
}

function refetchesAfter(events: readonly TrajectoryEvent[], outputs: ReadonlySet<string>): number {
  let refetches = 0
  for (const event of events) {
    const context = event.context
    if (!context || isTrajectoryUnknown(context)) {
      continue
    }
    const output = knownString(context.result?.output)
    if (output !== null && outputs.has(output)) {
      refetches += 1
    }
  }
  return refetches
}

function sumKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null)
  return known.length > 0 ? known.reduce((sum, value) => sum + value, 0) : null
}

function verifiedOutcome(events: readonly TrajectoryEvent[]): boolean | null {
  for (let at = events.length - 1; at >= 0; at -= 1) {
    const event = events[at]
    if (event?.type !== 'settlement') {
      continue
    }
    const outcome = knownString(event.outcome)
    return outcome === null ? null : outcome === 'success'
  }
  return null
}

function eventTimeMs(event: TrajectoryEvent | undefined): number | null {
  const text = knownString(event?.observedAt)
  if (text === null) {
    return null
  }
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? null : ms
}

/**
 * Why the owner's attestation cannot be trusted at this boundary, in the order checked:
 * branch first, then the as-of window. Exact revision is proven by the caller reading the
 * current control row; here a missing or malformed revision refuses like any other gap.
 */
function pinEvidenceRefusals(
  provenance: { pinRevision?: number; pinAsOfMs?: number; pinBranch?: string | null },
  pinnedOutputs: ReadonlySet<string>,
  deniedOutputs: ReadonlySet<string>,
  scoped: readonly TrajectoryEvent[],
  compactionIndex: number
): string[] {
  const reasons: string[] = []
  const compaction = scoped[compactionIndex]
  const branch = knownString(compaction?.scope.branch)
  if (provenance.pinBranch === undefined || provenance.pinBranch === null || branch === null) {
    reasons.push('pin_denial_branch_unverified')
  } else if (provenance.pinBranch !== branch) {
    reasons.push('pin_denial_branch_mismatch')
  }
  const at = eventTimeMs(compaction)
  const first = eventTimeMs(scoped[0])
  if (
    provenance.pinRevision === undefined ||
    !Number.isSafeInteger(provenance.pinRevision) ||
    1 > provenance.pinRevision ||
    provenance.pinAsOfMs === undefined ||
    !Number.isSafeInteger(provenance.pinAsOfMs) ||
    at === null ||
    first === null
  ) {
    reasons.push('pin_denial_asof_unverified')
  } else if (provenance.pinAsOfMs > at) {
    reasons.push('pin_denial_future_evidence')
  } else if (first > provenance.pinAsOfMs) {
    reasons.push('pin_denial_stale_evidence')
  }
  // The attestation binds only to artifacts actually at the cut: a handle the window never
  // held proves nothing about it, however the owner compiled the list, so the whole
  // attestation is stale rather than silently partial.
  const windowOutputs = new Set<string>()
  for (const event of scoped.slice(0, compactionIndex + 1)) {
    const context = event.context
    if (context === undefined || isTrajectoryUnknown(context)) {
      continue
    }
    if (context.request) {
      for (const output of context.request.evicted) {
        windowOutputs.add(output)
      }
    }
    const output = context.result ? knownString(context.result.output) : null
    if (output !== null) {
      windowOutputs.add(output)
    }
  }
  if ([...pinnedOutputs, ...deniedOutputs].some((output) => !windowOutputs.has(output))) {
    reasons.push('pin_denial_binding_stale')
  }
  return reasons
}

/**
 * The retention advice shown on a collection's cost report. Evidence after the last compaction
 * is the shadow comparison, never input to the recommendation itself. Foreign-scope events are
 * excluded; a branch change since the compaction makes the comparison unknown.
 */
export async function retentionAdvice({
  events,
  session,
  coverageMissing,
  pinEvidence,
  pinRevision,
  pinAsOfMs,
  pinBranch,
  revoked
}: RetentionAdviceInput): Promise<TraceRetentionAdvice> {
  const scoped =
    session === null ? events : events.filter((event) => event.scope.session === session)
  const foreign = events.length - scoped.length
  const missing: string[] = []
  if (foreign > 0) {
    missing.push('foreign_scope_excluded')
  }
  if (coverageMissing > 0) {
    missing.push('collection_incomplete')
  }
  // The owner's pin/deny attestation is the only trusted source for these sets: absent or
  // unprovenanced evidence is unknown, never an empty set; stale revision, branch and edit
  // metadata is derived from the granted events instead.
  const pinEvidenceKnown = pinEvidence !== undefined && pinEvidence !== null
  if (!pinEvidenceKnown) {
    missing.push(
      'pin_evidence_unavailable',
      'denial_evidence_unavailable',
      'pin_denial_owner_evidence_unavailable'
    )
  }
  if (revoked === true) {
    missing.push('grant_revoked')
  }
  let lastCompaction = -1
  let compactions = 0
  scoped.forEach((event, index) => {
    if (event.type === 'compaction' && knownString(event.outcome) === 'success') {
      compactions += 1
      lastCompaction = index
    }
  })
  const pinRefusals =
    pinEvidenceKnown && lastCompaction >= 0
      ? pinEvidenceRefusals(
          { pinRevision, pinAsOfMs, pinBranch },
          pinEvidence.pinnedOutputs,
          pinEvidence.deniedOutputs,
          scoped,
          lastCompaction
        )
      : []
  missing.push(...pinRefusals)
  const pinEvidenceUsable = pinEvidenceKnown && pinRefusals.length === 0
  if (lastCompaction < 0) {
    return {
      suggestion: 'none',
      reasons: ['no_compaction'],
      missing,
      evidenceIds: [],
      projectedTokens: 0,
      projectedMicros: null,
      comparison: null,
      shadowReplay: null,
      compactions,
      windowEvents: scoped.length
    }
  }
  const before = scoped.slice(0, lastCompaction + 1)
  const after = scoped.slice(lastCompaction + 1)
  const baseRecommendation = recommendRetention(before, {
    pricePerMillionInputMicros: pricePerMillionInputMicros(before),
    ...(pinEvidenceUsable
      ? { pinnedOutputs: pinEvidence.pinnedOutputs, deniedOutputs: pinEvidence.deniedOutputs }
      : {})
  })
  // Without pin/deny evidence a recommendation could retain a denied artifact or summarize a
  // pinned one, so the gap is preserved and nothing is recommended.
  const usable = pinEvidenceUsable && revoked !== true
  const recommendation = usable
    ? baseRecommendation
    : {
        ...baseRecommendation,
        suggestion: 'none' as const,
        reasons: [
          ...baseRecommendation.reasons,
          ...(revoked === true ? ['grant_revoked'] : []),
          ...pinRefusals,
          ...(pinEvidenceKnown ? [] : ['pin_or_denial_evidence_unavailable'])
        ],
        evidenceIds: []
      }
  const comparison = compareRetentionShadow(recommendation, {
    refetches: refetchesAfter(after, evictedOutputs(before)),
    requestTokens: sumKnown(
      after.map((event) => (event.type === 'usage' ? knownNumber(event.tokens.input) : null))
    ),
    cacheReadTokens: sumKnown(
      after.map((event) => (event.type === 'usage' ? knownNumber(event.tokens.cacheRead) : null))
    ),
    verifiedOutcome: verifiedOutcome(after)
  })
  const compactionBranch = knownString(scoped[lastCompaction]?.scope.branch)
  const latestBranch = knownString(scoped.at(-1)?.scope.branch)
  if (compactionBranch !== null && latestBranch !== null && compactionBranch !== latestBranch) {
    comparison.notes.push('branch_changed_since_compaction')
    comparison.verdict = 'unknown'
  }
  const money = recommendation.projected.money
  return {
    suggestion: recommendation.suggestion,
    reasons: recommendation.reasons,
    missing: [...new Set([...missing, ...recommendation.missing])],
    evidenceIds: recommendation.evidenceIds,
    projectedTokens: usable ? recommendation.projected.tokens : 0,
    projectedMicros: usable && !isTrajectoryUnknown(money) ? money.micros : null,
    comparison: revoked === true ? null : comparison,
    shadowReplay:
      revoked === true
        ? null
        : await shadowReplay({
            before,
            after,
            recommendation,
            coverageMissing,
            deniedOutputs: pinEvidenceUsable ? pinEvidence.deniedOutputs : null
          }),
    compactions,
    windowEvents: scoped.length
  }
}

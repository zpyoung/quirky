// Shadow-only retention advice from trajectory evidence: link each eviction to what happened next.
// A same-revision recall after an eviction is recovered context worth keeping; a read of a newer
// revision after the file changed is a necessary read and proves nothing. Pins are protected and
// denied artifacts are never recommended. Nothing here touches live model inputs: the result feeds
// the existing shadow `retention` input, and stale or unsupported signal reads as `none`.

import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import { fingerprintToken } from '../agent-trajectory/trajectory-token'
import type { ShadowCost } from './shadow-snapshot'

export type RetentionSuggestion =
  | 'keep_reference'
  | 'summarize'
  | 'defer_eviction'
  | 'fresh_handoff'
  | 'none'

export type RetentionOutputEvidence = {
  output: string
  suggestion: RetentionSuggestion
  evictions: number
  /** Same-revision recalls or reads after an eviction: the context was needed again, unchanged. */
  recoveries: number
  /** Reads after an eviction that brought a newer revision, or after the source changed. */
  necessaryReads: number
  /** Recoveries attempted after the conversation branch changed: stale, not evidence to retain. */
  staleRecoveries: number
  characters: number | null
  pinned: boolean
  denied: boolean
  reasons: string[]
}

export type RetentionRecommendation = {
  version: 1
  suggestion: RetentionSuggestion
  outputs: RetentionOutputEvidence[]
  evidenceIds: string[]
  window: { firstAt: string | null; lastAt: string | null; events: number }
  missing: string[]
  projected: ShadowCost
  reasons: string[]
}

export type RetentionEvidenceOptions = {
  /** Outputs the context manager holds as user pins: protected from summarize, kept when evicted. */
  pinnedOutputs?: ReadonlySet<string>
  /** Outputs a grant refuses: never recommended, however often they were needed. */
  deniedOutputs?: ReadonlySet<string>
  /** Millionths of a dollar per million input tokens, for the money projection; null when unknown. */
  pricePerMillionInputMicros?: number | null
  /** Same-revision recoveries before retention is worth recommending. */
  minRecoveries?: number
  /** Results at least this large are worth deferring eviction for; smaller ones keep a reference. */
  keepCharacters?: number
  /** Results at least this large, evicted and never needed again, are noise worth summarizing. */
  summarizeCharacters?: number
}

const DEFAULT_MIN_RECOVERIES = 2
const DEFAULT_KEEP_CHARACTERS = 4_000
const DEFAULT_SUMMARIZE_CHARACTERS = 8_000
const MAX_EVIDENCE_IDS = 16

type OutputState = {
  output: string
  evictions: number
  recoveries: number
  necessaryReads: number
  staleRecoveries: number
  evicted: boolean
  revisionAtEviction: string | null
  branchAtEviction: string | null
  evictionIndex: number
  lastRevision: string | null
  characters: number | null
  source: string | null
  evidenceIds: string[]
}

function knownString(value: Known<string | null> | undefined): string | null {
  return value === undefined || value === null || isTrajectoryUnknown(value) ? null : value
}

function knownNumber(value: Known<number> | undefined): number | null {
  return value === undefined || isTrajectoryUnknown(value) ? null : value
}

function freshState(output: string): OutputState {
  return {
    output,
    evictions: 0,
    recoveries: 0,
    necessaryReads: 0,
    staleRecoveries: 0,
    evicted: false,
    revisionAtEviction: null,
    branchAtEviction: null,
    evictionIndex: -1,
    lastRevision: null,
    characters: null,
    source: null,
    evidenceIds: []
  }
}

/**
 * Reads trajectory events in order and recommends what the existing context manager should retain
 * after compaction. Shadow only: the caller may show or record this, never apply it to live inputs.
 */
export function recommendRetention(
  events: readonly TrajectoryEvent[],
  options: RetentionEvidenceOptions = {}
): RetentionRecommendation {
  const pinned = options.pinnedOutputs ?? new Set<string>()
  const denied = options.deniedOutputs ?? new Set<string>()
  const minRecoveries = options.minRecoveries ?? DEFAULT_MIN_RECOVERIES
  const keepCharacters = options.keepCharacters ?? DEFAULT_KEEP_CHARACTERS
  const summarizeCharacters = options.summarizeCharacters ?? DEFAULT_SUMMARIZE_CHARACTERS
  const missing = new Set<string>()
  const states = new Map<string, OutputState>()
  const edits = new Map<string, number>()
  const providers = new Set<string>()
  let firstAt: string | null = null
  let lastAt: string | null = null
  const stateOf = (output: string): OutputState => {
    const existing = states.get(output)
    if (existing) {
      return existing
    }
    const created = freshState(output)
    states.set(output, created)
    return created
  }
  events.forEach((event, index) => {
    const at = knownString(event.observedAt)
    if (at !== null) {
      firstAt ??= at
      lastAt = at
    }
    if (event.type === 'edit') {
      const file = knownString(event.file)
      if (file !== null) {
        edits.set(file, index)
      }
    }
    if (event.type === 'usage' && !isTrajectoryUnknown(event.model)) {
      const provider = knownString(event.model.provider)
      if (provider !== null) {
        providers.add(provider)
      }
    }
    const context = event.context
    if (context === undefined) {
      return
    }
    if (isTrajectoryUnknown(context)) {
      missing.add('context_unknown')
      return
    }
    const branch = knownString(event.scope.branch)
    if (context.request) {
      for (const output of context.request.evicted) {
        const state = stateOf(output)
        state.evictions += 1
        state.evicted = true
        state.revisionAtEviction = state.lastRevision
        if (state.lastRevision === null) {
          missing.add('revision_unknown')
        }
        state.branchAtEviction = branch
        if (branch === null) {
          missing.add('branch_unknown')
        }
        state.evictionIndex = index
        state.evidenceIds.push(event.id)
      }
    }
    if (context.result) {
      const result = context.result
      const output = knownString(result.output)
      if (output === null) {
        missing.add('output_unknown')
        return
      }
      const state = stateOf(output)
      const revision = knownString(result.revision)
      const characters = knownNumber(result.characters)
      const source = knownString(result.source)
      if (revision === null) {
        missing.add('revision_unknown')
      }
      if (characters === null) {
        missing.add('characters_unknown')
      }
      if (state.evicted) {
        const changedSince = source !== null && (edits.get(source) ?? -1) > state.evictionIndex
        const branchChanged =
          branch !== null && state.branchAtEviction !== null && branch !== state.branchAtEviction
        const sameRevision =
          revision !== null &&
          state.revisionAtEviction !== null &&
          revision === state.revisionAtEviction
        if (branchChanged) {
          state.staleRecoveries += 1
        } else if (sameRevision && !changedSince) {
          state.recoveries += 1
        } else {
          state.necessaryReads += 1
        }
        state.evicted = false
        state.evidenceIds.push(event.id)
      }
      state.lastRevision = revision
      state.characters = characters
      state.source = source
    }
  })
  const providerChanged = providers.size > 1
  const outputs = [...states.values()].map((state) =>
    outputEvidence(state, {
      pinned: pinned.has(state.output),
      denied: denied.has(state.output),
      providerChanged,
      minRecoveries,
      keepCharacters,
      summarizeCharacters
    })
  )
  const suggestion = aggregateSuggestion(outputs)
  const evidenceIds = outputs
    .filter((output) => output.suggestion !== 'none')
    .flatMap((output) => states.get(output.output)?.evidenceIds ?? [])
  const projected = projectCost(outputs, suggestion, options.pricePerMillionInputMicros ?? null)
  return {
    version: 1,
    suggestion,
    outputs,
    evidenceIds: [...new Set(evidenceIds)].slice(0, MAX_EVIDENCE_IDS),
    window: { firstAt, lastAt, events: events.length },
    missing: [...missing].sort(),
    projected,
    reasons: [...new Set(outputs.flatMap((output) => output.reasons))]
  }
}

type OutputRule = {
  pinned: boolean
  denied: boolean
  providerChanged: boolean
  minRecoveries: number
  keepCharacters: number
  summarizeCharacters: number
}

function outputEvidence(state: OutputState, rule: OutputRule): RetentionOutputEvidence {
  const reasons: string[] = []
  let suggestion: RetentionSuggestion = 'none'
  if (rule.denied) {
    reasons.push('artifact_denied')
  } else if (rule.pinned) {
    reasons.push('pinned')
    if (state.evictions > 0) {
      suggestion = 'defer_eviction'
      reasons.push('pinned_evicted')
    }
  } else if (rule.providerChanged && state.recoveries > 0) {
    reasons.push('provider_changed')
  } else if (state.staleRecoveries > 0) {
    suggestion = 'fresh_handoff'
    reasons.push('branch_changed')
  } else if (state.recoveries >= rule.minRecoveries) {
    suggestion =
      state.characters !== null && state.characters >= rule.keepCharacters
        ? 'defer_eviction'
        : 'keep_reference'
    reasons.push('repeated_same_revision_recovery')
  } else if (
    state.evictions > 0 &&
    state.recoveries === 0 &&
    state.necessaryReads === 0 &&
    state.characters !== null &&
    state.characters >= rule.summarizeCharacters
  ) {
    suggestion = 'summarize'
    reasons.push('large_result_never_recovered')
  }
  return {
    output: state.output,
    suggestion,
    evictions: state.evictions,
    recoveries: state.recoveries,
    necessaryReads: state.necessaryReads,
    staleRecoveries: state.staleRecoveries,
    characters: state.characters,
    pinned: rule.pinned,
    denied: rule.denied,
    reasons
  }
}

const PRECEDENCE: readonly RetentionSuggestion[] = [
  'defer_eviction',
  'keep_reference',
  'fresh_handoff',
  'summarize',
  'none'
]

function aggregateSuggestion(outputs: readonly RetentionOutputEvidence[]): RetentionSuggestion {
  for (const suggestion of PRECEDENCE) {
    if (suggestion !== 'none' && outputs.some((output) => output.suggestion === suggestion)) {
      return suggestion
    }
  }
  return 'none'
}

function projectCost(
  outputs: readonly RetentionOutputEvidence[],
  suggestion: RetentionSuggestion,
  pricePerMillionInputMicros: number | null
): ShadowCost {
  if (suggestion !== 'keep_reference' && suggestion !== 'defer_eviction') {
    return {
      tokens: 0,
      money:
        pricePerMillionInputMicros === null
          ? { unknown: 'price_not_reported' }
          : { currency: 'USD', micros: 0 }
    }
  }
  const kept = outputs.filter(
    (output) => output.suggestion === 'keep_reference' || output.suggestion === 'defer_eviction'
  )
  if (kept.some((output) => output.characters === null)) {
    return {
      tokens: { unknown: 'characters_not_reported' },
      money: { unknown: 'characters_not_reported' }
    }
  }
  const tokens = kept.reduce((sum, output) => sum + Math.ceil((output.characters ?? 0) / 4), 0)
  return {
    tokens,
    money:
      pricePerMillionInputMicros === null
        ? { unknown: 'price_not_reported' }
        : {
            currency: 'USD',
            micros: Math.ceil((tokens * pricePerMillionInputMicros) / 1_000_000)
          }
  }
}

/** The value the shadow snapshot's `retention` input takes, as its schema reads it. */
export function retentionShadowValue(
  recommendation: RetentionRecommendation,
  id?: string
): {
  id: string
  version: number
  suggestion: RetentionSuggestion
  projected: ShadowCost
  events: string[]
} {
  return {
    id: id ?? fingerprintToken('retention', ...recommendation.evidenceIds),
    version: recommendation.version,
    suggestion: recommendation.suggestion,
    projected: recommendation.projected,
    events: recommendation.evidenceIds
  }
}

export type RetentionActualUsage = {
  /** Re-fetches of evicted outputs in the window; null when nobody counted them. */
  refetches: number | null
  requestTokens: number | null
  cacheReadTokens: number | null
  /** Whether the attempt's checks passed; null when nobody verified it. */
  verifiedOutcome: boolean | null
}

export type RetentionShadowComparison = {
  verdict: 'supported' | 'contradicted' | 'unknown'
  notes: string[]
}

/** Compares a shadow recommendation with what actually happened. Never proof: notes carry the gaps. */
export function compareRetentionShadow(
  recommendation: RetentionRecommendation,
  actual: RetentionActualUsage
): RetentionShadowComparison {
  const notes: string[] = []
  if (actual.verifiedOutcome === false) {
    notes.push('verification_failed')
  }
  if (actual.refetches === null) {
    notes.push('refetches_not_counted')
    return { verdict: 'unknown', notes }
  }
  if (recommendation.suggestion === 'none') {
    return { verdict: 'unknown', notes: [...notes, 'no_recommendation'] }
  }
  if (recommendation.suggestion === 'summarize') {
    return {
      verdict: actual.refetches === 0 ? 'supported' : 'contradicted',
      notes
    }
  }
  return { verdict: actual.refetches > 0 ? 'supported' : 'contradicted', notes }
}

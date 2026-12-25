import {
  summarizeBudget,
  type BudgetQuality,
  type BudgetSummary
} from '@quirky/plugin-sdk/budget-reservations'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type CandidateRef,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  searchObjectiveDigest,
  shortlistFreezeDigest,
  type SearchObjective,
  type ShortlistFreeze
} from '../evidence/search-objective'
import { rankCandidates } from './candidate-retention'
import type { DevelopmentScore } from './search-score'
import {
  attemptsInOrder,
  candidateDigestOf,
  scoredAttempts,
  type SearchAttempt,
  type SearchState
} from './search-state'

/** The best first, then supported gains, then possible ones, each in planned order. */
export function shortlistCandidates(
  objective: SearchObjective,
  state: SearchState
): CandidateRef[] {
  const attempts = scoredAttempts(state)
  const ranking = rankCandidates(objective, state.baselineScore, attempts)
  return attempts
    .flatMap(({ attemptId, candidate }) => {
      const ranked = ranking.candidates.get(attemptId)
      return candidate && ranked?.isWorthValidating
        ? [
            {
              candidate,
              rank: ranked.standing === 'best' ? 0 : ranked.hasSupportedGain ? 1 : 2
            }
          ]
        : []
    })
    .sort((left, right) => left.rank - right.rank)
    .slice(0, objective.shortlistLimit)
    .map(({ candidate }) => candidate)
}

/** Names what a freeze would keep, so that a person freezes only what was on the screen. */
export function shortlistDigest(objective: SearchObjective, state: SearchState): string {
  const candidates = state.shortlist?.candidates ?? shortlistCandidates(objective, state)
  return canonicalDigest('shown-shortlist', [state.objectiveDigest, candidates])
}

export function freezeShortlist(input: {
  objective: SearchObjective
  state: SearchState
  id: string
  frozenAt: number
}): { ok: true; shortlist: ShortlistFreeze } | { ok: false; reasons: DecisionReason[] } {
  const { objective, state, id, frozenAt } = input
  if (state.phase !== 'stopped') {
    return { ok: false, reasons: [decisionReason('search_not_stopped', state.phase)] }
  }
  const objectiveDigest = searchObjectiveDigest(objective)
  if (objectiveDigest !== state.objectiveDigest) {
    return { ok: false, reasons: [decisionReason('objective_changed', objective.id)] }
  }
  const candidates = shortlistCandidates(objective, state)
  return candidates.length === 0
    ? { ok: false, reasons: [decisionReason('no_eligible_candidate', state.searchId)] }
    : {
        ok: true,
        shortlist: {
          version: 1,
          id,
          searchId: state.searchId,
          objectiveDigest,
          cohort: objective.cohort,
          candidates,
          frozenAt
        }
      }
}

type Usage = { costMicros: number | null; quality: BudgetQuality | 'none'; activeMs: number | null }

export type SearchProvenance = {
  version: 1
  searchId: string
  objectiveDigest: string
  baselineDigest: string
  nature: DevelopmentScore['nature']
  shortlistDigest: string | null
  stopReason: DecisionReason | null
  attempts: (Pick<
    SearchAttempt,
    | 'attemptId'
    | 'laneId'
    | 'parentAttemptId'
    | 'parentDigest'
    | 'model'
    | 'seed'
    | 'stretchTarget'
    | 'state'
    | 'standing'
    | 'isLate'
    | 'candidate'
    | 'changes'
    | 'reasons'
  > & { usage: Usage; evidenceIds: string[] })[]
  totals: Usage & {
    heldMicros: number | null
    /** Null while the search is still running. */
    elapsedMs: number | null
    /** Distinct configurations that met every constraint and limit in development. */
    viableDigests: string[]
  }
}

/** A total is only given when every part of it was measured. */
function usageOf(summary: BudgetSummary | null): Usage {
  return {
    costMicros: !summary || summary.remainingIsUpperBound ? null : (summary.spentMicros ?? 0),
    quality: summary?.quality ?? 'unavailable',
    activeMs:
      !summary || summary.activeMs.remainingIsUpperBound ? null : (summary.activeMs.spent ?? 0)
  }
}

/** Every attempt with its parent, change, cost and outcome, including the ones that lost. */
export function searchProvenance(objective: SearchObjective, state: SearchState): SearchProvenance {
  const total = summarizeBudget(state.budget, state.searchId)
  const attempts = attemptsInOrder(state)
  return {
    version: 1,
    searchId: state.searchId,
    objectiveDigest: state.objectiveDigest,
    baselineDigest: configurationDigest(objective.baseline.configuration),
    nature: state.baselineScore.nature,
    shortlistDigest: state.shortlist && shortlistFreezeDigest(state.shortlist),
    stopReason: state.stopReason,
    attempts: attempts.map((attempt) => ({
      attemptId: attempt.attemptId,
      laneId: attempt.laneId,
      parentAttemptId: attempt.parentAttemptId,
      parentDigest: attempt.parentDigest,
      model: attempt.model,
      seed: attempt.seed,
      stretchTarget: attempt.stretchTarget,
      state: attempt.state,
      standing: attempt.standing,
      isLate: attempt.isLate,
      candidate: attempt.candidate,
      changes: attempt.changes,
      reasons: attempt.reasons,
      usage: usageOf(summarizeBudget(state.budget, attempt.attemptId)),
      evidenceIds: attempt.score?.evidence.map(({ id }) => id) ?? []
    })),
    totals: {
      ...usageOf(total),
      heldMicros: total?.heldMicros ?? null,
      elapsedMs: state.stoppedAt === null ? null : state.stoppedAt - state.openedAt,
      viableDigests: [
        ...new Set(
          attempts
            .filter(({ standing }) => standing === 'best' || standing === 'alternative')
            .flatMap((attempt) => candidateDigestOf(attempt) ?? [])
        )
      ]
    }
  }
}

import type { JsonValue } from '../evidence/canonical-digest'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import type { DigestArtifact } from './draft-validation'
import type { SearchState } from './search-state'

/** What stays outside the stored state. The objective must be the one the search was opened with. */
export type SearchInputs = {
  objective: SearchObjective
  baselineArtifact: JsonValue
  digestArtifact: DigestArtifact
}

export type SearchOutcome =
  /** `reasons` say why an accepted event still turned an attempt down. */
  | { ok: true; replayed?: true; reasons: DecisionReason[] }
  | { ok: false; reasons: DecisionReason[] }

export type SearchFold = { state: SearchState; outcome: SearchOutcome }

export function accept(state: SearchState, reasons: DecisionReason[] = []): SearchFold {
  return { state, outcome: { ok: true, reasons } }
}

export function replay(state: SearchState): SearchFold {
  return { state, outcome: { ok: true, replayed: true, reasons: [] } }
}

export function refuse(
  state: SearchState,
  code: string,
  subject: string | null = null
): SearchFold {
  return { state, outcome: { ok: false, reasons: [decisionReason(code, subject)] } }
}

export function refuseBudget(state: SearchState, refusal: string): SearchFold {
  return refuse(state, 'budget_refused', refusal)
}

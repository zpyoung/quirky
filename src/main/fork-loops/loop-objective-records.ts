import { z } from 'zod'
import {
  LoopDecisionBasisSchema,
  type LoopDecisionBasis,
  type LoopDecisionRecord
} from '../../shared/fork-loops/adaptive-decision-record'
import {
  AdaptiveLoopConfigSchema,
  reviseObjective
} from '../../shared/fork-loops/adaptive-objective'
import {
  LoopObservationSchema,
  ObjectiveExplanationSchema,
  type LoopObservation,
  type NewLoopObservation,
  type ObjectiveExplanation
} from '../../shared/fork-loops/adaptive-observation'
import { LoopAgentGateSchema } from '../../shared/fork-loops/loop-agent-gate'
import { LoopBudgetGateSchema } from '../../shared/fork-loops/loop-budget-gate'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { structuralValuesEqualIgnoringUndefined } from '../../shared/structural-value-equality'
import type Database from '../sqlite/sync-database'
import { CHECK_OUTPUT_TAIL_LIMIT, tail, type StoredLoop } from './loop-database'
import { parseJson } from './loop-json-columns'
import { readableByOlderBuilds, splitTradeoffs, STORED_GOAL } from './loop-objective-schema'

/** A watch never ends, so only its newest rounds are kept; any drift still open is among them. */
export const OBSERVATION_ROUNDS_KEPT = 500
export const DECISIONS_KEPT = 200

const ObservationRowSchema = z.object({
  seq: z.number(),
  round: z.number(),
  at: z.number(),
  iteration_n: z.number().nullable(),
  iteration_attempt: z.number().nullable(),
  scope: z.string(),
  objective_revision: z.number(),
  signal_id: z.string(),
  source_json: z.string(),
  input: z.string().nullable(),
  value_json: z.string(),
  reliability: z.string(),
  evidence_json: z.string(),
  output_tail: z.string().nullable()
})

const DecisionRowSchema = z.object({
  seq: z.number(),
  at: z.number(),
  explanation_json: z.string(),
  basis_json: z.string(),
  budget_gate_json: z.string().nullable(),
  agent_gate_json: z.string().nullable(),
  stored_goal: z.string().nullable()
})

const LastRowSchema = z.object({ last: z.number().nullable() })

function toObservation(raw: unknown): LoopObservation {
  const row = ObservationRowSchema.parse(raw)
  return LoopObservationSchema.parse({
    seq: row.seq,
    round: row.round,
    at: row.at,
    iteration:
      row.iteration_n === null || row.iteration_attempt === null
        ? null
        : { n: row.iteration_n, attempt: row.iteration_attempt },
    scope: row.scope,
    objectiveRevision: row.objective_revision,
    signalId: row.signal_id,
    source: JSON.parse(row.source_json),
    input: row.input,
    value: JSON.parse(row.value_json),
    reliability: row.reliability,
    evidence: JSON.parse(row.evidence_json),
    outputTail: row.output_tail
  })
}

function toDecision(raw: unknown): LoopDecisionRecord {
  const row = DecisionRowSchema.parse(raw)
  const basis = parseJson(LoopDecisionBasisSchema, row.basis_json)
  return {
    seq: row.seq,
    at: row.at,
    explanation: parseJson(ObjectiveExplanationSchema, row.explanation_json),
    basis: {
      ...basis,
      ...(row.stored_goal === null
        ? {}
        : {
            loop: {
              ...basis.loop,
              adaptive: parseJson(AdaptiveLoopConfigSchema, row.stored_goal)
            }
          }),
      ...(row.budget_gate_json === null
        ? {}
        : { budget: parseJson(LoopBudgetGateSchema, row.budget_gate_json) }),
      ...(row.agent_gate_json === null
        ? {}
        : { agents: parseJson(LoopAgentGateSchema, row.agent_gate_json) })
    }
  }
}

function lastOf(db: Database.Database, sql: string, loopId: string): number {
  return LastRowSchema.parse(db.prepare(sql).get(loopId)).last ?? 0
}

/** Files the config's objective, numbering a new revision only when it or a judged prompt changed. */
export function writeObjective(
  db: Database.Database,
  loopId: string,
  current: Pick<StoredLoop, 'config' | 'objective'> | null,
  { adaptive, promptSource }: Pick<LoopConfig, 'adaptive' | 'promptSource'>,
  at: number
): void {
  const point = db.prepare('UPDATE loops SET objective_revision = ? WHERE id = ?')
  if (!adaptive) {
    point.run(null, loopId)
    return
  }
  const next = reviseObjective(
    current?.config.adaptive && current.objective
      ? { adaptive: current.config.adaptive, objective: current.objective }
      : null,
    adaptive,
    lastOf(db, 'SELECT MAX(revision) AS last FROM objective_revisions WHERE loop_id = ?', loopId),
    current !== null &&
      !structuralValuesEqualIgnoringUndefined(current.config.promptSource, promptSource)
  )
  if (next.revision === current?.objective?.revision) {
    return
  }
  const { goal, tradeoffs } = splitTradeoffs(adaptive)
  const readable = readableByOlderBuilds(goal)
  db.prepare(
    `INSERT INTO objective_revisions (loop_id, revision, adaptive_json, since_json, created_at,
       full_adaptive_json, tradeoffs_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    loopId,
    next.revision,
    JSON.stringify(readable),
    JSON.stringify(next.since),
    at,
    readable === goal ? null : JSON.stringify(goal),
    tradeoffs ? JSON.stringify(tradeoffs) : null
  )
  point.run(next.revision, loopId)
}

export function appendObservations(
  db: Database.Database,
  loopId: string,
  observations: readonly NewLoopObservation[]
): LoopObservation[] {
  const last = lastOf(db, 'SELECT MAX(seq) AS last FROM observations WHERE loop_id = ?', loopId)
  const round =
    lastOf(db, 'SELECT MAX(round) AS last FROM observations WHERE loop_id = ?', loopId) + 1
  const insert = db.prepare(
    `INSERT INTO observations (loop_id, seq, round, at, iteration_n, iteration_attempt, scope,
       objective_revision, signal_id, source_json, input, value_json, reliability, evidence_json,
       output_tail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  return observations.map((observation, index) => {
    const stored: LoopObservation = {
      ...observation,
      seq: last + index + 1,
      round,
      outputTail:
        observation.outputTail === null
          ? null
          : tail(observation.outputTail, CHECK_OUTPUT_TAIL_LIMIT)
    }
    insert.run(
      loopId,
      stored.seq,
      stored.round,
      stored.at,
      stored.iteration?.n ?? null,
      stored.iteration?.attempt ?? null,
      stored.scope,
      stored.objectiveRevision,
      stored.signalId,
      JSON.stringify(stored.source),
      stored.input,
      JSON.stringify(stored.value),
      stored.reliability,
      JSON.stringify(stored.evidence),
      stored.outputTail
    )
    return stored
  })
}

export function readObservations(db: Database.Database, loopId: string): LoopObservation[] {
  return db
    .prepare('SELECT * FROM observations WHERE loop_id = ? ORDER BY seq ASC')
    .all(loopId)
    .map(toObservation)
}

/** Drops all but the newest rounds of `loopId`, or of every ended loop when it is null. */
export function pruneObservations(db: Database.Database, loopId: string | null): void {
  db.prepare(
    `DELETE FROM observations
     WHERE (loop_id = ? OR (? IS NULL
         AND loop_id IN (SELECT id FROM loops WHERE state IN ('completed', 'stopped'))))
       AND round <= (SELECT MAX(kept.round) FROM observations AS kept
                     WHERE kept.loop_id = observations.loop_id) - ?`
  ).run(loopId, loopId, OBSERVATION_ROUNDS_KEPT)
}

export function appendDecision(
  db: Database.Database,
  loopId: string,
  decision: { at: number; explanation: ObjectiveExplanation; basis: LoopDecisionBasis }
): void {
  // older builds parse the rest strictly
  const { budget, agents, ...basis } = decision.basis
  const { adaptive } = basis.loop
  const loop = adaptive ? { ...basis.loop, adaptive: readableByOlderBuilds(adaptive) } : basis.loop
  const seq =
    lastOf(db, 'SELECT MAX(seq) AS last FROM objective_decisions WHERE loop_id = ?', loopId) + 1
  db.prepare(
    `INSERT INTO objective_decisions (loop_id, seq, at, explanation_json, basis_json, budget_gate_json,
       agent_gate_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    loopId,
    seq,
    decision.at,
    JSON.stringify(decision.explanation),
    JSON.stringify({ ...basis, loop }),
    budget ? JSON.stringify(budget) : null,
    agents ? JSON.stringify(agents) : null
  )
  db.prepare('DELETE FROM objective_decisions WHERE loop_id = ? AND seq <= ?').run(
    loopId,
    seq - DECISIONS_KEPT
  )
}

/** Oldest first; `limit` keeps the newest. */
export function readDecisions(
  db: Database.Database,
  loopId: string,
  limit: number
): LoopDecisionRecord[] {
  return db
    .prepare(
      `SELECT d.*, (SELECT ${STORED_GOAL} FROM objective_revisions AS r WHERE r.loop_id = d.loop_id
           AND r.revision = json_extract(d.basis_json, '$.objective.revision')
           AND (full_adaptive_json IS NOT NULL OR tradeoffs_json IS NOT NULL)) AS stored_goal
       FROM (SELECT * FROM objective_decisions WHERE loop_id = ? ORDER BY seq DESC LIMIT ?) AS d
       ORDER BY seq ASC`
    )
    .all(loopId, limit)
    .map(toDecision)
}

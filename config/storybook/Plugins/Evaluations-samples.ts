import { z } from 'zod'
import { overviewFilter } from '../../../plugins/evaluations/src/overview/run-overview'
import type { ObservedRun } from '../../../plugins/evaluations/src/store/run-observations'

export const now = Date.UTC(2026, 11, 29, 14)
export const startedMs = now - 3_600_000
export const finishedMs = startedMs + 126_000
export const cost = {
  currency: 'USD',
  micros: '340000',
  quality: 'reported'
} satisfies ObservedRun['cost']
export const totals = {
  totals: [{ currency: 'USD', micros: '340000' }],
  priced: 1,
  unpriced: 0,
  quality: 'reported'
}
export const run: ObservedRun = {
  runId: 'run-1042',
  revision: 3,
  scopeId: 'delivery',
  pipelineId: 'release',
  pipelineName: 'Release readiness',
  oneOff: false,
  status: 'completed',
  currentStageId: null,
  definition: { kind: 'project', id: 'release', revision: 7, digest: '85c138a4f374648c' },
  startedAt: new Date(startedMs).toISOString(),
  startedMs,
  updatedAt: new Date(finishedMs).toISOString(),
  finishedAt: new Date(finishedMs).toISOString(),
  finishedMs,
  archivedAt: null,
  coverage: 'complete',
  cost,
  purpose: 'delivery',
  parentRunId: null,
  parentAttempt: null,
  detailState: 'loaded',
  detailRevision: 3,
  detailTruncated: false,
  interventions: 1
}
export const evaluationRunId = run.runId

export const stage = {
  name: 'Validate release artifacts',
  status: 'completed',
  attempts: 1,
  round: 1,
  openedAt: run.startedAt,
  finishedAt: run.finishedAt,
  cost,
  mayBeTruncated: false,
  sessions: [
    {
      role: 'implementer',
      agent: 'Codex',
      model: 'gpt-5',
      attempt: 1,
      round: 1,
      outcome: 'completed',
      startedAt: run.startedAt,
      cost
    }
  ],
  checks: [
    {
      memberKey: 'artifact-validation',
      outcome: 'passed',
      attempt: 1,
      round: 1,
      diagnostic: 'Artifact manifest matches the release candidate.'
    }
  ],
  decisions: []
}
export const emptyTotals = { totals: [], priced: 0, unpriced: 0, quality: 'unavailable' }
export const perSuccess = { state: 'final', amounts: totals.totals }

export const inputSchema = z.looseObject({
  projectKey: z.string().optional(),
  view: z.string().optional(),
  runId: z.string().optional(),
  action: z.string().optional(),
  on: z.boolean().optional(),
  state: z.string().nullable().optional(),
  limit: z.number().optional(),
  filter: overviewFilter.optional(),
  rule: z.record(z.string(), z.unknown()).optional(),
  taskId: z.string().optional(),
  caseKey: z.string().optional(),
  document: z.enum(['requirements', 'tests']).optional(),
  searchId: z.string().optional(),
  reviewId: z.string().optional(),
  experimentId: z.string().optional(),
  from: z.number().nullable().optional(),
  to: z.number().nullable().optional(),
  issueKey: z.string().optional(),
  proposalId: z.string().optional(),
  loopId: z.string().optional(),
  recordKey: z.string().optional(),
  taskClass: z.string().nullish(),
  risk: z.string().nullish(),
  frontierId: z.string().optional(),
  configuration: z.string().optional(),
  deploymentId: z.string().optional(),
  isEnabled: z.boolean().optional()
})
export const unavailable = 'This command is not available in the Evaluations story.'
export type CommandOutcome =
  | { ok: true; value: { result: unknown } }
  | { ok: false; code: 'unavailable'; error: string }
export const ok = (result: unknown): CommandOutcome => ({ ok: true, value: { result } })
export const fail = (error: string): CommandOutcome => ({ ok: false, code: 'unavailable', error })

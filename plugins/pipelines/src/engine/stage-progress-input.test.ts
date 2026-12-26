import { describe, expect, it } from 'vitest'
import type { HandoffAllowance } from '@quirky/plugin-sdk/handoff'
import { assessProgress, isProgressInput } from '@quirky/plugin-sdk/referee'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { PipelineRunRecord, StageRunState } from './run-state'
import { stageProgressInput } from './stage-progress-input'

const ALLOWANCE: HandoffAllowance = {
  attempts: { limit: 10, spent: 3 },
  activeMs: { limit: null, spent: 0 },
  costUsd: { limit: null, spent: null }
}

function failedAttempt(attempt: number) {
  return {
    memberKey: 'm1',
    hostId: 'host-1',
    check: 'build',
    command: 'pnpm test',
    outcome: 'failed',
    reason: 'failed',
    diagnostic: 'FAIL parser: expected 2 got 3 at parser.test.ts:12:3',
    inputFingerprint: null,
    attempt,
    round: 1,
    at: '2026-01-01T00:00:00.000Z'
  }
}

describe('stageProgressInput matcher signals', () => {
  it('emits a bound signal at production-length subject and objective', () => {
    // SAFETY: only the fields stageProgressInput reads are populated; the rest of the
    // run/stage/state shapes are irrelevant to the input it builds.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const run = {
      runId: 'run-1',
      definitionRevision: 'b'.repeat(64)
      // oxlint-disable-next-line typescript/consistent-type-assertions
    } as unknown as PipelineRunRecord
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const stage = { id: 'build' } as unknown as PipelineStage
    const state = {
      attempts: 3,
      gateResults: [failedAttempt(1), failedAttempt(2), failedAttempt(3)],
      startingCommitByMember: { m1: 'c'.repeat(40) },
      verdicts: [],
      sessions: [],
      outputSnapshots: []
      // oxlint-disable-next-line typescript/consistent-type-assertions
    } as unknown as StageRunState

    const input = stageProgressInput(run, stage, state, ALLOWANCE, 1_700_000_000_000)

    // Subject and objective are both production-length digests; the bound scope still fits
    // the wire token and validates end to end.
    expect(input.subject.length).toBeGreaterThan(64)
    expect(input.objective.length).toBeGreaterThan(64)
    expect(input.signals).toEqual([
      expect.objectContaining({
        pattern: 'identical-failure-retry',
        status: 'open',
        confidence: 0.9,
        attempts: ['1', '2', '3'],
        count: 3
      })
    ])
    expect(input.signals?.[0]?.subject).toBe(input.subject)
    expect(input.signals?.[0]?.objective).toBe(input.objective)
    expect(input.signals?.[0]?.subject?.length).toBeLessThanOrEqual(128)
    expect(input.signals?.[0]?.objective?.length).toBeLessThanOrEqual(128)
    expect(isProgressInput(input)).toBe(true)
    expect(assessProgress(input)).toMatchObject({ action: 'reset', reason: 'approach_repeated' })
  })
})

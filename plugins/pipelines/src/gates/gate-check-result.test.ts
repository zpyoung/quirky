import { assessCheckResult } from '@quirky/plugin-sdk/check-results'
import { CHECK_RESULT_FIXTURES } from '@quirky/plugin-sdk/check-results-fixtures'
import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import { describe, expect, it } from 'vitest'
import { scopeMemberSchema } from '../contracts/workstreams-scope-v1'
import { pipelineDefinitionSchema } from '../domain/pipeline-schema'
import { createInitialStageState, type PipelineRunRecord } from '../engine/run-state'
import { gateCheckExpectation, gateCheckResult } from './gate-check-result'
import { evaluateStageGate, type GateExecutionPorts } from './gate-evaluator'

const HEAD = 'a'.repeat(40)
const COMMAND = 'pnpm test --token hunter2'
const OUTPUT = 'PASS 3 tests with secret-output'
const bindings = { environment: 'snapshot:local', grant: null }

const definition = pipelineDefinitionSchema.parse({
  id: 'verify',
  name: 'Verify',
  stages: [
    {
      id: 'verify',
      name: 'Verify',
      gate: { kind: 'evidence', check: 'tests-pass', command: COMMAND }
    }
  ]
})
const stage = definition.stages[0]!

const run: PipelineRunRecord = {
  projectKey: 'project:p1',
  runId: 'run_1',
  scopeId: 'scope_1',
  pipelineId: 'verify',
  pipelineName: 'Verify',
  definitionRevision: 1,
  definitionDigest: 'd'.repeat(64),
  definition,
  oneOff: null,
  status: 'running',
  currentStageId: 'verify',
  revision: 1,
  scopeEpoch: 1,
  membershipRevision: 1,
  lease: null,
  stages: {},
  authorSessionIds: [],
  authorFamiliesByMember: {},
  orchestratorUnresponsiveSince: null,
  rewakeSentAt: null,
  startedAt: '2026-12-24T09:00:00.000Z',
  updatedAt: '2026-12-24T09:00:00.000Z',
  finishedAt: null,
  archivedAt: null
}

const member = scopeMemberSchema.parse({
  memberKey: 'service',
  workspaceId: 'worktree:service',
  hostId: 'local',
  repoId: 'service',
  label: 'service',
  kind: 'git',
  ownership: 'owned',
  remote: false
})

function git(headOid: string, dirty = false): ExecutionSnapshotStateResult {
  return {
    state: 'git',
    headOid,
    dirty,
    dirtyPaths: dirty ? ['src/app.ts'] : [],
    branch: 'feat/test',
    activeSessions: 0
  }
}

async function runGate(state: ExecutionSnapshotStateResult) {
  const stageState = createInitialStageState(stage)
  const ports: GateExecutionPorts = {
    readWorkspaceState: async () => state,
    runSnapshot: async () => ({
      status: 'completed',
      exitCode: 0,
      timedOut: false,
      stdout: OUTPUT,
      stderr: '',
      headBefore: HEAD,
      headAfter: HEAD,
      sourceChanged: false,
      durationMs: 1
    }),
    nowIso: () => '2026-12-24T10:00:00.000Z'
  }
  const before = await ports.readWorkspaceState({
    projectKey: run.projectKey,
    workspaceId: member.workspaceId
  })
  const summary = await evaluateStageGate(run, stage, stageState, [member], ports)
  const result = gateCheckResult({
    ...bindings,
    runId: run.runId,
    stage,
    stageState,
    result: summary.results[0]!,
    observed: { before, after: state }
  })
  const assess = (observed: ExecutionSnapshotStateResult, current = stageState) =>
    assessCheckResult(
      result,
      gateCheckExpectation({ ...bindings, stage, stageState: current, member, observed })
    )
  return { summary, result, stageState, assess }
}

describe('a Pipeline gate result as a shared check result', () => {
  it('certifies the clean commit it ran on, carrying neither command nor output', async () => {
    const { summary, result, assess } = await runGate(git(HEAD))

    expect(summary.outcome).toBe('passed')
    expect(assess(git(HEAD))).toEqual({ applicability: 'applies', reasons: [] })
    expect(JSON.stringify(result)).not.toMatch(/hunter2|secret-output/)
  })

  it('stops certifying a late pass once the member moves on', async () => {
    const { stageState, assess } = await runGate(git(HEAD))

    expect(assess(git('b'.repeat(40)))).toEqual({
      applicability: 'stale',
      reasons: ['input_changed']
    })
    expect(assess(git(HEAD, true))).toEqual({
      applicability: 'unavailable',
      reasons: ['current_input_unavailable', 'dirty_content_unknown']
    })
    expect(assess({ state: 'unavailable', reason: 'scope_denied' }).reasons).toContain(
      'scope_denied'
    )
    expect(assess(git(HEAD), { ...stageState, attempts: 1 })).toEqual({
      applicability: 'stale',
      reasons: ['attempt_superseded']
    })
  })

  it('never records a dirty worktree as its clean commit', async () => {
    const { summary, result, assess } = await runGate(git(HEAD, true))

    expect(summary.outcome).toBe('passed')
    expect(result.input).toEqual({ kind: 'unavailable', reason: 'dirty_content_unknown' })
    expect(assess(git(HEAD)).applicability).toBe('unavailable')
  })

  it('keeps a waived check distinct from a verified pass', async () => {
    const { summary, stageState } = await runGate(git(HEAD))
    const waived = gateCheckResult({
      ...bindings,
      runId: run.runId,
      stage,
      stageState,
      result: { ...summary.results[0]!, outcome: 'waived' },
      observed: { before: git(HEAD), after: git(HEAD) }
    })

    expect(waived).toMatchObject({ status: 'skipped', reason: 'owner_waived' })
  })

  it.each(CHECK_RESULT_FIXTURES)(
    'reads the shared fixture "$name" as every consumer does',
    ({ result, expected, applicability, reasons }) => {
      expect(assessCheckResult(result, expected)).toEqual({ applicability, reasons })
    }
  )
})

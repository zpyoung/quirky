import { assessCheckResult, type CheckExpectation } from '@quirky/plugin-sdk/check-results'
import {
  CHECK_RESULT_FIXTURES,
  PIPELINE_GATE_RESULT
} from '@quirky/plugin-sdk/check-results-fixtures'
import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import { describe, expect, it } from 'vitest'
import { scopeMemberSchema, type ScopeMember } from '../contracts/workstreams-scope-v1'
import { pipelineDefinitionSchema, type PipelineStage } from '../domain/pipeline-schema'
import {
  createInitialStageState,
  type PipelineRunRecord,
  type StageRunState,
  type StageVerdict
} from '../engine/run-state'
import { gateCheckExpectation, gateCheckResult } from './gate-check-result'
import { evaluateStageGate, type GateExecutionPorts } from './gate-evaluator'

const HEAD = 'a'.repeat(40)
const NEXT_HEAD = 'b'.repeat(40)
const COMMAND = 'pnpm test --token hunter2'
const OUTPUT = 'PASS 3 tests with secret-output'
const AT = '2026-12-24T10:00:00.000Z'
const bindings = { environment: 'snapshot:local', grant: { id: 'lease-1', revision: '1' } }

function stageWith(overrides: Record<string, unknown>) {
  return pipelineDefinitionSchema.parse({
    id: 'verify',
    name: 'Verify',
    stages: [{ id: 'verify', name: 'Verify', ...overrides }]
  }).stages[0]!
}

const evidence = { kind: 'evidence', check: 'tests-pass', command: COMMAND }
const testsPass = stageWith({ gate: evidence })

function reviewStage(overrides: { prompt?: string; skill?: string; model?: string } = {}) {
  return stageWith({
    gate: { kind: 'reviewer' },
    rounds: {
      mode: 'check-then-fix',
      max: 3,
      check: {
        prompt: overrides.prompt ?? 'Review for security holes',
        skill: overrides.skill ?? null,
        cast: {
          primary: { kind: 'agent', agent: 'claude', model: overrides.model ?? 'opus' }
        }
      },
      fix: { prompt: 'Fix the findings' }
    }
  })
}

const run: PipelineRunRecord = {
  projectKey: 'project:p1',
  runId: 'run_1',
  scopeId: 'scope_1',
  pipelineId: 'verify',
  pipelineName: 'Verify',
  definitionRevision: 1,
  definitionDigest: 'd'.repeat(64),
  definition: {
    id: 'verify',
    name: 'Verify',
    description: '',
    defaultFor: [],
    stages: [testsPass]
  },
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
  startedAt: AT,
  updatedAt: AT,
  finishedAt: null,
  archivedAt: null
}

function scopeMember(memberKey: string, overrides: Record<string, unknown> = {}) {
  return scopeMemberSchema.parse({
    memberKey,
    workspaceId: `worktree:${memberKey}`,
    hostId: 'local',
    repoId: memberKey,
    label: memberKey,
    kind: 'git',
    ownership: 'owned',
    remote: false,
    ...overrides
  })
}

const member = scopeMember('service')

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

function verdict(overrides: Partial<StageVerdict> = {}): StageVerdict {
  return {
    round: 0,
    memberKey: 'service',
    status: 'pass',
    bySessionId: 'reviewer-session',
    relayed: false,
    reviewedHeadOid: HEAD,
    findingKeys: [],
    summary: 'Looks right.',
    at: AT,
    ...overrides
  }
}

type GateSetup = {
  stage?: PipelineStage
  stageState?: StageRunState
  members?: ScopeMember[]
  state?: ExecutionSnapshotStateResult
  unavailable?: 'peer_unsupported' | 'scope_denied'
  failing?: string
  review?: 'open' | 'closed'
  provider?: 'github' | 'gitlab'
}

/** Runs the real gate and records its results the way the engine does. */
async function runGate(setup: GateSetup = {}) {
  const stage = setup.stage ?? testsPass
  const stageState = setup.stageState ?? createInitialStageState(stage)
  const members = setup.members ?? [member]
  const state: ExecutionSnapshotStateResult = setup.unavailable
    ? { state: 'unavailable', reason: setup.unavailable }
    : (setup.state ?? git(HEAD))
  const ports: GateExecutionPorts = {
    readWorkspaceState: async () => state,
    runSnapshot: async (request) =>
      setup.unavailable
        ? { status: 'unavailable', reason: setup.unavailable }
        : state.state === 'folder'
          ? { status: 'unavailable', reason: 'folder_workspace' }
          : {
              status: 'completed',
              exitCode: request.baseRef || request.workspaceId === setup.failing ? 1 : 0,
              timedOut: false,
              stdout: OUTPUT,
              stderr: '',
              headBefore: HEAD,
              headAfter: HEAD,
              sourceChanged: false,
              durationMs: 1
            },
    inspectRepository: async () => ({
      state: setup.review ?? 'open',
      headSha: HEAD,
      identity: { provider: setup.provider ?? 'github', repo: 'o/r', number: 1 }
    }),
    nowIso: () => AT
  }
  const summary = await evaluateStageGate(run, stage, stageState, members, ports)
  stageState.gateResults.push(...summary.results)
  const results = summary.results.map((result) =>
    gateCheckResult({
      ...bindings,
      runId: run.runId,
      stage,
      stageState,
      result,
      observed: { before: state, after: state }
    })
  )
  const expectation = (
    current: Partial<Parameters<typeof gateCheckExpectation>[0]> = {}
  ): CheckExpectation =>
    gateCheckExpectation({
      ...bindings,
      stage,
      stageState,
      authorSessionIds: run.authorSessionIds,
      member: members[0]!,
      observed: state,
      ...current
    })
  const assess = (current: Partial<Parameters<typeof gateCheckExpectation>[0]> = {}) =>
    assessCheckResult(results[0], expectation(current))
  return { summary, results, result: results[0]!, stageState, expectation, assess }
}

const applies = { applicability: 'applies', reasons: [] }
const stale = (...reasons: string[]) => ({ applicability: 'stale', reasons })

describe('a Pipeline gate result as a shared check result', () => {
  it('produces the value the harness-neutral consumer is tested with', async () => {
    const { summary, result, assess } = await runGate()

    expect(summary.outcome).toBe('passed')
    expect(result).toEqual(PIPELINE_GATE_RESULT)
    expect(assess()).toEqual(applies)
    expect(JSON.stringify(result)).not.toMatch(/hunter2|secret-output/)
  })

  it('stops certifying when one bound input changes', async () => {
    const { assess } = await runGate()

    expect(assess({ stage: stageWith({ gate: { ...evidence, command: 'pnpm lint' } }) })).toEqual(
      stale('test_changed', 'config_changed')
    )
    expect(assess({ stage: stageWith({ gate: { ...evidence, timeoutSeconds: 30 } }) })).toEqual(
      stale('config_changed')
    )
    expect(assess({ member: scopeMember('web') })).toEqual({
      applicability: 'not-certifying',
      reasons: ['member_mismatch']
    })
    expect(assess({ grant: { id: 'lease-1', revision: '2' } })).toEqual(stale('grant_changed'))
    expect(assess({ grant: null })).toEqual(stale('grant_changed'))
    expect(assess({ environment: 'snapshot:other' })).toEqual(stale('environment_changed'))
    expect(assess({ observed: git(NEXT_HEAD) })).toEqual(stale('input_changed'))
    expect(assess({ observed: git(HEAD, true) })).toEqual({
      applicability: 'unavailable',
      reasons: ['current_input_unavailable', 'dirty_content_unknown']
    })
  })

  it('stops certifying when the locked test changes', async () => {
    const stage = stageWith({ gate: { kind: 'evidence', check: 'fails-at-base-passes-now' } })
    const lockedTest = {
      memberKey: 'service',
      hostId: 'local',
      command: 'pnpm test repro',
      testFilePath: 'repro.test.ts',
      commitOid: 'c'.repeat(40),
      contentsSha256: '1'.repeat(64),
      contents: 'test'
    }
    const stageState = { ...createInitialStageState(stage), lockedTest }
    const { assess } = await runGate({ stage, stageState })

    expect(assess()).toEqual(applies)
    expect(
      assess({
        stageState: {
          ...stageState,
          lockedTest: { ...lockedTest, contentsSha256: '2'.repeat(64) }
        }
      })
    ).toEqual(stale('test_changed'))
  })

  it("stops certifying when the member's own test command or folder changes", async () => {
    const stage = stageWith({ gate: { kind: 'evidence', check: 'tests-pass' } })
    const chosen = {
      status: 'resolved' as const,
      command: 'pytest',
      cwd: 'services/api',
      source: 'override' as const,
      evidence: null
    }
    const stageState = { ...createInitialStageState(stage), testCommands: { service: chosen } }
    const { summary, assess } = await runGate({ stage, stageState })

    expect(summary.results).toMatchObject([{ command: 'pytest', cwd: 'services/api' }])
    expect(assess()).toEqual(applies)
    for (const changed of [{ cwd: null }, { command: 'uv run pytest' }]) {
      expect(
        assess({
          stageState: { ...stageState, testCommands: { service: { ...chosen, ...changed } } }
        })
      ).toEqual(stale('test_changed'))
    }
  })

  it("keeps a member's pass when another member fails, until its own check runs again", async () => {
    const web = scopeMember('web')
    const { summary, stageState, assess } = await runGate({
      members: [member, web],
      failing: web.workspaceId
    })
    stageState.attempts += 1

    expect(summary.outcome).toBe('failed')
    expect(assess()).toEqual(applies)

    await runGate({ stageState })
    expect(assess()).toEqual(stale('attempt_superseded'))
  })

  it('never records a dirty worktree as its clean commit', async () => {
    const { summary, result, assess } = await runGate({ state: git(HEAD, true) })

    expect(summary.outcome).toBe('passed')
    expect(result.input).toEqual({ kind: 'unavailable', reason: 'dirty_content_unknown' })
    expect(assess({ observed: git(HEAD) }).applicability).toBe('unavailable')
  })

  it('keeps a remote member certified across a reconnect', async () => {
    const remote = scopeMember('service', { hostId: 'ssh:build-box', remote: true })
    const { result, stageState, assess } = await runGate({ members: [remote] })
    const reconnected = scopeMember('service', {
      hostId: 'ssh:build-box',
      remote: true,
      workspaceId: 'worktree:reopened'
    })

    expect(result.member).toEqual({ key: 'service', host: 'ssh:build-box' })
    expect(assess({ member: reconnected, stageState: structuredClone(stageState) })).toEqual(
      applies
    )
    expect(assess({ member }).reasons).toEqual(['member_mismatch'])
  })

  it.each(['peer_unsupported', 'scope_denied'] as const)(
    'records %s as unavailable and certifies nothing with it',
    async (reason) => {
      const passed = await runGate()
      const { result, assess } = await runGate({ unavailable: reason })
      const unreadable: ExecutionSnapshotStateResult = { state: 'unavailable', reason }

      expect(result).toMatchObject({ status: 'unavailable', input: { reason } })
      expect(assess().applicability).toBe('unavailable')
      expect(passed.assess({ observed: unreadable })).toEqual({
        applicability: 'unavailable',
        reasons: ['current_input_unavailable', reason]
      })
    }
  )

  it('invents no commit for a folder member', async () => {
    const folder = scopeMember('notes', {
      kind: 'folder',
      workspaceId: 'folder:notes',
      repoId: null
    })
    const { result, assess } = await runGate({
      members: [folder],
      state: { state: 'folder', activeSessions: 0 }
    })

    expect(result.input).toEqual({ kind: 'unavailable', reason: 'folder_manifest_unknown' })
    expect(assess()).toEqual({
      applicability: 'unavailable',
      reasons: [
        'recorded_input_unavailable',
        'folder_manifest_unknown',
        'current_input_unavailable',
        'folder_manifest_unknown'
      ]
    })
  })

  it('never certifies an open pull request, whose state no binding carries', async () => {
    const stage = stageWith({ gate: { kind: 'evidence', check: 'draft-pr-open' } })
    const open = await runGate({ stage })
    const closed = await runGate({ stage, review: 'closed' })

    expect(open.summary.outcome).toBe('passed')
    expect(closed.summary.outcome).toBe('failed')
    expect(assessCheckResult(open.result, closed.expectation())).toEqual({
      applicability: 'unavailable',
      reasons: [
        'recorded_input_unavailable',
        'review_state_unbound',
        'current_input_unavailable',
        'review_state_unbound'
      ]
    })
  })

  it('links an open review the way its provider writes it', async () => {
    const stage = stageWith({ gate: { kind: 'evidence', check: 'draft-pr-open' } })

    expect((await runGate({ stage })).summary.prUrl).toBe('https://github.com/o/r/pull/1')
    expect((await runGate({ stage, provider: 'gitlab' })).summary.prUrl).toBe(
      'https://gitlab.com/o/r/-/merge_requests/1'
    )
  })

  it('binds a review to its definition and round', async () => {
    const stage = reviewStage()
    const stageState = { ...createInitialStageState(stage), verdicts: [verdict()] }
    const { assess } = await runGate({ stage, stageState })

    expect(assess()).toEqual(applies)
    for (const changed of [{ prompt: 'Review spelling' }, { skill: 'audit' }, { model: 'haiku' }]) {
      expect(assess({ stage: reviewStage(changed) })).toEqual(stale('test_changed'))
    }
    expect(assess({ stageState: { ...stageState, round: 1 } })).toEqual(stale('config_changed'))
    expect(assess({ observed: git(NEXT_HEAD) })).toEqual(stale('input_changed'))
  })

  it('stops an earlier review pass once a later verdict in the same attempt fails', async () => {
    const stage = reviewStage()
    const stageState = { ...createInitialStageState(stage), verdicts: [verdict()] }
    const passed = await runGate({ stage, stageState })
    stageState.verdicts.push(
      verdict({ status: 'fail', summary: 'Found a hole.', at: '2026-12-24T11:00:00.000Z' })
    )

    expect(passed.assess()).toEqual(stale('config_changed'))
    const failed = await runGate({ stage, stageState })
    expect(failed.assess()).toEqual({
      applicability: 'not-certifying',
      reasons: ['status_failed', 'reviewer_rejected']
    })
  })

  it('stops an earlier review pass once its reviewer counts as an author', async () => {
    const stage = reviewStage()
    const stageState = { ...createInitialStageState(stage), verdicts: [verdict()] }
    const { assess } = await runGate({ stage, stageState })

    expect(assess({ authorSessionIds: ['reviewer-session'] })).toEqual(stale('config_changed'))
  })

  it('never certifies a review record that does not say which verdict it read', async () => {
    const stage = reviewStage()
    const stageState = { ...createInitialStageState(stage), verdicts: [verdict()] }
    const { summary, expectation } = await runGate({ stage, stageState })
    const { reviewVerdictDigest: _dropped, ...older } = summary.results[0]!
    const result = gateCheckResult({
      ...bindings,
      runId: run.runId,
      stage,
      stageState,
      result: older,
      observed: { before: git(HEAD), after: git(HEAD) }
    })

    expect(assessCheckResult(result, expectation())).toEqual({
      applicability: 'unavailable',
      reasons: ['config_unknown']
    })
  })

  it('never passes a relayed review, which the engine sends to the owner', async () => {
    const stage = reviewStage()
    const stageState = {
      ...createInitialStageState(stage),
      verdicts: [verdict({ relayed: true })]
    }
    const { summary, assess } = await runGate({ stage, stageState })

    expect(summary.outcome).toBe('needs-approval')
    expect(assess()).toEqual({
      applicability: 'unavailable',
      reasons: ['status_unavailable', 'reviewer_pass_relayed']
    })
  })

  it('keeps a waived check distinct from a verified pass', async () => {
    const { summary, stageState } = await runGate()
    const waived = gateCheckResult({
      ...bindings,
      runId: run.runId,
      stage: testsPass,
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

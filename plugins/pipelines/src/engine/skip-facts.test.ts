import type { ExecutionSnapshotRunRequest, ExecutionSnapshotRunResult } from '@quirky/plugin-sdk'
import { describe, expect, it } from 'vitest'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { evaluateSkipCondition } from './skip-evaluator'
import {
  createSkipFactCollector,
  isSafeSkipBaseRef,
  parseGitDiffNumstat,
  type SkipFactCollector
} from './skip-facts'
import { createInitialStagesMap, type PipelineRunRecord } from './run-state'

function makeStage(overrides: Partial<PipelineStage> & { id: string }): PipelineStage {
  return {
    name: overrides.id,
    skill: null,
    prompt: null,
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'approval' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: {
      softMinutes: 30,
      hardMinutes: 60,
      idleMinutes: 10,
      noProgressMinutes: 20,
      relaunches: 2
    },
    ...overrides
  }
}

function makeMember(overrides: Partial<ScopeMember> & { memberKey: string }): ScopeMember {
  return {
    workspaceId: `worktree:${overrides.memberKey}`,
    hostId: 'local',
    repoId: 'repo-1',
    label: overrides.memberKey,
    kind: 'git',
    ownership: 'owned',
    remote: false,
    ...overrides
  }
}

function makeRun(stages: PipelineStage[]): PipelineRunRecord {
  const definition = { id: 'test', name: 'Test', description: '', defaultFor: [], stages }
  return {
    projectKey: 'project:p1',
    runId: 'run-1',
    scopeId: 'ws-1',
    pipelineId: 'test',
    pipelineName: 'Test',
    definitionRevision: 1,
    definitionDigest: 'd'.repeat(64),
    definition,
    oneOff: null,
    status: 'running',
    currentStageId: stages[0]?.id ?? null,
    revision: 3,
    scopeEpoch: 1,
    membershipRevision: 1,
    lease: {
      leaseId: 'lease-1',
      token: 'token-1',
      scopeId: 'ws-1',
      lifecycleEpoch: 1,
      membershipRevision: 1,
      restricted: false,
      expiresAt: 9999999999999
    },
    stages: createInitialStagesMap(definition),
    authorSessionIds: [],
    authorFamiliesByMember: {},
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    startedAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    finishedAt: null,
    archivedAt: null
  }
}

type FakeGateOptions = {
  numstat?: string
  changedFiles?: string
  shellExitCode?: number | null
  sourceChanged?: boolean
  timedOut?: boolean
  baseRef?: string | null
  withInspect?: boolean
}

function withSkipCount(stdout: string): string {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0)
  return `${stdout}__QUIRKY_SKIP_LINES__ ${lines.length}\n`
}

function makeGates(options: FakeGateOptions = {}): {
  gates: GateExecutionPorts
  requests: ExecutionSnapshotRunRequest[]
} {
  const requests: ExecutionSnapshotRunRequest[] = []
  const completed = (stdout: string, exitCode: number | null = 0): ExecutionSnapshotRunResult => ({
    status: 'completed',
    exitCode,
    timedOut: options.timedOut ?? false,
    stdout,
    stderr: '',
    headBefore: 'a'.repeat(40),
    headAfter: 'a'.repeat(40),
    sourceChanged: options.sourceChanged ?? false,
    durationMs: 5
  })
  const gates: GateExecutionPorts = {
    supportsScopeReads: true,
    supportsScopeExecution: true,
    readWorkspaceState: async () => ({
      state: 'git',
      headOid: 'a'.repeat(40),
      dirty: false,
      dirtyPaths: [],
      branch: 'feat/test',
      activeSessions: 0
    }),
    runSnapshot: async (request) => {
      requests.push(request)
      if (request.command.includes('--numstat')) {
        return completed(withSkipCount(options.numstat ?? '2\t3\tsrc/a.ts\n'))
      }
      if (request.command.includes('--name-only')) {
        return completed(withSkipCount(options.changedFiles ?? 'docs/a.md\ndocs/b.md\n'))
      }
      return completed('', options.shellExitCode ?? 0)
    },
    inspectRepository:
      options.withInspect === false
        ? undefined
        : async () =>
            options.baseRef === null
              ? { state: 'missing' }
              : { state: 'base', baseRef: options.baseRef ?? 'main' }
  }
  return { gates, requests }
}

function collectorFor(
  run: PipelineRunRecord,
  members: ScopeMember[],
  gates: GateExecutionPorts,
  baseRefByMember?: Record<string, string>
): SkipFactCollector {
  return createSkipFactCollector({
    run,
    members,
    gates,
    operationSalt: 'test-salt',
    ...(baseRefByMember ? { baseRefByMember } : {})
  })
}

describe('skip fact collector', () => {
  it('met diff-lines-lt from the host numstat, and never evaluates a required stage', async () => {
    const stage = makeStage({
      id: 'cleanup',
      skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
    })
    const run = makeRun([stage])
    const { gates, requests } = makeGates({ numstat: '2\t3\tsrc/a.ts\n' })
    const collector = collectorFor(run, [makeMember({ memberKey: 'repo-a' })], gates)
    await expect(collector.evaluateStage(stage)).resolves.toEqual({
      met: true,
      reason: 'diff under 20 lines (5)'
    })
    expect(requests.filter((request) => request.command.includes('--numstat'))).toHaveLength(1)

    const required = makeStage({
      id: 'required-stage',
      required: true,
      skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
    })
    const requiredRun = makeRun([required])
    const requiredGates = makeGates({})
    const requiredCollector = collectorFor(
      requiredRun,
      [makeMember({ memberKey: 'repo-a' })],
      requiredGates.gates
    )
    await expect(requiredCollector.evaluateStage(required)).resolves.toBeNull()
    expect(requiredGates.requests).toHaveLength(0)
  })

  it('does not skip when the diff reaches the threshold', async () => {
    const stage = makeStage({
      id: 'cleanup',
      skipConditions: [{ kind: 'diff-lines-lt', lines: 5 }]
    })
    const run = makeRun([stage])
    const { gates } = makeGates({ numstat: '2\t3\tsrc/a.ts\n' })
    await expect(
      collectorFor(run, [makeMember({ memberKey: 'repo-a' })], gates).evaluateStage(stage)
    ).resolves.toBeNull()
  })

  it('treats a folder-only scope as having no Git facts, and still meets workspace-kind', async () => {
    const folder = makeMember({
      memberKey: 'plain',
      kind: 'folder',
      workspaceId: 'folder:f1',
      repoId: null
    })
    const run = makeRun([
      makeStage({ id: 'a', skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }] }),
      makeStage({ id: 'b', skipConditions: [{ kind: 'workspace-kind', value: 'folder' }] })
    ])
    const { gates, requests } = makeGates({})
    const collector = collectorFor(run, [folder], gates)
    await expect(collector.evaluateStage(run.definition.stages[0]!)).resolves.toBeNull()
    await expect(collector.evaluateStage(run.definition.stages[1]!)).resolves.toEqual({
      met: true,
      reason: 'workspace uses folder members'
    })
    expect(requests).toHaveLength(0)
  })

  it('computes the Git diff in a mixed folder and Git scope', async () => {
    const stage = makeStage({
      id: 'cleanup',
      skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
    })
    const run = makeRun([stage])
    const members = [
      makeMember({ memberKey: 'plain', kind: 'folder', workspaceId: 'folder:f1', repoId: null }),
      makeMember({ memberKey: 'repo-a' })
    ]
    const { gates } = makeGates({ numstat: '1\t1\tsrc/a.ts\n' })
    await expect(collectorFor(run, members, gates).evaluateStage(stage)).resolves.toEqual({
      met: true,
      reason: 'diff under 20 lines (2)'
    })
  })

  it('fails closed for a remote Git member instead of guessing its diff', async () => {
    const stage = makeStage({
      id: 'cleanup',
      skipConditions: [
        { kind: 'diff-lines-lt', lines: 20 },
        { kind: 'changed-files-match', glob: 'docs/**' }
      ]
    })
    const run = makeRun([stage])
    const remote = makeMember({ memberKey: 'svc', hostId: 'ssh:build-box', remote: true })
    const { gates, requests } = makeGates({})
    await expect(collectorFor(run, [remote], gates).evaluateStage(stage)).resolves.toBeNull()
    expect(requests).toHaveLength(0)
  })

  it('matches changed files with native glob semantics, including a root-level match', async () => {
    const stage = makeStage({
      id: 'docs-only',
      skipConditions: [{ kind: 'changed-files-match', glob: '**/*.md' }]
    })
    const run = makeRun([stage])
    const members = [makeMember({ memberKey: 'repo-a' })]
    const { gates } = makeGates({ changedFiles: 'README.md\ndocs/guide.md\n' })
    await expect(collectorFor(run, members, gates).evaluateStage(stage)).resolves.toEqual({
      met: true,
      reason: 'changed files match **/*.md'
    })

    const outside = makeGates({ changedFiles: 'README.md\nsrc/a.ts\n' })
    await expect(collectorFor(run, members, outside.gates).evaluateStage(stage)).resolves.toBeNull()
  })

  it('runs a shell condition in the first local Git snapshot with the members env', async () => {
    const stage = makeStage({
      id: 'maybe',
      skipConditions: [{ kind: 'shell', command: 'test -f marker' }]
    })
    const run = makeRun([stage])
    const { gates, requests } = makeGates({ shellExitCode: 0 })
    await expect(
      collectorFor(run, [makeMember({ memberKey: 'repo-a' })], gates).evaluateStage(stage)
    ).resolves.toEqual({ met: true, reason: 'skip shell command exited 0' })
    const shellRequest = requests.find((request) => request.command === 'test -f marker')
    expect(shellRequest?.env?.QUIRKY_PIPELINE_MEMBERS).toBe('worktree:repo-a')

    const failing = makeGates({ shellExitCode: 1 })
    await expect(
      collectorFor(run, [makeMember({ memberKey: 'repo-a' })], failing.gates).evaluateStage(stage)
    ).resolves.toBeNull()
  })

  it('does not run a shell condition when no local Git snapshot exists', async () => {
    const stage = makeStage({
      id: 'maybe',
      skipConditions: [{ kind: 'shell', command: 'test -f marker' }]
    })
    const run = makeRun([stage])
    const folder = makeMember({
      memberKey: 'plain',
      kind: 'folder',
      workspaceId: 'folder:f1',
      repoId: null
    })
    const { gates, requests } = makeGates({ shellExitCode: 0 })
    await expect(collectorFor(run, [folder], gates).evaluateStage(stage)).resolves.toBeNull()
    expect(requests).toHaveLength(0)
  })

  it('short-circuits at the first met condition and caches Git facts across stages', async () => {
    const first = makeStage({
      id: 'first',
      skipConditions: [
        { kind: 'diff-lines-lt', lines: 20 },
        { kind: 'shell', command: 'test -f marker' }
      ]
    })
    const second = makeStage({
      id: 'second',
      skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
    })
    const run = makeRun([first, second])
    const { gates, requests } = makeGates({ shellExitCode: 0 })
    const collector = collectorFor(run, [makeMember({ memberKey: 'repo-a' })], gates)
    await collector.evaluateStage(first)
    await collector.evaluateStage(second)
    expect(requests.filter((request) => request.command.includes('--numstat'))).toHaveLength(1)
    expect(requests.filter((request) => request.command === 'test -f marker')).toHaveLength(0)
  })

  it('discards facts when the source changed, the read timed out, or output is malformed', async () => {
    const stage = makeStage({
      id: 'cleanup',
      skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
    })
    const run = makeRun([stage])
    const members = [makeMember({ memberKey: 'repo-a' })]
    for (const options of [
      { sourceChanged: true },
      { timedOut: true },
      { numstat: 'all tests passed\n' },
      { withInspect: false },
      { baseRef: null }
    ] satisfies FakeGateOptions[]) {
      const { gates } = makeGates(options)
      await expect(collectorFor(run, members, gates).evaluateStage(stage)).resolves.toBeNull()
    }
  })

  it('refuses an unsafe host base ref and honors an explicit base override', async () => {
    const stage = makeStage({
      id: 'cleanup',
      skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
    })
    const run = makeRun([stage])
    const members = [makeMember({ memberKey: 'repo-a' })]
    const unsafe = makeGates({ baseRef: 'main; rm -rf /' })
    await expect(collectorFor(run, members, unsafe.gates).evaluateStage(stage)).resolves.toBeNull()
    expect(unsafe.requests).toHaveLength(0)

    const explicit = makeGates({ baseRef: 'main' })
    await collectorFor(run, members, explicit.gates, { 'repo-a': 'develop' }).evaluateStage(stage)
    expect(explicit.requests[0]?.command).toContain("'develop...HEAD'")
  })

  it('counts binary numstat entries as zero lines', async () => {
    const stage = makeStage({
      id: 'cleanup',
      skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
    })
    const run = makeRun([stage])
    const { gates } = makeGates({ numstat: '-\t-\tassets/logo.png\n1\t1\tsrc/a.ts\n' })
    await expect(
      collectorFor(run, [makeMember({ memberKey: 'repo-a' })], gates).evaluateStage(stage)
    ).resolves.toEqual({ met: true, reason: 'diff under 20 lines (2)' })
  })
})

describe('skip condition evaluation', () => {
  it('keeps the legacy any-folder denial when folder facts are not split', () => {
    expect(
      evaluateSkipCondition(
        { kind: 'diff-lines-lt', lines: 20 },
        { diffLines: 5, changedFiles: null, hasFolderMember: true }
      )
    ).toEqual({ met: false, reason: 'diff line count unavailable' })
    expect(
      evaluateSkipCondition(
        { kind: 'diff-lines-lt', lines: 20 },
        { diffLines: 5, changedFiles: null, hasFolderMember: true, hasFolderOnly: false }
      ).met
    ).toBe(true)
  })

  it('parses numstat strictly and validates base refs', () => {
    expect(parseGitDiffNumstat('__QUIRKY_SKIP_LINES__ 0\n')).toBe(0)
    expect(parseGitDiffNumstat('3\t4\ta.ts\n__QUIRKY_SKIP_LINES__ 1\n')).toBe(7)
    expect(parseGitDiffNumstat('3\t4\ta.ts\n')).toBeNull()
    expect(parseGitDiffNumstat('3\t4\ta.ts\n__QUIRKY_SKIP_LINES__ 2\n')).toBeNull()
    expect(parseGitDiffNumstat('garbage\n__QUIRKY_SKIP_LINES__ 1\n')).toBeNull()
    expect(parseGitDiffNumstat('1\tx\ta.ts\n__QUIRKY_SKIP_LINES__ 1\n')).toBeNull()
    expect(isSafeSkipBaseRef('feature/x-1.2')).toBe(true)
    expect(isSafeSkipBaseRef('a'.repeat(40))).toBe(true)
    expect(isSafeSkipBaseRef('a..b')).toBe(false)
    expect(isSafeSkipBaseRef('a//b')).toBe(false)
    expect(isSafeSkipBaseRef('-lead')).toBe(false)
    expect(isSafeSkipBaseRef('main.lock')).toBe(false)
    expect(isSafeSkipBaseRef('bad;cmd')).toBe(false)
  })
})

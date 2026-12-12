import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import { runCheckStep } from './pipeline-gate-checks'
import {
  authorizeRepoGateOverride,
  resolveEffectiveGate,
  verifyRepoGateOverride
} from './pipeline-gate-repo-overrides'
import {
  PipelineStore,
  pipelineGateOverridesPathForWorkspaceDir,
  withRepoGateOverrides
} from './pipeline-store'
import type {
  MemberGateCheckResult,
  PipelineGateOverridesByStage,
  PipelineGateRepoOverride
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import {
  bugFixDefinition,
  createHarness,
  makeStage,
  MEMBER_API,
  MEMBER_FOLDER,
  MEMBER_WEB,
  ORCH_CALLER,
  USER_CALLER
} from './pipeline-test-harness'

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('WorkstreamPipelines gates, changed members, folder, and remote', () => {
  it('SC-10, SC-11 & mixed applicable-failed + not-applicable: evidence gate attempts, check errors, folder/peer degradation', async () => {
    const folderMember: Member = {
      hostId: 'local',
      workspaceKey: MEMBER_FOLDER,
      ownership: 'owned',
      repoIdentity: null,
      branch: null,
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'user'
    }
    const apiMember: Member = {
      hostId: 'local',
      workspaceKey: MEMBER_API,
      ownership: 'owned',
      repoIdentity: 'repo-api',
      branch: 'you/qrk-91',
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'user'
    }
    const h = createHarness({ members: [apiMember, folderMember], liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'draft-pr' },
      USER_CALLER
    )

    // 1. commit-first / member-busy do NOT consume attempts
    h.setGateHandler(async () => [
      {
        memberKey: MEMBER_API,
        hostId: 'local',
        status: 'commit-first',
        summary: 'dirty',
        outputTail: null
      },
      {
        memberKey: MEMBER_FOLDER,
        hostId: 'local',
        status: 'not-applicable',
        reason: 'folder-workspace',
        summary: 'folder',
        outputTail: null
      }
    ])
    const rCommitFirst = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(rCommitFirst.outcome).toBe('gate-failed')
    expect(h.getWorkstream().pipelineRun?.stages['draft-pr']?.attempts).toBe(0)

    // 2. Mixed applicable-failed + not-applicable -> fails gate WITHOUT filing degraded approval
    h.setGateHandler(async () => [
      {
        memberKey: MEMBER_API,
        hostId: 'local',
        status: 'failed',
        summary: 'no PR',
        outputTail: null
      },
      {
        memberKey: MEMBER_FOLDER,
        hostId: 'local',
        status: 'not-applicable',
        reason: 'folder-workspace',
        summary: 'folder',
        outputTail: null
      }
    ])
    const rMixedFail = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(rMixedFail.outcome).toBe('gate-failed')
    if (rMixedFail.outcome !== 'gate-failed') {
      throw new Error('expected gate-failed')
    }
    expect(rMixedFail.decision).toBeUndefined()
    expect(h.getWorkstream().pipelineRun?.stages['draft-pr']?.attempts).toBe(1)
    expect(h.getWorkstream().decisions?.some((d) => d.stage?.kind === 'stage-approval')).toBe(false)

    // 3. Three check-errors in a row file check-errors decision without incrementing attempts
    h.setGateHandler(async () => [
      {
        memberKey: MEMBER_API,
        hostId: 'local',
        status: 'check-error',
        summary: 'gh cli broke',
        outputTail: null
      },
      {
        memberKey: MEMBER_FOLDER,
        hostId: 'local',
        status: 'not-applicable',
        reason: 'folder-workspace',
        summary: 'folder',
        outputTail: null
      }
    ])
    await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    const rThirdErr = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(rThirdErr.outcome).toBe('gate-failed')
    if (rThirdErr.outcome !== 'gate-failed') {
      throw new Error('expected gate-failed')
    }
    expect(rThirdErr.decision?.stage?.kind).toBe('check-errors')
    expect(h.getWorkstream().pipelineRun?.stages['draft-pr']?.attempts).toBe(1)

    await h.decisions.answer(
      { id: 'ws_1', decisionId: rThirdErr.decision!.id, optionId: 'retry' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.stages['draft-pr']?.consecutiveCheckErrors).toBe(0)

    // 4. All applicable passed + folder not-applicable -> files ONE degraded stage-approval
    h.setGateHandler(async () => [
      {
        memberKey: MEMBER_API,
        hostId: 'local',
        status: 'passed',
        summary: 'PR open',
        outputTail: null
      },
      {
        memberKey: MEMBER_FOLDER,
        hostId: 'local',
        status: 'not-applicable',
        reason: 'folder-workspace',
        summary: 'folder',
        outputTail: null
      }
    ])
    const rDegraded = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(rDegraded.outcome).toBe('needs-decision')
    if (rDegraded.outcome !== 'needs-decision') {
      throw new Error('expected needs-decision')
    }
    expect(rDegraded.decision.stage?.degradedFrom).toEqual(['folder'])

    await h.decisions.answer(
      { id: 'ws_1', decisionId: rDegraded.decision.id, optionId: 'approve' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.status).toBe('completed')
  })

  it('handles relayed remote check verdicts, mixed no-progress, relaunches, gate lease, and single-flight advance', async () => {
    const remoteMember: Member = {
      hostId: 'runtime:devbox',
      workspaceKey: MEMBER_WEB,
      ownership: 'owned',
      repoIdentity: 'repo-web',
      branch: 'you/qrk-91',
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'orchestrator'
    }
    const h = createHarness({
      members: [remoteMember],
      enabledAgents: [
        { agent: 'claude', defaultModel: 'claude-sonnet-4-5', isStructuredNativeChat: true },
        { agent: 'codex', defaultModel: 'gpt-5-codex', isStructuredNativeChat: true },
        { agent: 'gemini', defaultModel: 'gemini-2.5-pro', isStructuredNativeChat: true }
      ]
    })
    cleanups.push(h.cleanup)
    h.peerStates.set(MEMBER_WEB, { head: 'web_head_1', treeFingerprint: 'web_fp_1', diffLines: 30 })

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)

    // Launch remote check session (surface = terminal)
    const remoteCheck = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_WEB, brief: 'remote check' },
      ORCH_CALLER
    )
    expect(remoteCheck.ok).toBe(true)
    if (!remoteCheck.ok) {
      throw new Error('expected ok')
    }
    expect(remoteCheck.binding.surface).toBe('terminal')

    // Remote check session itself CANNOT record local verdict
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'ok', findingKeys: [] },
        { agentSessionId: remoteCheck.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    // Orchestrator relays remote fail -> unlocks fix
    await h.pipelines.recordVerdict(
      'ws_1',
      {
        verdict: 'fail',
        summary: 'missing test',
        findingKeys: ['Missing-Test'],
        relayedFrom: remoteCheck.binding.sessionId
      },
      ORCH_CALLER
    )
    const fixSession = await h.pipelines.launchSession(
      'ws_1',
      { role: 'fix', memberWorkspaceKey: MEMBER_WEB, brief: 'fix' },
      ORCH_CALLER
    )
    expect(fixSession.ok).toBe(true)
    h.peerStates.set(MEMBER_WEB, {
      head: 'web_head_1',
      treeFingerprint: 'web_fp_1b',
      diffLines: 30
    })

    // Round 2: remote check relays SAME finding -> stops early (no-progress) before fix!
    const remoteCheck2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_WEB, brief: 'remote check 2' },
      ORCH_CALLER
    )
    if (!remoteCheck2.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      {
        verdict: 'fail',
        summary: 'still missing test',
        findingKeys: [' missing-test '],
        relayedFrom: remoteCheck2.binding.sessionId
      },
      ORCH_CALLER
    )
    const noProgCap = h.getWorkstream().decisions?.find((d) => d.stage?.kind === 'round-cap')
    expect(noProgCap).toBeDefined()
    expect(
      h.signals.some(
        (s) => s.signal.kind === 'stage-rounds-ended' && s.signal.summary.includes('no-progress')
      )
    ).toBe(true)

    // Allow more rounds, simulate code change on remote, then relay remote PASS -> degrades reviewer gate to stage-approval!
    await h.decisions.answer(
      { id: 'ws_1', decisionId: noProgCap!.id, optionId: 'more-rounds' },
      { agentSessionId: null }
    )
    h.peerStates.set(MEMBER_WEB, { head: 'web_head_1', treeFingerprint: 'web_fp_2', diffLines: 30 })
    const remoteCheck3 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_WEB, brief: 'remote check 3' },
      ORCH_CALLER
    )
    if (!remoteCheck3.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      {
        verdict: 'pass',
        summary: 'All clear on devbox',
        findingKeys: [],
        relayedFrom: remoteCheck3.binding.sessionId
      },
      ORCH_CALLER
    )
    const advRes = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(advRes.outcome).toBe('needs-decision')
    if (advRes.outcome !== 'needs-decision') {
      throw new Error('expected needs-decision')
    }
    expect(advRes.decision.stage?.degradedFrom).toEqual(['remote-check'])
    expect(advRes.decision.question).toContain('All clear on devbox')

    // Gate lease held -> launchSession refuses with member_gate_running
    const release = h.lease.tryAcquire(MEMBER_WEB)!
    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'work', memberWorkspaceKey: MEMBER_WEB, brief: 'blocked' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'member_gate_running' })
    release()

    // Single-flight advance check
    await h.decisions.answer(
      { id: 'ws_1', decisionId: advRes.decision.id, optionId: 'approve' },
      { agentSessionId: null }
    )
    let resolveGate!: (results: MemberGateCheckResult[]) => void
    const gateGate = new Promise<MemberGateCheckResult[]>((r) => {
      resolveGate = r
    })
    h.setGateHandler(() => gateGate)
    const firstAdvance = h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    await expect(h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)).rejects.toMatchObject({
      reason: 'stage_gate_in_progress'
    })
    resolveGate([
      {
        memberKey: MEMBER_WEB,
        hostId: 'runtime:devbox',
        status: 'passed',
        summary: 'ok',
        outputTail: null
      }
    ])
    expect((await firstAdvance).outcome).toBe('passed')
  })

  it('S1: runs evidence gate only on changed members and skips unchanged members', async () => {
    const apiMember: Member = {
      hostId: 'local',
      workspaceKey: MEMBER_API,
      ownership: 'owned',
      repoIdentity: 'repo-api',
      branch: 'you/qrk-91',
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'user'
    }
    const docsMember: Member = {
      hostId: 'local',
      workspaceKey: MEMBER_WEB,
      ownership: 'owned',
      repoIdentity: 'repo-web',
      branch: 'you/qrk-91',
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'user'
    }
    const h = createHarness({ members: [apiMember, docsMember], liaisonEnabled: false })
    cleanups.push(h.cleanup)

    h.diffNumstats.set(h.apiDir, 25)
    h.changedFilesMap.set(h.apiDir, ['src/index.ts'])
    h.gitDirty.set(h.apiDir, false)
    h.diffNumstats.set(h.webDir, 0)
    h.changedFilesMap.set(h.webDir, [])
    h.gitDirty.set(h.webDir, false)

    const checkedMemberKeys: string[][] = []
    h.setGateHandler(async ({ members }) => {
      checkedMemberKeys.push(members.map((m) => m.workspaceKey))
      return members.map((m) => ({
        memberKey: m.workspaceKey,
        hostId: m.hostId,
        status: 'passed',
        summary: 'ok',
        outputTail: null
      }))
    })

    await h.pipelines.apply(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'draft-pr' },
      USER_CALLER
    )
    const res = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(res.outcome).toBe('passed')
    expect(checkedMemberKeys).toEqual([[MEMBER_API]])
  })

  it('S1 & X7: includes unresolvable/unreadable members in runGate and returns [] when all inspected git members are unchanged', async () => {
    const apiMember: Member = {
      hostId: 'local',
      workspaceKey: MEMBER_API,
      ownership: 'owned',
      repoIdentity: 'repo-api',
      branch: 'you/qrk-91',
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'user'
    }
    const webMember: Member = {
      hostId: 'local',
      workspaceKey: MEMBER_WEB,
      ownership: 'owned',
      repoIdentity: 'repo-web',
      branch: 'you/qrk-91',
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'user'
    }
    const remoteMember: Member = {
      hostId: 'runtime:devbox',
      workspaceKey: 'worktree:wt-remote',
      ownership: 'owned',
      repoIdentity: 'repo-remote',
      branch: 'you/qrk-91',
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'user'
    }
    const h = createHarness({
      members: [apiMember, webMember, remoteMember],
      liaisonEnabled: false
    })
    cleanups.push(h.cleanup)

    // X7: apiMember is changed, webMember is unresolvable locally, remoteMember peer read fails -> all 3 passed to runGate
    h.diffNumstats.set(h.apiDir, 25)
    h.changedFilesMap.set(h.apiDir, ['src/index.ts'])
    h.unresolvableWorkspaces.add(MEMBER_WEB)

    const checkedMemberKeys: string[][] = []
    h.setGateHandler(async ({ members }) => {
      checkedMemberKeys.push(members.map((m) => m.workspaceKey))
      return members.map((m) => ({
        memberKey: m.workspaceKey,
        hostId: m.hostId,
        status: 'passed',
        summary: 'ok',
        outputTail: null
      }))
    })

    await h.pipelines.apply(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'draft-pr' },
      USER_CALLER
    )
    await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(checkedMemberKeys).toEqual([[MEMBER_API, MEMBER_WEB, 'worktree:wt-remote']])

    // S1: When all inspected git members are unchanged, selectEvidenceGateMembers returns []
    const hUnchanged = createHarness({ members: [apiMember, webMember], liaisonEnabled: false })
    cleanups.push(hUnchanged.cleanup)
    hUnchanged.diffNumstats.set(hUnchanged.apiDir, 0)
    hUnchanged.changedFilesMap.set(hUnchanged.apiDir, [])
    hUnchanged.gitDirty.set(hUnchanged.apiDir, false)
    hUnchanged.diffNumstats.set(hUnchanged.webDir, 0)
    hUnchanged.changedFilesMap.set(hUnchanged.webDir, [])
    hUnchanged.gitDirty.set(hUnchanged.webDir, false)

    const unchangedChecked: string[][] = []
    hUnchanged.setGateHandler(async ({ members }) => {
      unchangedChecked.push(members.map((m) => m.workspaceKey))
      return []
    })

    await hUnchanged.pipelines.apply(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'draft-pr' },
      USER_CALLER
    )
    const unchangedRes = await hUnchanged.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(unchangedRes.outcome).toBe('passed')
    expect(unchangedChecked).toEqual([[]])

    // C7/X7: when branch-base diff reads return null (unreadable), the member is still included fail-safe
    const hUnreadable = createHarness({ members: [apiMember, webMember], liaisonEnabled: false })
    cleanups.push(hUnreadable.cleanup)
    hUnreadable.diffNumstats.set(hUnreadable.apiDir, 0)
    hUnreadable.changedFilesMap.set(hUnreadable.apiDir, [])
    hUnreadable.gitDirty.set(hUnreadable.apiDir, false)
    hUnreadable.gitDirty.set(hUnreadable.webDir, false)
    const unreadableChecked: string[][] = []
    hUnreadable.setGateHandler(async ({ members }) => {
      unreadableChecked.push(members.map((m) => m.workspaceKey))
      return members.map((m) => ({
        memberKey: m.workspaceKey,
        hostId: m.hostId,
        status: 'passed',
        summary: 'ok',
        outputTail: null
      }))
    })
    await hUnreadable.pipelines.apply(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'draft-pr' },
      USER_CALLER
    )
    await hUnreadable.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(unreadableChecked).toEqual([[MEMBER_WEB]])
  })
})
describe('per-repo pipeline gate overrides (QRK-718)', () => {
  const draftReview: HostedReviewInfo = {
    provider: 'github',
    number: 7,
    title: 'Draft',
    state: 'draft',
    url: 'https://example.invalid/pr/7',
    status: 'success',
    updatedAt: '2026-12-07T09:50:00.000Z',
    mergeable: 'MERGEABLE'
  }
  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'gate-overrides-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    return dir
  }
  function runGateStep(args: {
    workspace:
      | { kind: 'git'; path: string; repoId: string; branch: string | null }
      | { kind: 'folder'; path: string }
    check: 'tests-pass' | 'shell' | 'draft-pr-open' | 'test-fails-now'
    command?: string
    repoGateOverrides?: PipelineGateRepoOverride[]
    review?: HostedReviewInfo | null
  }) {
    const repoId = args.workspace.kind === 'git' ? args.workspace.repoId : null
    const override =
      repoId === null
        ? undefined
        : args.repoGateOverrides?.find((candidate) => candidate.repoId === repoId)
    const effective = resolveEffectiveGate({
      check: args.check,
      command: args.command,
      timeoutSeconds: 10,
      repoId,
      override
    })
    if ('error' in effective) {
      return Promise.resolve({
        memberKey: MEMBER_API,
        hostId: 'local',
        status: 'check-error',
        summary: effective.error,
        outputTail: null
      })
    }
    return runCheckStep({
      deps: { getHostedReviewForBranch: async () => args.review ?? null },
      params: {
        workstreamId: 'ws_1',
        memberKey: MEMBER_API,
        hostId: 'local',
        workspace: args.workspace,
        check: effective.gate.check,
        ...(effective.gate.command !== undefined ? { command: effective.gate.command } : {}),
        timeoutSeconds: effective.gate.timeoutSeconds,
        checkWrittenPaths: []
      },
      tempWorktreePath: null,
      persistOverlay: async () => undefined
    })
  }
  it('runs the authorized override command for the matching repo and keeps the default without one', async () => {
    const dir = makeTempDir()
    const workspace = { kind: 'git', path: dir, repoId: 'repo-api', branch: 'feat/x' } as const
    const withOverride = await runGateStep({
      workspace,
      check: 'tests-pass',
      command: 'exit 3',
      repoGateOverrides: [authorizeRepoGateOverride({ repoId: 'repo-api', command: 'exit 0' })]
    })
    expect(withOverride.status).toBe('passed')
    const withoutOverride = await runGateStep({
      workspace,
      check: 'tests-pass',
      command: 'exit 3'
    })
    expect(withoutOverride.status).toBe('failed')
  })
  it('ignores an override keyed to a different repo', async () => {
    const dir = makeTempDir()
    const result = await runGateStep({
      workspace: { kind: 'git', path: dir, repoId: 'repo-api', branch: 'feat/x' },
      check: 'tests-pass',
      command: 'exit 3',
      repoGateOverrides: [authorizeRepoGateOverride({ repoId: 'repo-other', command: 'exit 0' })]
    })
    expect(result.status).toBe('failed')
  })
  it('refuses a tampered override command without running it', async () => {
    const dir = makeTempDir()
    const authorized = authorizeRepoGateOverride({ repoId: 'repo-api', command: 'exit 0' })
    const result = await runGateStep({
      workspace: { kind: 'git', path: dir, repoId: 'repo-api', branch: 'feat/x' },
      check: 'tests-pass',
      command: 'exit 3',
      repoGateOverrides: [{ ...authorized, command: 'touch PWNED; exit 0' }]
    })
    expect(result.status).toBe('check-error')
    expect(existsSync(join(dir, 'PWNED'))).toBe(false)
  })
  it('does not apply repo overrides to folder workspaces', async () => {
    const dir = makeTempDir()
    const result = await runGateStep({
      workspace: { kind: 'folder', path: dir },
      check: 'shell',
      command: 'exit 3',
      repoGateOverrides: [authorizeRepoGateOverride({ repoId: 'repo-api', command: 'exit 0' })]
    })
    expect(result.status).toBe('failed')
  })
  it('switches to the draft PR check instead of running shell when the override requires CI', async () => {
    const dir = makeTempDir()
    const result = await runGateStep({
      workspace: { kind: 'git', path: dir, repoId: 'repo-api', branch: 'feat/x' },
      check: 'tests-pass',
      command: 'touch PWNED; exit 3',
      repoGateOverrides: [
        authorizeRepoGateOverride({ repoId: 'repo-api', check: 'draft-pr-open' })
      ],
      review: draftReview
    })
    expect(result.status).toBe('passed')
    expect(existsSync(join(dir, 'PWNED'))).toBe(false)
  })
  it('never downgrades a draft PR gate to a repo shell command', async () => {
    const dir = makeTempDir()
    const result = await runGateStep({
      workspace: { kind: 'git', path: dir, repoId: 'repo-api', branch: 'feat/x' },
      check: 'draft-pr-open',
      repoGateOverrides: [
        authorizeRepoGateOverride({ repoId: 'repo-api', command: 'touch PWNED; exit 0' })
      ],
      review: null
    })
    expect(result.status).toBe('failed')
    expect(existsSync(join(dir, 'PWNED'))).toBe(false)
  })
  it('leaves locked-test stages on their handoff-owned path', async () => {
    const dir = makeTempDir()
    const result = await runGateStep({
      workspace: { kind: 'git', path: dir, repoId: 'repo-api', branch: 'feat/x' },
      check: 'test-fails-now',
      command: 'exit 0',
      repoGateOverrides: [authorizeRepoGateOverride({ repoId: 'repo-api', command: 'exit 0' })]
    })
    expect(result.status).toBe('failed')
    expect(result.summary).toContain('must be declared')
  })
  it('loads per-repo overrides from the owner-managed file without cross-repo leakage', async () => {
    const root = makeTempDir()
    const workspaceDir = join(root, 'home', 'workspace')
    mkdirSync(workspaceDir, { recursive: true })
    writeFileSync(
      pipelineGateOverridesPathForWorkspaceDir(workspaceDir),
      [
        'version: 1',
        'repos:',
        '  repo-api:',
        '    stages:',
        '      implement:',
        '        command: pnpm --filter api test',
        '      review:',
        '        check: draft-pr-open',
        '      broken:',
        '        check: test-fails-now',
        '        command: exit 0',
        '  repo-web:',
        '    stages:',
        '      implement:',
        '        command: pnpm --filter web test',
        ''
      ].join('\n'),
      'utf8'
    )
    const store = new PipelineStore(workspaceDir)
    const apiOverrides = await store.gateOverridesForRepo('repo-api')
    expect(Object.keys(apiOverrides).sort()).toEqual(['implement', 'review'])
    expect(apiOverrides.implement?.command).toBe('pnpm --filter api test')
    expect(apiOverrides.implement?.authorization.source).toBe('owner-local-config')
    expect(apiOverrides.implement ? verifyRepoGateOverride(apiOverrides.implement) : false).toBe(
      true
    )
    expect(apiOverrides.review?.check).toBe('draft-pr-open')
    const webOverrides = await store.gateOverridesForRepo('repo-web')
    expect(Object.keys(webOverrides)).toEqual(['implement'])
    expect(webOverrides.implement?.command).toBe('pnpm --filter web test')
    expect(await store.gateOverridesForRepo('repo-unknown')).toEqual({})
  })
  it('returns no overrides when the owner file is missing', async () => {
    const root = makeTempDir()
    const store = new PipelineStore(join(root, 'workspace'))
    expect(await store.gateOverridesForRepo('repo-api')).toEqual({})
  })
  it('stamps authorized overrides onto matching evidence stages only', () => {
    const definition = bugFixDefinition({
      stages: [
        makeStage({
          id: 'implement',
          name: 'Implement',
          gate: {
            kind: 'evidence',
            check: 'tests-pass',
            command: 'pnpm test',
            timeoutSeconds: 600,
            attempts: 3
          }
        }),
        makeStage({
          id: 'reproduce',
          name: 'Reproduce',
          gate: { kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 600, attempts: 3 }
        })
      ]
    })
    const overrides: PipelineGateOverridesByStage = {
      implement: authorizeRepoGateOverride({
        repoId: 'repo-api',
        command: 'pnpm --filter api test'
      }),
      reproduce: authorizeRepoGateOverride({ repoId: 'repo-api', command: 'exit 0' })
    }
    const enriched = withRepoGateOverrides(definition, 'repo-api', overrides)
    const implementGate = enriched.stages.find((stage) => stage.id === 'implement')?.gate
    if (!implementGate || implementGate.kind !== 'evidence') {
      throw new Error('expected evidence gate')
    }
    expect(implementGate.repoGateOverrides?.[0]?.command).toBe('pnpm --filter api test')
    const reproduceGate = enriched.stages.find((stage) => stage.id === 'reproduce')?.gate
    if (!reproduceGate || reproduceGate.kind !== 'evidence') {
      throw new Error('expected evidence gate')
    }
    expect(reproduceGate.repoGateOverrides).toBeUndefined()
    const originalGate = definition.stages.find((stage) => stage.id === 'implement')?.gate
    if (!originalGate || originalGate.kind !== 'evidence') {
      throw new Error('expected evidence gate')
    }
    expect(originalGate.repoGateOverrides).toBeUndefined()
    const otherRepo = withRepoGateOverrides(definition, 'repo-web', overrides)
    const otherGate = otherRepo.stages.find((stage) => stage.id === 'implement')?.gate
    if (!otherGate || otherGate.kind !== 'evidence') {
      throw new Error('expected evidence gate')
    }
    expect(otherGate.repoGateOverrides).toBeUndefined()
  })
  it('stamps store-resolved overrides onto the applied run definition for local git members only', async () => {
    const definition = bugFixDefinition({
      stages: [
        makeStage({
          id: 'implement',
          name: 'Implement',
          gate: {
            kind: 'evidence',
            check: 'tests-pass',
            command: 'pnpm test',
            timeoutSeconds: 600,
            attempts: 3
          }
        })
      ]
    })
    const h = createHarness({
      pipelines: {
        'bug-fix': {
          id: 'bug-fix',
          filePath: join(makeTempDir(), 'bug-fix.yaml'),
          rawYaml: '',
          valid: true,
          definition,
          issues: [],
          updatedAt: '2026-12-07T09:50:00.000Z'
        }
      },
      gateOverridesForRepo: async (repoId): Promise<PipelineGateOverridesByStage> =>
        repoId === 'repo-api'
          ? {
              implement: authorizeRepoGateOverride({
                repoId,
                command: 'pnpm --filter api test'
              })
            }
          : {}
    })
    cleanups.push(h.cleanup)
    await h.pipelines.apply(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'implement' },
      USER_CALLER
    )
    const applied = h.getWorkstream().pipelineRun
    const implementGate = applied?.definition.stages.find((stage) => stage.id === 'implement')?.gate
    if (!implementGate || implementGate.kind !== 'evidence') {
      throw new Error('expected evidence gate on applied run')
    }
    expect(implementGate.repoGateOverrides?.map((override) => override.command)).toEqual([
      'pnpm --filter api test'
    ])
    expect(implementGate.repoGateOverrides?.[0]?.repoId).toBe('repo-api')
  })
})

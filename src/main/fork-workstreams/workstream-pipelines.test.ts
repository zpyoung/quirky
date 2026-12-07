import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AskAnswers, AskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type {
  AskRegistryEvent,
  AskSpec
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { DEFAULT_STAGE_LIMITS } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  GateRunIntent,
  MemberGateCheckResult,
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { LiaisonSignal } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { EnabledAgentDescriptor } from '../../shared/fork-workstreams/pipeline-stage-rules'
import { MemberGateLease, type ResolvedLocalWorkspace } from './pipeline-gate-runner'
import { PipelineLockedTests, sha256Hex } from './pipeline-locked-tests'
import { createEmptyStageState, defaultReadGitDirty, type PipelineCaller } from './pipeline-stage-helpers'
import { WorkstreamDecisions, type DecisionNotice } from './workstream-decisions'
import type { EscalationAskRegistry } from './workstream-escalation'
import { WorkstreamPipelines } from './workstream-pipelines'
import type { WorkstreamSignal } from './workstream-service-ports'

const ORCHESTRATOR = 'claude_orch_1'
const USER_CALLER: PipelineCaller = { agentSessionId: null, userTransport: true }
const UNVERIFIED_CALLER: PipelineCaller = { agentSessionId: null }
const ORCH_CALLER: PipelineCaller = { agentSessionId: ORCHESTRATOR }
const MEMBER_API: WorkspaceKey = 'worktree:wt-api'
const MEMBER_WEB: WorkspaceKey = 'worktree:wt-web'
const MEMBER_FOLDER: WorkspaceKey = 'folder:notes'

function makeStage(overrides: Partial<PipelineStage> & { id: string; name: string }): PipelineStage {
  return {
    skill: null,
    prompt: `Do ${overrides.name}`,
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'orchestrator' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS },
    ...overrides
  }
}

function bugFixDefinition(overrides: Partial<PipelineDefinition> = {}): PipelineDefinition {
  return {
    id: 'bug-fix',
    name: 'Bug fix',
    description: 'Standard bug fix',
    defaultFor: ['bug'],
    stages: [
      makeStage({
        id: 'reproduce',
        name: 'Reproduce',
        required: true,
        gate: { kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 600, attempts: 3 }
      }),
      makeStage({
        id: 'fix',
        name: 'Fix',
        gate: {
          kind: 'evidence',
          check: 'fails-at-base-passes-now',
          timeoutSeconds: 600,
          attempts: 3
        }
      }),
      makeStage({
        id: 'simplify',
        name: 'Simplify',
        gate: { kind: 'orchestrator' },
        rounds: {
          mode: 'single-agent',
          max: 2,
          stopOnNoProgress: true,
          agent: { cast: null, skill: null, prompt: 'Simplify' }
        },
        skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
      }),
      makeStage({
        id: 'review',
        name: 'Review',
        required: true,
        gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix',
          max: 3,
          stopOnNoProgress: true,
          check: {
            cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] },
            skill: null,
            prompt: 'Review code'
          },
          fix: {
            cast: null,
            skill: null,
            prompt: 'Fix findings',
            continueSession: true
          }
        }
      }),
      makeStage({
        id: 'draft-pr',
        name: 'Draft PR',
        gate: { kind: 'evidence', check: 'draft-pr-open', timeoutSeconds: 120, attempts: 3 }
      })
    ],
    ...overrides
  }
}

function featureDefinition(): PipelineDefinition {
  return {
    id: 'feature',
    name: 'Feature',
    description: 'Feature flow',
    defaultFor: ['task'],
    stages: [
      makeStage({
        id: 'brainstorm',
        name: 'Brainstorm',
        skill: 'brainstorming',
        interactive: true,
        gate: { kind: 'approval' },
        outputs: [{ key: 'logic', path: 'logic.md' }]
      }),
      makeStage({
        id: 'tech-spec',
        name: 'Tech spec',
        gate: { kind: 'reviewer' },
        handoffApproval: true,
        inputs: [{ stageId: 'brainstorm', output: 'logic' }],
        outputs: [{ key: 'tech', path: 'tech.md' }],
        rounds: {
          mode: 'check-then-fix',
          max: 3,
          stopOnNoProgress: true,
          check: { cast: null, skill: null, prompt: 'Review spec' },
          fix: { cast: null, skill: null, prompt: 'Update spec' }
        }
      }),
      makeStage({
        id: 'implement',
        name: 'Implement',
        gate: { kind: 'orchestrator' },
        inputs: [{ stageId: 'tech-spec', output: 'tech' }]
      })
    ]
  }
}

class FakeAskRegistry implements EscalationAskRegistry {
  readonly asks: {
    askId: string
    requestId: string
    spec: AskSpec
    status: AskStatus
    answers?: AskAnswers
  }[] = []
  private readonly listeners = new Set<(event: AskRegistryEvent) => void>()

  register: EscalationAskRegistry['register'] = async (spec, _origin, options) => {
    const existing = this.asks.find((a) => a.requestId === options.requestId)
    if (existing) {
      return { askId: existing.askId }
    }
    const ask: (typeof this.asks)[number] = {
      askId: `ask_${this.asks.length + 1}`,
      requestId: options.requestId,
      spec,
      status: 'registered'
    }
    this.asks.push(ask)
    return { askId: ask.askId }
  }

  answer: EscalationAskRegistry['answer'] = (askId, answers) => {
    const ask = this.asks.find((a) => a.askId === askId)
    if (!ask || ask.status !== 'registered') {
      return { committed: false }
    }
    ask.status = 'answered'
    ask.answers = answers
    for (const l of this.listeners) {
      l({
        seq: 1,
        epoch: 'test',
        askId,
        paneKey: null,
        status: 'answered',
        result: { answers, skipped: [], summary: '' }
      })
    }
    return { committed: true }
  }

  cancel: EscalationAskRegistry['cancel'] = (askId) => {
    const ask = this.asks.find((a) => a.askId === askId)
    if (!ask || ask.status !== 'registered') {
      return { committed: false }
    }
    ask.status = 'unavailable'
    return { committed: true }
  }

  onAskChanged = (listener: (event: AskRegistryEvent) => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getAnswer: EscalationAskRegistry['getAnswer'] = async (askId) => {
    const ask = this.asks.find((a) => a.askId === askId)
    return ask ? { status: ask.status, answers: ask.answers } : null
  }

  touch(): void {}
}

type HarnessOptions = {
  members?: Member[]
  pipelines?: Record<string, PipelineLibraryEntry>
  enabledAgents?: EnabledAgentDescriptor[]
  missingSkills?: Set<string>
  unsharedSkills?: Set<string>
  anchorRepoId?: string | null
  anchorRepoPath?: string | null
  liaisonEnabled?: boolean
  liaisonState?: 'running' | 'stopped'
  useRealLockedTests?: boolean
}

function createHarness(opts: HarnessOptions = {}) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'ws-pipelines-test-'))
  const homeDir = join(tempRoot, 'home')
  const apiDir = join(tempRoot, 'api')
  const webDir = join(tempRoot, 'web')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(apiDir, { recursive: true })
  mkdirSync(webDir, { recursive: true })

  let clock = Date.parse('2026-12-07T10:00:00.000Z')
  const members: Member[] = opts.members ?? [
    {
      hostId: 'local',
      workspaceKey: MEMBER_API,
      ownership: 'owned',
      repoIdentity: 'repo-api',
      branch: 'you/qrk-91',
      addedAt: '2026-12-07T09:50:00.000Z',
      addedBy: 'orchestrator'
    }
  ]

  let record: Workstream = {
    id: 'ws_1',
    schemaVersion: 1,
    name: 'QRK-91 terminal paste',
    slug: 'qrk-91',
    ownerHostId: 'local',
    createdAt: '2026-12-07T09:50:00.000Z',
    updatedAt: '2026-12-07T09:50:00.000Z',
    archivedAt: null,
    tracker: { provider: 'quirky', key: 'QRK-91', url: '', title: 'Fix paste', issueKind: 'bug' },
    branchBase: 'main',
    settings: {
      workerCap: 4,
      defaultWorkerAgent: 'claude',
      liaisonEnabled: opts.liaisonEnabled ?? true
    },
    home: { hostId: 'local', workspaceKey: 'folder:home_1', folderPath: homeDir },
    orchestrator: {
      agent: 'claude',
      model: 'claude-sonnet-4-5',
      agentSessionId: ORCHESTRATOR,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    liaison: {
      agent: 'claude',
      model: null,
      agentSessionId: 'liaison_1',
      providerSessionId: null,
      runId: 'run_liaison',
      state: opts.liaisonState ?? 'running',
      restarts: []
    },
    runId: 'run_1',
    members,
    todos: [],
    activity: [],
    decisions: [],
    rules: [],
    anchorRepoId: opts.anchorRepoId ?? null,
    authorship: {},
    authorshipTrackedSince: '2026-12-07T09:50:00.000Z'
  }

  const signals: { target: 'orchestrator' | 'liaison'; signal: WorkstreamSignal | LiaisonSignal }[] = []
  const launchedWorkers: {
    sessionId: string
    role: string
    agent: string
    interactive: boolean
    additionalDirectories: readonly string[]
    brief: string
    readOnly: boolean
    memberKey: string | null
  }[] = []
  const sentTurns: { sessionId: string; text: string }[] = []
  const stoppedSessions: string[] = []
  const aliveSessions = new Set<string>()
  const retiredCalls: { askId: string | null; batchId: string | null }[][] = []
  const gitHeads = new Map<string, string>([
    [apiDir, 'head_api_1'],
    [webDir, 'head_web_1']
  ])
  const treeFingerprints = new Map<string, string>([
    [apiDir, 'fp_api_1'],
    [webDir, 'fp_web_1']
  ])
  const diffNumstats = new Map<string, number>([[apiDir, 25]])
  const changedFilesMap = new Map<string, string[]>([[apiDir, ['src/index.ts']]])
  const existingFiles = new Set<string>()
  const peerStates = new Map<string, { head: string; treeFingerprint: string; diffLines: number | null }>()
  const restoredOverlays: { dir: string; path: string }[] = []
  const removedTempWorktrees: { dir: string; path: string }[] = []
  const prunedDirs: string[] = []
  const gitDirty = new Map<string, boolean>()
  const busyMembers = new Set<string>()
  const unresolvableWorkspaces = new Set<string>()
  let failOverlayRestore = false
  let onLaunchWorker: (() => Promise<void> | void) | null = null
  let nextSessionSeq = 1
  let gateHandler: (args: {
    workstream: Workstream
    stage: PipelineStage
    stageRun: StageRunState
    members: readonly Member[]
    persistGateIntent?: (intent: GateRunIntent | null) => Promise<void>
  }) => Promise<MemberGateCheckResult[]> = async ({ members: ms }) =>
    ms.map((m) => ({
      memberKey: m.workspaceKey,
      hostId: m.hostId,
      status: 'passed',
      summary: 'ok',
      outputTail: null
    }))

  const library: Record<string, PipelineLibraryEntry> = opts.pipelines ?? {
    'bug-fix': {
      id: 'bug-fix',
      filePath: join(tempRoot, 'pipelines/bug-fix.yaml'),
      rawYaml: '',
      valid: true,
      definition: bugFixDefinition(),
      issues: [],
      updatedAt: '2026-12-07T09:50:00.000Z'
    },
    feature: {
      id: 'feature',
      filePath: join(tempRoot, 'pipelines/feature.yaml'),
      rawYaml: '',
      valid: true,
      definition: featureDefinition(),
      issues: [],
      updatedAt: '2026-12-07T09:50:00.000Z'
    }
  }

  const registry = new FakeAskRegistry()
  const notices: DecisionNotice[] = []
  const dismissedNotices: string[] = []
  const lease = new MemberGateLease()
  let enabledAgents: EnabledAgentDescriptor[] = opts.enabledAgents ?? [
    { agent: 'claude', defaultModel: 'claude-sonnet-4-5', isStructuredNativeChat: true },
    { agent: 'codex', defaultModel: 'gpt-5-codex', isStructuredNativeChat: true }
  ]

  const workstreamsPort = {
    get: (id: string) => {
      if (id !== record.id) {
        throw new Error(`workstream_not_found: ${id}`)
      }
      return { workstream: structuredClone(record) }
    },
    mutate: async (id: string, change: (draft: Workstream) => void) => {
      if (id !== record.id) {
        throw new Error(`workstream_not_found: ${id}`)
      }
      const draft = structuredClone(record)
      change(draft)
      record = draft
      return structuredClone(record)
    },
    activeIds: async () => (record.archivedAt === null ? [record.id] : []),
    resolveId: (id: string | undefined, caller: { agentSessionId: string | null }) => {
      if (id !== undefined) {
        return id
      }
      if (
        caller.agentSessionId &&
        (record.orchestrator.agentSessionId === caller.agentSessionId ||
          record.liaison?.agentSessionId === caller.agentSessionId)
      ) {
        return record.id
      }
      throw new Error('workstream_not_found')
    },
    resolveStageSessionWorkstreamId: (sessionId: string) => {
      const run = record.pipelineRun
      if (!run) {
        return null
      }
      for (const s of Object.values(run.stages)) {
        if (s.sessions.some((b) => b.sessionId === sessionId)) {
          return record.id
        }
      }
      return null
    }
  }

  const decisions = new WorkstreamDecisions({
    workstreams: workstreamsPort,
    registry,
    signal: (_id, target, s) => signals.push({ target, signal: s }),
    notify: (n) => notices.push(n),
    dismissNotice: (nId) => dismissedNotices.push(nId),
    canMove: () => true,
    paneKeyFor: () => 'pane_1',
    roleOf: (_id, caller) => {
      if (caller.agentSessionId === null) {
        return 'user'
      }
      if (caller.agentSessionId === record.orchestrator.agentSessionId) {
        return 'orchestrator'
      }
      if (caller.agentSessionId === record.liaison?.agentSessionId) {
        return 'liaison'
      }
      return 'agent'
    },
    now: () => clock,
    setTimer: () => () => undefined
  })

  const pipelines = new WorkstreamPipelines({
    workstreams: workstreamsPort,
    pipelines: {
      get: async (id) => {
        const entry = library[id]
        if (!entry) {
          throw new Error(`pipeline_not_found: ${id}`)
        }
        return structuredClone(entry)
      }
    },
    decisions,
    gateRunner: {
      lease,
      runGate: (args) => gateHandler(args)
    },
    signal: (_id, sig, target = 'orchestrator') => signals.push({ target, signal: sig }),
    resolveLocalWorkspace: (workspaceKey): ResolvedLocalWorkspace | null => {
      if (unresolvableWorkspaces.has(workspaceKey)) {
        return null
      }
      if (workspaceKey === MEMBER_API) {
        return { kind: 'git', path: apiDir, repoId: 'repo-api', branch: 'you/qrk-91' }
      }
      if (workspaceKey === MEMBER_WEB) {
        return { kind: 'git', path: webDir, repoId: 'repo-web', branch: 'you/qrk-91' }
      }
      if (workspaceKey === MEMBER_FOLDER) {
        return { kind: 'folder', path: join(tempRoot, 'notes') }
      }
      if (workspaceKey === 'folder:home_1') {
        return { kind: 'folder', path: homeDir }
      }
      return null
    },
    resolveAnchorRepoPath: () => opts.anchorRepoPath ?? null,
    enabledAgents: () => enabledAgents,
    skillAvailability: ({ skill }) => {
      if (opts.missingSkills?.has(skill)) {
        return { existsOnHost: false, forAgent: () => ({ canLoad: false }) }
      }
      if (opts.unsharedSkills?.has(skill)) {
        return {
          existsOnHost: true,
          forAgent: (agent) =>
            agent === 'claude'
              ? { canLoad: true }
              : { canLoad: false, reason: `${skill} is not shared with ${agent}` }
        }
      }
      return { existsOnHost: true, forAgent: () => ({ canLoad: true }) }
    },
    launchWorker: async (args) => {
      if (onLaunchWorker) {
        await onLaunchWorker()
      }
      const sessionId = `${args.agent}_${args.role}_${nextSessionSeq++}`
      aliveSessions.add(sessionId)
      launchedWorkers.push({
        sessionId,
        role: args.role,
        agent: args.agent,
        interactive: args.interactive,
        additionalDirectories: args.additionalDirectories,
        brief: args.brief,
        readOnly: args.readOnly,
        memberKey: args.member?.workspaceKey ?? null
      })
      return { sessionId }
    },
    sendTurn: async (sessionId, text) => {
      sentTurns.push({ sessionId, text })
      return { ok: aliveSessions.has(sessionId) }
    },
    isSessionAlive: (sessionId) => aliveSessions.has(sessionId),
    stopSession: async (sessionId) => {
      aliveSessions.delete(sessionId)
      stoppedSessions.push(sessionId)
    },
    ...(opts.useRealLockedTests
      ? { userDataDir: tempRoot }
      : { readLockedTestSha: async () => 'sha256_locked_test' }),
    readGitHead: async (dir) => gitHeads.get(dir) ?? null,
    readGitDirty: async (dir) => gitDirty.get(dir) ?? defaultReadGitDirty(dir),
    isMemberBusy: (key) => busyMembers.has(key),
    readTreeFingerprint: async (dir) => treeFingerprints.get(dir) ?? null,
    readGitDiffNumstat: async (dir) => diffNumstats.get(dir) ?? null,
    readGitChangedFiles: async (dir) => changedFilesMap.get(dir) ?? null,
    readPeerMemberState: async (_hostId, key) => peerStates.get(key) ?? null,
    gitRestoreOverlay: async (dir, path) => {
      if (failOverlayRestore) {
        throw new Error('overlay restore failed')
      }
      restoredOverlays.push({ dir, path })
    },
    gitRemoveTempWorktree: async (dir, path) => {
      removedTempWorktrees.push({ dir, path })
    },
    gitWorktreePrune: async (dir) => {
      prunedDirs.push(dir)
    },
    fileExists: async (absPath) => existingFiles.has(absPath),
    retireWithdrawnAsks: (_ws, withdrawn) => {
      retiredCalls.push([...withdrawn])
      for (const w of withdrawn) {
        if (w.askId) {
          registry.cancel(w.askId, 'agent')
        }
      }
    },
    now: () => clock
  })

  decisions.setStageHooks(pipelines.stageHooks())

  return {
    tempRoot,
    homeDir,
    apiDir,
    webDir,
    pipelines,
    decisions,
    registry,
    lease,
    library,
    signals,
    launchedWorkers,
    sentTurns,
    stoppedSessions,
    aliveSessions,
    retiredCalls,
    gitHeads,
    treeFingerprints,
    diffNumstats,
    changedFilesMap,
    existingFiles,
    peerStates,
    restoredOverlays,
    removedTempWorktrees,
    prunedDirs,
    gitDirty,
    busyMembers,
    unresolvableWorkspaces,
    setFailOverlayRestore: (fail: boolean) => {
      failOverlayRestore = fail
    },
    setOnLaunchWorker: (fn: (() => Promise<void> | void) | null) => {
      onLaunchWorker = fn
    },
    setEnabledAgents: (next: EnabledAgentDescriptor[]) => {
      enabledAgents = next
    },
    setGateHandler: (fn: typeof gateHandler) => {
      gateHandler = fn
    },
    getWorkstream: () => structuredClone(record),
    mutateWorkstream: (fn: (draft: Workstream) => void) => workstreamsPort.mutate(record.id, fn),
    advanceClock: (ms: number) => {
      clock += ms
    },
    cleanup: () => rmSync(tempRoot, { recursive: true, force: true })
  }
}

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('WorkstreamPipelines', () => {
  it('SC-1 & SC-14: applies pipeline snapshot, opens first stage, and isolates library edits', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    await expect(
      h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, UNVERIFIED_CALLER)
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    const applied = await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)
    expect(applied.pipelineRun?.pipelineId).toBe('bug-fix')
    expect(applied.pipelineRun?.currentStageId).toBe('reproduce')
    expect(applied.pipelineRun?.stages.reproduce?.status).toBe('open')
    expect(applied.pipelineRun?.stages.fix?.status).toBe('waiting')

    // SC-14: Mutating library definition afterwards does not affect snapshotted run
    h.library['bug-fix']!.definition!.stages[3]!.rounds!.max = 2
    expect(h.getWorkstream().pipelineRun?.definition.stages[3]?.rounds?.max).toBe(3)

    // Liaison received pipeline-applied, orchestrator received pipeline-applied & stage-opened
    expect(
      h.signals.filter((s) => s.target === 'liaison').map((s) => s.signal.kind)
    ).toEqual(['pipeline-applied'])
    expect(
      h.signals.filter((s) => s.target === 'orchestrator').map((s) => s.signal.kind)
    ).toEqual(['pipeline-applied', 'stage-opened'])

    // Invalid pipeline rejected with pipeline_invalid
    h.library.broken = {
      id: 'broken',
      filePath: '/tmp/broken.yaml',
      rawYaml: '',
      valid: false,
      definition: null,
      issues: [{ code: 'invalid', message: 'bad' }],
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    await expect(
      h.pipelines.apply('ws_1', { pipelineId: 'broken' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'pipeline_invalid' })
  })

  it('SC-3 & SC-6: Review rounds pass cleanly on check-2 with continueSession on fix, and small diff skips Simplify', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)
    h.diffNumstats.set(h.apiDir, 12) // < 20 lines for Simplify skip condition

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)

    // 1. Reproduce: declare test and advance
    await h.pipelines.writeHandoff(
      'ws_1',
      { note: 'Reproduced drop', testCommand: 'vitest run paste', testFile: 'paste.test.ts' },
      ORCH_CALLER
    )
    const reproRes = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(reproRes.outcome).toBe('passed')
    expect(h.getWorkstream().pipelineRun?.stages.reproduce?.lockedTest?.contentsSha256).toBe(
      'sha256_locked_test'
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('fix')
    expect(h.getWorkstream().pipelineRun?.stages.fix?.lockedTest?.contentsSha256).toBe(
      'sha256_locked_test'
    )

    // 2. Fix: launch Claude worker (records author), write handoff, advance -> Simplify skips -> Review opens!
    const fixLaunch = await h.pipelines.launchSession(
      'ws_1',
      { role: 'work', memberWorkspaceKey: MEMBER_API, brief: 'Fix it' },
      ORCH_CALLER
    )
    expect(fixLaunch.ok).toBe(true)
    if (!fixLaunch.ok) {
      throw new Error('expected ok')
    }

    await h.mutateWorkstream((draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: fixLaunch.binding.sessionId,
            agent: 'claude',
            model: 'claude-sonnet-4-5',
            family: 'claude',
            attributed: true,
            recordedAt: '2026-12-07T10:02:00.000Z'
          }
        ]
      }
    })
    await h.pipelines.writeHandoff('ws_1', { note: 'Fixed paste guard' }, ORCH_CALLER)
    const fixRes = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(fixRes.outcome).toBe('passed')

    // SC-6: Simplify skipped by condition; Review opened with Fix's handoff note
    const afterFix = h.getWorkstream()
    expect(afterFix.pipelineRun?.stages.simplify?.status).toBe('skipped')
    expect(afterFix.pipelineRun?.stages.simplify?.skippedBy).toBe('condition')
    expect(afterFix.pipelineRun?.currentStageId).toBe('review')
    const view = h.pipelines.showStage('ws_1', {}, ORCH_CALLER)
    expect(view.previousHandoff).toBe('Fixed paste guard')

    // 3. Review Round 1: check resolves to codex (different-family)
    const check1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'Review round 1' },
      ORCH_CALLER
    )
    expect(check1.ok).toBe(true)
    if (!check1.ok) {
      throw new Error('expected ok')
    }
    expect(check1.binding.agent).toBe('codex')
    expect(check1.binding.round).toBe(1)

    // Cannot launch fix before fail verdict
    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'fix', memberWorkspaceKey: MEMBER_API, brief: 'Fix before check' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'round_check_required' })

    // Check 1 records fail
    await h.pipelines.recordVerdict(
      'ws_1',
      {
        verdict: 'fail',
        summary: '3 findings',
        findingKeys: ['missing-edge', 'null-check', 'test-gap']
      },
      { agentSessionId: check1.binding.sessionId }
    )

    // Fix launches -> continues fix-1 session via sendTurn!
    const reviewFix = await h.pipelines.launchSession(
      'ws_1',
      { role: 'fix', memberWorkspaceKey: MEMBER_API, brief: 'Address 3 findings' },
      ORCH_CALLER
    )
    expect(reviewFix.ok).toBe(true)
    if (!reviewFix.ok) {
      throw new Error('expected ok')
    }
    expect(reviewFix.binding.sessionId).toBe(fixLaunch.binding.sessionId)
    expect(h.sentTurns.some((t) => t.sessionId === fixLaunch.binding.sessionId)).toBe(true)
    h.treeFingerprints.set(h.apiDir, 'fp_api_2')

    // 4. Review Round 2: check launches round 2 -> records clean PASS -> advances without waking fix
    const check2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'Review round 2' },
      ORCH_CALLER
    )
    expect(check2.ok).toBe(true)
    if (!check2.ok) {
      throw new Error('expected ok')
    }
    expect(check2.binding.round).toBe(2)

    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'pass', summary: '2 fixed, 1 rejected by design', findingKeys: [] },
      { agentSessionId: check2.binding.sessionId }
    )
    await h.pipelines.writeHandoff(
      'ws_1',
      { note: '2 fixed, 1 rejected: paste guard is per tab by design' },
      ORCH_CALLER
    )
    const reviewAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(reviewAdv.outcome).toBe('passed')
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('draft-pr')
  })

  it('SC-4 & SC-5: enforces author refusal, required-stage floor on cap, no-op reopen, and rollback on different answer', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    // Optional stage variant for liaison settlement test + required stage test
    h.library['cap-test'] = {
      id: 'cap-test',
      filePath: '/tmp/cap-test.yaml',
      rawYaml: '',
      valid: true,
      definition: {
        id: 'cap-test',
        name: 'Cap test',
        description: '',
        defaultFor: [],
        stages: [
          makeStage({
            id: 'docs-review',
            name: 'Docs review',
            required: false,
            gate: { kind: 'reviewer' },
            rounds: {
              mode: 'check-then-fix',
              max: 2,
              stopOnNoProgress: true,
              check: { cast: null, skill: null, prompt: 'Check docs' },
              fix: { cast: null, skill: null, prompt: 'Fix docs' }
            }
          }),
          makeStage({
            id: 'code-review',
            name: 'Code review',
            required: true,
            gate: { kind: 'reviewer' },
            rounds: {
              mode: 'check-then-fix',
              max: 2,
              stopOnNoProgress: true,
              check: { cast: null, skill: null, prompt: 'Check code' },
              fix: { cast: null, skill: null, prompt: 'Fix code' }
            }
          }),
          makeStage({
            id: 'draft-pr',
            name: 'Draft PR',
            gate: { kind: 'orchestrator' }
          })
        ]
      },
      issues: [],
      updatedAt: '2026-12-07T10:00:00.000Z'
    }

    await h.pipelines.apply('ws_1', { pipelineId: 'cap-test' }, USER_CALLER)

    // Add a standing rule for liaison
    await h.decisions.addRule({ id: 'ws_1', text: 'Accept if only low findings remain' }, { agentSessionId: null })

    // Round 1 fail + fix
    const c1 = await h.pipelines.launchSession('ws_1', { role: 'check', brief: 'r1' }, ORCH_CALLER)
    if (!c1.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'issue 1', findingKeys: ['k1'] },
      { agentSessionId: c1.binding.sessionId }
    )
    const f1 = await h.pipelines.launchSession('ws_1', { role: 'fix', brief: 'f1' }, ORCH_CALLER)
    if (!f1.ok) {
      throw new Error('expected ok')
    }

    // SC-5: Author f1 tries to record verdict -> refused with verdict_from_author + activity
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'LGTM', findingKeys: [] },
        { agentSessionId: f1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    // Also test an author who IS bound as check (tainted / authored earlier) -> verdict_from_author
    await h.mutateWorkstream((draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: c1.binding.sessionId,
            agent: 'claude',
            model: null,
            family: 'claude',
            attributed: true,
            recordedAt: '2026-12-07T10:01:00.000Z'
          }
        ]
      }
    })
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'self-approve', findingKeys: [] },
        { agentSessionId: c1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'verdict_from_author' })
    expect(
      h.getWorkstream().activity.some((a) => a.kind === 'stage-verdict-refused')
    ).toBe(true)

    // Clear taint and bump tree fingerprint so c2 can proceed to cap round 2
    await h.mutateWorkstream((draft) => {
      draft.authorship = {}
    })
    h.treeFingerprints.set(h.apiDir, 'fp_api_2')

    const c2 = await h.pipelines.launchSession('ws_1', { role: 'check', brief: 'r2' }, ORCH_CALLER)
    if (!c2.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'low finding', findingKeys: ['k2'] },
      { agentSessionId: c2.binding.sessionId }
    )

    // Cap-round decision filed right away BEFORE fix
    const capDec = h.getWorkstream().decisions?.find((d) => d.stage?.kind === 'round-cap')
    expect(capDec).toBeDefined()
    expect(capDec?.floor).toBeNull()
    expect(capDec?.state).toBe('awaiting-liaison')

    // Fix refused while round-cap decision is open
    await expect(
      h.pipelines.launchSession('ws_1', { role: 'fix', brief: 'f2' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'round_check_required' })

    // Liaison settles optional docs-review cap as accept -> code-review opens
    const rule = h.getWorkstream().rules![0]!
    await h.decisions.settle(
      { id: 'ws_1', decisionId: capDec!.id, optionId: 'accept', precedentId: rule.id },
      { agentSessionId: 'liaison_1' }
    )
    expect(h.getWorkstream().pipelineRun?.stages['docs-review']?.status).toBe('passed')
    expect(h.getWorkstream().pipelineRun?.stages['docs-review']?.passedBy).toBe('accepted')
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('code-review')

    // Now on required code-review, hit round 2 cap
    const cr1 = await h.pipelines.launchSession('ws_1', { role: 'check', brief: 'cr1' }, ORCH_CALLER)
    if (!cr1.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'bug', findingKeys: ['c1'] },
      { agentSessionId: cr1.binding.sessionId }
    )
    h.treeFingerprints.set(h.apiDir, 'fp_api_3')
    const cr2 = await h.pipelines.launchSession('ws_1', { role: 'check', brief: 'cr2' }, ORCH_CALLER)
    if (!cr2.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'minor', findingKeys: ['c2'] },
      { agentSessionId: cr2.binding.sessionId }
    )

    const reqCapDec = h
      .getWorkstream()
      .decisions?.find((d) => d.stage?.stageId === 'code-review' && d.stage.kind === 'round-cap')
    expect(reqCapDec?.floor).toBe('required-stage')
    expect(reqCapDec?.state).toBe('waiting-on-you')

    // User accepts -> Draft PR opens and launches a worker
    await h.decisions.answer(
      { id: 'ws_1', decisionId: reqCapDec!.id, optionId: 'accept' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('draft-pr')
    const prWorker = await h.pipelines.launchSession(
      'ws_1',
      { role: 'work', brief: 'open draft pr' },
      ORCH_CALLER
    )
    if (!prWorker.ok) {
      throw new Error('expected ok')
    }

    // Reopen with SAME answer -> no-op, Draft PR stays open & worker alive
    await h.decisions.reopen(
      { id: 'ws_1', decisionId: reqCapDec!.id, optionId: 'accept' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('draft-pr')
    expect(h.aliveSessions.has(prWorker.binding.sessionId)).toBe(true)

    // Reopen with DIFFERENT answer (more-rounds) -> stops Draft PR worker, resets Draft PR to waiting, reopens code-review with +1 round
    await h.decisions.reopen(
      { id: 'ws_1', decisionId: reqCapDec!.id, optionId: 'more-rounds' },
      { agentSessionId: null }
    )
    const afterReopen = h.getWorkstream()
    expect(afterReopen.pipelineRun?.currentStageId).toBe('code-review')
    expect(afterReopen.pipelineRun?.stages['code-review']?.status).toBe('in-round')
    expect(afterReopen.pipelineRun?.stages['code-review']?.extraRounds).toBe(1)
    expect(afterReopen.pipelineRun?.stages['draft-pr']?.status).toBe('waiting')
    expect(h.aliveSessions.has(prWorker.binding.sessionId)).toBe(false)
    expect(h.stoppedSessions).toContain(prWorker.binding.sessionId)
  })

  it('SC-7, SC-8, SC-9: required skip floor, merged/separate handoffApproval, and interactive stage launch + advance', async () => {
    const h = createHarness({ members: [], anchorRepoId: 'repo-anchor', anchorRepoPath: '/tmp/anchor-repo', liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)

    // SC-9: Brainstorm (interactive) launched in home folder with anchor repo in additionalDirectories
    const wsAfterApply = h.getWorkstream()
    expect(wsAfterApply.pipelineRun?.currentStageId).toBe('brainstorm')
    expect(wsAfterApply.pipelineRun?.stages.brainstorm?.status).toBe('waiting-on-you')
    expect(h.launchedWorkers[0]?.interactive).toBe(true)
    expect(h.launchedWorkers[0]?.additionalDirectories).toEqual(['/tmp/anchor-repo'])

    // Advance without logic.md -> missing-outputs
    const missingRes = await h.pipelines.requestAdvance('ws_1', {}, USER_CALLER)
    expect(missingRes.outcome).toBe('missing-outputs')

    // Create logic.md and advance with user transport -> files stage-approval (gate: approval)
    h.existingFiles.add(join(h.homeDir, 'logic.md'))
    const approvalRes = await h.pipelines.requestAdvance('ws_1', {}, USER_CALLER)
    expect(approvalRes.outcome).toBe('needs-decision')
    if (approvalRes.outcome !== 'needs-decision') {
      throw new Error('expected decision')
    }

    await h.decisions.answer(
      { id: 'ws_1', decisionId: approvalRes.decision.id, optionId: 'approve' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('tech-spec')

    // SC-8: Tech spec has reviewer gate + handoffApproval: true
    h.existingFiles.add(join(h.homeDir, 'tech.md'))
    const specCheck = await h.pipelines.launchSession('ws_1', { role: 'check', brief: 'check spec' }, ORCH_CALLER)
    if (!specCheck.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'pass', summary: 'spec solid', findingKeys: [] },
      { agentSessionId: specCheck.binding.sessionId }
    )
    const handoffRes = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(handoffRes.outcome).toBe('needs-decision')
    if (handoffRes.outcome !== 'needs-decision') {
      throw new Error('expected handoff-approval')
    }
    expect(handoffRes.decision.stage?.kind).toBe('handoff-approval')

    await h.decisions.answer(
      { id: 'ws_1', decisionId: handoffRes.decision.id, optionId: 'approve' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('implement')

    // SC-7: Orchestrator skip request on required stage gets required-stage floor
    h.library.req = {
      id: 'req',
      filePath: '/tmp/req.yaml',
      rawYaml: '',
      valid: true,
      definition: {
        id: 'req',
        name: 'Req',
        description: '',
        defaultFor: [],
        stages: [makeStage({ id: 's1', name: 'S1', required: true })]
      },
      issues: [],
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    await h.pipelines.switchPipeline('ws_1', { pipelineId: 'req', startStageId: 's1' }, USER_CALLER)
    const skipReq = await h.pipelines.requestSkip('ws_1', { reason: 'docs only' }, ORCH_CALLER)
    expect(skipReq.decision?.floor).toBe('required-stage')
  })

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

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'draft-pr' }, USER_CALLER)

    // 1. commit-first / member-busy do NOT consume attempts
    h.setGateHandler(async () => [
      { memberKey: MEMBER_API, hostId: 'local', status: 'commit-first', summary: 'dirty', outputTail: null },
      { memberKey: MEMBER_FOLDER, hostId: 'local', status: 'not-applicable', reason: 'folder-workspace', summary: 'folder', outputTail: null }
    ])
    const rCommitFirst = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(rCommitFirst.outcome).toBe('gate-failed')
    expect(h.getWorkstream().pipelineRun?.stages['draft-pr']?.attempts).toBe(0)

    // 2. Mixed applicable-failed + not-applicable -> fails gate WITHOUT filing degraded approval
    h.setGateHandler(async () => [
      { memberKey: MEMBER_API, hostId: 'local', status: 'failed', summary: 'no PR', outputTail: null },
      { memberKey: MEMBER_FOLDER, hostId: 'local', status: 'not-applicable', reason: 'folder-workspace', summary: 'folder', outputTail: null }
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
      { memberKey: MEMBER_API, hostId: 'local', status: 'check-error', summary: 'gh cli broke', outputTail: null },
      { memberKey: MEMBER_FOLDER, hostId: 'local', status: 'not-applicable', reason: 'folder-workspace', summary: 'folder', outputTail: null }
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
      { memberKey: MEMBER_API, hostId: 'local', status: 'passed', summary: 'PR open', outputTail: null },
      { memberKey: MEMBER_FOLDER, hostId: 'local', status: 'not-applicable', reason: 'folder-workspace', summary: 'folder', outputTail: null }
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

  it('SC-12 & SC-13: cast-fallback & missing-skill decisions, and switchPipeline withdraws old decisions & carries over passed stages', async () => {
    const h = createHarness({
      enabledAgents: [{ agent: 'claude', defaultModel: 'claude-sonnet-4-5', isStructuredNativeChat: true }],
      missingSkills: new Set(['brainstorming'])
    })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)

    // SC-12: Brainstorm had missing skill -> decision filed, stage-session-launch-failed emitted
    const missingSkillDec = h
      .getWorkstream()
      .decisions?.find((d) => d.stage?.kind === 'missing-skill')
    expect(missingSkillDec).toBeDefined()

    // Switch to bug-fix at review, while Brainstorm is NOT passed and a mock stage IS passed
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.definition.stages[0]!.name = 'Reproduce'
      draft.pipelineRun!.stages.brainstorm!.status = 'passed'
      draft.pipelineRun!.stages.brainstorm!.handoffNote = 'Repro handoff kept'
      draft.pipelineRun!.stages.brainstorm!.outputs = { repro: 'paste.test.ts' }
      draft.pipelineRun!.stages.brainstorm!.sessions.push({
        sessionId: 'old_sess_1',
        role: 'work',
        memberKey: null,
        hostId: 'local',
        surface: 'chat',
        agent: 'claude',
        model: null,
        family: 'claude',
        castReason: 'test',
        round: null,
        relaunchOf: null,
        taintedAsAuthor: false,
        startedAt: '2026-12-07T10:00:00.000Z',
        endedAt: null
      })
    })

    const switched = await h.pipelines.switchPipeline(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'review' },
      USER_CALLER
    )

    // Old decision withdrawn with settlement.withdrawn = true, old session stopped
    const withdrawnOld = switched.decisions?.find((d) => d.id === missingSkillDec!.id)
    expect(withdrawnOld?.state).toBe('settled')
    expect(withdrawnOld?.settlement?.withdrawn).toBe(true)
    expect(withdrawnOld?.retired).toBe(true)
    expect(h.stoppedSessions).toContain('old_sess_1')

    // Pre-startStageId stages: Reproduce carried over passed state, Fix & Simplify skipped by user
    expect(switched.pipelineRun?.stages.reproduce?.status).toBe('passed')
    expect(switched.pipelineRun?.stages.reproduce?.handoffNote).toBe('Repro handoff kept')
    expect(switched.pipelineRun?.stages.fix?.status).toBe('skipped')
    expect(switched.pipelineRun?.stages.fix?.skippedBy).toBe('user')
    expect(switched.pipelineRun?.stages.simplify?.status).toBe('skipped')
    expect(switched.pipelineRun?.currentStageId).toBe('review')

    // SC-12: Review check requires different-family, author is Claude, only Claude enabled -> no-agent-fits
    await h.mutateWorkstream((draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: 'author_claude_1',
            agent: 'claude',
            model: 'claude-sonnet-4-5',
            family: 'claude',
            attributed: true,
            recordedAt: '2026-12-07T10:01:00.000Z'
          }
        ]
      }
    })
    const castFail = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'review' },
      ORCH_CALLER
    )
    expect(castFail.ok).toBe(false)
    if (castFail.ok) {
      throw new Error('expected no-agent-fits')
    }
    expect(castFail.reason).toBe('no-agent-fits')
    expect(castFail.decision.options.map((o) => o.id)).toEqual([
      'allow:claude',
      'relax',
      'stop'
    ])

    // Answer allow:claude -> overrides cast for next launch and is consumed
    await h.decisions.answer(
      { id: 'ws_1', decisionId: castFail.decision.id, optionId: 'allow:claude' },
      { agentSessionId: null }
    )
    const launchedAfterOverride = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'review with override' },
      ORCH_CALLER
    )
    expect(launchedAfterOverride.ok).toBe(true)
    expect(h.getWorkstream().pipelineRun?.stages.review?.castOverrides.check).toBeUndefined()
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
    h.peerStates.set(MEMBER_WEB, { head: 'web_head_1', treeFingerprint: 'web_fp_1b', diffLines: 30 })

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
      h.signals.some((s) => s.signal.kind === 'stage-rounds-ended' && s.signal.summary.includes('no-progress'))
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
      { memberKey: MEMBER_WEB, hostId: 'runtime:devbox', status: 'passed', summary: 'ok', outputTail: null }
    ])
    expect((await firstAdvance).outcome).toBe('passed')
  })

  it('restart reconciliation cleans git artifacts before mutate, resets checking-gate, stops stale sessions, and refiles without duplicates', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    const def = bugFixDefinition()
    const reproState = createEmptyStageState('reproduce')
    reproState.status = 'passed'
    reproState.passedBy = 'gate'
    reproState.sessions.push({
      sessionId: 'stale_repro_sess',
      role: 'work',
      memberKey: MEMBER_API,
      hostId: 'local',
      surface: 'chat',
      agent: 'claude',
      model: null,
      family: 'claude',
      castReason: 'default',
      round: null,
      relaunchOf: null,
      taintedAsAuthor: false,
      startedAt: '2026-12-07T09:51:00.000Z',
      endedAt: null
    })

    const fixState = createEmptyStageState('fix')
    fixState.status = 'checking-gate'
    fixState.consecutiveCheckErrors = 2 // +1 from restart = 3 -> should file check-errors!
    fixState.attempts = 3 // >= 3 -> should file attempts-exhausted!
    fixState.gateRun = {
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [{ memberKey: MEMBER_API, path: '/tmp/fake-wt' }],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    }

    await h.mutateWorkstream((draft) => {
      draft.pipelineRun = {
        id: 'prun_restart',
        pipelineId: 'bug-fix',
        definition: def,
        status: 'running',
        currentStageId: 'fix',
        stages: {
          reproduce: reproState,
          fix: fixState,
          simplify: createEmptyStageState('simplify'),
          review: createEmptyStageState('review'),
          'draft-pr': createEmptyStageState('draft-pr')
        },
        orchestratorUnresponsiveSince: null,
        rewakeSentAt: null,
        appliedAt: '2026-12-07T09:50:00.000Z',
        updatedAt: '2026-12-07T09:55:00.000Z'
      }
    })

    await h.pipelines.start()

    expect(h.restoredOverlays).toEqual([{ dir: h.apiDir, path: 'test/repro.test.ts' }])
    expect(h.removedTempWorktrees).toEqual([{ dir: h.apiDir, path: '/tmp/fake-wt' }])
    expect(h.prunedDirs).toEqual([h.apiDir])
    expect(h.stoppedSessions).toContain('stale_repro_sess')

    const after = h.getWorkstream()
    expect(after.pipelineRun?.stages.fix?.status).toBe('open')
    expect(after.pipelineRun?.stages.fix?.gateRun).toBeNull()
    expect(after.pipelineRun?.stages.fix?.gateResults[0]?.reason).toBe('interrupted-by-restart')
    expect(after.pipelineRun?.stages.fix?.consecutiveCheckErrors).toBe(3)
    expect(after.decisions?.some((d) => d.stage?.kind === 'attempts-exhausted')).toBe(true)
    expect(after.decisions?.some((d) => d.stage?.kind === 'check-errors')).toBe(true)

    // Re-running start() is idempotent and does not duplicate unsettled decisions
    const countBefore = after.decisions?.length ?? 0
    await h.pipelines.start()
    expect(h.getWorkstream().decisions?.length).toBe(countBefore)
  })

  it('refuses reopening withdrawn or old-run stage decisions, while allowing reopening precedent-retired decisions', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'reproduce' }, USER_CALLER)
    const skip1 = await h.pipelines.requestSkip('ws_1', { reason: 'skip me' }, ORCH_CALLER)
    const dec1 = skip1.decision!

    // Answer as user, then mark retired (as precedent retirement does)
    await h.decisions.answer({ id: 'ws_1', decisionId: dec1.id, optionId: 'keep' }, { agentSessionId: null })
    await h.mutateWorkstream((draft) => {
      draft.decisions!.find((d) => d.id === dec1.id)!.retired = true
    })

    // Precedent-retired decision CAN be reopened
    await expect(
      h.decisions.reopen({ id: 'ws_1', decisionId: dec1.id, optionId: 'skip' }, { agentSessionId: null })
    ).resolves.toMatchObject({ decision: { id: dec1.id } })

    // Now switch pipeline -> old run decisions from new perspective have old pipelineRunId
    const skip2 = await h.pipelines.requestSkip('ws_1', { reason: 'still open' }, ORCH_CALLER)
    const dec2 = skip2.decision!
    await h.pipelines.switchPipeline('ws_1', { pipelineId: 'feature', startStageId: 'brainstorm' }, USER_CALLER)

    // dec2 was withdrawn AND belongs to old pipelineRunId -> reopen refused!
    await expect(
      h.decisions.reopen({ id: 'ws_1', decisionId: dec2.id, optionId: 'skip' }, { agentSessionId: null })
    ).rejects.toMatchObject({ reason: 'decision_state' })
  })

  it('reopens after stopped or completed, enforces relaunch budget, and detects unchanged tree no-progress', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'simplify' }, USER_CALLER)

    // Single-agent Simplify round 1
    const s1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'work', memberWorkspaceKey: MEMBER_API, brief: 'simplify r1' },
      ORCH_CALLER
    )
    expect(s1.ok).toBe(true)
    if (!s1.ok) {
      throw new Error('expected ok')
    }
    expect(s1.binding.round).toBe(1)

    // Unchanged tree fingerprint at round 2 launch -> ends rounds early and advances (orchestrator gate)
    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'work', memberWorkspaceKey: MEMBER_API, brief: 'simplify r2' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'round_cap_reached' })
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('review')

    // Relaunch budget: Review has relaunches: 2
    const c1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'check 1' },
      ORCH_CALLER
    )
    if (!c1.ok) {
      throw new Error('expected ok')
    }
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[0]!.endedAt = '2026-12-07T10:03:00.000Z'
    })
    const rel1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'relaunch 1' },
      ORCH_CALLER
    )
    expect(rel1.ok).toBe(true)
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[1]!.endedAt = '2026-12-07T10:04:00.000Z'
    })
    const rel2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'relaunch 2' },
      ORCH_CALLER
    )
    expect(rel2.ok).toBe(true)
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[2]!.endedAt = '2026-12-07T10:05:00.000Z'
    })
    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'relaunch 3' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'relaunches_exhausted' })

    const relDec = h.getWorkstream().decisions?.find((d) => d.stage?.kind === 'relaunches-exhausted')
    expect(relDec).toBeDefined()

    // Stop pipeline via decision -> then reopen to allow-more -> resumes pipelineRun to 'running'!
    await h.decisions.answer(
      { id: 'ws_1', decisionId: relDec!.id, optionId: 'stop' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.status).toBe('stopped')

    await h.decisions.reopen(
      { id: 'ws_1', decisionId: relDec!.id, optionId: 'allow-more' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.status).toBe('running')
    expect(h.getWorkstream().pipelineRun?.stages.review?.extraRelaunches).toBe(2)

    // Skip via user -> advances to draft-pr -> pass -> completes -> reopen skip to keep resumes from completed!
    const skipReq = await h.pipelines.requestSkip('ws_1', { reason: 'skip review' }, ORCH_CALLER)
    await h.decisions.answer(
      { id: 'ws_1', decisionId: skipReq.decision!.id, optionId: 'skip' },
      { agentSessionId: null }
    )
    await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(h.getWorkstream().pipelineRun?.status).toBe('completed')

    await h.decisions.reopen(
      { id: 'ws_1', decisionId: skipReq.decision!.id, optionId: 'keep' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.status).toBe('running')
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('review')
    expect(h.getWorkstream().pipelineRun?.stages['draft-pr']?.status).toBe('waiting')
  })

  it('C1: approving or accepting a stage ends its live bindings and stops those sessions post-commit', async () => {
    const h = createHarness({ members: [], liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)
    const brainstormSessionId = h.launchedWorkers[0]!.sessionId
    expect(h.aliveSessions.has(brainstormSessionId)).toBe(true)

    h.existingFiles.add(join(h.homeDir, 'logic.md'))
    const approvalRes = await h.pipelines.requestAdvance('ws_1', {}, USER_CALLER)
    if (approvalRes.outcome !== 'needs-decision') {
      throw new Error('expected approval decision')
    }
    await h.decisions.answer(
      { id: 'ws_1', decisionId: approvalRes.decision.id, optionId: 'approve' },
      { agentSessionId: null }
    )

    expect(h.stoppedSessions).toContain(brainstormSessionId)
    expect(h.aliveSessions.has(brainstormSessionId)).toBe(false)
    expect(h.getWorkstream().pipelineRun?.stages.brainstorm?.sessions[0]?.endedAt).not.toBeNull()

    // Also test round-cap accept on tech-spec with a live check session
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.definition.stages[1]!.rounds!.max = 1
    })
    const specCheck = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', brief: 'check spec' },
      ORCH_CALLER
    )
    if (!specCheck.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'at cap', findingKeys: ['f1'] },
      { agentSessionId: specCheck.binding.sessionId }
    )
    const capDec = h
      .getWorkstream()
      .decisions?.find((d) => d.stage?.stageId === 'tech-spec' && d.stage.kind === 'round-cap')
    if (!capDec) {
      throw new Error('expected round-cap decision')
    }
    await h.decisions.answer(
      { id: 'ws_1', decisionId: capDec.id, optionId: 'accept' },
      { agentSessionId: null }
    )
    expect(h.stoppedSessions).toContain(specCheck.binding.sessionId)
    expect(
      h.getWorkstream().pipelineRun?.stages['tech-spec']?.sessions[0]?.endedAt
    ).not.toBeNull()
  })

  it('C2: switchPipeline copies carried-over lockedTest file to the new pipelineRunId so Fix can read it', async () => {
    const h = createHarness({ useRealLockedTests: true, liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)
    const oldRunId = h.getWorkstream().pipelineRun!.id
    const lockedContent = 'test("repro", () => { throw new Error("bug") })\n'
    const store = new PipelineLockedTests(h.tempRoot)
    const { sha256 } = await store.save({
      workstreamId: 'ws_1',
      pipelineRunId: oldRunId,
      stageId: 'reproduce',
      utf8: lockedContent
    })
    expect(sha256).toBe(sha256Hex(lockedContent))

    await h.pipelines.writeHandoff(
      'ws_1',
      { note: 'reproduced', testCommand: 'vitest run repro', testFile: 'repro.test.ts' },
      ORCH_CALLER
    )
    const reproAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(reproAdv.outcome).toBe('passed')

    const switched = await h.pipelines.switchPipeline(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'fix' },
      USER_CALLER
    )
    const newRunId = switched.pipelineRun!.id
    expect(newRunId).not.toBe(oldRunId)
    expect(switched.pipelineRun?.stages.reproduce?.status).toBe('passed')
    expect(switched.pipelineRun?.stages.fix?.lockedTest?.contentsSha256).toBe(sha256)

    const verified = await store.readVerified({
      workstreamId: 'ws_1',
      pipelineRunId: newRunId,
      stageId: 'reproduce',
      expectedSha256: sha256
    })
    expect(verified).toEqual({ ok: true, utf8: lockedContent })
  })

  it('C2: switchPipeline rethrows and leaves state untouched if copying carried-over lockedTest fails', async () => {
    const h = createHarness({ useRealLockedTests: true, liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)
    const oldRunId = h.getWorkstream().pipelineRun!.id
    const store = new PipelineLockedTests(h.tempRoot)
    await store.save({
      workstreamId: 'ws_1',
      pipelineRunId: oldRunId,
      stageId: 'reproduce',
      utf8: 'test("repro", () => { throw new Error("bug") })\n'
    })
    await h.pipelines.writeHandoff(
      'ws_1',
      { note: 'reproduced', testCommand: 'vitest run repro', testFile: 'repro.test.ts' },
      ORCH_CALLER
    )
    const reproAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(reproAdv.outcome).toBe('passed')

    // Delete the source locked test file so copyFile fails during switchPipeline
    rmSync(store.pathFor('ws_1', oldRunId, 'reproduce'))

    await expect(
      h.pipelines.switchPipeline('ws_1', { pipelineId: 'bug-fix', startStageId: 'fix' }, USER_CALLER)
    ).rejects.toThrow()

    const after = h.getWorkstream()
    expect(after.pipelineRun?.id).toBe(oldRunId)
    expect(after.pipelineRun?.currentStageId).toBe('fix')
    expect(after.activity.some((a) => a.kind === 'pipeline-switched')).toBe(false)
  })

  it('C4: rejects verdicts from ended or earlier-round check sessions and ignores round-1 PASS in round 2', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)

    const check1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'r1' },
      ORCH_CALLER
    )
    if (!check1.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'bug', findingKeys: ['k1'] },
      { agentSessionId: check1.binding.sessionId }
    )

    // Ended check session in the same round cannot submit a verdict
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[0]!.endedAt = '2026-12-07T10:02:00.000Z'
    })
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'after end', findingKeys: [] },
        { agentSessionId: check1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    // Re-open check1 binding for round-1 stale check test, then advance to round 2
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[0]!.endedAt = null
    })
    h.treeFingerprints.set(h.apiDir, 'fp_api_2')
    const check2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'r2' },
      ORCH_CALLER
    )
    if (!check2.ok) {
      throw new Error('expected ok')
    }

    // Round-1 check session cannot submit a verdict during round 2
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'stale r1', findingKeys: [] },
        { agentSessionId: check1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    expect(
      h.getWorkstream().activity.some((a) => a.kind === 'stage-verdict-refused')
    ).toBe(true)

    // Round-1 PASS + round-2 FAIL -> evaluateReviewerGate must fail in round 2
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.verdicts = [
        {
          bySessionId: check1.binding.sessionId,
          relayedBy: null,
          memberKey: MEMBER_API,
          round: 1,
          status: 'pass',
          summary: 'r1 pass',
          findingKeys: [],
          headByMember: { [MEMBER_API]: 'head_api_1' },
          at: '2026-12-07T10:01:00.000Z'
        },
        {
          bySessionId: check2.binding.sessionId,
          relayedBy: null,
          memberKey: MEMBER_API,
          round: 2,
          status: 'fail',
          summary: 'r2 fail',
          findingKeys: ['f2'],
          headByMember: { [MEMBER_API]: 'head_api_1' },
          at: '2026-12-07T10:02:00.000Z'
        }
      ]
    })
    const advFail = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(advFail.outcome).toBe('gate-failed')

    // Even if round-1 PASS was appended last in array, round 2 gate must reject it
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.verdicts = [
        draft.pipelineRun!.stages.review!.verdicts[1]!,
        draft.pipelineRun!.stages.review!.verdicts[0]!
      ]
    })
    const advStillFail = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(advStillFail.outcome).toBe('gate-failed')
  })

  it('C5: stops leaked worker if switchPipeline commits while launchWorker is awaiting', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)

    h.setOnLaunchWorker(async () => {
      h.setOnLaunchWorker(null)
      await h.pipelines.switchPipeline(
        'ws_1',
        { pipelineId: 'bug-fix', startStageId: 'draft-pr' },
        USER_CALLER
      )
    })

    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'r1' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'pipeline_not_active' })

    const leakedWorker = h.launchedWorkers[0]!.sessionId
    expect(h.stoppedSessions).toContain(leakedWorker)
    expect(h.aliveSessions.has(leakedWorker)).toBe(false)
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

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'draft-pr' }, USER_CALLER)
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

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'draft-pr' }, USER_CALLER)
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
  it('S2: refuses apply() when a pipeline already exists and leaves the active run untouched', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    const first = await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)
    const firstRunId = first.pipelineRun!.id

    await expect(
      h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'pipeline_already_exists' })

    const after = h.getWorkstream()
    expect(after.pipelineRun?.id).toBe(firstRunId)
    expect(after.pipelineRun?.pipelineId).toBe('bug-fix')
  })

  it('S4 & X2: blocks dirty check verdicts, returns commit-first on dirty reviewer gate, and rejects newly tainted verdict sessions', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)
    const check1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'review' },
      ORCH_CALLER
    )
    if (!check1.ok) {
      throw new Error('expected ok')
    }

    // X2: Check session edits working tree and calls recordVerdict in same turn before finishTurn runs
    h.gitDirty.set(h.apiDir, true)
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'edited & passed', findingKeys: [] },
        { agentSessionId: check1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'verdict_from_author' })
    expect(
      h.getWorkstream().pipelineRun?.stages.review?.sessions[0]?.taintedAsAuthor
    ).toBe(true)

    // Clean working tree and launch a fresh check2 session that cleanly records PASS
    h.gitDirty.set(h.apiDir, false)
    const check2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'clean review' },
      ORCH_CALLER
    )
    if (!check2.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'pass', summary: 'clean pass', findingKeys: [] },
      { agentSessionId: check2.binding.sessionId }
    )

    // S4: Uncommitted changes after PASS -> reviewer gate returns commit-first instead of passing
    h.gitDirty.set(h.apiDir, true)
    const dirtyAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(dirtyAdv.outcome).toBe('gate-failed')
    if (dirtyAdv.outcome !== 'gate-failed') {
      throw new Error('expected gate-failed')
    }
    expect(dirtyAdv.gateResults[0]?.status).toBe('commit-first')

    // Busy member -> returns member-busy
    h.gitDirty.set(h.apiDir, false)
    h.busyMembers.add(MEMBER_API)
    const busyAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(busyAdv.outcome).toBe('gate-failed')
    if (busyAdv.outcome !== 'gate-failed') {
      throw new Error('expected gate-failed')
    }
    expect(busyAdv.gateResults[0]?.status).toBe('member-busy')

    // X2: If check2 later becomes an author (e.g., finishTurn records authorship after verdict), evaluateReviewerGate refuses it
    h.busyMembers.delete(MEMBER_API)
    await h.mutateWorkstream((draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: check2.binding.sessionId,
            agent: 'claude',
            model: 'claude-sonnet-4-5',
            family: 'claude',
            attributed: true,
            recordedAt: '2026-12-07T10:03:00.000Z'
          }
        ]
      }
    })
    const taintedAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(taintedAdv.outcome).toBe('gate-failed')
    if (taintedAdv.outcome !== 'gate-failed') {
      throw new Error('expected gate-failed')
    }
    expect(taintedAdv.gateResults[0]?.status).toBe('failed')
  })

  it('X5: preserves gateRun.overlay when overlay restore fails on startup and clears it after retry succeeds', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    const def = bugFixDefinition()
    const fixState = createEmptyStageState('fix')
    fixState.status = 'checking-gate'
    fixState.gateRun = {
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [{ memberKey: MEMBER_API, path: '/tmp/fake-wt' }],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    }

    await h.mutateWorkstream((draft) => {
      draft.pipelineRun = {
        id: 'prun_overlay_fail',
        pipelineId: 'bug-fix',
        definition: def,
        status: 'running',
        currentStageId: 'fix',
        stages: {
          reproduce: { ...createEmptyStageState('reproduce'), status: 'passed', passedBy: 'gate' },
          fix: fixState,
          simplify: createEmptyStageState('simplify'),
          review: createEmptyStageState('review'),
          'draft-pr': createEmptyStageState('draft-pr')
        },
        orchestratorUnresponsiveSince: null,
        rewakeSentAt: null,
        appliedAt: '2026-12-07T09:50:00.000Z',
        updatedAt: '2026-12-07T09:55:00.000Z'
      }
    })

    h.setFailOverlayRestore(true)
    await h.pipelines.start()

    const afterFirstStart = h.getWorkstream()
    expect(afterFirstStart.pipelineRun?.stages.fix?.status).toBe('open')
    expect(afterFirstStart.pipelineRun?.stages.fix?.gateResults[0]?.reason).toBe('interrupted-by-restart')
    expect(afterFirstStart.pipelineRun?.stages.fix?.consecutiveCheckErrors).toBe(1)
    expect(afterFirstStart.pipelineRun?.stages.fix?.gateRun).toEqual({
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    })
    expect(h.restoredOverlays).toEqual([])

    // Retry succeeds on next start(): overlay is restored and gateRun is cleared without double-counting errors
    h.setFailOverlayRestore(false)
    await h.pipelines.start()

    expect(h.restoredOverlays).toEqual([{ dir: h.apiDir, path: 'test/repro.test.ts' }])
    const afterSecondStart = h.getWorkstream()
    expect(afterSecondStart.pipelineRun?.stages.fix?.gateRun).toBeNull()
    expect(afterSecondStart.pipelineRun?.stages.fix?.consecutiveCheckErrors).toBe(1)
  })

  it('X2: blocks same-turn check session that commits with clean tree and taints binding', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)
    const check1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'review' },
      ORCH_CALLER
    )
    if (!check1.ok) {
      throw new Error('expected ok')
    }

    // Check edits & commits in the same turn (tree stays clean, HEAD advances)
    h.gitDirty.set(h.apiDir, false)
    h.gitHeads.set(h.apiDir, 'head_api_committed_by_check')
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'committed and approved', findingKeys: [] },
        { agentSessionId: check1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'verdict_from_author' })

    const afterRefusal = h.getWorkstream()
    expect(afterRefusal.pipelineRun?.stages.review?.sessions[0]?.taintedAsAuthor).toBe(true)
    expect(
      afterRefusal.activity.some(
        (a) => a.kind === 'stage-verdict-refused' && a.summary.includes('HEAD moved')
      )
    ).toBe(true)
  })

  it('X5-reconcile: preserves gateRun.overlay when resolveLocalWorkspace returns null on startup and clears after retry', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    const def = bugFixDefinition()
    const fixState = createEmptyStageState('fix')
    fixState.status = 'checking-gate'
    fixState.gateRun = {
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    }

    await h.mutateWorkstream((draft) => {
      draft.pipelineRun = {
        id: 'prun_overlay_unresolvable',
        pipelineId: 'bug-fix',
        definition: def,
        status: 'running',
        currentStageId: 'fix',
        stages: {
          reproduce: { ...createEmptyStageState('reproduce'), status: 'passed', passedBy: 'gate' },
          fix: fixState,
          simplify: createEmptyStageState('simplify'),
          review: createEmptyStageState('review'),
          'draft-pr': createEmptyStageState('draft-pr')
        },
        orchestratorUnresponsiveSince: null,
        rewakeSentAt: null,
        appliedAt: '2026-12-07T09:50:00.000Z',
        updatedAt: '2026-12-07T09:55:00.000Z'
      }
    })

    h.unresolvableWorkspaces.add(MEMBER_API)
    await h.pipelines.start()

    const afterUnresolved = h.getWorkstream()
    expect(afterUnresolved.pipelineRun?.stages.fix?.gateRun).toEqual({
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    })
    expect(h.restoredOverlays).toEqual([])

    h.unresolvableWorkspaces.delete(MEMBER_API)
    await h.pipelines.start()

    expect(h.restoredOverlays).toEqual([{ dir: h.apiDir, path: 'test/repro.test.ts' }])
    expect(h.getWorkstream().pipelineRun?.stages.fix?.gateRun).toBeNull()
  })
})

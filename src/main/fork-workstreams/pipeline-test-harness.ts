import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AskAnswers, AskStatus } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskRegistryEvent, AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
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
import { defaultReadGitDirty, type PipelineCaller } from './pipeline-stage-helpers'
import { WorkstreamDecisions, type DecisionNotice } from './workstream-decisions'
import type { EscalationAskRegistry } from './workstream-escalation'
import { WorkstreamPipelines } from './workstream-pipelines'
import type { WorkstreamSignal } from './workstream-service-ports'

export const ORCHESTRATOR = 'claude_orch_1'
export const USER_CALLER: PipelineCaller = { agentSessionId: null, userTransport: true }
export const UNVERIFIED_CALLER: PipelineCaller = { agentSessionId: null }
export const ORCH_CALLER: PipelineCaller = { agentSessionId: ORCHESTRATOR }
export const MEMBER_API: WorkspaceKey = 'worktree:wt-api'
export const MEMBER_WEB: WorkspaceKey = 'worktree:wt-web'
export const MEMBER_FOLDER: WorkspaceKey = 'folder:notes'

export function makeStage(overrides: Partial<PipelineStage> & { id: string; name: string }): PipelineStage {
  return {
    skill: null, prompt: `Do ${overrides.name}`, interactive: false, cast: null, continueSession: false,
    gate: { kind: 'orchestrator' }, rounds: null, inputs: [], outputs: [], handoffTemplate: null,
    handoffApproval: false, skipConditions: [], required: false, limits: { ...DEFAULT_STAGE_LIMITS }, ...overrides
  }
}

export function bugFixDefinition(overrides: Partial<PipelineDefinition> = {}): PipelineDefinition {
  return {
    id: 'bug-fix',
    name: 'Bug fix',
    description: 'Standard bug fix',
    defaultFor: ['bug'],
    stages: [
      makeStage({
        id: 'reproduce', name: 'Reproduce', required: true,
        gate: { kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 600, attempts: 3 }
      }),
      makeStage({
        id: 'fix', name: 'Fix',
        gate: { kind: 'evidence', check: 'fails-at-base-passes-now', timeoutSeconds: 600, attempts: 3 }
      }),
      makeStage({
        id: 'simplify', name: 'Simplify', gate: { kind: 'orchestrator' },
        rounds: { mode: 'single-agent', max: 2, stopOnNoProgress: true, agent: { cast: null, skill: null, prompt: 'Simplify' } },
        skipConditions: [{ kind: 'diff-lines-lt', lines: 20 }]
      }),
      makeStage({
        id: 'review', name: 'Review', required: true, gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix', max: 3, stopOnNoProgress: true,
          check: { cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] }, skill: null, prompt: 'Review code' },
          fix: { cast: null, skill: null, prompt: 'Fix findings', continueSession: true }
        }
      }),
      makeStage({
        id: 'draft-pr', name: 'Draft PR',
        gate: { kind: 'evidence', check: 'draft-pr-open', timeoutSeconds: 120, attempts: 3 }
      })
    ],
    ...overrides
  }
}

export function featureDefinition(): PipelineDefinition {
  return {
    id: 'feature',
    name: 'Feature',
    description: 'Feature flow',
    defaultFor: ['task'],
    stages: [
      makeStage({
        id: 'brainstorm', name: 'Brainstorm', skill: 'brainstorming', interactive: true,
        gate: { kind: 'approval' }, outputs: [{ key: 'logic', path: 'logic.md' }]
      }),
      makeStage({
        id: 'tech-spec', name: 'Tech spec', gate: { kind: 'reviewer' }, handoffApproval: true,
        inputs: [{ stageId: 'brainstorm', output: 'logic' }], outputs: [{ key: 'tech', path: 'tech.md' }],
        rounds: {
          mode: 'check-then-fix', max: 3, stopOnNoProgress: true,
          check: { cast: null, skill: null, prompt: 'Review spec' },
          fix: { cast: null, skill: null, prompt: 'Update spec' }
        }
      }),
      makeStage({
        id: 'implement', name: 'Implement', gate: { kind: 'orchestrator' },
        inputs: [{ stageId: 'tech-spec', output: 'tech' }]
      })
    ]
  }
}

class FakeAskRegistry implements EscalationAskRegistry {
  readonly asks: { askId: string; requestId: string; spec: AskSpec; status: AskStatus; answers?: AskAnswers }[] = []
  private readonly listeners = new Set<(event: AskRegistryEvent) => void>()

  register: EscalationAskRegistry['register'] = async (spec, _origin, options) => {
    const existing = this.asks.find((a) => a.requestId === options.requestId)
    if (existing) {
      return { askId: existing.askId }
    }
    const ask: (typeof this.asks)[number] = {
      askId: `ask_${this.asks.length + 1}`, requestId: options.requestId, spec, status: 'registered'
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
      l({ seq: 1, epoch: 'test', askId, paneKey: null, status: 'answered', result: { answers, skipped: [], summary: '' } })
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

export type HarnessOptions = {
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

export function createHarness(opts: HarnessOptions = {}) {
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
      hostId: 'local', workspaceKey: MEMBER_API, ownership: 'owned', repoIdentity: 'repo-api',
      branch: 'you/qrk-91', addedAt: '2026-12-07T09:50:00.000Z', addedBy: 'orchestrator'
    }
  ]

  let record: Workstream = {
    id: 'ws_1', schemaVersion: 1, name: 'QRK-91 terminal paste', slug: 'qrk-91', ownerHostId: 'local',
    createdAt: '2026-12-07T09:50:00.000Z', updatedAt: '2026-12-07T09:50:00.000Z', archivedAt: null,
    tracker: { provider: 'quirky', key: 'QRK-91', url: '', title: 'Fix paste', issueKind: 'bug' },
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: 'claude', liaisonEnabled: opts.liaisonEnabled ?? true },
    home: { hostId: 'local', workspaceKey: 'folder:home_1', folderPath: homeDir },
    orchestrator: {
      agent: 'claude', model: 'claude-sonnet-4-5', agentSessionId: ORCHESTRATOR,
      providerSessionId: null, state: 'running', restarts: []
    },
    liaison: {
      agent: 'claude', model: null, agentSessionId: 'liaison_1', providerSessionId: null,
      runId: 'run_liaison', state: opts.liaisonState ?? 'running', restarts: []
    },
    runId: 'run_1', members, todos: [], activity: [], decisions: [], rules: [],
    anchorRepoId: opts.anchorRepoId ?? null, authorship: {}, authorshipTrackedSince: '2026-12-07T09:50:00.000Z'
  }

  const signals: { target: 'orchestrator' | 'liaison'; signal: WorkstreamSignal | LiaisonSignal }[] = []
  const launchedWorkers: {
    sessionId: string; role: string; agent: string; interactive: boolean
    additionalDirectories: readonly string[]; brief: string; readOnly: boolean; memberKey: string | null
  }[] = []
  const sentTurns: { sessionId: string; text: string }[] = []
  const stoppedSessions: string[] = []
  const aliveSessions = new Set<string>()
  const retiredCalls: { askId: string | null; batchId: string | null }[][] = []
  const gitHeads = new Map<string, string>([[apiDir, 'head_api_1'], [webDir, 'head_web_1']])
  const treeFingerprints = new Map<string, string>([[apiDir, 'fp_api_1'], [webDir, 'fp_web_1']])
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
    workstream: Workstream; stage: PipelineStage; stageRun: StageRunState
    members: readonly Member[]; persistGateIntent?: (intent: GateRunIntent | null) => Promise<void>
  }) => Promise<MemberGateCheckResult[]> = async ({ members: ms }) =>
    ms.map((m) => ({ memberKey: m.workspaceKey, hostId: m.hostId, status: 'passed', summary: 'ok', outputTail: null }))

  const library: Record<string, PipelineLibraryEntry> = opts.pipelines ?? {
    'bug-fix': {
      id: 'bug-fix', filePath: join(tempRoot, 'pipelines/bug-fix.yaml'), rawYaml: '', valid: true,
      definition: bugFixDefinition(), issues: [], updatedAt: '2026-12-07T09:50:00.000Z'
    },
    feature: {
      id: 'feature', filePath: join(tempRoot, 'pipelines/feature.yaml'), rawYaml: '', valid: true,
      definition: featureDefinition(), issues: [], updatedAt: '2026-12-07T09:50:00.000Z'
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
      return Object.values(run.stages).some((s) => s.sessions.some((b) => b.sessionId === sessionId)) ? record.id : null
    }
  }

  const decisions = new WorkstreamDecisions({
    workstreams: workstreamsPort, registry,
    signal: (_id, target, s) => signals.push({ target, signal: s }),
    notify: (n) => notices.push(n), dismissNotice: (nId) => dismissedNotices.push(nId),
    canMove: () => true, paneKeyFor: () => 'pane_1',
    roleOf: (_id, caller) => {
      if (caller.agentSessionId === null) {
        return 'user'
      }
      if (caller.agentSessionId === record.orchestrator.agentSessionId) {
        return 'orchestrator'
      }
      return caller.agentSessionId === record.liaison?.agentSessionId ? 'liaison' : 'agent'
    },
    now: () => clock, setTimer: () => () => undefined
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
    gateRunner: { lease, runGate: (args) => gateHandler(args) },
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
      return workspaceKey === 'folder:home_1' ? { kind: 'folder', path: homeDir } : null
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
            agent === 'claude' ? { canLoad: true } : { canLoad: false, reason: `${skill} is not shared with ${agent}` }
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
        sessionId, role: args.role, agent: args.agent, interactive: args.interactive,
        additionalDirectories: args.additionalDirectories, brief: args.brief, readOnly: args.readOnly,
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
    ...(opts.useRealLockedTests ? { userDataDir: tempRoot } : { readLockedTestSha: async () => 'sha256_locked_test' }),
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
    gitRemoveTempWorktree: async (dir, path) => { removedTempWorktrees.push({ dir, path }) },
    gitWorktreePrune: async (dir) => { prunedDirs.push(dir) },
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
    tempRoot, homeDir, apiDir, webDir, pipelines, decisions, registry, lease, library, signals,
    launchedWorkers, sentTurns, stoppedSessions, aliveSessions, retiredCalls, gitHeads, treeFingerprints,
    diffNumstats, changedFilesMap, existingFiles, peerStates, restoredOverlays, removedTempWorktrees,
    prunedDirs, gitDirty, busyMembers, unresolvableWorkspaces,
    setFailOverlayRestore: (fail: boolean) => { failOverlayRestore = fail },
    setOnLaunchWorker: (fn: (() => Promise<void> | void) | null) => { onLaunchWorker = fn },
    setEnabledAgents: (next: EnabledAgentDescriptor[]) => { enabledAgents = next },
    setGateHandler: (fn: typeof gateHandler) => { gateHandler = fn },
    getWorkstream: () => structuredClone(record),
    mutateWorkstream: (fn: (draft: Workstream) => void) => workstreamsPort.mutate(record.id, fn),
    advanceClock: (ms: number) => { clock += ms },
    cleanup: () => rmSync(tempRoot, { recursive: true, force: true })
  }
}

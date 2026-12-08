// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createTestStore } from '@/store/slices/store-test-helpers'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../../../../shared/fork-workstreams/liaison-capability'
import { WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY } from '../../../../../shared/fork-workstreams/pipeline-capability'
import type {
  PipelineActivityKind,
  PipelineDefinition,
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { Decision } from '../../../../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { i18n } from '../../../i18n/i18n'

const mocks = vi.hoisted(() => ({
  activateWorkspaceKey: vi.fn(),
  openProvisionalTab: vi.fn(),
  runMutation: vi.fn(),
  openModal: vi.fn(),
  openStageDetail: vi.fn()
}))

vi.mock('../workstream-context-docs', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activateWorkspaceKey: (...args: unknown[]) => mocks.activateWorkspaceKey(...args)
}))

vi.mock('@/lib/structured-agent-session-launch-surface', () => ({
  openStructuredAgentSessionProvisionalTab: (...args: unknown[]) =>
    mocks.openProvisionalTab(...args)
}))

vi.mock('@/components/chat/session/ChatSession', () => ({
  ChatSession: () => <div data-testid="chat-session" />
}))

vi.mock('@/components/sidebar/use-workspace-reference-details', () => ({
  useWorkspaceReferenceDetails: () => ({ branch: 'main', review: null })
}))

vi.mock('./use-member-branch-review', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useMemberBranchReviews: () => new Map()
}))

import { useAppStore } from '@/store'
import { WorkstreamActivityRow } from '../WorkstreamActivityRow'
import { DashboardHeader } from './DashboardHeader'
import { DashboardOverviewTab } from './DashboardOverviewTab'
import { PipelineCard } from './PipelineCard'

function makeStage(
  id: string,
  name: string,
  overrides: Partial<PipelineStage> = {}
): PipelineStage {
  return {
    id,
    name,
    skill: null,
    prompt: 'Work on stage',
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

function makeStageState(stageId: string, overrides: Partial<StageRunState> = {}): StageRunState {
  return {
    stageId,
    status: 'waiting',
    round: 0,
    attempts: 0,
    relaunches: 0,
    consecutiveCheckErrors: 0,
    extraRounds: 0,
    extraAttempts: 0,
    extraRelaunches: 0,
    castOverrides: {},
    allowPromptOnly: false,
    startingCommitByMember: {},
    sessions: [],
    rounds: [],
    verdicts: [],
    gateResults: [],
    gateRun: null,
    checkWrittenPaths: {},
    declaredTest: null,
    lockedTest: null,
    reproTestModifiedByFix: false,
    outputs: {},
    handoffNote: null,
    passedBy: null,
    skippedBy: null,
    skipReason: null,
    openedAt: '2026-12-07T10:00:00.000Z',
    finishedAt: null,
    ...overrides
  }
}

function makeBugDefinition(): PipelineDefinition {
  return {
    id: 'bug-fix',
    name: 'Bug fix',
    description: '',
    defaultFor: ['bug'],
    stages: [
      makeStage('reproduce', 'Reproduce', {
        gate: { kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 600, attempts: 3 },
        required: true
      }),
      makeStage('fix', 'Fix', {
        gate: {
          kind: 'evidence',
          check: 'fails-at-base-passes-now',
          timeoutSeconds: 600,
          attempts: 3
        }
      }),
      makeStage('simplify', 'Simplify', {
        rounds: { mode: 'single-agent', max: 2, stopOnNoProgress: true }
      }),
      makeStage('review', 'Review', {
        gate: { kind: 'reviewer' },
        rounds: { mode: 'check-then-fix', max: 3, stopOnNoProgress: true },
        required: true
      }),
      makeStage('draft-pr', 'Draft PR', {
        gate: { kind: 'evidence', check: 'draft-pr-open', timeoutSeconds: 60, attempts: 3 }
      })
    ]
  }
}

function makeWorkstream(
  pipelineRun: PipelineRun | null,
  overrides: Partial<Workstream> = {}
): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'QRK-91 terminal paste',
    slug: 'qrk-91-terminal-paste',
    ownerHostId: 'local',
    createdAt: '2026-12-07T09:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z',
    archivedAt: null,
    tracker: { provider: 'quirky', key: 'QRK-91', url: '', title: 'Terminal paste' },
    branchBase: 'you/qrk-91-terminal-paste',
    settings: { workerCap: 4, defaultWorkerAgent: 'claude', liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:ws-1', folderPath: '/ws/ws-1' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch-1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members: [],
    todos: [],
    activity: [],
    decisions: [],
    rules: [],
    pipelineRun,
    ...overrides
  }
}

const mountedRoots: Root[] = []

async function mount(element: React.ReactElement): Promise<HTMLDivElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(<TooltipProvider>{element}</TooltipProvider>)
  })
  return container
}

function seedStore(ws: Workstream, extra: Record<string, unknown> = {}): void {
  const base = createTestStore().getState()
  useAppStore.setState({
    ...base,
    workstreamsById: { [ws.id]: ws },
    runWorkstreamMutation: mocks.runMutation,
    openModal: mocks.openModal,
    ...extra
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  await i18n.changeLanguage('en')
})

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots.splice(0)) {
      root.unmount()
    }
  })
  document.body.innerHTML = ''
})

describe('PipelineCard and Dashboard integration', () => {
  it('renders running state with status strip, stage pills, gate badge, cast line, handoff link, and opens stage sheet on pill click', async () => {
    const def = makeBugDefinition()
    const run: PipelineRun = {
      id: 'prun-1',
      pipelineId: 'bug-fix',
      definition: def,
      status: 'running',
      currentStageId: 'review',
      stages: {
        reproduce: makeStageState('reproduce', { status: 'passed', passedBy: 'gate' }),
        fix: makeStageState('fix', { status: 'passed', passedBy: 'gate' }),
        simplify: makeStageState('simplify', {
          status: 'passed',
          passedBy: 'gate',
          round: 2,
          handoffNote: 'Removed duplicate paste guard.'
        }),
        review: makeStageState('review', {
          status: 'in-round',
          round: 2,
          sessions: [
            {
              sessionId: 'sess-check-2',
              role: 'check',
              memberKey: 'folder:ws-1',
              hostId: 'local',
              surface: 'chat',
              agent: 'codex',
              model: 'gpt-5.5',
              family: 'openai',
              castReason: 'different family from authors: Claude',
              round: 2,
              relaunchOf: null,
              taintedAsAuthor: false,
              startedAt: '2026-12-07T10:05:00.000Z',
              endedAt: null
            }
          ],
          verdicts: [
            {
              bySessionId: 'sess-check-2',
              relayedBy: null,
              memberKey: 'folder:ws-1',
              round: 2,
              status: 'pass',
              summary: 'Clean',
              findingKeys: [],
              headByMember: {},
              at: '2026-12-07T10:08:00.000Z'
            }
          ]
        }),
        'draft-pr': makeStageState('draft-pr', { status: 'waiting' })
      },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T10:08:00.000Z'
    }
    const ws = makeWorkstream(run, {
      todos: [
        {
          id: 'todo-1',
          text: 'Verify terminal paste',
          state: 'in-progress',
          ownerSessionId: null,
          createdBy: 'orchestrator',
          createdAt: '2026-12-07T09:05:00.000Z',
          updatedAt: '2026-12-07T09:05:00.000Z'
        }
      ]
    })
    seedStore(ws, { openStageDetail: mocks.openStageDetail })

    const container = await mount(<DashboardOverviewTab workstream={ws} />)
    const strip = container.querySelector('[data-stat="pipeline-stage"]')!
    expect(strip.textContent).toContain('Stage 4 of 5 · Review')
    expect(strip.textContent).toContain('round 2 of 3')

    const cards = Array.from(container.querySelectorAll('[data-testid]')).map((el) =>
      el.getAttribute('data-testid')
    )
    const pipelineIdx = cards.indexOf('pipeline-card')
    const decisionsIdx = cards.indexOf('decisions-card')
    const progressIdx = cards.indexOf('progress-card')
    expect(pipelineIdx).toBeGreaterThan(-1)
    expect(pipelineIdx).toBeLessThan(decisionsIdx)
    expect(progressIdx).toBeGreaterThan(decisionsIdx)

    expect(container.querySelector('[data-testid="pipeline-gate-badge"]')?.textContent).toContain(
      'Reviewer verdict: PASS'
    )
    expect(container.querySelector('[data-testid="pipeline-cast-line"]')?.textContent).toContain(
      'Checking: Codex · gpt-5.5 (different family from authors: Claude)'
    )
    expect(container.querySelector('[data-testid="pipeline-handoff-link"]')?.textContent).toContain(
      'Handoff from Simplify →'
    )

    fireEvent.click(container.querySelector('[data-testid="pipeline-stage-review"]')!)
    expect(mocks.openStageDetail).toHaveBeenCalledWith('ws-1', 'review')
  })

  it('renders needs-you state with stage approval decision in DecisionsCard', async () => {
    const def: PipelineDefinition = {
      id: 'feature',
      name: 'Feature',
      description: '',
      defaultFor: ['task'],
      stages: [
        makeStage('brainstorm', 'Brainstorm', { interactive: true, gate: { kind: 'approval' } }),
        makeStage('tech-spec', 'Tech spec', { gate: { kind: 'approval' }, handoffApproval: true })
      ]
    }
    const run: PipelineRun = {
      id: 'prun-2',
      pipelineId: 'feature',
      definition: def,
      status: 'running',
      currentStageId: 'tech-spec',
      stages: {
        brainstorm: makeStageState('brainstorm', { status: 'passed', passedBy: 'approved' }),
        'tech-spec': makeStageState('tech-spec', { status: 'waiting-on-you' })
      },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    const decision: Decision = {
      id: 'dec-1',
      number: 1,
      question: 'Approve the tech spec and start Implement?',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'send-back', label: 'Request changes…' }
      ],
      presented: null,
      refs: { todoIds: [], workerSessionIds: [] },
      floor: null,
      source: { kind: 'pipeline', workerSessionId: null, requestId: 'pipeline:1' },
      state: 'waiting-on-you',
      askId: null,
      batchId: null,
      sentAt: null,
      settlement: null,
      history: [],
      retired: false,
      createdAt: '2026-12-07T10:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z',
      stage: {
        kind: 'stage-approval',
        pipelineRunId: 'prun-2',
        stageId: 'tech-spec',
        round: null,
        sessionId: null,
        skill: null,
        degradedFrom: [],
        memberKeys: []
      }
    }
    const ws = makeWorkstream(run, { decisions: [decision] })
    seedStore(ws)

    const container = await mount(<DashboardOverviewTab workstream={ws} />)
    expect(container.querySelector('[data-stat="pipeline-stage"]')?.textContent).toContain(
      'waiting on your approval'
    )
    expect(container.querySelector('[data-testid="pipeline-gate-badge"]')?.textContent).toContain(
      'Your approval · handoff needs approval'
    )
    expect(container.querySelector('[data-testid="decisions-card"]')?.textContent).toContain(
      'Approve the tech spec and start Implement?'
    )
  })

  it('renders interactive stage controls to open the session and ask to advance', async () => {
    const def: PipelineDefinition = {
      id: 'feature',
      name: 'Feature',
      description: '',
      defaultFor: ['task'],
      stages: [
        makeStage('brainstorm', 'Brainstorm', {
          interactive: true,
          gate: { kind: 'approval' },
          outputs: [{ key: 'logic', path: 'logic.md' }]
        })
      ]
    }
    const run: PipelineRun = {
      id: 'prun-3',
      pipelineId: 'feature',
      definition: def,
      status: 'running',
      currentStageId: 'brainstorm',
      stages: {
        brainstorm: makeStageState('brainstorm', {
          status: 'waiting-on-you',
          sessions: [
            {
              sessionId: 'sess-brainstorm',
              role: 'work',
              memberKey: null,
              hostId: 'local',
              surface: 'chat',
              agent: 'claude',
              model: 'opus',
              family: 'claude',
              castReason: 'stage cast',
              round: null,
              relaunchOf: null,
              taintedAsAuthor: false,
              startedAt: '2026-12-07T09:00:00.000Z',
              endedAt: null
            }
          ]
        })
      },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T09:00:00.000Z'
    }
    const ws = makeWorkstream(run)
    mocks.runMutation.mockResolvedValue({
      outcome: 'missing-outputs',
      workstream: ws,
      missingOutputs: [{ key: 'logic', path: 'logic.md' }]
    })
    seedStore(ws)

    const container = await mount(<DashboardOverviewTab workstream={ws} />)
    expect(container.querySelector('[data-stat="pipeline-stage"]')?.textContent).toContain(
      'waiting for you in the session'
    )
    expect(container.querySelector('[data-testid="pipeline-gate-badge"]')?.textContent).toContain(
      'logic.md exists · Your approval'
    )

    const openBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="pipeline-open-session-btn"]'
    )!
    expect(openBtn.textContent).toContain('Open brainstorm session')
    fireEvent.click(openBtn)
    expect(mocks.activateWorkspaceKey).toHaveBeenCalledWith('folder:ws-1', 'local')
    expect(mocks.openProvisionalTab).toHaveBeenCalledWith({
      worktreeId: 'folder:ws-1',
      executionHostId: 'local',
      sessionId: 'sess-brainstorm',
      agent: 'claude'
    })

    const advanceBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="pipeline-ask-advance-btn"]'
    )!
    await act(async () => {
      fireEvent.click(advanceBtn)
    })
    expect(mocks.runMutation).toHaveBeenCalledWith('ws-1', 'stageAdvance', {
      id: 'ws-1',
      stageId: 'brainstorm'
    })
    await waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('logic.md')
    )
  })

  it('renders gate-failed state with reason and attempt count', async () => {
    const def = makeBugDefinition()
    const run: PipelineRun = {
      id: 'prun-4',
      pipelineId: 'bug-fix',
      definition: def,
      status: 'running',
      currentStageId: 'reproduce',
      stages: {
        reproduce: makeStageState('reproduce', {
          status: 'open',
          attempts: 2,
          gateResults: [
            {
              memberKey: 'repo-1',
              hostId: 'local',
              status: 'failed',
              summary: 'terminal-paste.test.ts passed instead of failing',
              outputTail: '1 passed'
            }
          ]
        }),
        fix: makeStageState('fix'),
        simplify: makeStageState('simplify'),
        review: makeStageState('review'),
        'draft-pr': makeStageState('draft-pr')
      },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T09:10:00.000Z'
    }
    const ws = makeWorkstream(run)
    seedStore(ws)

    const container = await mount(<DashboardOverviewTab workstream={ws} />)
    expect(container.querySelector('[data-stat="pipeline-stage"]')?.textContent).toContain(
      'gate failed · attempt 2 of 3'
    )
    const banner = container.querySelector('[data-testid="pipeline-gate-failed-banner"]')!
    expect(banner.textContent).toContain('Attempt 2 of 3')
    expect(banner.textContent).toContain('terminal-paste.test.ts passed instead of failing')
  })

  it('renders folder workspace degraded gate state as approval instead', async () => {
    const def = makeBugDefinition()
    const run: PipelineRun = {
      id: 'prun-5',
      pipelineId: 'bug-fix',
      definition: def,
      status: 'running',
      currentStageId: 'draft-pr',
      stages: {
        reproduce: makeStageState('reproduce', { status: 'passed', passedBy: 'gate' }),
        fix: makeStageState('fix', { status: 'passed', passedBy: 'gate' }),
        simplify: makeStageState('simplify', { status: 'passed', passedBy: 'gate' }),
        review: makeStageState('review', { status: 'passed', passedBy: 'gate' }),
        'draft-pr': makeStageState('draft-pr', {
          status: 'waiting-on-you',
          gateResults: [
            {
              memberKey: 'notes/',
              hostId: 'local',
              status: 'not-applicable',
              reason: 'folder-workspace',
              summary: "doesn't apply here",
              outputTail: null
            }
          ]
        })
      },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    const ws = makeWorkstream(run)
    seedStore(ws)

    const container = await mount(<DashboardOverviewTab workstream={ws} />)
    expect(container.querySelector('[data-stat="pipeline-stage"]')?.textContent).toContain(
      "doesn't apply here · your approval instead"
    )
    expect(container.querySelector('[data-testid="pipeline-gate-badge"]')?.textContent).toContain(
      'Draft PR open → your approval'
    )
    expect(container.querySelector('[data-testid="pipeline-folder-degraded-banner"]')).toBeTruthy()
  })

  it('renders done state with skipped stage reason', async () => {
    const def = makeBugDefinition()
    const run: PipelineRun = {
      id: 'prun-6',
      pipelineId: 'bug-fix',
      definition: def,
      status: 'completed',
      currentStageId: null,
      stages: {
        reproduce: makeStageState('reproduce', { status: 'passed', passedBy: 'gate' }),
        fix: makeStageState('fix', { status: 'passed', passedBy: 'gate' }),
        simplify: makeStageState('simplify', {
          status: 'skipped',
          skippedBy: 'condition',
          skipReason: 'diff under 20 lines (pipeline condition)'
        }),
        review: makeStageState('review', { status: 'passed', passedBy: 'gate', round: 1 }),
        'draft-pr': makeStageState('draft-pr', { status: 'passed', passedBy: 'gate' })
      },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T10:30:00.000Z'
    }
    const ws = makeWorkstream(run)
    seedStore(ws)

    const container = await mount(<DashboardOverviewTab workstream={ws} />)
    expect(container.querySelector('[data-stat="pipeline-stage"]')?.textContent).toContain(
      'Pipeline complete'
    )
    expect(
      container.querySelector('[data-testid="pipeline-stage-simplify"]')?.textContent
    ).toContain('skipped: diff under 20 lines (pipeline condition)')
  })

  it('renders session-stuck and waiting-on-orchestrator banners following the gate-failed treatment', async () => {
    const def = makeBugDefinition()
    const run: PipelineRun = {
      id: 'prun-7',
      pipelineId: 'bug-fix',
      definition: def,
      status: 'running',
      currentStageId: 'fix',
      stages: {
        reproduce: makeStageState('reproduce', { status: 'passed', passedBy: 'gate' }),
        fix: makeStageState('fix', { status: 'open', relaunches: 1 }),
        simplify: makeStageState('simplify'),
        review: makeStageState('review'),
        'draft-pr': makeStageState('draft-pr')
      },
      orchestratorUnresponsiveSince: '2026-12-07T10:15:00.000Z',
      rewakeSentAt: '2026-12-07T10:05:00.000Z',
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T10:15:00.000Z'
    }
    const ws = makeWorkstream(run, {
      activity: [
        {
          at: '2026-12-07T10:10:00.000Z',
          kind: 'milestone',
          pipelineKind: 'stage-stuck',
          summary: 'No file change for 20 minutes; orchestrator nudged fix-1',
          subject: 'fix'
        }
      ]
    })
    seedStore(ws)

    const container = await mount(<PipelineCard workstream={ws} />)
    const stuckBanner = container.querySelector('[data-testid="pipeline-stuck-banner"]')!
    expect(stuckBanner.textContent).toContain('Stage session stuck')
    expect(stuckBanner.textContent).toContain('No file change for 20 minutes')
    expect(stuckBanner.textContent).toContain('Orchestrator relaunches: 1 of 2')

    const waitingBanner = container.querySelector(
      '[data-testid="pipeline-orchestrator-waiting-banner"]'
    )!
    expect(waitingBanner.textContent).toContain('Waiting on the orchestrator')
    expect(waitingBanner.textContent).toContain('Quirky re-woke it')
  })

  it('gates DashboardHeader pipeline menu and PipelineCard on workstream-pipelines.v1 capability', async () => {
    const def = makeBugDefinition()
    const run: PipelineRun = {
      id: 'prun-8',
      pipelineId: 'bug-fix',
      definition: def,
      status: 'running',
      currentStageId: 'fix',
      stages: {
        reproduce: makeStageState('reproduce', { status: 'passed', passedBy: 'gate' }),
        fix: makeStageState('fix', { status: 'open' }),
        simplify: makeStageState('simplify'),
        review: makeStageState('review'),
        'draft-pr': makeStageState('draft-pr')
      },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    const ws = makeWorkstream(run, {
      ownerHostId: 'runtime:env-old',
      home: { hostId: 'runtime:env-old', workspaceKey: 'folder:ws-1', folderPath: '/ws/ws-1' }
    })
    seedStore(ws, {
      runtimeStatusByEnvironmentId: new Map([
        [
          'env-old',
          { status: { capabilities: [WORKSTREAM_LIAISON_RUNTIME_CAPABILITY] }, checkedAt: 1 }
        ]
      ])
    })

    const headerWithoutCap = await mount(
      <DashboardHeader workstream={ws} ruleCount={0} onOpenRules={() => {}} />
    )
    expect(headerWithoutCap.querySelector('[data-testid="pipeline-menu"]')).toBeNull()

    const tabWithoutCap = await mount(<DashboardOverviewTab workstream={ws} />)
    expect(tabWithoutCap.querySelector('[data-testid="pipeline-card"]')).toBeNull()

    seedStore(ws, {
      runtimeStatusByEnvironmentId: new Map([
        [
          'env-old',
          {
            status: {
              capabilities: [
                WORKSTREAM_LIAISON_RUNTIME_CAPABILITY,
                WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY
              ]
            },
            checkedAt: 1
          }
        ]
      ])
    })

    const headerWithCap = await mount(
      <DashboardHeader workstream={ws} ruleCount={0} onOpenRules={() => {}} />
    )
    expect(headerWithCap.querySelector('[data-testid="pipeline-menu"]')).toBeTruthy()
  })

  it('renders all 9 PipelineActivityKinds including wire-projected milestone entries', async () => {
    const kinds: PipelineActivityKind[] = [
      'pipeline-applied',
      'pipeline-switched',
      'stage-opened',
      'stage-passed',
      'stage-skipped',
      'stage-gate-failed',
      'stage-verdict-refused',
      'stage-stuck',
      'pipeline-completed'
    ]
    const container = await mount(
      <div>
        {kinds.map((pipelineKind) => (
          <WorkstreamActivityRow
            key={pipelineKind}
            entry={{
              at: '2026-12-07T10:00:00.000Z',
              kind: 'milestone',
              pipelineKind,
              summary: `event ${pipelineKind}`,
              subject: null
            }}
          />
        ))}
      </div>
    )
    for (const kind of kinds) {
      expect(container.querySelector(`[data-activity-kind="${kind}"]`)).toBeTruthy()
    }
  })
})

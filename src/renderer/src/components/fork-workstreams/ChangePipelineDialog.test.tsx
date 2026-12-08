// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createTestStore } from '@/store/slices/store-test-helpers'
import { useAppStore } from '@/store'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import { i18n } from '../../i18n/i18n'
import ChangePipelineDialog from './ChangePipelineDialog'

const mocks = vi.hoisted(() => ({
  runMutation: vi.fn(),
  closeModal: vi.fn()
}))

function makeStage(id: string, name: string): PipelineStage {
  return {
    id,
    name,
    skill: null,
    prompt: 'Do work',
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
    }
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
    openedAt: null,
    finishedAt: null,
    ...overrides
  }
}

const FEATURE_DEF: PipelineDefinition = {
  id: 'feature',
  name: 'Feature',
  description: '',
  defaultFor: ['task'],
  stages: [
    makeStage('brainstorm', 'Brainstorm'),
    makeStage('tech-spec', 'Tech spec'),
    makeStage('implement', 'Implement'),
    makeStage('review', 'Review')
  ]
}

const BUG_DEF: PipelineDefinition = {
  id: 'bug-fix',
  name: 'Bug fix',
  description: '',
  defaultFor: ['bug'],
  stages: [
    makeStage('reproduce', 'Reproduce'),
    makeStage('fix', 'Fix'),
    makeStage('review', 'Review')
  ]
}

const PIPELINES: PipelineLibraryEntry[] = [
  {
    id: 'feature',
    filePath: '/pipelines/feature.yaml',
    rawYaml: '',
    valid: true,
    definition: FEATURE_DEF,
    issues: [],
    updatedAt: '2026-12-07T00:00:00.000Z'
  },
  {
    id: 'bug-fix',
    filePath: '/pipelines/bug-fix.yaml',
    rawYaml: '',
    valid: true,
    definition: BUG_DEF,
    issues: [],
    updatedAt: '2026-12-07T00:00:00.000Z'
  }
]

function makeWorkstream(pipelineRun: PipelineRun | null, decisions: Decision[] = []): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'QRK-120 worktree badges',
    slug: 'qrk-120',
    ownerHostId: 'local',
    createdAt: '2026-12-07T09:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/qrk-120',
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
    decisions,
    rules: [],
    pipelineRun
  }
}

const mountedRoots: Root[] = []

function renderDialog(ws: Workstream): void {
  const base = createTestStore().getState()
  useAppStore.setState({
    ...base,
    modalData: { workstreamId: ws.id },
    workstreamsById: { [ws.id]: ws },
    pipelines: PIPELINES,
    pipelinesHydrated: true,
    runWorkstreamMutation: mocks.runMutation,
    closeModal: mocks.closeModal
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  act(() => {
    root.render(
      <TooltipProvider>
        <ChangePipelineDialog />
      </TooltipProvider>
    )
  })
}

async function selectStartStage(label: string): Promise<void> {
  const trigger = document.body.querySelector<HTMLElement>(
    '[data-testid="change-pipeline-start-stage"]'
  )!
  await act(async () => {
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
  })
  const option = await waitFor(() => {
    const match = Array.from(document.body.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent?.trim() === label
    )
    if (!match) {
      throw new Error(`Option not found: ${label}`)
    }
    return match
  })
  await act(async () => {
    fireEvent.click(option)
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
  mocks.runMutation.mockResolvedValue({ workstream: {} })
  await i18n.changeLanguage('en')
})

afterEach(() => {
  act(() => {
    for (const root of mountedRoots.splice(0)) {
      root.unmount()
    }
  })
  document.body.innerHTML = ''
})

describe('ChangePipelineDialog', () => {
  it('applies a pipeline to a workstream without a pipeline and notes skipped earlier stages', async () => {
    const ws = makeWorkstream(null)
    renderDialog(ws)

    expect(document.body.textContent).toContain('currently: no pipeline')
    await selectStartStage('Implement')

    const note = document.body.querySelector('[data-testid="change-pipeline-switch-note"]')!
    expect(note.textContent).toContain('Brainstorm, Tech spec will show as skipped by you.')
    expect(
      document.body.querySelector('[data-testid="change-pipeline-running-warning"]')
    ).toBeNull()

    await act(async () => {
      fireEvent.click(document.body.querySelector('[data-testid="change-pipeline-confirm"]')!)
    })
    expect(mocks.runMutation).toHaveBeenCalledWith('ws-1', 'pipelineApply', {
      id: 'ws-1',
      pipelineId: 'feature',
      startStageId: 'implement'
    })
    expect(mocks.closeModal).toHaveBeenCalled()
  })

  it('switches a running pipeline, preserves passed matching stages, and warns how many sessions stop and decisions withdraw', async () => {
    const run: PipelineRun = {
      id: 'prun-old',
      pipelineId: 'bug-fix',
      definition: BUG_DEF,
      status: 'running',
      currentStageId: 'fix',
      stages: {
        reproduce: makeStageState('reproduce', { status: 'passed', passedBy: 'gate' }),
        fix: makeStageState('fix', {
          status: 'open',
          sessions: [
            {
              sessionId: 'sess-1',
              role: 'work',
              memberKey: 'repo-1',
              hostId: 'local',
              surface: 'chat',
              agent: 'claude',
              model: null,
              family: 'claude',
              castReason: 'default',
              round: null,
              relaunchOf: null,
              taintedAsAuthor: false,
              startedAt: '2026-12-07T09:00:00.000Z',
              endedAt: null
            },
            {
              sessionId: 'sess-2',
              role: 'work',
              memberKey: 'repo-2',
              hostId: 'local',
              surface: 'chat',
              agent: 'claude',
              model: null,
              family: 'claude',
              castReason: 'default',
              round: null,
              relaunchOf: null,
              taintedAsAuthor: false,
              startedAt: '2026-12-07T09:05:00.000Z',
              endedAt: null
            }
          ]
        }),
        review: makeStageState('review', { status: 'passed', passedBy: 'gate' })
      },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T09:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    const openStageDecision: Decision = {
      id: 'dec-open',
      number: 1,
      question: 'Keep trying?',
      options: [{ id: 'keep-trying', label: 'Keep trying' }],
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
      createdAt: '2026-12-07T09:30:00.000Z',
      updatedAt: '2026-12-07T09:30:00.000Z',
      stage: {
        kind: 'attempts-exhausted',
        pipelineRunId: 'prun-old',
        stageId: 'fix',
        round: null,
        sessionId: null,
        skill: null,
        degradedFrom: [],
        memberKeys: []
      }
    }
    const ws = makeWorkstream(run, [openStageDecision])
    renderDialog(ws)

    const warning = document.body.querySelector('[data-testid="change-pipeline-running-warning"]')!
    expect(warning.textContent).toContain('2 running sessions will stop')
    expect(warning.textContent).toContain('1 open stage decision will be withdrawn')

    await act(async () => {
      fireEvent.click(document.body.querySelector('[data-testid="change-pipeline-confirm"]')!)
    })
    expect(mocks.runMutation).toHaveBeenCalledWith('ws-1', 'pipelineSwitch', {
      id: 'ws-1',
      pipelineId: 'feature',
      startStageId: 'brainstorm'
    })
  })
})

// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/slices/store-test-helpers'
import { useAppStore } from '@/store'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type {
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import { i18n } from '../../i18n/i18n'
import { StageDetailSheet } from './StageDetailSheet'
import {
  makeLedgerEntry,
  makeLensState,
  makeRecord,
  makeRound,
  makeTask
} from './StageTaskGraphTestFixtures'

const mocks = vi.hoisted(() => ({
  runMutation: vi.fn(),
  openDecisionDetail: vi.fn(),
  onClose: vi.fn()
}))

function makeStage(
  id: string,
  name: string,
  overrides: Partial<PipelineStage> = {}
): PipelineStage {
  return {
    id,
    name,
    skill: 'adversarial-review',
    prompt: 'Review',
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'reviewer' },
    rounds: { mode: 'check-then-fix', max: 3, stopOnNoProgress: true },
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: true,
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

function makeState(stageId: string, overrides: Partial<StageRunState> = {}): StageRunState {
  return {
    stageId,
    status: 'in-round',
    round: 2,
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

function makeWorkstream(reviewState: StageRunState, decisions: Decision[] = []): Workstream {
  const run: PipelineRun = {
    id: 'prun-1',
    pipelineId: 'bug-fix',
    definition: {
      id: 'bug-fix',
      name: 'Bug fix',
      description: '',
      defaultFor: ['bug'],
      stages: [
        makeStage('simplify', 'Simplify', {
          skill: null,
          required: false,
          gate: { kind: 'orchestrator' },
          rounds: { mode: 'single-agent', max: 2, stopOnNoProgress: true }
        }),
        makeStage('review', 'Review')
      ]
    },
    status: 'running',
    currentStageId: 'review',
    stages: {
      simplify: makeState('simplify', {
        status: 'passed',
        passedBy: 'gate',
        handoffNote: 'Removed duplicate paste buffer.'
      }),
      review: reviewState
    },
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    appliedAt: '2026-12-07T09:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z'
  }
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'QRK-91 terminal paste',
    slug: 'qrk-91-terminal-paste',
    ownerHostId: 'local',
    createdAt: '2026-12-07T09:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/qrk-91',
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
    pipelineRun: run
  }
}

const mountedRoots: Root[] = []

function renderSheet(ws: Workstream, stageId = 'review'): void {
  const base = createTestStore().getState()
  useAppStore.setState({
    ...base,
    workstreamsById: { [ws.id]: ws },
    runWorkstreamMutation: mocks.runMutation,
    openDecisionDetail: mocks.openDecisionDetail
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  act(() => {
    root.render(<StageDetailSheet workstreamId={ws.id} stageId={stageId} onClose={mocks.onClose} />)
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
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

describe('StageDetailSheet', () => {
  it('renders review stage details: gate results, rounds with agents, cast reason, handoff note, and skip action', async () => {
    const ws = makeWorkstream(
      makeState('review', {
        round: 2,
        sessions: [
          {
            sessionId: 'check-1',
            role: 'check',
            memberKey: 'quirky',
            hostId: 'local',
            surface: 'chat',
            agent: 'codex',
            model: 'gpt-5.5',
            family: 'openai',
            castReason: 'First eligible agent with different family from Claude',
            round: 1,
            relaunchOf: null,
            taintedAsAuthor: false,
            startedAt: '2026-12-07T10:00:00.000Z',
            endedAt: '2026-12-07T10:05:00.000Z'
          },
          {
            sessionId: 'fix-1',
            role: 'fix',
            memberKey: 'quirky',
            hostId: 'local',
            surface: 'chat',
            agent: 'claude',
            model: 'opus',
            family: 'claude',
            castReason: 'Continues Fix session',
            round: 1,
            relaunchOf: null,
            taintedAsAuthor: false,
            startedAt: '2026-12-07T10:05:00.000Z',
            endedAt: '2026-12-07T10:08:00.000Z'
          }
        ],
        rounds: [
          {
            round: 1,
            startedAt: '2026-12-07T10:00:00.000Z',
            treeFingerprintByMember: {},
            findingsSignature: 'sig-1',
            sessionIds: ['check-1', 'fix-1']
          }
        ],
        verdicts: [
          {
            bySessionId: 'check-1',
            relayedBy: null,
            memberKey: 'quirky',
            round: 1,
            status: 'fail',
            summary: '1 high, 2 low findings',
            findingKeys: ['f1', 'f2', 'f3'],
            headByMember: {},
            at: '2026-12-07T10:04:00.000Z'
          }
        ]
      })
    )
    renderSheet(ws)

    const sheet = document.body.querySelector('[data-testid="stage-detail-sheet"]')!
    expect(sheet.textContent).toContain('Review · stage 2 of 2')
    expect(sheet.querySelector('[data-testid="stage-gate-results"]')?.textContent).toContain(
      'NEEDS_FIXES'
    )
    const roundsText = sheet.querySelector('[data-testid="stage-rounds"]')?.textContent ?? ''
    expect(roundsText).toContain('Round 1')
    expect(roundsText).toContain('Codex · gpt-5.5')
    expect(roundsText).toContain('Claude · opus')
    expect(roundsText).toContain('3 findings')
    expect(sheet.querySelector('[data-testid="stage-cast-detail"]')?.textContent).toContain(
      'First eligible agent with different family from Claude'
    )
    expect(sheet.querySelector('[data-testid="stage-handoff-note"]')?.textContent).toContain(
      'Removed duplicate paste buffer.'
    )

    fireEvent.click(sheet.querySelector('[data-testid="stage-skip-btn"]')!)
    expect(sheet.textContent).toContain('This stage is marked required')
    const input = sheet.querySelector<HTMLInputElement>('input[aria-label="Reason for skipping"]')!
    fireEvent.change(input, { target: { value: 'Docs only change' } })
    await act(async () => {
      fireEvent.click(sheet.querySelector('[data-testid="stage-skip-confirm-btn"]')!)
    })
    expect(mocks.runMutation).toHaveBeenCalledWith('ws-1', 'stageSkipRequest', {
      id: 'ws-1',
      stageId: 'review',
      reason: 'Docs only change'
    })
  })

  it('renders capped state with cap decision controls and answers through decisionAnswer', async () => {
    const capDecision: Decision = {
      id: 'dec-cap',
      number: 4,
      question: 'Review hit 3 rounds with 1 low finding open. What now?',
      options: [
        { id: 'accept', label: 'Accept and continue' },
        { id: 'more-rounds', label: 'One more round' },
        { id: 'stop', label: 'Stop the pipeline' }
      ],
      presented: null,
      refs: { todoIds: [], workerSessionIds: [] },
      floor: 'required-stage',
      source: { kind: 'pipeline', workerSessionId: null, requestId: 'pipeline:cap' },
      state: 'waiting-on-you',
      askId: null,
      batchId: null,
      sentAt: null,
      settlement: null,
      history: [],
      retired: false,
      createdAt: '2026-12-07T10:15:00.000Z',
      updatedAt: '2026-12-07T10:15:00.000Z',
      stage: {
        kind: 'round-cap',
        pipelineRunId: 'prun-1',
        stageId: 'review',
        round: 3,
        sessionId: null,
        skill: null,
        degradedFrom: [],
        memberKeys: []
      }
    }
    const ws = makeWorkstream(
      makeState('review', {
        status: 'waiting-on-you',
        round: 3,
        rounds: [
          {
            round: 3,
            startedAt: '2026-12-07T10:12:00.000Z',
            treeFingerprintByMember: {},
            findingsSignature: 'sig-3',
            sessionIds: []
          }
        ]
      }),
      [capDecision]
    )
    renderSheet(ws)

    const sheet = document.body.querySelector('[data-testid="stage-detail-sheet"]')!
    expect(sheet.textContent).toContain("Round cap reached (3 of 3) and the gate hasn't passed.")
    const capCard = sheet.querySelector('[data-testid="stage-cap-decision"]')!
    expect(capCard.textContent).toContain('Round cap')
    expect(capCard.textContent).toContain('Review hit 3 rounds with 1 low finding open. What now?')

    const acceptBtn = Array.from(capCard.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Accept and continue'
    )!
    await act(async () => {
      fireEvent.click(acceptBtn)
    })
    expect(mocks.runMutation).toHaveBeenCalledWith('ws-1', 'decisionAnswer', {
      id: 'ws-1',
      decisionId: 'dec-cap',
      optionId: 'accept'
    })

    const openDecisionBtn = Array.from(capCard.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Open decision #4')
    )!
    fireEvent.click(openDecisionBtn)
    expect(mocks.openDecisionDetail).toHaveBeenCalledWith('ws-1', 'dec-cap')
  })

  it('mounts the task graph card for a task-graph stage state', () => {
    const ws = makeWorkstream(
      makeState('review', {
        taskGraph: {
          tasks: [makeTask('t1')],
          revision: 1,
          amendments: [],
          records: { t1: makeRecord({ status: 'running', attempt: 1 }) },
          greenByMember: {},
          integrationHeadByMember: {},
          gates: [],
          checkpoints: [],
          approval: 'not-required',
          mainTreePaused: false
        }
      })
    )
    renderSheet(ws)
    expect(document.body.querySelector('[data-testid="stage-task-graph"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="stage-review-round"]')).toBeNull()
  })

  it('mounts the review round card with this stage ledger entries', () => {
    const ws = makeWorkstream(
      makeState('review', {
        review: {
          entryGate: null,
          rounds: [makeRound({ lenses: { correctness: makeLensState('reported') } })],
          gates: [],
          greenByMember: {},
          integrationHeadByMember: {},
          stageStartByMember: {}
        }
      })
    )
    renderSheet({
      ...ws,
      rulingsLedger: [
        makeLedgerEntry('C-1', 'HIGH'),
        { ...makeLedgerEntry('X-9', 'LOW'), stageId: 'other' }
      ]
    })
    expect(document.body.querySelector('[data-testid="stage-review-round"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="finding-row-C-1"]')).not.toBeNull()
    expect(document.body.querySelector('[data-testid="finding-row-X-9"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="stage-task-graph"]')).toBeNull()
  })
})

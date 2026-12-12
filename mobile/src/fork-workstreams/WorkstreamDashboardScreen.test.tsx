import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/liaison-capability'
import { WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/liaison-summary-capability'
import type {
  LedgerEntry,
  LensRoundRecord,
  TaskRunRecord,
  TaskStatus
} from '../../../src/shared/fork-workstreams/pipeline-stage-kinds-types'
import type { LiaisonSummaryVersion } from '../../../src/shared/fork-workstreams/liaison-summary-types'
import type {
  Decision,
  WorkstreamLiaison
} from '../../../src/shared/fork-workstreams/workstream-decision-types'
import type {
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../../src/shared/fork-workstreams/workstream-pipeline-types'
import { colors } from '../theme/mobile-theme'
import type { RpcClient } from '../transport/rpc-client'
import { WorkstreamDashboardScreen } from './WorkstreamDashboardScreen'
import { WorkstreamListSection } from './WorkstreamListSection'
import type { WorkstreamEntry } from './use-workstreams'

const mocks = vi.hoisted(() => {
  const entries: WorkstreamEntry[] = []
  return {
    entries,
    keyboard: { height: 0, visible: false },
    answerWorkstreamDecision: vi.fn(),
    markWorkstreamSummarySeen: vi.fn(),
    summaryStamp: vi.fn()
  }
})

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  CircleCheck: 'CircleCheck',
  CircleHelp: 'CircleHelp'
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../platform/haptics', () => ({
  triggerError: () => {},
  triggerSelection: () => {}
}))
vi.mock('../platform/keyboard-occlusion', () => ({
  useSoftKeyboard: () => mocks.keyboard
}))
vi.mock('./use-workstreams', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./use-workstreams')>()),
  useWorkstreams: () => mocks.entries,
  answerWorkstreamDecision: mocks.answerWorkstreamDecision,
  markWorkstreamSummarySeen: mocks.markWorkstreamSummarySeen
}))
vi.mock('../../../src/shared/fork-workstreams/liaison-summary-stamp', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('../../../src/shared/fork-workstreams/liaison-summary-stamp')
    >()
  mocks.summaryStamp.mockImplementation(original.summaryStamp)
  return { ...original, summaryStamp: mocks.summaryStamp }
})
vi.mock('../session/MobileNativeChatOverlay', () => ({
  MobileNativeChatOverlay: 'MobileNativeChatOverlay'
}))
vi.mock('../session/use-mobile-native-chat-controller', () => ({
  useMobileNativeChatController: () => ({
    nativeChatAgent: 'claude',
    nativeChatCommandRefusalCauses: null,
    nativeChatSessionOptions: null,
    nativeChatSkillCatalogRef: { current: undefined },
    handleNativeChatSendWithOutcome: async () => 'accepted',
    readSeededLaunchDraft: () => null
  })
}))
vi.mock('../session/use-mobile-native-chat-send-error', () => ({
  useMobileNativeChatSendError: () => ({
    message: null,
    show: () => {},
    clear: () => {},
    keepWhile: () => {},
    bannerMountedRef: { current: false }
  })
}))
vi.mock('../session/use-mobile-native-chat-file-attachments', () => ({
  useMobileNativeChatFileAttachments: () => ({
    files: [],
    attachFiles: async () => {},
    removeFiles: () => {}
  })
}))
vi.mock('../session/use-mobile-native-chat-image-attachments', () => ({
  useMobileNativeChatImageAttachments: () => ({
    attachments: [],
    isAttaching: false,
    attachImage: async () => {},
    removeAttachment: () => {},
    sendNativeChat: async () => true
  })
}))
vi.mock('../session/use-mobile-native-chat-structured-composer', () => ({
  useMobileNativeChatStructuredComposer: () => null
}))
vi.mock('../session/use-mobile-send-completion-generation', () => ({
  useMobileSendCompletionGeneration: () => () => 0
}))

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

const CAPABLE = [WORKSTREAM_LIAISON_RUNTIME_CAPABILITY]
const CAPABLE_WITH_SUMMARY = [
  WORKSTREAM_LIAISON_RUNTIME_CAPABILITY,
  WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY
]
const AT = '2026-12-03T10:00:00.000Z'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answering is mocked above, so the screen only passes this client through.
const client = { sendRequest: vi.fn() } as unknown as RpcClient

const liaison: WorkstreamLiaison = {
  agent: 'claude',
  model: null,
  agentSessionId: 'sess-liaison',
  providerSessionId: null,
  runId: 'run-1',
  state: 'running',
  restarts: []
}

function decision(number: number, question: string): Decision {
  return {
    id: `dec_${number}`,
    number,
    question,
    options: [
      { id: 'opt-helper', label: 'Write the helper' },
      { id: 'opt-allow', label: 'Allow decimal.js' }
    ],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'waiting-on-you',
    askId: `ask_${number}`,
    batchId: 'batch_1',
    sentAt: AT,
    settlement: null,
    history: [],
    retired: false,
    createdAt: AT,
    updatedAt: AT
  }
}

function summaryVersion(
  version: number,
  overrides: Partial<LiaisonSummaryVersion> = {}
): LiaisonSummaryVersion {
  return {
    version,
    whereThingsStand: `Stand v${version}`,
    next: `Next v${version}`,
    risks: '',
    reason: 'report',
    writtenAt: AT,
    ...overrides
  }
}

function entry(overrides: Partial<WorkstreamEntry> = {}): WorkstreamEntry {
  return {
    summary: {
      id: 'ws_1',
      name: 'ACME-412 checkout tax',
      tracker: null,
      archivedAt: null,
      rollup: { needsYou: 0, working: 3, done: 2 },
      liveWorkerCount: 3,
      home: { hostId: 'local', workspaceKey: 'worktree:wt-home', folderPath: '/tmp/home' },
      orchestrator: { agentSessionId: 'sess-orch', state: 'running' }
    },
    members: [],
    todos: [],
    decisions: [],
    rules: [],
    liaison,
    liaisonEnabled: true,
    liaisonCapable: true,
    liaisonSummaries: [],
    liaisonSummarySeenVersion: 0,
    lastOrchestratorReportAt: null,
    orchestratorSessionId: 'sess-orch',
    orchestratorAgent: 'claude',
    liaisonSummaryCapable: true,
    ...overrides
  }
}

function pipelineStage(id: string, name: string): PipelineStage {
  return {
    id,
    name,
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
      noProgressMinutes: 10,
      relaunches: 1
    }
  }
}

function stageState(stageId: string, overrides: Partial<StageRunState>): StageRunState {
  return {
    stageId,
    status: 'open',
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

function pipelineRunAt(stageId: string, name: string, state: StageRunState): PipelineRun {
  return {
    id: 'run_1',
    pipelineId: 'pipe_1',
    definition: {
      id: 'pipe_1',
      name: 'Pipeline',
      description: '',
      defaultFor: [],
      stages: [pipelineStage(stageId, name)]
    },
    status: 'running',
    currentStageId: stageId,
    stages: { [stageId]: state },
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    appliedAt: AT,
    updatedAt: AT
  }
}

function taskRecord(status: TaskStatus, heldBy: string[] = []): TaskRunRecord {
  return {
    status,
    attempt: 1,
    base: null,
    headAtDispatch: null,
    worktreePath: null,
    branch: null,
    sessionId: null,
    treeHash: null,
    commit: null,
    mergeCommit: null,
    heldBy,
    stopReason: null,
    reworkRulings: [],
    waitingForSlotSince: null,
    degraded: null
  }
}

function taskSpec(id: string, title: string) {
  return {
    id,
    title,
    contract: '',
    acceptance: [],
    scopeFiles: [],
    memberKey: 'm1',
    dependsOn: [],
    orderAfter: []
  }
}

function taskGraphState(): StageRunState {
  return stageState('tasks', {
    taskGraph: {
      tasks: [
        taskSpec('a', 'Rate lookup'),
        taskSpec('b', 'Totals'),
        taskSpec('c', 'Rounding'),
        taskSpec('d', 'Receipts')
      ],
      revision: 1,
      amendments: [],
      records: {
        a: taskRecord('merged'),
        b: taskRecord('running'),
        c: taskRecord('accepted', ['b']),
        d: taskRecord('stopped')
      },
      greenByMember: {},
      integrationHeadByMember: {},
      gates: [],
      checkpoints: [],
      approval: 'approved',
      mainTreePaused: false
    }
  })
}

function lensRound(): LensRoundRecord {
  const lens = (status: 'reported' | 'running') => ({
    sessionId: null,
    status,
    relaunches: 0,
    report: null
  })
  return {
    round: 1,
    mode: 'full',
    rangeBase: 'a',
    rangeHead: 'b',
    lenses: { l1: lens('reported'), l2: lens('reported'), l3: lens('running') },
    rulingsComplete: false,
    fixPackets: []
  }
}

function reviewState(): StageRunState {
  return stageState('review', {
    review: {
      entryGate: null,
      rounds: [lensRound()],
      gates: [],
      greenByMember: {},
      integrationHeadByMember: {},
      stageStartByMember: {}
    }
  })
}

function ledgerEntry(
  id: string,
  severity: 'CRITICAL' | 'HIGH' | 'LOW',
  ruling: LedgerEntry['ruling']
): LedgerEntry {
  return {
    finding: {
      id,
      lensId: 'l1',
      title: id,
      detail: '',
      severity,
      confidence: 'HIGH',
      category: 'bug',
      location: null,
      evidence: []
    },
    ruling,
    stageId: 'review',
    origin: 'review',
    firstRound: 1,
    lastSeenRound: 1,
    seenInRounds: [1],
    vetoedAt: null
  }
}

function accepted(findingId: string, effectiveSeverity: 'CRITICAL' | 'HIGH' | 'LOW' | null) {
  return {
    findingId,
    decision: 'accept' as const,
    effectiveSeverity,
    reason: '',
    by: 'orchestrator',
    at: AT
  }
}

function textsOf(): string[] {
  return tree.root
    .findAll((node) => isHost(node, 'Text'))
    .map((node) => [node.props.children].flat().join(''))
}

let tree: ReactTestRenderer

function screenElement(hostCapabilities: readonly string[]) {
  return createElement(WorkstreamDashboardScreen, {
    client,
    connState: 'connected',
    hostId: 'host-1',
    hostCapabilities,
    workstreamId: 'ws_1',
    title: 'Workstream',
    onBack: () => {}
  })
}

function pressSegment(label: string): void {
  pressByLabel(label)
}

function renderScreen(hostCapabilities: readonly string[] = CAPABLE): void {
  act(() => {
    tree = create(screenElement(hostCapabilities))
  })
}

function rerenderScreen(): void {
  act(() => tree.update(screenElement(CAPABLE)))
}

function textDecision(number: number, question: string): Decision {
  return { ...decision(number, question), options: [] }
}

function answerInput() {
  return tree.root.find((node) => isHost(node, 'TextInput'))
}

function typeAnswer(text: string): void {
  act(() => answerInput().props.onChangeText(text))
}

function sendIsDisabled(): boolean {
  return tree.root.find(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Send answer'
  ).props.disabled
}

function shows(text: string): boolean {
  return (
    tree.root.findAll((node) => isHost(node, 'Text') && node.props.children === text).length > 0
  )
}

function decisionArea() {
  return tree.root.find((node) => isHost(node, 'ScrollView'))
}

function decisionAreaIsHidden(): boolean {
  return decisionArea().props.style?.display === 'none'
}

function chatIsHidden(): boolean {
  return (
    tree.root.findAll((node) => isHost(node, 'View') && node.props.style?.display === 'none')
      .length > 0
  )
}

function chatOverlays() {
  return tree.root.findAll((node) => isHost(node, 'MobileNativeChatOverlay'))
}

function pressByLabel(label: string): void {
  const target = tree.root.find(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label
  )
  act(() => target.props.onPress())
}

beforeEach(() => {
  mocks.keyboard = { height: 0, visible: false }
  mocks.answerWorkstreamDecision.mockReset()
  mocks.answerWorkstreamDecision.mockResolvedValue({ kind: 'answered', decision: decision(1, '') })
  mocks.markWorkstreamSummarySeen.mockReset()
  mocks.markWorkstreamSummarySeen.mockResolvedValue({ kind: 'answered' })
  mocks.summaryStamp.mockClear()
})

afterEach(() => {
  act(() => tree.unmount())
  vi.useRealTimers()
})

describe('WorkstreamDashboardScreen', () => {
  it('shows the status summary and the Ask composer on the Dashboard segment when nothing needs you', () => {
    mocks.entries = [
      entry({
        todos: [
          {
            id: 't1',
            text: 'Rate lookup',
            state: 'done',
            ownerSessionId: null,
            createdBy: 'user',
            createdAt: AT,
            updatedAt: AT
          },
          {
            id: 't2',
            text: 'Totals',
            state: 'open',
            ownerSessionId: null,
            createdBy: 'user',
            createdAt: AT,
            updatedAt: AT
          }
        ]
      })
    ]
    renderScreen()

    expect(shows('ACME-412 checkout tax')).toBe(true)
    expect(shows('3')).toBe(true)
    expect(shows('1 / 2')).toBe(true)
    expect(shows('need you')).toBe(true)
    expect(
      tree.root.findAll((node) => isHost(node, 'Text') && /^\d of \d$/.test(node.props.children))
    ).toHaveLength(0)
    expect(chatOverlays()).toHaveLength(0)
    expect(
      tree.root.find(
        (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Ask the liaison'
      )
    ).toBeDefined()
  })

  it('answers the first of two waiting decisions with its id and the chosen option', async () => {
    mocks.entries = [
      entry({
        summary: { ...entry().summary, rollup: { needsYou: 0, working: 1, done: 0 } },
        decisions: [decision(1, 'Add decimal.js to web?'), decision(2, 'Rename the helper?')]
      })
    ]
    renderScreen()

    expect(shows('1 of 2')).toBe(true)
    expect(shows('Add decimal.js to web?')).toBe(true)
    expect(shows('2 need you')).toBe(true)

    await act(async () => {
      pressByLabel('Allow decimal.js')
    })

    expect(mocks.answerWorkstreamDecision).toHaveBeenCalledTimes(1)
    expect(mocks.answerWorkstreamDecision).toHaveBeenCalledWith(client, {
      id: 'ws_1',
      decisionId: 'dec_1',
      optionId: 'opt-allow'
    })
    expect(shows('Add decimal.js to web?')).toBe(false)
    expect(shows('Rename the helper?')).toBe(true)
    expect(shows('1 of 1')).toBe(true)
  })

  it('moves to the next decision without answering', () => {
    mocks.entries = [entry({ decisions: [decision(1, 'First?'), decision(2, 'Second?')] })]
    renderScreen()

    pressByLabel('Next decision')

    expect(shows('2 of 2')).toBe(true)
    expect(shows('Second?')).toBe(true)
    expect(mocks.answerWorkstreamDecision).not.toHaveBeenCalled()
  })

  it('starts the next decision with an empty draft instead of the previous text', () => {
    mocks.entries = [entry({ decisions: [textDecision(1, 'First?'), textDecision(2, 'Second?')] })]
    renderScreen()

    typeAnswer('answer for the first')
    expect(answerInput().props.value).toBe('answer for the first')
    expect(sendIsDisabled()).toBe(false)

    pressByLabel('Next decision')

    expect(shows('Second?')).toBe(true)
    expect(answerInput().props.value).toBe('')
    expect(sendIsDisabled()).toBe(true)
    expect(mocks.answerWorkstreamDecision).not.toHaveBeenCalled()
  })

  it('resets the draft when a poll removes the decision being answered', () => {
    mocks.entries = [entry({ decisions: [textDecision(1, 'First?'), textDecision(2, 'Second?')] })]
    renderScreen()
    typeAnswer('answer for the first')

    mocks.entries = [entry({ decisions: [textDecision(2, 'Second?')] })]
    rerenderScreen()

    expect(shows('Second?')).toBe(true)
    expect(answerInput().props.value).toBe('')
    expect(sendIsDisabled()).toBe(true)
  })

  it('collapses the decision area for the chat composer keyboard', () => {
    mocks.entries = [entry({ decisions: [textDecision(1, 'First?')] })]
    mocks.keyboard = { height: 300, visible: true }
    renderScreen()

    expect(decisionAreaIsHidden()).toBe(true)
  })

  it('keeps the decision area while its own answer field is focused', () => {
    mocks.entries = [entry({ decisions: [textDecision(1, 'First?')] })]
    renderScreen()
    act(() => answerInput().props.onFocus())
    mocks.keyboard = { height: 300, visible: true }
    rerenderScreen()

    expect(decisionAreaIsHidden()).toBe(false)
    expect(shows('First?')).toBe(true)

    act(() => answerInput().props.onBlur())

    expect(decisionAreaIsHidden()).toBe(true)
  })

  it('scrolls the decision area above the keyboard while its answer field is focused', () => {
    mocks.entries = [entry({ decisions: [textDecision(1, 'A long question?')] })]
    renderScreen()
    act(() => answerInput().props.onFocus())
    mocks.keyboard = { height: 300, visible: true }
    rerenderScreen()

    const area = decisionArea()
    expect(area.props.keyboardShouldPersistTaps).toBe('handled')
    expect(area.props.style).toEqual([{ flex: 1 }, { paddingBottom: 300 }])
    expect(chatIsHidden()).toBe(true)
  })

  it('keeps the Ask composer visible while the keyboard is closed', () => {
    mocks.entries = [entry({ decisions: [textDecision(1, 'First?')] })]
    renderScreen()

    expect(chatIsHidden()).toBe(false)
    expect(decisionArea().props.keyboardShouldPersistTaps).toBe('handled')
  })

  it('holds a batched decision until its batch is sent', () => {
    mocks.entries = [entry({ decisions: [{ ...decision(1, 'Held in the batch?'), sentAt: null }] })]
    renderScreen()

    expect(shows('Held in the batch?')).toBe(false)
    expect(shows('0')).toBe(true)
    expect(shows('1 need you')).toBe(false)

    mocks.entries = [entry({ decisions: [decision(1, 'Held in the batch?')] })]
    rerenderScreen()

    expect(shows('Held in the batch?')).toBe(true)
    expect(shows('1 need you')).toBe(true)
  })

  it('answers an unbatched fallback decision at once', () => {
    mocks.entries = [
      entry({
        decisions: [{ ...decision(1, 'Fallback?'), batchId: null, sentAt: null }]
      })
    ]
    renderScreen()

    expect(shows('Fallback?')).toBe(true)
    expect(shows('1 need you')).toBe(true)
  })

  it('counts a waiting decision as needing you when the worker roll-up has none', () => {
    mocks.entries = [entry({ decisions: [decision(1, 'Add decimal.js to web?')] })]
    renderScreen()

    expect(shows('1 need you')).toBe(true)
    expect(shows('1')).toBe(true)
    expect(shows('0')).toBe(false)
  })

  it('counts an orchestrator question and marks the Orchestrator segment when the host sends questions', () => {
    const base = entry()
    mocks.entries = [
      entry({
        summary: {
          ...base.summary,
          rollup: {
            needsYou: 1,
            working: 3,
            done: 2,
            questions: { decisions: 0, liaison: 0, orchestrator: 1, escalations: 0 }
          }
        }
      })
    ]
    renderScreen()

    expect(shows('2 need you')).toBe(true)
    const labels = tree.root
      .findAll((node) => isHost(node, 'Pressable') && node.props.accessibilityRole === 'radio')
      .map((radio) => radio.props.accessibilityLabel)
    expect(labels).toEqual(['Dashboard', 'Liaison', 'Orchestrator, has a question'])
  })

  it('leaves the count and segments unchanged when the host sends no questions', () => {
    const base = entry()
    mocks.entries = [
      entry({ summary: { ...base.summary, rollup: { needsYou: 1, working: 3, done: 2 } } })
    ]
    renderScreen()

    expect(shows('1 need you')).toBe(true)
    const labels = tree.root
      .findAll((node) => isHost(node, 'Pressable') && node.props.accessibilityRole === 'radio')
      .map((radio) => radio.props.accessibilityLabel)
    expect(labels).toEqual(['Dashboard', 'Liaison', 'Orchestrator'])
  })

  it('keeps the decision and says so when the answer is not delivered', async () => {
    mocks.answerWorkstreamDecision.mockResolvedValue({ kind: 'failed' })
    mocks.entries = [entry({ decisions: [decision(1, 'Add decimal.js to web?')] })]
    renderScreen()

    await act(async () => {
      pressByLabel('Write the helper')
    })

    expect(shows('Add decimal.js to web?')).toBe(true)
    expect(shows('Could not send your answer. Try again.')).toBe(true)
  })

  it('opens on the Dashboard segment of a Dashboard / Liaison / Orchestrator control', () => {
    mocks.entries = [entry()]
    renderScreen()

    const radios = tree.root.findAll(
      (node) => isHost(node, 'Pressable') && node.props.accessibilityRole === 'radio'
    )
    expect(radios.map((radio) => radio.props.accessibilityLabel)).toEqual([
      'Dashboard',
      'Liaison',
      'Orchestrator'
    ])
    expect(radios.map((radio) => radio.props['aria-checked'])).toEqual([true, false, false])
  })

  it('draws the Orchestrator segment muted but still selectable', () => {
    mocks.entries = [entry()]
    renderScreen()

    const orchestrator = tree.root.find(
      (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Orchestrator'
    )
    const label = orchestrator.find((node) => isHost(node, 'Text'))
    expect(label.props.style).toContainEqual({ color: colors.textMuted })
    expect(orchestrator.props.disabled).toBeFalsy()
  })

  it('shows the liaison chat on the Liaison segment and the Ask composer opens it', () => {
    mocks.entries = [entry()]
    renderScreen()

    pressByLabel('Ask the liaison')

    const [chat] = chatOverlays()
    expect(chat.props.sessionId).toBe('sess-liaison')
    expect(chat.props.sendSurfaceId).toContain('liaison:sess-liaison')
    expect(shows('Message the orchestrator directly… (the liaison sees this)')).toBe(false)
  })

  it('shows the orchestrator session chat with its hint on the Orchestrator segment', () => {
    mocks.entries = [entry()]
    renderScreen()

    pressSegment('Orchestrator')

    const [chat] = chatOverlays()
    expect(chat.props.sessionId).toBe('sess-orch')
    expect(chat.props.sendSurfaceId).toContain('orchestrator:sess-orch')
    expect(shows('Message the orchestrator directly… (the liaison sees this)')).toBe(true)
  })

  it('says the orchestrator is starting while the host has not started its session', () => {
    mocks.entries = [entry({ orchestratorSessionId: null })]
    renderScreen()

    pressSegment('Orchestrator')

    expect(shows('The orchestrator is starting.')).toBe(true)
    expect(chatOverlays()).toHaveLength(0)
  })

  it('returns to the Dashboard segment with the decisions still waiting', () => {
    mocks.entries = [entry({ decisions: [decision(1, 'Add decimal.js to web?')] })]
    renderScreen()

    pressSegment('Orchestrator')
    expect(shows('Add decimal.js to web?')).toBe(false)
    pressSegment('Dashboard')

    expect(shows('Add decimal.js to web?')).toBe(true)
  })

  it('opens for a liaison-off workstream with its decisions, the off notice and a Liaison · off label', () => {
    mocks.entries = [
      entry({ liaisonEnabled: false, decisions: [decision(1, 'Add decimal.js to web?')] })
    ]
    renderScreen()

    expect(shows('Add decimal.js to web?')).toBe(true)
    expect(shows('The liaison is off for this workstream.')).toBe(true)
    pressSegment('Liaison · off')
    expect(shows('The liaison is off for this workstream.')).toBe(true)
    expect(chatOverlays()).toHaveLength(0)
  })

  it('shows a notice instead of the chat on a host without the liaison', () => {
    mocks.entries = []
    renderScreen([])

    expect(shows('This desktop does not support the workstream dashboard.')).toBe(true)
    expect(chatOverlays()).toHaveLength(0)
  })
})

describe('Stage progress on the Dashboard segment', () => {
  it('opens the task list read-only from the Progress action and counts statuses', () => {
    mocks.entries = [
      entry({
        pipelinesCapable: true,
        pipelineRun: pipelineRunAt('tasks', 'Build tasks', taskGraphState())
      })
    ]
    renderScreen()

    expect(shows('1 merged · 1 running · 1 held · 1 stopped')).toBe(true)
    expect(shows('Rate lookup')).toBe(false)
    pressByLabel('Progress')

    expect(textsOf()).toEqual(
      expect.arrayContaining([
        'Rate lookup',
        'Totals',
        'Rounding',
        'Receipts',
        'merged',
        'running',
        'held',
        'stopped',
        'Read-only. Edit the graph on desktop.'
      ])
    )
  })

  it('shows the findings digest with effective severity and ruling state for a review stage', () => {
    mocks.entries = [
      entry({
        pipelinesCapable: true,
        pipelineRun: pipelineRunAt('review', 'Review', reviewState()),
        rulingsLedger: [
          ledgerEntry('F-1', 'LOW', accepted('F-1', 'CRITICAL')),
          ledgerEntry('F-2', 'HIGH', {
            ...accepted('F-2', null),
            decision: 'reject'
          }),
          ledgerEntry('F-3', 'HIGH', null)
        ]
      })
    ]
    renderScreen()

    expect(shows('2 of 3 lenses reported · 1 CRITICAL open')).toBe(true)
    pressByLabel('Progress')

    expect(textsOf()).toEqual(
      expect.arrayContaining([
        'F-1 · CRITICAL',
        'accepted',
        'F-2 · HIGH',
        'rejected',
        'F-3 · HIGH',
        'awaiting ruling',
        'Veto rulings on desktop.'
      ])
    )
  })

  it('keeps a pending decision on the flat options path beside the Progress action', () => {
    mocks.entries = [
      entry({
        pipelinesCapable: true,
        pipelineRun: pipelineRunAt('tasks', 'Build tasks', taskGraphState()),
        decisions: [decision(1, 'Which library?')]
      })
    ]
    renderScreen()

    expect(shows('Write the helper')).toBe(true)
    expect(shows('Allow decimal.js')).toBe(true)
    expect(
      tree.root.findAll(
        (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Progress'
      )
    ).toHaveLength(1)
  })
})

describe('WorkstreamListSection rows', () => {
  function renderList(entries: WorkstreamEntry[]) {
    const onOpen = vi.fn()
    const onOpenDashboard = vi.fn()
    act(() => {
      tree = create(createElement(WorkstreamListSection, { entries, onOpen, onOpenDashboard }))
    })
    pressByLabel('Open workstream ACME-412 checkout tax')
    return { onOpen, onOpenDashboard }
  }

  it('opens the dashboard when the host has the liaison', () => {
    const { onOpen, onOpenDashboard } = renderList([entry()])

    expect(onOpenDashboard).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('keeps the home session when the host lacks the liaison', () => {
    const { onOpen, onOpenDashboard } = renderList([entry({ liaisonCapable: false })])

    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpenDashboard).not.toHaveBeenCalled()
  })

  it('opens the dashboard when the liaison is off for the workstream', () => {
    const { onOpen, onOpenDashboard } = renderList([entry({ liaisonEnabled: false })])

    expect(onOpenDashboard).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })
})

describe('LiaisonSummaryCard on the Dashboard segment', () => {
  const NOW = '2026-12-03T10:12:00.000Z'

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(NOW))
  })

  it('shows the three parts with a fresh stamp', () => {
    mocks.entries = [
      entry({ liaisonSummaries: [summaryVersion(1, { risks: 'Ordering is untested' })] })
    ]
    renderScreen(CAPABLE_WITH_SUMMARY)

    expect(shows('Stand v1')).toBe(true)
    expect(shows('Next v1')).toBe(true)
    expect(shows('Ordering is untested')).toBe(true)
    expect(shows('liaison · updated 12m ago')).toBe(true)
  })

  it('shows the empty line before the first report', () => {
    mocks.entries = [entry()]
    renderScreen(CAPABLE_WITH_SUMMARY)

    expect(shows("The liaison writes a summary after the orchestrator's first report")).toBe(true)
  })

  it('says it is behind when an orchestrator report is newer than the summary', () => {
    mocks.entries = [
      entry({
        liaisonSummaries: [summaryVersion(1)],
        lastOrchestratorReportAt: '2026-12-03T10:05:00.000Z'
      })
    ]
    renderScreen(CAPABLE_WITH_SUMMARY)

    expect(shows('behind a newer orchestrator report')).toBe(true)
  })

  it('says the liaison is not running when it is stopped, even behind a newer report', () => {
    mocks.entries = [
      entry({
        liaison: { ...liaison, state: 'stopped' },
        liaisonSummaries: [summaryVersion(1)],
        lastOrchestratorReportAt: '2026-12-03T10:05:00.000Z'
      })
    ]
    renderScreen(CAPABLE_WITH_SUMMARY)

    expect(shows("liaison isn't running · last updated 12m ago")).toBe(true)
    expect(shows('behind a newer orchestrator report')).toBe(false)
  })

  it('highlights the changed parts and counts them', () => {
    mocks.entries = [
      entry({
        liaisonSummaries: [
          summaryVersion(1),
          summaryVersion(2, { whereThingsStand: 'Stand v2', next: 'Next v1' })
        ],
        liaisonSummarySeenVersion: 1
      })
    ]
    renderScreen(CAPABLE_WITH_SUMMARY)

    expect(shows('Where things stand · changed')).toBe(true)
    expect(shows('Next')).toBe(true)
    expect(shows('1 change since you looked')).toBe(true)
  })

  it('keeps a cleared Risks part visible as changed until it is seen', () => {
    mocks.entries = [
      entry({
        liaisonSummaries: [
          summaryVersion(1, { risks: 'Ordering is untested' }),
          summaryVersion(2, { whereThingsStand: 'Stand v1', next: 'Next v1' })
        ],
        liaisonSummarySeenVersion: 1
      })
    ]
    renderScreen(CAPABLE_WITH_SUMMARY)

    expect(shows('Risks · changed')).toBe(true)
    expect(shows('None')).toBe(true)
    expect(shows('1 change since you looked')).toBe(true)
  })

  it('marks the latest version seen and shows Up to date', async () => {
    mocks.entries = [
      entry({
        liaisonSummaries: [summaryVersion(1), summaryVersion(2)],
        liaisonSummarySeenVersion: 1
      })
    ]
    renderScreen(CAPABLE_WITH_SUMMARY)

    await act(async () => {
      pressByLabel('Mark seen')
    })

    expect(mocks.markWorkstreamSummarySeen).toHaveBeenCalledWith(client, { id: 'ws_1', version: 2 })
    expect(shows('Up to date')).toBe(true)
    expect(shows('Where things stand · changed')).toBe(false)
  })

  it('keeps the highlight and says so when Mark seen is not delivered', async () => {
    mocks.markWorkstreamSummarySeen.mockResolvedValue({ kind: 'failed' })
    mocks.entries = [entry({ liaisonSummaries: [summaryVersion(1)] })]
    renderScreen(CAPABLE_WITH_SUMMARY)

    await act(async () => {
      pressByLabel('Mark seen')
    })

    expect(shows('Could not mark it seen. Try again.')).toBe(true)
    expect(shows('Where things stand · changed')).toBe(true)
  })

  it('shows Up to date when the latest version is already seen', () => {
    mocks.entries = [entry({ liaisonSummaries: [summaryVersion(1)], liaisonSummarySeenVersion: 1 })]
    renderScreen(CAPABLE_WITH_SUMMARY)

    expect(shows('Up to date')).toBe(true)
    expect(shows('Stand v1')).toBe(true)
  })

  it('renders nothing and never computes a stamp on a host without the summary', () => {
    mocks.entries = [entry({ liaisonSummaryCapable: false, liaisonSummaries: [summaryVersion(1)] })]
    renderScreen()

    expect(shows('Stand v1')).toBe(false)
    expect(mocks.summaryStamp).not.toHaveBeenCalled()
  })

  it('renders nothing and never computes a stamp while the liaison is off', () => {
    mocks.entries = [entry({ liaisonEnabled: false, liaisonSummaries: [summaryVersion(1)] })]
    renderScreen(CAPABLE_WITH_SUMMARY)

    expect(shows('Stand v1')).toBe(false)
    expect(shows("The liaison writes a summary after the orchestrator's first report")).toBe(false)
    expect(mocks.summaryStamp).not.toHaveBeenCalled()
  })
})

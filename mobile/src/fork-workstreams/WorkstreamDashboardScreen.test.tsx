import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY } from '../../../src/shared/fork-workstreams/capability'
import type {
  ClosePreviewMember,
  Workstream
} from '../../../src/shared/fork-workstreams/workstream-types'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/liaison-capability'
import { WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/liaison-summary-capability'
import type { LiaisonSummaryVersion } from '../../../src/shared/fork-workstreams/liaison-summary-types'
import type {
  Decision,
  StandingRule,
  WorkstreamLiaison
} from '../../../src/shared/fork-workstreams/workstream-decision-types'
import { colors } from '../theme/mobile-theme'
import type { RpcClient } from '../transport/rpc-client'
import { WorkstreamDashboardScreen } from './WorkstreamDashboardScreen'
import { WorkstreamListSection } from './WorkstreamListSection'
import type { WorkstreamEntry } from './use-workstreams'

const mocks = vi.hoisted(() => {
  const entries: WorkstreamEntry[] = []
  return {
    entries,
    onBack: vi.fn(),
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
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  CircleCheck: 'CircleCheck',
  CircleHelp: 'CircleHelp',
  Settings: 'Settings'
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

let tree: ReactTestRenderer

function screenElement(hostCapabilities: readonly string[]) {
  return createElement(WorkstreamDashboardScreen, {
    client,
    connState: 'connected',
    hostId: 'host-1',
    hostCapabilities,
    workstreamId: 'ws_1',
    title: 'Workstream',
    onBack: mocks.onBack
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
  mocks.onBack.mockClear()
  vi.mocked(client.sendRequest).mockReset()
})

afterEach(() => {
  act(() => tree.unmount())
  vi.useRealTimers()
})

describe('WorkstreamDashboardScreen', () => {
  function workstreamRecord(): Workstream {
    const { summary } = entry()
    return {
      id: summary.id,
      schemaVersion: 1,
      name: summary.name,
      slug: 'checkout-tax',
      ownerHostId: 'local',
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
      tracker: null,
      branchBase: 'checkout-tax',
      settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
      home: summary.home,
      orchestrator: {
        ...summary.orchestrator,
        agent: 'claude',
        model: null,
        providerSessionId: null,
        restarts: []
      },
      runId: 'run-1',
      members: [],
      todos: [],
      activity: []
    }
  }

  const managementCapabilities = [...CAPABLE, WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY]
  const rpcSuccess = (result: unknown) => ({ ok: true as const, id: 'rpc-1', result })

  it('guides the owner to manual review and saves worker permission and standing rules', async () => {
    mocks.entries = [entry()]
    const record = workstreamRecord()
    const workstream = { ...record, settings: { ...record.settings, markReadyAfterQa: true } }
    const rule: StandingRule = {
      id: 'rule-1',
      text: 'Keep patches small',
      createdBy: 'user',
      fromDecisionId: null,
      createdAt: AT,
      removedAt: null
    }
    const requests = vi.mocked(client.sendRequest)
    requests
      .mockResolvedValueOnce(rpcSuccess({ workstream, liveWorkerCount: 0 }))
      .mockResolvedValueOnce(
        rpcSuccess({
          workstream: {
            ...workstream,
            settings: { ...workstream.settings, autoApproveWorkerStarts: true }
          }
        })
      )
      .mockResolvedValueOnce(rpcSuccess({ rule }))
      .mockResolvedValueOnce(rpcSuccess(null))
    renderScreen(managementCapabilities)
    await act(async () => pressByLabel('Workstream settings'))
    expect(
      shows(
        'After QA, mark the draft ready from its review page. Workstreams do not do this automatically.'
      )
    ).toBe(true)
    expect(
      tree.root.findAll(
        (node) =>
          isHost(node, 'Switch') &&
          node.props.accessibilityLabel === 'Mark PRs ready for review after QA'
      )
    ).toHaveLength(0)

    const workerApproval = () =>
      tree.root.find(
        (node) =>
          isHost(node, 'Switch') && node.props.accessibilityLabel === 'Start workers without asking'
      )
    expect(workerApproval().props.value).toBe(false)
    await act(async () => workerApproval().props.onValueChange(true))
    expect(workerApproval().props.value).toBe(true)
    expect(requests.mock.calls[1]?.slice(0, 2)).toEqual([
      'workstream.updateSettings',
      { id: 'ws_1', autoApproveWorkerStarts: true }
    ])

    act(() => typeAnswer(rule.text))
    await act(async () => pressByLabel('Add rule'))
    expect(shows(rule.text)).toBe(true)
    await act(async () => pressByLabel(`Remove rule: ${rule.text}`))
    expect(shows(rule.text)).toBe(false)
  })

  it('uses the host preview and removes only a selected owned worktree', async () => {
    mocks.entries = [entry()]
    const workstream = workstreamRecord()
    const owned = {
      hostId: 'local',
      workspaceKey: 'worktree:repo::/clean',
      ownership: 'owned',
      repoIdentity: 'github.com/acme/api',
      branch: 'clean',
      addedAt: AT,
      addedBy: 'orchestrator'
    } as const
    const clean: ClosePreviewMember = {
      member: owned,
      displayName: 'Owner checkout',
      repoLabel: 'Owner repository',
      exists: true,
      dirtyFileCount: 0,
      unpushedCommitCount: 0,
      review: 'merged',
      preselectRemove: true
    }
    const members: ClosePreviewMember[] = [
      clean,
      {
        ...clean,
        member: { ...owned, workspaceKey: 'worktree:repo::/dirty', branch: 'dirty' },
        displayName: undefined,
        repoLabel: undefined,
        dirtyFileCount: 2,
        unpushedCommitCount: 'unknown',
        preselectRemove: false
      },
      {
        ...clean,
        member: { ...owned, workspaceKey: 'folder:docs', branch: null, ownership: 'attached' },
        displayName: 'Documentation',
        repoLabel: undefined
      }
    ]
    const requests = vi.mocked(client.sendRequest)
    requests
      .mockResolvedValueOnce(rpcSuccess({ workstream, liveWorkerCount: 0 }))
      .mockResolvedValueOnce(rpcSuccess({ members }))
      .mockResolvedValueOnce(rpcSuccess({ workstream: { ...workstream, archivedAt: AT } }))

    renderScreen(managementCapabilities)
    await act(async () => pressByLabel('Workstream settings'))
    await act(async () => pressByLabel('Close workstream'))

    expect(shows('Documentation')).toBe(true)
    expect(shows('Owner checkout')).toBe(true)
    expect(shows('Owner repository')).toBe(true)
    expect(shows('Workspace name unavailable')).toBe(true)
    expect(shows('Repository unavailable')).toBe(true)
    expect(shows('dirty')).toBe(false)
    expect(shows('Detach only')).toBe(true)
    expect(shows('Work may exist only here. Keep this worktree to leave it on disk.')).toBe(true)
    const attached = tree.root.find(
      (node) =>
        isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Remove Documentation'
    )
    expect(attached.props.accessibilityState).toEqual({ checked: false, disabled: true })
    await act(async () => pressByLabel('Remove 1 and close'))
    expect(requests.mock.calls[2]?.slice(0, 2)).toEqual([
      'workstream.closeCommit',
      { id: 'ws_1', removeWorkspaceKeys: [owned.workspaceKey] }
    ])
    expect(mocks.onBack).toHaveBeenCalledOnce()
  })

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

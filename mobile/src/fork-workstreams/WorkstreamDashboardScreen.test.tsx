import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSTREAM_MOBILE_MANAGEMENT_CAPABILITY } from '../../../src/shared/fork-workstreams/capability'
import { RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY } from '../../../src/shared/host-runtime-capabilities'
import type { Workstream } from '../../../src/shared/fork-workstreams/workstream-types'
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
import type { ConnectionState, RpcResponse } from '../transport/types'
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

let generation = 1
let connection: ConnectionState = 'connected'
const listeners = new Set<(state: ConnectionState) => void>()
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Dashboard fixtures exercise requests and connection state only.
const client = {
  sendRequest: vi.fn<RpcClient['sendRequest']>(),
  getState: () => connection,
  getGeneration: () => generation,
  getLastConnectedAt: () => generation,
  onStateChange: (listener: (state: ConnectionState) => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
} as RpcClient

function publishConnection(state: ConnectionState) {
  connection = state
  for (const listener of listeners) {
    listener(state)
  }
}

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

function screenElement(hostCapabilities: readonly string[], hostId = 'host-1') {
  return createElement(WorkstreamDashboardScreen, {
    client,
    connState: 'connected',
    hostId,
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

function button(label: string) {
  return tree.root.find(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label
  )
}

function pressByLabel(label: string): void {
  act(() => button(label).props.onPress())
}

function setting(label: string) {
  return tree.root.find((node) => isHost(node, 'Switch') && node.props.accessibilityLabel === label)
}

beforeEach(() => {
  mocks.keyboard = { height: 0, visible: false }
  mocks.answerWorkstreamDecision.mockReset()
  mocks.answerWorkstreamDecision.mockResolvedValue({ kind: 'answered', decision: decision(1, '') })
  mocks.markWorkstreamSummarySeen.mockReset()
  mocks.markWorkstreamSummarySeen.mockResolvedValue({ kind: 'answered' })
  mocks.summaryStamp.mockClear()
  mocks.onBack.mockClear()
  connection = 'connected'
  generation = 1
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
  const source = { sourceId: '11111111-1111-4111-8111-111111111111', runtimeId: 'owner-runtime' }
  const status = {
    capabilities: [...managementCapabilities, RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY],
    deviceScope: 'mobile',
    hostDescriptor: { installationId: source.sourceId }
  }
  const rpcSuccess = (result: unknown) => ({
    ok: true as const,
    id: 'rpc-1',
    result,
    _meta: { runtimeId: source.runtimeId }
  })
  const rule: StandingRule = {
    id: 'rule-1',
    text: 'Keep patches small',
    createdBy: 'user',
    fromDecisionId: null,
    createdAt: AT,
    removedAt: null
  }

  async function openManagement(workstream = workstreamRecord()) {
    mocks.entries = [entry()]
    const requests = vi.mocked(client.sendRequest)
    requests
      .mockResolvedValueOnce(rpcSuccess(status))
      .mockResolvedValueOnce(rpcSuccess({ workstream, liveWorkerCount: 0 }))
    renderScreen(managementCapabilities)
    await act(async () => pressByLabel('Workstream settings'))
    return requests
  }

  it('stages liaison, worker permission, and standing rules until one explicit phone settings save', async () => {
    const base = workstreamRecord()
    const workstream = {
      ...base,
      settings: { ...base.settings, markReadyAfterQa: true },
      rules: [rule]
    }
    const newRule = { ...rule, text: 'Run the affected checks', id: 'rule-2' }
    const updated = {
      ...workstream,
      settings: { ...workstream.settings, liaisonEnabled: false, autoApproveWorkerStarts: true },
      rules: [{ ...rule, removedAt: AT }, newRule]
    }
    const requests = await openManagement(workstream)
    requests
      .mockResolvedValueOnce(rpcSuccess({ rule: newRule }))
      .mockResolvedValueOnce(rpcSuccess(null))
      .mockResolvedValueOnce(rpcSuccess({ workstream: updated }))
      .mockResolvedValueOnce(rpcSuccess({ workstream: updated }))
      .mockResolvedValueOnce(rpcSuccess({ workstream: updated, liveWorkerCount: 0 }))
    expect(
      shows(
        'After QA, mark the draft ready from its review page. Workstreams do not do this automatically.'
      )
    ).toBe(true)
    expect(button('Save changes').props.disabled).toBe(true)
    expect(setting('Workstream liaison').props.value).toBe(true)
    expect(setting('Start workers without asking').props.value).toBe(false)
    act(() => setting('Workstream liaison').props.onValueChange(false))
    act(() => setting('Start workers without asking').props.onValueChange(true))
    act(() => typeAnswer(` ${newRule.text} `))
    pressByLabel(`Remove rule: ${rule.text}`)
    expect(shows('Removed on save')).toBe(true)
    expect(requests.mock.calls.map(([method]) => method)).toEqual(['status.get', 'workstream.get'])

    await act(async () => pressByLabel('Save changes'))

    const fenced = { failWhenDisconnected: true, envelope: { expectedRuntimeSource: source } }
    expect(requests.mock.calls.slice(1)).toEqual([
      ['workstream.get', { id: 'ws_1' }, fenced],
      ['workstream.ruleAdd', { id: 'ws_1', text: newRule.text }, fenced],
      ['workstream.ruleRemove', { id: 'ws_1', ruleId: rule.id }, fenced],
      ['workstream.setLiaisonEnabled', { id: 'ws_1', enabled: false }, fenced],
      ['workstream.updateSettings', { id: 'ws_1', autoApproveWorkerStarts: true }, fenced],
      ['workstream.get', { id: 'ws_1' }, fenced]
    ])
    expect(setting('Workstream liaison').props.value).toBe(false)
    expect(setting('Start workers without asking').props.value).toBe(true)
    expect(shows(rule.text)).toBe(false)
    expect(shows(newRule.text)).toBe(true)
    expect(button('Save changes').props.disabled).toBe(true)
  })

  it.each([
    ['legacy host', { ...status, capabilities: CAPABLE }],
    ['host without the source fence', { ...status, capabilities: managementCapabilities }],
    ['host without a descriptor', { ...status, hostDescriptor: undefined }],
    ['runtime-paired identity', { ...status, deviceScope: 'runtime' }]
  ])('does not open a writable phone settings form for a %s', async (_label, reply) => {
    mocks.entries = [entry()]
    const requests = vi.mocked(client.sendRequest)
    requests.mockResolvedValueOnce(rpcSuccess(reply))
    renderScreen(managementCapabilities)
    await act(async () => pressByLabel('Workstream settings'))
    expect(shows('This connection does not support Workstream settings.')).toBe(true)
    expect(requests.mock.calls.map(([method]) => method)).toEqual(['status.get'])
  })

  it('rejects a phone settings record from another owner', async () => {
    const requests = await openManagement({ ...workstreamRecord(), ownerHostId: 'ssh:other' })
    expect(shows('Couldn’t load workstream settings.')).toBe(true)
    expect(requests.mock.calls.map(([method]) => method)).toEqual(['status.get', 'workstream.get'])
  })

  it('discards a phone settings draft on Back and on route replacement', async () => {
    const requests = await openManagement()
    act(() => setting('Start workers without asking').props.onValueChange(true))
    const staleSave = button('Save changes').props.onPress
    pressByLabel('Back')
    act(() => staleSave())
    requests
      .mockResolvedValueOnce(rpcSuccess(status))
      .mockResolvedValueOnce(rpcSuccess({ workstream: workstreamRecord(), liveWorkerCount: 0 }))
    await act(async () => pressByLabel('Workstream settings'))
    expect(setting('Start workers without asking').props.value).toBe(false)
    act(() => setting('Workstream liaison').props.onValueChange(false))
    const routeSave = button('Save changes').props.onPress
    act(() => tree.update(screenElement(managementCapabilities, 'host-2')))
    act(() => routeSave())
    expect(shows('Settings are unavailable for this connection.')).toBe(true)
    expect(requests.mock.calls.map(([method]) => method)).toEqual([
      'status.get',
      'workstream.get',
      'status.get',
      'workstream.get'
    ])
  })

  it('does not write a staged phone settings draft after a silent generation change', async () => {
    const requests = await openManagement()
    act(() => setting('Start workers without asking').props.onValueChange(true))
    generation++
    await act(async () => pressByLabel('Save changes'))
    expect(
      shows('Connection changed. Go back and reopen settings to check the saved changes.')
    ).toBe(true)
    expect(requests.mock.calls.map(([method]) => method)).toEqual(['status.get', 'workstream.get'])
  })

  it('does not continue a phone settings save after losing its owner during the first write', async () => {
    const requests = await openManagement()
    const first = Promise.withResolvers<RpcResponse>()
    requests.mockReturnValueOnce(first.promise)
    act(() => typeAnswer(rule.text))
    act(() => setting('Start workers without asking').props.onValueChange(true))
    pressByLabel('Save changes')
    act(() => publishConnection('disconnected'))
    await act(async () => {
      generation++
      publishConnection('connected')
      first.resolve(rpcSuccess({ rule }))
    })
    expect(
      shows('Connection changed. Go back and reopen settings to check the saved changes.')
    ).toBe(true)
    expect(requests.mock.calls.map(([method]) => method)).toEqual([
      'status.get',
      'workstream.get',
      'workstream.ruleAdd'
    ])
  })

  it('does not retry or continue a refused phone settings save', async () => {
    const requests = await openManagement()
    requests.mockResolvedValueOnce({
      id: 'rpc-1',
      ok: false,
      error: { code: 'forbidden', message: 'Fixture refusal' }
    })
    act(() => setting('Workstream liaison').props.onValueChange(false))
    act(() => setting('Start workers without asking').props.onValueChange(true))
    await act(async () => pressByLabel('Save changes'))
    expect(shows('Some changes may have been saved. Reload settings to check.')).toBe(true)
    expect(requests.mock.calls.map(([method]) => method)).toEqual([
      'status.get',
      'workstream.get',
      'workstream.setLiaisonEnabled'
    ])
  })

  it('offers no close action for an active workstream on a mobile-management host', async () => {
    const requests = await openManagement()

    expect(shows('Start workers without asking')).toBe(true)
    expect(
      tree.root.findAll(
        (node) =>
          isHost(node, 'Pressable') &&
          /close workstream|and close/i.test(node.props.accessibilityLabel)
      )
    ).toHaveLength(0)
    expect(requests.mock.calls.map(([method]) => method)).toEqual(['status.get', 'workstream.get'])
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

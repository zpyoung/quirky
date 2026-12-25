import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem, InboxItemKind } from '../../../src/shared/avatar/avatar-types'
import { needsYouItemView } from '../../../src/shared/needs-you/needs-you-types'
import { applyAskStreamFrame, EMPTY_ASK_REGISTRY_STATE } from '../ask/ask-registry-state'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { NeedsYouScreen } from './NeedsYouScreen'

const mocks = vi.hoisted(() => {
  const clients: { hostId: string; client: object; state: string; path: string }[] = []
  return {
    clients,
    statuses: new WeakMap<object, Record<string, unknown>>(),
    askStreams: new WeakMap<object, unknown>(),
    snapshot: vi.fn(),
    answer: vi.fn(),
    cancel: vi.fn(),
    clear: vi.fn()
  }
})

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  ChevronLeft: 'ChevronLeft',
  CircleCheck: 'CircleCheck',
  CircleX: 'CircleX',
  Inbox: 'Inbox'
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
vi.mock('../platform/haptics', () => ({ triggerError: () => {}, triggerSelection: () => {} }))
vi.mock('../platform/keyboard-occlusion', () => ({
  useSoftKeyboard: () => ({ height: 0, visible: false })
}))
vi.mock('../transport/use-all-host-clients', () => ({ useAllHostClients: () => mocks.clients }))
vi.mock('../transport/host-store', () => ({
  loadHostCatalog: async () =>
    [
      ['host-a', 'build-box'],
      ['host-b', 'ovh-1'],
      ['host-c', 'laptop']
    ].map(([id, name]) => ({
      id,
      name,
      endpoint: 'ws://host',
      publicKeyB64: 'key',
      lastConnected: 0,
      credentialStatus: 'ready',
      profile: null
    }))
}))
vi.mock('../transport/runtime-status-probe', () => ({
  startRuntimeStatusProbe: (client: object, onStatus: (status: unknown) => void) => {
    onStatus(mocks.statuses.get(client) ?? null)
    return () => {}
  }
}))
vi.mock('../ask/host-ask-stream', () => ({
  hostAskStreamFor: (client: object) => mocks.askStreams.get(client)
}))
vi.mock('../components/ConfirmModal', async () => {
  const { createElement } = await import('react')
  return {
    ConfirmModal: (props: {
      visible: boolean
      confirmLabel: string
      onConfirm: () => void
      onCancel: () => void
    }) =>
      props.visible
        ? createElement('Pressable', {
            accessibilityLabel: props.confirmLabel,
            onPress: () => {
              props.onConfirm()
              props.onCancel()
            }
          })
        : null
  }
})
vi.mock('./needs-you-operations', () => ({
  readNeedsYouSnapshot: mocks.snapshot,
  answerNeedsYouItem: mocks.answer,
  cancelNeedsYouItem: mocks.cancel,
  clearNeedsYouUpdates: mocks.clear
}))

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0)
const MINUTE = 60_000
const PAIRED = ['host-a', 'host-b', 'host-c']

let tree: ReactTestRenderer

type FakeHost = {
  client: RpcClient
  emit: (frame: unknown) => void
  setState: (next: ConnectionState) => void
}

function fakeHost(
  hostId: string,
  status: Record<string, unknown>,
  options: { lastInboundAt?: number } = {}
): FakeHost {
  let state: ConnectionState = 'connected'
  const stateListeners = new Set<(next: ConnectionState) => void>()
  const stream: { onData: ((data: unknown) => void) | null } = { onData: null }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed only reads state, subscribes and asks for contact times, all provided here.
  const client = {
    getState: () => state,
    onStateChange: (listener: (next: ConnectionState) => void) => {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    subscribe: (_method: string, _params: unknown, onData: (data: unknown) => void) => {
      stream.onData = onData
      return () => {}
    },
    getLastConnectedAt: () => null,
    getLastInboundAt: () => options.lastInboundAt ?? null
  } as unknown as RpcClient
  mocks.statuses.set(client, status)
  mocks.clients.push({ hostId, client, state, path: 'lan' })
  return {
    client,
    emit: (frame) => act(() => stream.onData?.(frame)),
    setState: (next) => {
      state = next
      act(() => {
        for (const listener of stateListeners) {
          listener(next)
        }
      })
    }
  }
}

function inboxItem(id: string, kind: InboxItemKind, title: string, extra: Partial<InboxItem> = {}) {
  const value: InboxItem = {
    id,
    kind,
    source: { kind: 'workstream', id: `src-${id}` },
    originalText: title,
    title,
    floor: null,
    blocked: true,
    informational: false,
    holdKey: `hold:${id}`,
    directNotice: null,
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: NOW - MINUTE,
    updatedAt: NOW - MINUTE,
    ...extra
  }
  return value
}

function publish(host: FakeHost, items: InboxItem[]): void {
  items.forEach((item, index) => host.emit({ type: 'item', item, cursor: `run:${index + 1}` }))
  host.emit({ type: 'ready', cursor: `run:${items.length}` })
}

function render(focusItemId: string | null = null): void {
  act(() => {
    tree = create(
      createElement(NeedsYouScreen, {
        pairedHostIds: PAIRED,
        focusItemId,
        onOpenSource: () => {}
      })
    )
  })
}

function flatten(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(flatten).join('')
}

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function texts(): string[] {
  return tree.root.findAll((node) => isHost(node, 'Text')).map(flatten)
}

function button(label: string): ReactTestInstance | undefined {
  return tree.root.findAll(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label
  )[0]
}

function settle(): Promise<void> {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function press(label: string): Promise<void> {
  const target = button(label)
  if (!target) {
    throw new Error(`No button ${label}`)
  }
  await act(async () => {
    await target.props.onPress()
  })
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  mocks.clients.length = 0
  mocks.snapshot.mockReset().mockResolvedValue({ kind: 'answered', items: [], hostLabel: null })
  mocks.answer.mockReset()
})

afterEach(() => {
  act(() => tree?.unmount())
  vi.useRealTimers()
})

describe('NeedsYouScreen', () => {
  it('lists every host oldest first and counts what is with you (SC-9, SC-11)', async () => {
    const ledgerStatus = { capabilities: ['needs-you.v1'], appVersion: '2026.12' }
    const buildBox = fakeHost('host-a', ledgerStatus)
    const ovh = fakeHost('host-b', {
      capabilities: ['ask.registry.v1'],
      appVersion: '2026.11.2'
    })
    const laptop = fakeHost('host-c', ledgerStatus, { lastInboundAt: NOW - 12 * MINUTE })
    mocks.askStreams.set(ovh.client, {
      getState: () =>
        applyAskStreamFrame(EMPTY_ASK_REGISTRY_STATE, {
          type: 'event',
          event: {
            seq: 1,
            epoch: 'e1',
            askId: 'ask_region',
            paneKey: 'tab-x:pane',
            worktreeId: 'wt-acme',
            status: 'registered',
            origin: 'cli',
            createdAt: new Date(NOW - 9 * MINUTE).toISOString(),
            spec: {
              questions: [
                {
                  id: 'region',
                  type: 'select',
                  question: 'Which region should the deploy use?',
                  options: [
                    { value: 'us-east', label: 'US East' },
                    { value: 'eu-west', label: 'EU West' }
                  ]
                }
              ]
            }
          }
        }),
      isSupported: () => true,
      subscribe: () => () => {}
    })
    render()
    await settle()

    publish(buildBox, [
      inboxItem('itm_dec', 'workstream-decision', 'Add decimal.js to web?', {
        createdAt: NOW - 14 * MINUTE,
        answerOptions: [
          { id: 'decimal', label: 'Add decimal.js' },
          { id: 'cents', label: 'Integer cents' }
        ]
      }),
      inboxItem('itm_perm', 'permission', 'Run rm -rf dist && pnpm build', {
        source: { kind: 'permission', id: 'perm_1', worktreeId: 'repo::/src/invoice-rounding' },
        createdAt: NOW - 6 * MINUTE,
        command: 'rm -rf dist && pnpm build'
      }),
      inboxItem('itm_held', 'loop-cap', 'Raise the docs-sweep cap to 30?', { state: 'held' }),
      inboxItem('itm_ci', 'ci-failing', 'PR #812 · 2 checks failing', {
        blocked: false,
        informational: true
      })
    ])
    publish(laptop, [inboxItem('itm_laptop', 'ask', 'Which test runner?')])

    const hostsLine = ['ovh-1 runs Quirky 2026.11.2. Only its pending asks show here.']
    expect(texts()).toEqual(expect.arrayContaining(hostsLine))
    const waiting = texts()
    expect(waiting.indexOf('Add decimal.js to web?')).toBeLessThan(
      waiting.indexOf('Which region should the deploy use?')
    )
    expect(waiting.indexOf('Which region should the deploy use?')).toBeLessThan(
      waiting.indexOf('Run rm -rf dist && pnpm build')
    )
    expect(waiting).toEqual(
      expect.arrayContaining(['Which test runner?', 'Raise the docs-sweep cap to 30?', 'Updates'])
    )
    expect(waiting).not.toContain('Avatar is looking at')
    // the held question counts too; the laptop's ask counts until contact is lost
    expect(waiting).toContain('5')

    // a permission prompt from a terminal agent shows the command, never Allow or Deny
    expect(button('Go to terminal')).toBeDefined()
    expect(button('Allow once')).toBeUndefined()
    expect(button('Deny')).toBeUndefined()
    expect(button('US East')).toBeDefined()

    laptop.setState('disconnected')
    const afterLoss = texts()
    expect(afterLoss).not.toContain('Which test runner?')
    expect(afterLoss).toContain('4')
    expect(afterLoss).toContain(
      'No contact with laptop. Last contact 12m ago. Work on it may still be running.'
    )
  })

  it('answers a terminal question on its owning host using its choice buttons', async () => {
    const host = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const question = inboxItem('itm_boss', 'permission', 'Which boss should follow it?', {
      source: { kind: 'terminal-question', id: 'boss-pane' },
      answerOptions: [
        { id: 'boss/0', label: 'Molten Knight' },
        { id: 'boss/1', label: 'Brood Queen' },
        { id: 'boss/2', label: 'Pulse Golem' }
      ]
    })
    mocks.answer.mockResolvedValue({ kind: 'done', item: needsYouItemView(question) })
    render()
    await settle()
    publish(host, [question])

    expect(button('Molten Knight')).toBeDefined()
    expect(button('Pulse Golem')).toBeDefined()
    await press('Brood Queen')

    expect(mocks.answer).toHaveBeenCalledWith(host.client, 'itm_boss', { optionId: 'boss/1' })
  })

  it('shows the plan a finished Codex turn asks about above its reply box', async () => {
    const host = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const message =
      '1. Add a Rename action directly in the saved formations list, with Save and Cancel controls.\n2. Update only the name and test that it persists after reload with every other detail unchanged.\n\n**Do I have your go-ahead to build WRK-23?**'
    const question = inboxItem('itm_go', 'permission', 'Do I have your go-ahead to build WRK-23?', {
      source: { kind: 'terminal-reply', id: 'codex-pane' },
      context: message
    })
    render()
    await settle()
    publish(host, [question])

    const shown = texts()
    expect(shown).toContain(message)
    expect(shown.indexOf(message)).toBeGreaterThan(
      shown.indexOf('Do I have your go-ahead to build WRK-23?')
    )
    expect(tree.root.findAll((node) => isHost(node, 'TextInput'))).toHaveLength(1)
  })

  it('shows a paused plugin review with host instructions, without approval or cancellation controls', async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const review = inboxItem(
      'itm_plugin',
      'approval',
      'Workstreams is paused until you review its update',
      {
        source: { kind: 'plugin-consent', id: 'quirky.workstreams' },
        floor: 'approval',
        context:
          'Open Plugins on this host to review the changes and enable it again, or keep it disabled.'
      }
    )
    render()
    await settle()
    publish(buildBox, [review])

    expect(texts()).toContain('Workstreams is paused until you review its update')
    expect(texts()).toContain(
      'Open Plugins on this host to review the changes and enable it again, or keep it disabled.'
    )
    expect(button('Approve')).toBeUndefined()
    expect(button('More actions')).toBeUndefined()
    expect(mocks.answer).not.toHaveBeenCalled()
    expect(mocks.cancel).not.toHaveBeenCalled()
  })

  it('shows the whole change above Approve when an approval is always reviewed first', async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const change = 'YAML changes:\n-name: Feature\n+name: Ship it'
    render()
    await settle()
    publish(buildBox, [
      inboxItem('itm_change', 'approval', 'The avatar wants to: Edit pipeline “Ship it” in Shop', {
        source: { kind: 'ask', id: 'ask_1' },
        context: change,
        review: { pluginKey: 'quirky.pipelines', projectKey: 'project:shop', recordId: 'fix' }
      })
    ])

    expect(texts()).toContain(change)
    expect(button('Approve')).toBeDefined()
  })

  it('counts GitHub billing blockers and shows the provider reason on the phone', async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const reason =
      "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings"
    render()
    await settle()
    publish(buildBox, [
      inboxItem('itm_billing', 'ci-failing', 'GitHub payment or spending limit blocks #36', {
        source: { kind: 'pull-request', id: '36', worktreeId: 'repo::/fix-remove' },
        context: reason
      })
    ])

    expect(texts()).toContain('1')
    expect(texts()).toContain(reason)
    expect(texts()).not.toContain('Updates')
    expect(button('Go to source')).toBeDefined()
    expect(button('Clear all updates')).toBeUndefined()
  })

  it('times each update from its report, not from when the host delivered it', async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const report = (id: string, title: string, occurredAt: number) =>
      inboxItem(id, 'agent-finished', title, {
        source: { kind: 'plugin-approval', id: `hold:${id}` },
        blocked: false,
        informational: true,
        occurredAt,
        // after an app update every report is delivered in the same moment
        createdAt: NOW,
        updatedAt: NOW
      })
    render()
    await settle()
    publish(buildBox, [
      report('itm_digest', 'WRK3-3: Copy a week of the digest as Markdown', NOW - 1200 * MINUTE),
      report(
        'itm_search',
        'WRK2-12: Search finds day notes and change notes, and says which matched',
        NOW - 60 * MINUTE
      )
    ])

    const rows = tree.root.findAll(
      (node) => isHost(node, 'View') && node.props.testID === 'needs-you-update-row'
    )
    const times = rows.map((row) => {
      const lines = row.findAll((node) => isHost(node, 'Text')).map(flatten)
      return [lines[0], lines[1]?.split(' · ').at(-1)]
    })
    expect(times).toEqual([
      ['WRK2-12: Search finds day notes and change notes, and says which matched', '1h'],
      ['WRK3-3: Copy a week of the digest as Markdown', '20h']
    ])
  })

  it("shows who answered when a late answer loses to another device's (SC-12)", async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const decision = inboxItem('itm_dec', 'workstream-decision', 'Deploy now or wait?', {
      answerOptions: [
        { id: 'now', label: 'Deploy now' },
        { id: 'wait', label: 'Wait for migration' }
      ]
    })
    mocks.answer.mockResolvedValue({
      kind: 'already-resolved',
      item: needsYouItemView({
        ...decision,
        state: 'resolved',
        resolution: { by: 'you', surface: 'desktop', answerLabel: 'Wait for migration', at: NOW }
      })
    })
    render()
    await settle()
    publish(buildBox, [decision])

    await press('Deploy now')

    expect(mocks.answer).toHaveBeenCalledWith(buildBox.client, 'itm_dec', { optionId: 'now' })
    expect(texts()).toContain('Answered on your desktop: Wait for migration')
  })

  it('says an answer is waiting for its plugin until the host reports the pickup', async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const approval = inboxItem('itm_dec', 'workstream-decision', 'Deploy now or wait?', {
      context: 'The migration has not run yet.',
      origin: {
        projectLabel: null,
        workspaceLabel: 'Workstreams',
        workspaceKind: null,
        worktreeId: null,
        paneKey: null,
        workstreamId: null,
        workstreamLabel: null,
        loopLabel: null,
        agentLabel: null
      },
      answerOptions: [{ id: 'now', label: 'Deploy now' }]
    })
    const answered: InboxItem = {
      ...approval,
      state: 'resolved',
      resolution: { by: 'you', surface: 'phone', answerLabel: 'Deploy now', at: NOW }
    }
    const waiting = 'Waiting for Workstreams to pick it up.'
    const note = `Sent “Deploy now”. ${waiting}`
    mocks.answer.mockResolvedValue({
      kind: 'done',
      item: { ...needsYouItemView(answered), answerDelivery: 'pending' }
    })
    render()
    await settle()
    publish(buildBox, [approval])
    expect(texts()).toContain('The migration has not run yet.')

    await press('Deploy now')
    expect(texts()).toContain(note)

    buildBox.emit({
      type: 'item',
      item: { ...answered, answerDelivery: 'pending' },
      cursor: 'run:2'
    })
    // an ended row may have been answered elsewhere, so it claims no send of its own
    expect(texts()).toEqual(expect.arrayContaining(['Answered on a phone: Deploy now', waiting]))
    expect(texts()).not.toContain(note)

    buildBox.emit({
      type: 'item',
      item: { ...answered, answerDelivery: 'acknowledged' },
      cursor: 'run:3'
    })
    expect(texts()).toContain('Answered on a phone: Deploy now')
    expect(texts()).not.toContain(waiting)
  })

  it('puts an irreversible item behind its detail view, and rejects only with a reason (SC-6)', async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const floor = inboxItem(
      'itm_force',
      'heimdall-approval',
      'Force-push squashed fixes to PR #418',
      {
        floor: 'irreversible',
        answerOptions: [
          { id: 'approve', label: 'Force-push to PR #418' },
          { id: 'reject', label: 'Reject' }
        ]
      }
    )
    mocks.answer.mockResolvedValue({ kind: 'done', item: needsYouItemView(floor) })
    render()
    await settle()
    publish(buildBox, [floor])

    expect(texts()).toContain('Irreversible')
    expect(button('Review before deciding')).toBeDefined()
    expect(button('Force-push to PR #418')).toBeUndefined()

    await press('Review before deciding')
    expect(button('Force-push to PR #418')).toBeDefined()
    await press('Reject…')
    expect(button('Send rejection')?.props.disabled).toBe(true)
    act(() => {
      tree.root
        .find((node) => node.props.accessibilityLabel === 'Why not? The source reads this')
        .props.onChangeText('keep the fix commits separate')
    })
    await press('Send rejection')

    expect(mocks.answer).toHaveBeenCalledWith(buildBox.client, 'itm_force', {
      optionId: 'reject',
      text: 'keep the fix commits separate'
    })
  })

  it('keeps a held item answerable, and lets its floor detail open (T3, T4)', async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const heldDecision = inboxItem('itm_hd', 'workstream-decision', 'Pick a cache layer', {
      state: 'held',
      answerOptions: [
        { id: 'redis', label: 'Redis' },
        { id: 'memory', label: 'In memory' }
      ]
    })
    const heldFloor = inboxItem('itm_hf', 'heimdall-approval', 'Drop the staging table', {
      state: 'held',
      floor: 'irreversible',
      answerOptions: [{ id: 'approve', label: 'Drop the staging table' }]
    })
    mocks.answer.mockResolvedValue({ kind: 'done', item: needsYouItemView(heldDecision) })
    render()
    await settle()
    publish(buildBox, [heldDecision, heldFloor])

    expect(texts()).toEqual(expect.arrayContaining(['Waiting on you', '2', 'Pick a cache layer']))
    expect(texts()).not.toContain('Avatar is looking at')
    await press('Redis')
    expect(mocks.answer).toHaveBeenCalledWith(buildBox.client, 'itm_hd', { optionId: 'redis' })

    await press('Review before deciding')
    expect(tree.root.findAll((node) => node.props.testID === 'needs-you-floor-detail')).not.toEqual(
      []
    )
  })

  it('names the action on an irreversible approve button that has no option label (S3)', async () => {
    const buildBox = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    const floor = inboxItem('itm_force', 'heimdall-approval', 'Force-push to PR #418', {
      floor: 'irreversible'
    })
    render()
    await settle()
    publish(buildBox, [floor])

    await press('Review before deciding')
    expect(button('Force-push to PR #418')).toBeDefined()
    expect(button('Approve')).toBeUndefined()
  })

  it('shows Open chat rather than unsafe inline buttons against a host without bound answers', async () => {
    const older = fakeHost('host-a', { capabilities: ['needs-you.v1'] })
    render()
    await settle()
    publish(older, [
      inboxItem('old-approval', 'chat-prompt', 'Run a command?', {
        source: { kind: 'chat-approval', id: 'chat', worktreeId: 'repo::/work' },
        answerOptions: [{ id: 'allow', label: 'Allow' }]
      })
    ])
    expect(button('Allow')).toBeUndefined()
    expect(button('Open chat')).toBeDefined()
  })
})

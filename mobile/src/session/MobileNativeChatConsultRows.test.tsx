// What each consult row's controls ask of the host, pressed as the owner presses them (SC-36).

import { createElement, type ReactElement } from 'react'
import { act, type ReactTestInstance } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type {
  AgentJournalDebateRoundItem,
  AgentJournalOpenPointItem,
  AgentJournalPeerCardItem
} from '../../../src/shared/consult/consult-journal-items'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { MobileConsultActions } from './mobile-native-chat-consult-actions'
import {
  MobileNativeChatConsultContext,
  type MobileNativeChatConsult
} from './mobile-native-chat-consult-context'
import type { ConsultItemOf } from './mobile-native-chat-consult-items'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import { mountTreeAsync } from '../test-support/mounted-react'

vi.mock('../hooks/use-now', () => ({ useNow: () => 61_000 }))
vi.mock('./MobileNativeChatProse', () => ({ Prose: 'Prose' }))
vi.mock('../components/BottomDrawer', () => ({
  BottomDrawer: ({ children }: { children: unknown }) => children
}))

import { MobileNativeChatDebateControls } from './MobileNativeChatDebateControls'
import { MobileNativeChatDebateRoundRow } from './MobileNativeChatDebateRoundRow'
import { MobileNativeChatDebateExportSheet } from './MobileNativeChatDebateExportSheet'
import { MobileNativeChatOpenPointRow } from './MobileNativeChatOpenPointRow'
import { MobileNativeChatPeerCardRow } from './MobileNativeChatPeerCardRow'
import { MobileNativeChatPeerSessionBanner } from './MobileNativeChatPeerSessionBanner'

function renderItem<B extends AgentJournalRenderItem['body']>(itemId: string, body: B) {
  return { itemId, revision: 1, sequence: 1, observedAt: 1, body }
}

function peerCard(fields: Partial<AgentJournalPeerCardItem> = {}): ConsultItemOf<'peer-card'> {
  return renderItem('card-1', {
    kind: 'peer-card',
    consultId: 'c1',
    peerSessionId: 'peer-session',
    peerKey: 'saved:fable',
    peer: {
      name: 'fable',
      agent: 'claude',
      model: 'claude-fable-5-2',
      effort: 'high',
      color: 'peer-2',
      harnessVersion: '3.1.0'
    },
    askedBy: 'lead',
    brief: 'is it safe?',
    debate: null,
    state: 'replied',
    activity: null,
    reply: 'not safe, renewLease releases the lock',
    failure: null,
    usage: null,
    modelChangedFrom: null,
    startedAt: 1_000,
    finishedAt: 2_000,
    ...fields
  })
}

function openPoint(fields: Partial<AgentJournalOpenPointItem> = {}): ConsultItemOf<'open-point'> {
  return renderItem('point-1', {
    kind: 'open-point',
    openPointId: 'p1',
    peerName: 'neon',
    text: 'the renew holds the lock throughout',
    source: 'lead',
    sourceItemId: null,
    state: 'open',
    resolvedAt: null,
    deliveredToLead: false,
    ...fields
  })
}

function debateRound(
  state: AgentJournalDebateRoundItem['state'],
  decision: AgentJournalDebateRoundItem['decision'] = {
    state: 'available',
    decisionId: null,
    reason: null
  }
): ConsultItemOf<'debate-round'> {
  return renderItem('round-2', {
    kind: 'debate-round',
    debateId: 'd1',
    peerName: 'neon',
    topic: 'caches',
    round: 2,
    rounds: 3,
    state,
    summaryItemId: 'summary',
    decision
  })
}

const message: NativeChatMessage = {
  id: 'card-1',
  role: 'system',
  source: 'transcript',
  timestamp: null,
  blocks: [{ type: 'text', text: 'fable replied: not safe' }]
}

const destination = {
  pluginKey: 'lab.notebook',
  projectKey: 'project:a',
  generation: 'v1',
  title: 'Save note'
}

function setup() {
  const accepted = async () => ({ status: 'accepted' as const })
  const actions: MobileConsultActions = {
    ownerSend: vi.fn(accepted),
    debateStart: vi.fn(accepted),
    retry: vi.fn(accepted),
    stopPeer: vi.fn(accepted),
    startFresh: vi.fn(accepted),
    markOpen: vi.fn(accepted),
    resolve: vi.fn(accepted),
    continueToLead: vi.fn(accepted),
    debateControl: vi.fn(accepted),
    destinations: async () => [destination],
    exportDebate: vi.fn(accepted)
  }
  const consult: MobileNativeChatConsult = {
    actions,
    leadLabel: 'Claude Code',
    openPeerSession: vi.fn(),
    openDebateExport: vi.fn(),
    reportError: vi.fn()
  }
  const openActions = vi.fn()
  return { actions, consult, openActions }
}

// mocked react-native components are string tags, which ReactTestInstance's ElementType omits
function hostType(node: ReactTestInstance): unknown {
  return node.type
}

const hosts = (root: ReactTestInstance, type: string) =>
  root.findAll((node) => hostType(node) === type)

async function mount(row: ReactElement, context = setup()) {
  const tree = await mountTreeAsync(
    createElement(
      MobileNativeChatRowOverlaysContext.Provider,
      { value: { openImage: vi.fn(), openActions: context.openActions } },
      createElement(MobileNativeChatConsultContext.Provider, { value: context.consult }, row)
    )
  )
  return { ...context, tree, root: tree.root }
}

const mountPeerCard = (
  fields: Partial<AgentJournalPeerCardItem> = {},
  { continueToLead = false, context = setup() } = {}
) =>
  mount(
    createElement(MobileNativeChatPeerCardRow, {
      message,
      item: peerCard(fields),
      continueToLead
    }),
    context
  )

function labels(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => hostType(node) === 'Pressable' && node.props.accessibilityRole === 'button')
    .map((node) => String(node.props.accessibilityLabel))
}

async function press(root: ReactTestInstance, label: string): Promise<void> {
  const button = root.find(
    (node) => hostType(node) === 'Pressable' && node.props.accessibilityLabel === label
  )
  await act(async () => {
    button.props.onPress()
  })
}

describe('MobileNativeChatPeerCardRow', () => {
  it('watches or stops a running peer (SC-16, SC-33)', async () => {
    const { actions, consult, root } = await mountPeerCard({
      state: 'running',
      activity: 'reading reattach.ts',
      reply: null
    })

    await press(root, 'Stop')
    await press(root, 'Watch')

    expect(actions.stopPeer).toHaveBeenCalledWith('c1', 'saved:fable')
    expect(consult.openPeerSession).toHaveBeenCalledWith('peer-session', 'fable')
  })

  it('retries a failed peer (SC-32)', async () => {
    const failure = { reason: 'crashed' as const, detail: 'exit 1', resetsAt: null }
    const { actions, root } = await mountPeerCard(
      { state: 'failed', reply: null, failure },
      { continueToLead: true }
    )

    expect(labels(root)).not.toContain('Mark open')
    await press(root, 'Retry')
    await press(root, 'Continue to lead')

    expect(actions.retry).toHaveBeenCalledWith('c1', 'saved:fable')
    expect(actions.continueToLead).toHaveBeenCalledWith('c1')
  })

  it('marks a settled reply open with the disputed point, and starts the peer fresh (SC-6, SC-14)', async () => {
    const { actions, root } = await mountPeerCard()

    expect(labels(root)).not.toContain('Continue to lead')
    await press(root, 'Start fresh')
    await press(root, 'Mark open')
    const [field] = hosts(root, 'TextInput')
    await act(async () => {
      field!.props.onChangeText('  the lock is released early ')
    })
    await press(root, 'Mark open')

    expect(actions.startFresh).toHaveBeenCalledWith('saved:fable')
    expect(actions.markOpen).toHaveBeenCalledWith('card-1', 'the lock is released early')
  })

  it("shows the card's exact provenance from its model badge and copies its own reply (SC-15)", async () => {
    const { openActions, root } = await mountPeerCard()

    await press(root, 'Model claude-fable-5-2')

    expect(openActions).toHaveBeenCalledWith(message, {
      title: 'fable',
      message: 'claude-fable-5-2 · effort high · Claude 3.1.0',
      copyText: 'not safe, renewLease releases the lock'
    })
  })

  it("says which model asked, and falls back to the lead's harness on an older host's card (SC-15)", async () => {
    const context = setup()
    const askedBy = async (fields: Partial<AgentJournalPeerCardItem>) => {
      const { tree, root } = await mountPeerCard(fields, { context })
      const lines = hosts(root, 'Text')
        .map((node) => [node.props.children].flat().join(''))
        .filter((text) => text.startsWith('asked by'))
      act(() => tree.unmount())
      return lines
    }

    expect(await askedBy({ askedByLabel: 'Opus' })).toEqual(['asked by Opus'])
    expect(await askedBy({})).toEqual(['asked by Claude Code'])
    expect(await askedBy({ askedBy: 'owner' })).toEqual(['asked by you'])
  })

  it("shows the host's refusal where a failed send shows", async () => {
    const context = setup()
    vi.mocked(context.actions.startFresh).mockResolvedValueOnce({
      status: 'refused',
      message: 'That consult or debate is no longer on this host.'
    })
    const { consult, root } = await mountPeerCard({}, { context })

    await press(root, 'Start fresh')

    expect(consult.reportError).toHaveBeenCalledWith(
      'That consult or debate is no longer on this host.'
    )
  })
})

describe('MobileNativeChatOpenPointRow', () => {
  const pointRow = (fields: Partial<AgentJournalOpenPointItem> = {}) =>
    createElement(MobileNativeChatOpenPointRow, { item: openPoint(fields) })

  it('sides with the lead or the peer, or dismisses the point (SC-19, SC-20)', async () => {
    const { actions, root } = await mount(pointRow())

    await press(root, 'Side with Claude Code')
    await press(root, 'Side with neon')
    await press(root, 'Dismiss')

    expect(vi.mocked(actions.resolve).mock.calls).toEqual([
      ['p1', 'sided-lead'],
      ['p1', 'sided-peer'],
      ['p1', 'dismissed']
    ])
  })

  it('reads as one quiet line once resolved', async () => {
    const { root } = await mount(pointRow({ state: 'sided-peer' }))

    expect(labels(root)).toEqual([])
    expect(root.find((node) => hostType(node) === 'Text').props.children).toContain(
      'Resolved: you sided with neon'
    )
  })
})

describe('MobileNativeChatDebateControls', () => {
  const controls = (state: AgentJournalDebateRoundItem['state']) =>
    createElement(MobileNativeChatDebateControls, { round: debateRound(state) })

  it('wraps up, adds a round or stops a running debate (SC-24)', async () => {
    const { actions, root } = await mount(controls('running'))

    await press(root, 'Wrap up')
    await press(root, '+1 round')
    await press(root, 'Stop')

    expect(vi.mocked(actions.debateControl).mock.calls).toEqual([
      ['d1', 'wrap-up'],
      ['d1', 'add-round'],
      ['d1', 'stop']
    ])
  })

  it('offers no Wrap up once the debate is already wrapping up or paused', async () => {
    const { root } = await mount(controls('paused'))

    expect(labels(root)).toEqual(['+1 round', 'Stop'])
  })
})

// The banner reads the options answer's peer: Start fresh while live, "session ended" once retired.
describe('MobileNativeChatPeerSessionBanner', () => {
  const peer = { leadSessionId: 'lead', name: 'fable', peerKey: 'saved:fable', retired: false }

  const banner = (retired: boolean) =>
    createElement(MobileNativeChatPeerSessionBanner, { peer: { ...peer, retired } })
  const text = (root: ReactTestInstance) => texts(root).join(' ')

  it('offers Start fresh for a live peer and starts it fresh by its key (SC-17)', async () => {
    const { actions, root } = await mount(banner(false))

    expect(text(root)).toContain('Read-only peer session')
    await press(root, 'Start fresh')
    expect(actions.startFresh).toHaveBeenCalledWith('saved:fable')
  })

  it('says a retired peer session ended and offers nothing to press', async () => {
    const { root } = await mount(banner(true))

    expect(text(root)).toContain('This fable session ended')
    expect(labels(root)).toEqual([])
  })

  it('offers a specialist no Start fresh and no way to ask it more', async () => {
    const { root } = await mount(
      createElement(MobileNativeChatPeerSessionBanner, { peer: { ...peer, delegated: true } })
    )

    expect(text(root)).toContain('a specialist works here on one task')
    expect(text(root)).not.toContain('@@')
    expect(labels(root)).toEqual([])
  })
})

function texts(root: ReactTestInstance): string[] {
  return hosts(root, 'Text').map((node) => String(node.props.children))
}

describe('Save as decision (SC-27)', () => {
  const roundRow = (item: ConsultItemOf<'debate-round'>, latest = true) =>
    createElement(MobileNativeChatDebateRoundRow, { item, latest })

  async function mountExportSheet(items: AgentJournalRenderItem[]) {
    const context = setup()
    return mount(
      createElement(MobileNativeChatDebateExportSheet, {
        destination,
        round: debateRound('finished'),
        items,
        leadLabel: 'Claude Code',
        actions: context.actions,
        reportError: context.consult.reportError,
        onClose: vi.fn()
      }),
      context
    )
  }
  const field = (root: ReactTestInstance, name: string) =>
    hosts(root, 'TextInput').find((node) => node.props.testID === `debate-export-${name}`)!

  it("opens from a finished debate's newest round only", async () => {
    const context = setup()
    const round = debateRound('finished')
    const { consult, tree, root } = await mount(roundRow(round), context)
    await press(root, 'Save note')
    expect(consult.openDebateExport).toHaveBeenCalledWith(round, destination)
    act(() => tree.unmount())

    const earlier = await mount(roundRow(round, false), context)
    expect(labels(earlier.root)).toEqual([])
  })

  it('has no action without an approved destination, even on previously available rounds', async () => {
    const context = setup()
    context.consult.actions.destinations = async () => []
    const { root } = await mount(roundRow(debateRound('finished')), context)
    expect(labels(root)).toEqual([])
  })

  it('shows the saved id instead of the button, so it is never filed twice', async () => {
    const saved = debateRound('finished', { state: 'saved', decisionId: 'D-7', reason: null })
    const { root } = await mount(roundRow(saved))
    expect(labels(root)).toEqual([])
    expect(texts(root)).toContain('Saved as D-7')
  })

  it('files the prefilled draft as the owner edited it', async () => {
    const summary = renderItem('summary', {
      kind: 'message' as const,
      role: 'assistant' as const,
      blocks: [{ type: 'text' as const, text: 'Use a per-worktree cache.' }]
    })
    const { actions, consult, root } = await mountExportSheet([summary, openPoint()])
    expect(field(root, 'context').props.value).toBe('Claude Code and neon debated: caches')
    expect(field(root, 'openPoints').props.value).toBe(
      'Still open:\n- the renew holds the lock throughout'
    )
    await act(async () => {
      field(root, 'title').props.onChangeText('  per-worktree caches ')
    })
    await press(root, 'Save note')

    expect(actions.exportDebate).toHaveBeenCalledWith('d1', destination, {
      title: 'per-worktree caches',
      context: 'Claude Code and neon debated: caches',
      summary: 'Use a per-worktree cache.',
      openPoints: 'Still open:\n- the renew holds the lock throughout'
    })
    expect(consult.reportError).not.toHaveBeenCalled()
  })

  it('keeps an empty title from being filed', async () => {
    const { root } = await mountExportSheet([])
    await act(async () => {
      field(root, 'title').props.onChangeText('   ')
    })
    const save = root.find(
      (node) => hostType(node) === 'Pressable' && node.props.accessibilityLabel === 'Save note'
    )
    expect(save.props.disabled).toBe(true)
  })
})

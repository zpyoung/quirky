// What each consult row's controls ask of the host, pressed as the owner presses them (SC-36).

import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Modal: 'Modal',
  Pressable: 'Pressable',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }
}))
vi.mock('lucide-react-native', () => ({ CircleDot: 'CircleDot', TriangleAlert: 'TriangleAlert' }))
vi.mock('../hooks/use-now', () => ({ useNow: () => 61_000 }))
vi.mock('./MobileNativeChatProse', () => ({ Prose: 'Prose' }))
vi.mock('../components/BottomDrawer', () => ({
  BottomDrawer: ({ children }: { children: unknown }) => children
}))

import { MobileNativeChatDebateControls } from './MobileNativeChatDebateControls'
import { MobileNativeChatDebateRoundRow } from './MobileNativeChatDebateRoundRow'
import { MobileNativeChatSaveDecisionSheet } from './MobileNativeChatSaveDecisionSheet'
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
    saveDecision: vi.fn(accepted)
  }
  const consult: MobileNativeChatConsult = {
    actions,
    leadLabel: 'Claude Code',
    openPeerSession: vi.fn(),
    openSaveDecision: vi.fn(),
    reportError: vi.fn()
  }
  const openActions = vi.fn()
  return { actions, consult, openActions }
}

let renderer: ReactTestRenderer | null = null

// mocked react-native components are string tags, which ReactTestInstance's ElementType omits
function hostType(node: ReactTestInstance): unknown {
  return node.type
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

async function mount(
  row: ReactElement,
  consult: MobileNativeChatConsult,
  openActions: () => void
): Promise<ReactTestInstance> {
  await act(async () => {
    renderer = create(
      createElement(
        MobileNativeChatRowOverlaysContext.Provider,
        { value: { openImage: vi.fn(), openActions } },
        createElement(MobileNativeChatConsultContext.Provider, { value: consult }, row)
      )
    )
  })
  return renderer!.root
}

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
    const { actions, consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatPeerCardRow, {
        message,
        item: peerCard({ state: 'running', activity: 'reading reattach.ts', reply: null }),
        continueToLead: false
      }),
      consult,
      openActions
    )

    await press(root, 'Stop')
    await press(root, 'Watch')

    expect(actions.stopPeer).toHaveBeenCalledWith('c1', 'saved:fable')
    expect(consult.openPeerSession).toHaveBeenCalledWith('peer-session', 'fable')
  })

  it('retries a failed peer (SC-32)', async () => {
    const { actions, consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatPeerCardRow, {
        message,
        item: peerCard({
          state: 'failed',
          reply: null,
          failure: { reason: 'crashed', detail: 'exit 1', resetsAt: null }
        }),
        continueToLead: true
      }),
      consult,
      openActions
    )

    expect(labels(root)).not.toContain('Mark open')
    await press(root, 'Retry')
    await press(root, 'Continue to lead')

    expect(actions.retry).toHaveBeenCalledWith('c1', 'saved:fable')
    expect(actions.continueToLead).toHaveBeenCalledWith('c1')
  })

  it('marks a settled reply open with the disputed point, and starts the peer fresh (SC-6, SC-14)', async () => {
    const { actions, consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatPeerCardRow, {
        message,
        item: peerCard(),
        continueToLead: false
      }),
      consult,
      openActions
    )

    expect(labels(root)).not.toContain('Continue to lead')
    await press(root, 'Start fresh')
    await press(root, 'Mark open')
    const field = root.find((node) => hostType(node) === 'TextInput')
    await act(async () => {
      field.props.onChangeText('  the lock is released early ')
    })
    await press(root, 'Mark open')

    expect(actions.startFresh).toHaveBeenCalledWith('saved:fable')
    expect(actions.markOpen).toHaveBeenCalledWith('card-1', 'the lock is released early')
  })

  it("shows the card's exact provenance from its model badge and copies its own reply (SC-15)", async () => {
    const { consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatPeerCardRow, {
        message,
        item: peerCard(),
        continueToLead: false
      }),
      consult,
      openActions
    )

    await press(root, 'Model claude-fable-5-2')

    expect(openActions).toHaveBeenCalledWith(message, {
      title: 'fable',
      message: 'claude-fable-5-2 · effort high · Claude 3.1.0',
      copyText: 'not safe, renewLease releases the lock'
    })
  })

  it("says which model asked, and falls back to the lead's harness on an older host's card (SC-15)", async () => {
    const { consult, openActions } = setup()
    const askedBy = async (fields: Partial<AgentJournalPeerCardItem>) => {
      const root = await mount(
        createElement(MobileNativeChatPeerCardRow, {
          message,
          item: peerCard(fields),
          continueToLead: false
        }),
        consult,
        openActions
      )
      const lines = root
        .findAll((node) => hostType(node) === 'Text')
        .map((node) => [node.props.children].flat().join(''))
        .filter((text) => text.startsWith('asked by'))
      act(() => renderer?.unmount())
      renderer = null
      return lines
    }

    expect(await askedBy({ askedByLabel: 'Opus' })).toEqual(['asked by Opus'])
    expect(await askedBy({})).toEqual(['asked by Claude Code'])
    expect(await askedBy({ askedBy: 'owner' })).toEqual(['asked by you'])
  })

  it("shows the host's refusal where a failed send shows", async () => {
    const { actions, consult, openActions } = setup()
    vi.mocked(actions.startFresh).mockResolvedValueOnce({
      status: 'refused',
      message: 'That consult or debate is no longer on this host.'
    })
    const root = await mount(
      createElement(MobileNativeChatPeerCardRow, {
        message,
        item: peerCard(),
        continueToLead: false
      }),
      consult,
      openActions
    )

    await press(root, 'Start fresh')

    expect(consult.reportError).toHaveBeenCalledWith(
      'That consult or debate is no longer on this host.'
    )
  })
})

describe('MobileNativeChatOpenPointRow', () => {
  it('sides with the lead or the peer, or dismisses the point (SC-19, SC-20)', async () => {
    const { actions, consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatOpenPointRow, { item: openPoint() }),
      consult,
      openActions
    )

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
    const { consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatOpenPointRow, { item: openPoint({ state: 'sided-peer' }) }),
      consult,
      openActions
    )

    expect(labels(root)).toEqual([])
    expect(root.find((node) => hostType(node) === 'Text').props.children).toContain(
      'Resolved: you sided with neon'
    )
  })
})

describe('MobileNativeChatDebateControls', () => {
  it('wraps up, adds a round or stops a running debate (SC-24)', async () => {
    const { actions, consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatDebateControls, { round: debateRound('running') }),
      consult,
      openActions
    )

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
    const { consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatDebateControls, { round: debateRound('paused') }),
      consult,
      openActions
    )

    expect(labels(root)).toEqual(['+1 round', 'Stop'])
  })
})

// The banner reads the options answer's peer: Start fresh while live, "session ended" once retired.
describe('MobileNativeChatPeerSessionBanner', () => {
  const peer = { leadSessionId: 'lead', name: 'fable', peerKey: 'saved:fable', retired: false }

  function text(root: ReactTestInstance): string {
    return root
      .findAll((node) => hostType(node) === 'Text')
      .map((node) => node.props.children)
      .join(' ')
  }

  it('offers Start fresh for a live peer and starts it fresh by its key (SC-17)', async () => {
    const { actions, consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatPeerSessionBanner, { peer }),
      consult,
      openActions
    )

    expect(text(root)).toContain('Read-only peer session')
    await press(root, 'Start fresh')
    expect(actions.startFresh).toHaveBeenCalledWith('saved:fable')
  })

  it('says a retired peer session ended and offers nothing to press', async () => {
    const { consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatPeerSessionBanner, { peer: { ...peer, retired: true } }),
      consult,
      openActions
    )

    expect(text(root)).toContain('This fable session ended')
    expect(labels(root)).toEqual([])
  })
})

function texts(root: ReactTestInstance): string[] {
  return root
    .findAll((node) => hostType(node) === 'Text')
    .map((node) => String(node.props.children))
}

describe('Save as decision (SC-27)', () => {
  it("opens from a finished debate's newest round only", async () => {
    const { consult, openActions } = setup()
    const round = debateRound('finished')
    const root = await mount(
      createElement(MobileNativeChatDebateRoundRow, { item: round, latest: true }),
      consult,
      openActions
    )
    await press(root, 'Save as decision')
    expect(consult.openSaveDecision).toHaveBeenCalledWith(round)
    act(() => renderer?.unmount())

    const earlier = await mount(
      createElement(MobileNativeChatDebateRoundRow, { item: round, latest: false }),
      consult,
      openActions
    )
    expect(labels(earlier)).toEqual([])
  })

  it('is disabled with the reason where the workspace has no project', async () => {
    const { consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatDebateRoundRow, {
        item: debateRound('finished', { state: 'unavailable', decisionId: null, reason: null }),
        latest: true
      }),
      consult,
      openActions
    )
    const button = root.find(
      (node) =>
        hostType(node) === 'Pressable' && node.props.accessibilityLabel === 'Save as decision'
    )
    expect(button.props.disabled).toBe(true)
    expect(texts(root)).toContain('This workspace has no Quirky project to file a decision in.')
  })

  it('shows the saved id instead of the button, so it is never filed twice', async () => {
    const { consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatDebateRoundRow, {
        item: debateRound('finished', { state: 'saved', decisionId: 'D-7', reason: null }),
        latest: true
      }),
      consult,
      openActions
    )
    expect(labels(root)).toEqual([])
    expect(texts(root)).toContain('Saved as decision D-7')
  })

  it('files the prefilled draft as the owner edited it', async () => {
    const { actions, consult, openActions } = setup()
    const summary = renderItem('summary', {
      kind: 'message' as const,
      role: 'assistant' as const,
      blocks: [{ type: 'text' as const, text: 'Use a per-worktree cache.' }]
    })
    const root = await mount(
      createElement(MobileNativeChatSaveDecisionSheet, {
        round: debateRound('finished'),
        items: [summary, openPoint()],
        leadLabel: 'Claude Code',
        actions,
        reportError: consult.reportError,
        onClose: vi.fn()
      }),
      consult,
      openActions
    )
    const field = (name: string) =>
      root.find((node) => hostType(node) === 'TextInput' && node.props.testID === name)
    expect(field('save-decision-context').props.value).toBe('Claude Code and neon debated: caches')
    expect(field('save-decision-consequences').props.value).toBe(
      'Still open:\n- the renew holds the lock throughout'
    )
    await act(async () => {
      field('save-decision-title').props.onChangeText('  per-worktree caches ')
    })
    await press(root, 'Save decision')

    expect(actions.saveDecision).toHaveBeenCalledWith('d1', {
      title: 'per-worktree caches',
      context: 'Claude Code and neon debated: caches',
      decision: 'Use a per-worktree cache.',
      consequences: 'Still open:\n- the renew holds the lock throughout'
    })
    expect(consult.reportError).not.toHaveBeenCalled()
  })

  it('keeps an empty title from being filed', async () => {
    const { actions, consult, openActions } = setup()
    const root = await mount(
      createElement(MobileNativeChatSaveDecisionSheet, {
        round: debateRound('finished'),
        items: [],
        leadLabel: 'Claude Code',
        actions,
        reportError: consult.reportError,
        onClose: vi.fn()
      }),
      consult,
      openActions
    )
    const title = root.find(
      (node) => hostType(node) === 'TextInput' && node.props.testID === 'save-decision-title'
    )
    await act(async () => {
      title.props.onChangeText('   ')
    })
    const save = root.find(
      (node) => hostType(node) === 'Pressable' && node.props.accessibilityLabel === 'Save decision'
    )
    expect(save.props.disabled).toBe(true)
  })
})

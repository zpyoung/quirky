import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../src/shared/agent-session-journal-types'
import type { AvatarCheck, InboxItem } from '../../../src/shared/avatar/avatar-types'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { MobileMarkdown } from '../components/MobileMarkdown'
import type { RpcClient } from '../transport/rpc-client'
import { avatarClaimTurnIds } from './avatar-claim-turns'
import { AvatarClaimSourceContext, avatarClaimRender } from './AvatarClaim'

const reads = vi.hoisted(() => ({ check: vi.fn(), logEntry: vi.fn() }))

vi.mock('react-native', () => ({
  Linking: { openURL: async () => {} },
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('../components/pr-sidebar/MermaidDiagram', () => ({ MermaidDiagram: 'MermaidDiagram' }))
// The full-size sheet's native deps stay out of plain-prose tests: safe-area's Flow subpath
// fails to parse here, and clipboard/icons are only reached through its copy button.
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('lucide-react-native', () => ({ Check: 'Check', Copy: 'Copy' }))
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => true) }))
vi.mock('./avatar-claim-reads', () => ({
  readAvatarCheck: reads.check,
  readAvatarLogEntry: reads.logEntry
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claim reads are mocked above, so the client is only passed through.
const client = {} as RpcClient

const check: AvatarCheck = {
  id: 'chk_1',
  sessionId: 'sess-avatar',
  turnId: 'turn-a',
  verb: 'review.checks',
  target: null,
  facts: { label: 'PR #418', state: 'green' },
  at: Date.UTC(2026, 11, 4, 9, 40)
}

const relayedItem: Pick<InboxItem, 'id' | 'source' | 'createdAt'> = {
  id: 'itm_7',
  source: { kind: 'workstream', id: 'tax-e2e' },
  createdAt: Date.now() - 25 * 60_000
}

let tree: ReactTestRenderer | null = null

function reply(content: string, turnId: string | null, claims = true): void {
  const markdown = createElement(MobileMarkdown, {
    content,
    ...(claims ? { renderClaim: avatarClaimRender(turnId) } : {})
  })
  const items = [{ ...item('itm_7'), ...relayedItem }]
  act(() => {
    tree = create(
      createElement(AvatarClaimSourceContext.Provider, { value: { client, items } }, markdown)
    )
  })
}

function item(id: string): InboxItem {
  return {
    id,
    kind: 'finished',
    source: { kind: 'loop', id },
    originalText: '',
    floor: null,
    blocked: false,
    informational: false,
    holdKey: `loop:${id}:completed`,
    directNotice: null,
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'batched',
    batchId: null,
    settledBy: null,
    createdAt: 1,
    updatedAt: 1
  }
}

async function settleReads(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function flatten(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(flatten).join('')
}

function shown(): string {
  return tree === null ? '' : flatten(tree.root)
}

function chip(kind: 'checked' | 'relayed'): ReactTestInstance | null {
  return tree?.root.findAll((node) => node.props.testID === `avatar-claim-${kind}`)[0] ?? null
}

beforeEach(() => {
  reads.check.mockReset().mockResolvedValue(check)
  reads.logEntry.mockReset().mockResolvedValue(null)
})

afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

describe('avatar claim markers on the phone', () => {
  it('draws a checked chip in the check’s words, never the prose’s or the marker’s', async () => {
    reply('PR #418 is red and blocked [[checked:chk_1]] for now.', 'turn-a')
    await settleReads()
    expect(reads.check).toHaveBeenCalledWith(client, 'chk_1')
    expect(chip('checked')).not.toBeNull()
    expect(flatten(chip('checked')!)).toMatch(/PR #418 · green · checked \d{1,2}:\d{2}/)
    expect(shown()).not.toContain('[[')
  })

  it('renders a check recorded in another turn as plain prose', async () => {
    reply('Green [[checked:chk_1]] now.', 'turn-b')
    await settleReads()
    expect(chip('checked')).toBeNull()
    expect(shown()).toBe('Green now.')
  })

  it('renders an unknown check, or a reply with no turn, as plain prose', async () => {
    reads.check.mockResolvedValue(null)
    reply('Green [[checked:chk_9]]', 'turn-a')
    await settleReads()
    expect(chip('checked')).toBeNull()
    expect(shown()).toBe('Green')

    reads.check.mockResolvedValue(check)
    reply('Green [[checked:chk_1]]', null)
    await settleReads()
    expect(chip('checked')).toBeNull()
    expect(shown()).not.toContain('[[')
  })

  it('leaves no space before the period when a marker draws nothing', async () => {
    reads.check.mockResolvedValue(null)
    reply('Staging looks fine [[checked:chk_9]].', 'turn-a')
    await settleReads()
    expect(shown()).toBe('Staging looks fine.')
  })

  it('draws the period after a chip right after it, with no space a line can break at', async () => {
    reply('Staging looks fine [[checked:chk_1]].', 'turn-a')
    await settleReads()
    expect(shown()).toMatch(/^Staging looks fine \u2009✓ PR #418 .*\u202F\.$/)
  })

  it('draws a relayed marker from the inbox item it cites, and leaves out one it cannot place', async () => {
    reply('tax-e2e says it is done [[relayed:itm_7]] and [[relayed:alog_9]].', 'turn-a')
    await settleReads()
    expect(flatten(chip('relayed')!)).toMatch(/per tax-e2e · 25m ago/)
    expect(reads.logEntry).toHaveBeenCalledWith(client, 'alog_9')
    expect(shown()).not.toContain('[[')
  })

  it('keeps markers as text outside the avatar’s chat and inside code', async () => {
    reply('Green [[checked:chk_1]]', 'turn-a', false)
    expect(shown()).toBe('Green [[checked:chk_1]]')

    reply('Run `[[checked:chk_1]]` here', 'turn-a')
    await settleReads()
    expect(reads.check).not.toHaveBeenCalled()
    expect(shown()).toContain('[[checked:chk_1]]')
  })
})

describe('avatarClaimTurnIds', () => {
  let sequence = 0
  const journalItem = (
    itemId: string,
    body: AgentJournalItemBody,
    turnItemId?: string
  ): AgentJournalRenderItem => {
    sequence += 1
    return {
      itemId,
      revision: 0,
      sequence,
      observedAt: sequence,
      body,
      turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
    }
  }
  const message = (id: string, role: 'user' | 'assistant'): NativeChatMessage => ({
    id,
    role,
    blocks: [{ type: 'text', text: id }],
    timestamp: null,
    source: 'transcript'
  })

  it('gives each reply the turn id its host recorded, and none to a reply outside a turn', () => {
    const items = [
      journalItem('u1', { kind: 'message', role: 'user', blocks: [] }),
      journalItem('rec1', { kind: 'turn', turnId: 'turn-a', state: 'completed', userItemId: 'u1' }),
      journalItem('a1', { kind: 'message', role: 'assistant', blocks: [] }, 'rec1'),
      journalItem('a2', { kind: 'message', role: 'assistant', blocks: [] })
    ]
    const messages = [message('u1', 'user'), message('a1', 'assistant'), message('a2', 'assistant')]
    const turnIds = avatarClaimTurnIds(messages, { items, submissions: [] })
    expect(turnIds.get('a1')).toBe('turn-a')
    expect(turnIds.has('a2')).toBe(false)
    expect(avatarClaimTurnIds(messages, null).size).toBe(0)
  })
})

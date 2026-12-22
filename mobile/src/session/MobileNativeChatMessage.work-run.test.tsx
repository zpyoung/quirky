// A work run on the phone, as desktop draws one: the first row draws every member's calls and
// thoughts under one header, and the rows it absorbed draw nothing.

import { createElement, type ComponentProps } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { MobileNativeChatItemSourceContext } from './mobile-native-chat-item-read'
import { useMobileNativeChatMessageDetail } from './use-mobile-native-chat-message-detail'
import { mountTree, mountTreeAsync } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import {
  chatMessage,
  hostNodes,
  press,
  proseMessage,
  textIn,
  toolRunHeader
} from './mobile-native-chat-message-row.test-fixture'

vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
// Android: a long press opens the row's actions sheet instead of selecting text.
vi.mock('../components/inline-text-selection', () => ({ INLINE_TEXT_SELECTION: false }))
vi.mock('./MobileNativeChatMessageActionsSheet', () => ({
  MobileNativeChatMessageActionsSheet: 'MessageActionsSheet'
}))

import { nativeChatReasoningDisclosureKey } from '../../../src/shared/native-chat-reasoning-row'
import { MobileNativeChatMessage } from './MobileNativeChatMessage'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

const thought = proseMessage('reasoning', 'Which file holds the fold?', {
  id: 'r1',
  state: 'completed',
  completedAt: 2_000,
  timestamp: 0
})
const settledRow = (id: string, name: string, input: Record<string, string>) =>
  chatMessage('assistant', [{ type: 'tool-call', name, input, state: 'completed' }], {
    id,
    timestamp: 0
  })
const read = settledRow('a1', 'Read', { file_path: 'src/a.ts' })
const command = settledRow('a2', 'Bash', { command: 'pnpm test' })

const row = (
  message: NativeChatMessage,
  props: Omit<ComponentProps<typeof MobileNativeChatMessage>, 'message'> = {}
) =>
  createElement(MobileNativeChatMessage, {
    message,
    structuredActivityUi: true,
    activeTurnIsWorking: false,
    ...props
  })
const openThought = () => ({
  openReasoning: new Set([nativeChatReasoningDisclosureKey(thought.id)]),
  onToggleReasoning: vi.fn()
})

it('draws a run that opens on a thought as one header, the thought inside it', () => {
  const tree = mountTree(row(thought, { workRun: [thought, read, command] }))
  expect(textIn(tree.root)).toContain('Read 1 file and ran 1 command')
  // Folded, the run shows its sentence only.
  expect(hostNodes(tree.root, 'Brain')).toHaveLength(0)
  press(toolRunHeader(tree.root))
  expect(hostNodes(tree.root, 'Brain')).toHaveLength(1)
  expect(textIn(tree.root)).toEqual(expect.arrayContaining(['Read', 'a.ts', 'pnpm test']))
  expect(hostNodes(tree.root, 'MobileMarkdown')).toHaveLength(0)
})

it('draws nothing for a row a run absorbed', () => {
  expect(mountTree(row(command, { joinsWorkRun: true })).toJSON()).toBeNull()
})

it("opens a grouped thought's own actions on a long press, not the run's first row's", () => {
  const openActions = vi.fn()
  const tree: ReactTestRenderer = mountTree(
    createElement(
      MobileNativeChatRowOverlaysContext.Provider,
      { value: { openImage: vi.fn(), openActions } },
      row(read, { workRun: [read, thought, command], ...openThought() })
    )
  )
  press(toolRunHeader(tree.root))
  act(() => {
    // The innermost: the thought's own text, inside the row that holds the run.
    tree.root
      .findAll((node) => String(node.type) === 'Pressable' && node.props.onLongPress)
      .at(-1)!
      .props.onLongPress()
  })
  expect(openActions).toHaveBeenCalledWith(thought)
})

it('loads a shortened grouped thought from its own source between two tool rows', async () => {
  const fullText = 'x'.repeat(99_991) + 'FULL TAIL'
  const shortened: NativeChatMessage = {
    ...thought,
    shortened: true,
    blocks: [{ type: 'text', text: fullText.slice(0, 70_000) }]
  }
  const item: AgentJournalRenderItem = {
    itemId: thought.id,
    sequence: 1,
    revision: 2,
    observedAt: 2_000,
    body: {
      kind: 'message',
      role: 'reasoning',
      state: 'completed',
      completedAt: 2_000,
      blocks: [{ type: 'text', text: fullText }]
    }
  }
  const client = rpcTestClient(() => rpcOk({ item }))
  const source = { client, sessionId: 'session' }
  const messages = [read, shortened, command]
  function Transcript() {
    const detail = useMobileNativeChatMessageDetail(messages, source)
    return createElement(
      MobileNativeChatItemSourceContext.Provider,
      { value: { ...source, messageDetail: detail.detail } },
      row(read, { workRun: detail.messages, ...openThought() })
    )
  }
  const tree = await mountTreeAsync(createElement(Transcript))
  press(toolRunHeader(tree.root))
  expect(textIn(tree.root)).toContain('Read 1 file and ran 1 command')
  const showFull = tree.root.find(
    (node) =>
      String(node.type) === 'Pressable' &&
      node.props.accessibilityRole === 'button' &&
      textIn(node).includes('Show full message')
  )
  await act(async () => {
    showFull.props.onPress()
  })
  expect(client.sendRequest).toHaveBeenCalledExactlyOnceWith(
    'agentSession.item',
    { sessionId: source.sessionId, itemId: thought.id },
    expect.any(Object)
  )
  expect(hostNodes(tree.root, 'MobileMarkdown').map((node) => node.props.content)).toEqual([
    fullText
  ])
  expect(textIn(tree.root)).not.toContain('Show full message')
  expect(textIn(tree.root)).toEqual(expect.arrayContaining(['Read', 'a.ts', 'pnpm test']))
})

// A spawn group's roster row on the phone: drawn from the host's live block in place of its frozen
// sentence, outside the settled-tools collapse, and opened by group id.

import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../src/shared/native-chat-types'
import { Harness, Result, userMessage } from './use-mobile-native-chat-turn-disclosure.test-fixture'
import { indexNativeChatSubagentDetails } from '../../../src/shared/native-chat-subagent-details'
import { MobileNativeChatSubagentDetailsContext } from './mobile-native-chat-subagent-details-context'
import { mountTree } from '../test-support/mounted-react'
import { chatMessage, hostNodes } from './mobile-native-chat-message-row.test-fixture'

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Animated: { Value: class {}, timing: () => ({ start: vi.fn() }) }
  })
)
vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('./MobileNativeChatMessageActionsSheet', () => ({
  MobileNativeChatMessageActionsSheet: 'MessageActionsSheet'
}))
vi.mock('../hooks/use-now', () => ({ useNow: () => 70_000 }))

import { MobileNativeChatMessage } from './MobileNativeChatMessage'

function roster(
  agents: NativeChatSubagentEntry[],
  sentence: string | null = 'Kicked off 2 subagents'
): NativeChatMessage {
  return chatMessage(
    'system',
    [
      ...(sentence === null ? [] : [{ type: 'text' as const, text: sentence }]),
      { type: 'subagent-group', groupId: 'group-1', agents }
    ],
    { id: 'spawn' }
  )
}

const WORKING: NativeChatSubagentEntry[] = [
  { id: 'a', label: 'review', state: 'working', startedAt: 10_000 },
  { id: 'b', label: 'tests', state: 'working', startedAt: 10_000 }
]
const FINISHED: NativeChatSubagentEntry[] = [
  { id: 'a', label: 'review', state: 'completed', startedAt: 0, settledAt: 60_000, tokens: 9_000 },
  { id: 'b', label: 'tests', state: 'failed', startedAt: 0, settledAt: 62_000, tokens: 3_000 }
]

// The View mock is a component around a host node; match the host alone so nothing counts twice.
function byTestId(node: ReactTestInstance, testID: string): boolean {
  return typeof node.type === 'string' && node.props.testID === testID
}

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('')
}

describe('mobile transcript roster row', () => {
  const render = (message: NativeChatMessage, props: Record<string, unknown> = {}) =>
    mountTree(createElement(MobileNativeChatMessage, { message, ...props }))

  const markdown = (tree: ReactTestRenderer): unknown[] =>
    hostNodes(tree.root, 'MobileMarkdown').map((n) => n.props.content)
  // A system row's own words draw as a faint aside, never as the agent's prose.
  const aside = (tree: ReactTestRenderer): string[] => hostNodes(tree.root, 'Text').map(textOf)
  const group = (tree: ReactTestRenderer): ReactTestInstance[] =>
    tree.root.findAll((node) => byTestId(node, 'subagent-group'))

  it("draws the host's live group in place of its frozen sentence", () => {
    const tree = render(roster(WORKING))
    expect(markdown(tree)).toEqual([])
    expect(group(tree)).toHaveLength(1)
    expect(textOf(group(tree)[0]!)).toBe('Kicked off 2 subagents2 working · 1m 0s')
  })

  it('reads the settled verdict, run length and tokens', () => {
    const tree = render(roster(FINISHED, 'Ran 2 subagents (1 failed)'))
    expect(markdown(tree)).toEqual([])
    expect(textOf(group(tree)[0]!)).toBe('Ran 2 subagents1 failed · 1m 2s · 12k tokens')
  })

  it('speaks the header whole, its clock only once the group stops counting', () => {
    const label = (tree: ReactTestRenderer): unknown =>
      hostNodes(group(tree)[0]!, 'Pressable')[0]!.props.accessibilityLabel
    expect(label(render(roster(WORKING)))).toBe('Kicked off 2 subagents · 2 working')
    const alerted: NativeChatSubagentEntry[] = [
      ...WORKING,
      { id: 'c', label: 'lint', state: 'failed', startedAt: 0, settledAt: 5_000 }
    ]
    expect(label(render(roster(alerted)))).toBe('Kicked off 3 subagents · 2 working +1 failed')
    expect(label(render(roster(FINISHED)))).toBe('Ran 2 subagents · 1 failed · 1m 2s · 12k tokens')
  })

  it('keeps the sentence when there is no group it can draw', () => {
    const textOnly = chatMessage('system', [{ type: 'text', text: 'Ran 2 subagents' }], {
      id: 'spawn'
    })
    expect(aside(render(textOnly))).toEqual(['Ran 2 subagents'])
    const childless = render(roster([], 'Ran 2 subagents'))
    expect(aside(childless)).toEqual(['Ran 2 subagents'])
    expect(group(childless)).toEqual([])
  })

  it('keeps real text beside a group', () => {
    const tree = render(roster(WORKING, 'Delegating the review.'))
    expect(aside(tree)[0]).toBe('Delegating the review.')
    expect(group(tree)).toHaveLength(1)
  })

  it('stays visible once its turn settles, outside the tool-run collapse', () => {
    const tree = render(roster(FINISHED, null), {
      structuredActivityUi: true,
      activeTurnIsWorking: false,
      turnExpanded: false
    })
    expect(group(tree)).toHaveLength(1)
  })

  it('lists each child when the transcript holds it open, and asks to toggle by group id', () => {
    const onToggleSubagentGroup = vi.fn()
    const closed = render(roster(FINISHED), { onToggleSubagentGroup })
    expect(closed.root.findAll((node) => byTestId(node, 'subagent-group-entry'))).toEqual([])
    const header = hostNodes(group(closed)[0]!, 'Pressable')[0]!
    act(() => header.props.onPress())
    expect(onToggleSubagentGroup).toHaveBeenCalledWith('group-1')

    const open = render(roster(FINISHED), {
      subagentGroupsOpen: new Set(['group-1']),
      onToggleSubagentGroup
    })
    expect(open.root.findAll((node) => byTestId(node, 'subagent-group-entry')).map(textOf)).toEqual(
      ['reviewcompleted · 9k · 1m 0s', 'testsfailed · 3k · 1m 2s']
    )
  })

  it('names one subagent without a toggle and shows its reported model and reply', () => {
    const details = indexNativeChatSubagentDetails([
      {
        id: 'answer',
        agentId: 'a',
        model: 'gpt-5.5',
        role: 'assistant',
        source: 'transcript',
        timestamp: 60_000,
        blocks: [{ type: 'text', text: '**No regressions**' }]
      }
    ])
    const tree = mountTree(
      createElement(
        MobileNativeChatSubagentDetailsContext.Provider,
        { value: details },
        createElement(MobileNativeChatMessage, {
          message: roster(FINISHED.slice(0, 1), 'Ran 1 subagent')
        })
      )
    )
    const single = group(tree)[0]!
    expect(hostNodes(single, 'Pressable')).toEqual([])
    expect(textOf(single)).toBe('reviewcompleted · 9k · 1m 0sGPT-5.5No regressions')
  })
})

describe('transcript-held roster disclosure', () => {
  it('opens a group by id and hands the open set to roster rows only', () => {
    const messages = [userMessage('ask'), roster(WORKING)]
    const tree = mountTree(createElement(Harness, { messages, enabled: true, isWorking: false }))
    const disclosure = () => tree.root.findByType(Result).props.disclosure
    const rowFor = (index: number) => disclosure().resolveRow(index, messages[index]!)
    expect(rowFor(0).subagentGroupsOpen).toBeUndefined()
    expect(rowFor(1).subagentGroupsOpen?.has('group-1')).toBe(false)
    act(() => rowFor(1).onToggleSubagentGroup('group-1'))
    expect(rowFor(1).subagentGroupsOpen?.has('group-1')).toBe(true)
  })
})

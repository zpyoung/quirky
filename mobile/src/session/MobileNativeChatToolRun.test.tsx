import { createElement, type ComponentProps, type ReactNode } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalToolCallItem } from '../../../src/shared/agent-session-journal-types'
import { MAX_TOOL_DETAIL_LENGTH } from '../../../src/shared/native-chat-tool-summary'
import { projectStructuredItemToNativeChat } from '../../../src/shared/structured-agent-session-projection'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../../../src/shared/native-chat-types'
import { colors } from '../theme/mobile-theme'

const scrolls = vi.hoisted(() => ({ toEnd: vi.fn(), to: vi.fn() }))

vi.mock('react-native', async () => {
  const React = await import('react')
  class ScrollView extends React.Component<{ children?: ReactNode }> {
    scrollToEnd = scrolls.toEnd
    scrollTo = scrolls.to
    render(): ReactNode {
      return React.createElement('ScrollView', this.props, this.props.children)
    }
  }
  return (await import('../test-support/native-module-stubs')).reactNativeStub({
    ScrollView,
    useWindowDimensions: () => ({ width: 400, height: 800 })
  })
})

vi.mock('../components/MobileSourceCopyButton', () => ({ MobileSourceCopyButton: 'CopyButton' }))
vi.mock('../platform/external-link', () => ({ openExternalLink: vi.fn() }))
// Android's policy: transcript text is not inline-selectable, so a scroll is never read as a selection.
vi.mock('../components/inline-text-selection', () => ({ INLINE_TEXT_SELECTION: false }))

import { openExternalLink } from '../platform/external-link'
import { ToolRun } from './MobileNativeChatToolRun'
import {
  MobileNativeChatDisclosureContext,
  useMobileNativeChatDisclosures
} from './mobile-native-chat-disclosure-store'
import { mountTree } from '../test-support/mounted-react'

const hosts = (node: ReactTestInstance, type: string): ReactTestInstance[] =>
  node.findAll((child) => String(child.type) === type)
const textIn = (node: ReactTestInstance): string[] =>
  hosts(node, 'Text').map((text) => String(text.children.join('')))
const textNode = (tree: ReactTestRenderer, text: string): ReactTestInstance =>
  hosts(tree.root, 'Text').find((node) => textIn(node)[0] === text)!
// The last match: a lone command's run header reads as the command too.
const pressable = (tree: ReactTestRenderer, label: string): ReactTestInstance =>
  hosts(tree.root, 'Pressable').findLast((node) =>
    textIn(node).some((text) => text.startsWith(label))
  )!
const press = (node: ReactTestInstance): void => {
  act(() => {
    node.props.onPress()
  })
}
const open = (tree: ReactTestRenderer, label: string): void => press(pressable(tree, label))
const flatStyle = (node: ReactTestInstance): Record<string, unknown> =>
  Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean))
const box = (tree: ReactTestRenderer): ReactTestInstance => hosts(tree.root, 'ScrollView')[0]!
const resize = (tree: ReactTestRenderer): void => {
  act(() => {
    box(tree).props.onContentSizeChange()
  })
}

/** Taps the run's header: a run starts closed. */
function mountOpenRun(props: ComponentProps<typeof ToolRun>): ReactTestRenderer {
  const tree = mountTree(createElement(ToolRun, props))
  press(hosts(tree.root, 'Pressable')[0]!)
  return tree
}

/** An opened run with its rows closed, as the turn caret leaves it. */
const render = (
  blocks: NativeChatBlock[],
  onOpenFile?: (path: string) => void
): ReactTestRenderer => mountOpenRun({ blocks, onOpenFile })

describe('ToolRun', () => {
  describe('tool rows, as desktop draws them', () => {
    it('names a read by its verb and file, not its input', () => {
      const tree = render([
        { type: 'tool-call', name: 'Read', input: { file_path: 'src/index.ts' } },
        { type: 'tool-result', output: 'contents' }
      ])
      expect(textIn(tree.root)).toEqual(expect.arrayContaining(['Read 1 file', 'Read', 'index.ts']))
      expect(textIn(tree.root).some((text) => text.includes('file_path'))).toBe(false)
    })

    it('opens a call to its output, plus the whole command only when the row shortened it', () => {
      const command = `pnpm vitest run ${'src/session/'.repeat(10)}`
      const tree = render([
        { type: 'tool-call', name: 'Bash', input: { command } },
        { type: 'tool-result', output: 'ok' },
        { type: 'tool-call', name: 'Bash', input: { command: 'ls', description: 'List' } },
        { type: 'tool-result', output: 'a.ts' }
      ])
      open(tree, 'ls')
      expect(textIn(tree.root)).toContain('a.ts')
      expect(textIn(tree.root).some((text) => text.includes('"description"'))).toBe(false)
      open(tree, 'pnpm vitest run')
      expect(textIn(tree.root)).toEqual(expect.arrayContaining([command, 'ok']))
    })

    it('bounds an opened output before native text layout', () => {
      const tree = render([
        { type: 'tool-call', name: 'Bash', input: { command: 'cat big.log' } },
        { type: 'tool-result', output: 'x'.repeat(100_000) }
      ])
      open(tree, 'cat big.log')
      const output = textIn(tree.root).find((text) => text.startsWith('xxx'))
      expect(output).toHaveLength(MAX_TOOL_DETAIL_LENGTH + 1)
      expect(output?.endsWith('…')).toBe(true)
    })

    it('draws command output that merely starts lines with - or + as plain text', () => {
      const listing = '-rw-r--r--  1 me  staff  12 a.ts\n-rw-r--r--  1 me  staff  14 b.ts'
      const tree = render([
        { type: 'tool-call', name: 'Bash', input: { command: 'ls -la' } },
        { type: 'tool-result', output: listing }
      ])
      open(tree, 'ls -la')
      expect(textIn(tree.root)).toContain(listing)
    })

    it('keeps a failed command red even when its output reads as a diff', () => {
      const output = 'error: patch failed\n-const a = 1\n+const a = 2'
      const tree = render([
        { type: 'tool-call', name: 'Bash', input: { command: 'git apply x.patch' } },
        { type: 'tool-result', output, isError: true }
      ])
      expect(textIn(tree.root)).toContain(' · 1 failed')
      open(tree, 'git apply x.patch')
      expect(flatStyle(textNode(tree, output)).color).toBe(colors.statusRed)
    })

    it('links only a read or edited file, and only by its name', () => {
      const onOpenFile = vi.fn()
      const tree = render(
        [
          { type: 'tool-call', name: 'Read', input: { file_path: 'src/a.ts' } },
          { type: 'tool-result', output: 'a' },
          { type: 'tool-call', name: 'list', input: { command: 'ls src', path: 'src' } },
          { type: 'tool-result', output: 'a.ts' }
        ],
        onOpenFile
      )
      press(textNode(tree, 'a.ts'))
      expect(onOpenFile).toHaveBeenCalledWith('src/a.ts')
      expect(textIn(tree.root)).toEqual(expect.arrayContaining(['Listed', 'src']))
      expect(textNode(tree, 'src').props.onPress).toBeUndefined()
      // The rest of the row opens the row, not the file.
      open(tree, 'Read')
      expect(textIn(tree.root)).toContain('a')
      expect(onOpenFile).toHaveBeenCalledTimes(1)
    })

    it('offers no caret on a row with nothing to show', () => {
      const tree = render([{ type: 'tool-call', name: 'Agent', input: { description: 'Explore' } }])
      expect(textIn(tree.root)).toEqual(expect.arrayContaining(['Subagent', 'Explore']))
      expect(hosts(tree.root, 'ChevronRight')).toHaveLength(0)
      expect(pressable(tree, 'Subagent').props.disabled).toBe(true)
    })
  })

  describe('output a call left when it ended early', () => {
    function projectedCall(ending: Pick<AgentJournalToolCallItem, 'endedAs'>): NativeChatMessage {
      const body: AgentJournalToolCallItem = {
        kind: 'tool-call',
        name: 'shell',
        input: { command: 'sleep 20' },
        state: 'failed',
        ...ending,
        output: { head: 'partial', byteLength: 7, digest: 'd', truncated: false }
      }
      const projected = projectStructuredItemToNativeChat({
        itemId: 'call',
        sequence: 1,
        revision: 1,
        observedAt: 100,
        body
      })
      if (!projected) {
        throw new Error('the call projects no message')
      }
      return { ...projected, id: 'a1', source: 'transcript' }
    }
    const outputColor = (message: NativeChatMessage): unknown => {
      const tree = render(message.blocks)
      open(tree, 'sleep 20')
      return flatStyle(textNode(tree, 'partial')).color
    }

    it('shows the output a stop cut short without the error colour', () => {
      expect(outputColor(projectedCall({ endedAs: 'interrupted' }))).not.toBe(colors.statusRed)
    })

    it('keeps the error colour on a call nothing proved was cut short', () => {
      expect(outputColor(projectedCall({ endedAs: 'unverifiable' }))).toBe(colors.statusRed)
    })
  })

  describe('edits and searches, as desktop draws them', () => {
    it('opens a rewrite to every removed and added line, interleaved, with nothing cut', () => {
      const before = Array.from({ length: 15 }, (_, i) => `old ${i}`).join('\n')
      const after = Array.from({ length: 15 }, (_, i) => `new ${i}`).join('\n')
      const tree = render([
        {
          type: 'tool-call',
          name: 'Edit',
          input: { file_path: 'src/a.ts', old_string: before, new_string: after }
        },
        { type: 'tool-result', output: 'The file src/a.ts has been updated.' }
      ])
      expect(textIn(tree.root)).toEqual(expect.arrayContaining(['Edited', 'a.ts', '+15', '-15']))
      open(tree, 'a.ts')
      const rows = textIn(tree.root).filter((text) => /^(old|new) \d+$/.test(text))
      expect(rows).toHaveLength(30)
      expect(textIn(tree.root).some((text) => text.includes('truncated'))).toBe(false)
      // The result the card speaks for draws no row of its own.
      expect(textIn(tree.root)).not.toContain('The file src/a.ts has been updated.')
    })

    it.each([
      [
        'a MultiEdit',
        {
          type: 'tool-call',
          name: 'MultiEdit',
          input: {
            file_path: 'src/b.ts',
            edits: [{ old_string: 'let x = 1', new_string: 'let x = 2' }]
          }
        }
      ],
      [
        'a Codex patch',
        {
          type: 'tool-call',
          name: 'apply_patch',
          input:
            '*** Begin Patch\n*** Update File: src/b.ts\n@@\n-let x = 1\n+let x = 2\n*** End Patch'
        }
      ]
    ] as const)('draws %s as a diff card, not escaped text', (_name, call) => {
      const tree = render([
        { ...call, state: 'completed' },
        { type: 'tool-result', output: 'Success' }
      ])
      open(tree, 'b.ts')
      expect(textIn(tree.root)).toEqual(expect.arrayContaining(['let x = 1', 'let x = 2']))
      expect(
        textIn(tree.root).some((text) => text.includes('\\n') || text.includes('*** Begin'))
      ).toBe(false)
    })

    it('gives each file of a multi-file change its own card, and links no deleted file', () => {
      const onOpenFile = vi.fn()
      const tree = render(
        [
          {
            type: 'tool-call',
            name: 'apply_patch',
            input:
              '*** Begin Patch\n*** Update File: src/d.ts\n@@\n-d\n+e\n*** Delete File: src/gone.ts\n*** End Patch',
            state: 'completed'
          },
          { type: 'tool-result', output: 'Success' }
        ],
        onOpenFile
      )
      expect(textIn(tree.root)).toEqual(
        expect.arrayContaining(['Edited', 'd.ts', 'Deleted', 'gone.ts'])
      )
      press(textNode(tree, 'd.ts'))
      expect(onOpenFile).toHaveBeenCalledWith('src/d.ts')
      expect(textNode(tree, 'gone.ts').props.onPress).toBeUndefined()
    })

    it('opens a web search to its hits as links', () => {
      const tree = render([
        {
          type: 'tool-call',
          name: 'web_search',
          input: { query: 'FlatList docs' },
          webSearchResults: [{ title: 'FlatList', url: 'https://reactnative.dev/docs/flatlist' }]
        }
      ])
      open(tree, 'FlatList docs')
      press(hosts(tree.root, 'Text').find((node) => node.props.accessibilityRole === 'link')!)
      expect(openExternalLink).toHaveBeenCalledWith('https://reactnative.dev/docs/flatlist')
    })
  })

  describe('task lists, as desktop draws them', () => {
    const todo = (statuses: string[]): NativeChatToolCallBlock => ({
      type: 'tool-call',
      name: 'TodoWrite',
      state: 'completed',
      input: {
        todos: statuses.map((status, index) => ({
          content: `Task ${index}`,
          status,
          activeForm: `Doing task ${index}`
        }))
      }
    })

    it('draws a first plan as its checklist, not as raw input', () => {
      const tree = render([
        todo(['completed', 'in_progress']),
        { type: 'tool-result', output: 'Todos updated' }
      ])
      expect(textIn(tree.root)).toEqual(
        expect.arrayContaining(['Updated the plan', 'Tasks', '1/2', 'Task 0', 'Doing task 1'])
      )
      expect(textIn(tree.root).some((text) => text.includes('todos'))).toBe(false)
      expect(textIn(tree.root)).not.toContain('Todos updated')
    })

    it('draws a later plan as what changed since the one before', () => {
      const tree = mountOpenRun({
        blocks: [todo(['completed', 'completed', 'pending'])],
        previousTodoWrite: todo(['completed', 'in_progress'])
      })
      expect(textIn(tree.root)).toEqual(
        expect.arrayContaining(['Completed Task 1', 'Added Task 2', 'Full task list'])
      )
      expect(textIn(tree.root)).not.toContain('Task 0')
    })
  })

  describe("what the reader opened, kept above the list's recycled rows", () => {
    const blocks: NativeChatBlock[] = [
      { type: 'tool-call', name: 'Bash', input: { command: 'ls' }, state: 'completed' },
      { type: 'tool-result', output: 'a.ts' }
    ]

    /** The transcript's store, with the run mounted or recycled away. */
    function Transcript({ mounted }: { mounted: boolean }) {
      const disclosures = useMobileNativeChatDisclosures('host\0worktree\0tab')
      return createElement(
        MobileNativeChatDisclosureContext.Provider,
        { value: disclosures },
        mounted ? createElement(ToolRun, { blocks, disclosureId: 'a1' }) : null
      )
    }

    const transcript = (mounted: boolean) => createElement(Transcript, { mounted })
    const recycle = (tree: ReactTestRenderer): void => {
      act(() => tree.update(transcript(false)))
      act(() => tree.update(transcript(true)))
    }

    it('keeps an opened run and line open after the row is recycled and drawn again', () => {
      const tree = mountTree(transcript(true))
      open(tree, 'ls')
      open(tree, 'ls')
      expect(textIn(tree.root)).toContain('a.ts')
      recycle(tree)
      expect(textIn(tree.root)).toContain('a.ts')
    })

    it('comes back where the reader left its box after the row is recycled', () => {
      const tree = mountTree(transcript(true))
      open(tree, 'ls')
      act(() => {
        box(tree).props.onScroll({
          nativeEvent: {
            contentOffset: { y: 120 },
            contentSize: { height: 1_000 },
            layoutMeasurement: { height: 300 }
          }
        })
      })
      recycle(tree)
      scrolls.to.mockClear()
      resize(tree)
      expect(scrolls.to).toHaveBeenCalledWith({ y: 120, animated: false })
    })
  })

  it('lets a tap inside the run land while the keyboard is up, as the transcript list does', () => {
    const tree = render([{ type: 'tool-call', name: 'Bash', input: { command: 'ls' } }])
    const boxes = hosts(tree.root, 'ScrollView')
    expect(boxes.map((box) => box.props.keyboardShouldPersistTaps)).toEqual(['handled'])
  })

  const liveRun = (blocks: NativeChatBlock[]) =>
    createElement(ToolRun, { blocks, activeTurnIsWorking: true, trailing: true })
  const mountLiveRun = (blocks: NativeChatBlock[]) => {
    const tree = mountTree(liveRun(blocks))
    press(hosts(tree.root, 'Pressable')[0]!)
    resize(tree)
    return tree
  }

  it('follows new work at the end of a live run, but holds still when the reader opens a row', () => {
    const first: NativeChatBlock[] = [
      { type: 'tool-call', name: 'Bash', input: { command: 'ls' }, state: 'completed' },
      { type: 'tool-result', output: 'a.ts' }
    ]
    const tree = mountLiveRun(first)
    scrolls.toEnd.mockClear()
    open(tree, 'ls')
    resize(tree)
    expect(scrolls.toEnd).not.toHaveBeenCalled()
    act(() => {
      tree.update(
        liveRun([
          ...first,
          { type: 'tool-call', name: 'Bash', input: { command: 'pwd' }, state: 'running' }
        ])
      )
    })
    resize(tree)
    expect(scrolls.toEnd).toHaveBeenCalledTimes(1)
  })

  it("keeps a row's output out of inline selection where the platform forbids it", () => {
    const tree = render([
      { type: 'tool-call', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool-result', output: 'a.ts' }
    ])
    open(tree, 'ls')
    expect(textNode(tree, 'a.ts').props.selectable).toBe(false)
  })

  it('does not save a follow for a later row opening when new work left the height unchanged', () => {
    const call: NativeChatBlock = { type: 'tool-call', name: 'Bash', input: { command: 'ls' } }
    const tree = mountLiveRun([call])
    // The result lands under the closed row: the box's height does not change.
    act(() => {
      tree.update(liveRun([call, { type: 'tool-result', output: 'a.ts' }]))
    })
    scrolls.toEnd.mockClear()
    open(tree, 'ls')
    resize(tree)
    expect(scrolls.toEnd).not.toHaveBeenCalled()
  })
})

function blocks(id: string, command: string, output: string): NativeChatBlock[] {
  return [
    { type: 'tool-call', name: 'Bash', callId: id, input: { command } },
    { type: 'tool-result', callId: id, output: `preview-${id}\n${output}` }
  ]
}

function redraw(tree: ReactTestRenderer, next: NativeChatBlock[]): void {
  act(() => tree.update(createElement(ToolRun, { blocks: next })))
}

/** Presses the row around the `occurrence`th text reading `label`. */
function openNth(tree: ReactTestRenderer, label: string, occurrence = 0): void {
  press(
    hosts(tree.root, 'Text').filter((node) => node.children.includes(label))[occurrence]!.parent!
  )
}

const details = (tree: ReactTestRenderer): string => JSON.stringify(tree.toJSON())

describe("ToolRun: which row stays open as the run's blocks change", () => {
  it('keeps expansion with the same command after prefix removal, reordering and input updates', () => {
    const first = blocks('first', 'echo first', 'FIRST_DETAIL')
    const second = blocks('second', 'echo second', 'SECOND_DETAIL')
    const third = blocks('third', 'echo third', 'THIRD_DETAIL')
    const tree = render([...first, ...second, ...third])
    openNth(tree, 'echo second')
    expect(details(tree)).toContain('SECOND_DETAIL')
    expect(details(tree)).not.toContain('FIRST_DETAIL')
    redraw(tree, [...third, ...second])
    expect(details(tree)).toContain('SECOND_DETAIL')
    expect(details(tree)).not.toContain('THIRD_DETAIL')
    redraw(tree, [...blocks('second', 'echo updated', 'UPDATED_DETAIL'), ...third])
    expect(details(tree)).toContain('UPDATED_DETAIL')
    expect(details(tree)).not.toContain('THIRD_DETAIL')
  })

  it('opens repeated provider IDs independently after an unrelated prefix disappears', () => {
    const prefix = blocks('prefix', 'echo prefix', 'PREFIX_DETAIL')
    const duplicate = [
      ...blocks('duplicate', 'echo repeated', 'FIRST_DETAIL'),
      ...blocks('duplicate', 'echo repeated', 'SECOND_DETAIL')
    ]
    const tree = render([...prefix, ...duplicate])
    openNth(tree, 'echo repeated', 1)
    expect(details(tree)).toContain('SECOND_DETAIL')
    expect(details(tree)).not.toContain('FIRST_DETAIL')
    redraw(tree, duplicate)
    expect(details(tree)).toContain('SECOND_DETAIL')
    expect(details(tree)).not.toContain('FIRST_DETAIL')
  })

  it('does not transfer an opened orphan result to an unrelated command', () => {
    const orphan: NativeChatBlock = {
      type: 'tool-result',
      callId: 'missing',
      output: 'ORPHAN\nDETAIL'
    }
    const tree = render([orphan, ...blocks('first', 'echo first', 'FIRST_DETAIL')])
    openNth(tree, 'ORPHAN')
    expect(details(tree)).toContain('ORPHAN\\nDETAIL')
    redraw(tree, blocks('first', 'echo first', 'FIRST_DETAIL'))
    expect(details(tree)).not.toContain('FIRST_DETAIL')
  })

  it('keeps a named orphan result open after a copied history refresh and output update', () => {
    const orphan: NativeChatBlock = {
      type: 'tool-result',
      callId: 'missing',
      output: 'ORPHAN\nORIGINAL_DETAIL'
    }
    const other: NativeChatBlock = {
      type: 'tool-result',
      callId: 'other',
      output: 'OTHER\nOTHER_DETAIL'
    }
    const tree = render([orphan, other])
    openNth(tree, 'ORPHAN')
    expect(details(tree)).toContain('ORIGINAL_DETAIL')
    redraw(tree, [structuredClone(other), { ...orphan, output: 'ORPHAN\nUPDATED_DETAIL' }])
    expect(details(tree)).toContain('UPDATED_DETAIL')
    expect(details(tree)).not.toContain('OTHER_DETAIL')
  })
})

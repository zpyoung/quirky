import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { MarkdownReader } from './MobileSessionMarkdownReader'
import type { MarkdownDocState } from './mobile-session-route-types'
import {
  useMobileSessionMarkdownActions,
  type MobileSessionMarkdownActionsScope
} from './use-mobile-session-markdown-actions'

const { writeText, success, error, showToast } = vi.hoisted(() => ({
  writeText: vi.fn<(text: string) => Promise<void>>(),
  success: vi.fn(),
  error: vi.fn(),
  showToast: vi.fn()
}))

vi.mock('../components/MobileRichMarkdownEditor', () => ({
  MobileRichMarkdownEditor: 'MobileRichMarkdownEditor'
}))
vi.mock('./mobile-session-styles', () => ({ styles: {} }))
vi.mock('../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../platform/clipboard', () => ({ useClipboardWriter: () => ({ writeText }) }))
vi.mock('../platform/haptics', () => ({ triggerSuccess: success, triggerError: error }))
vi.mock('./mobile-session-write-operations', () => ({ markdownTabSave: {} }))

const doc: MarkdownDocState = {
  status: 'ready',
  content: '# Saved',
  localContent: '# Saved',
  baseVersion: '1',
  isDirty: false,
  editable: true
}

const pressables = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => String(node.type) === 'Pressable')

describe('live session markdown reader copy', () => {
  const onCopy = vi.fn()
  const onSave = vi.fn()
  const onDiscard = vi.fn()
  const onRefresh = vi.fn()
  const element = (value: MarkdownDocState) =>
    createElement(MarkdownReader, {
      documentId: 'doc',
      doc: value,
      onCopy,
      onSave,
      onDiscard,
      onRefresh,
      onChange: vi.fn(),
      keyboardLift: 0
    })
  beforeEach(() => vi.clearAllMocks())

  it.each([
    ['editable', {}],
    ['dirty', { isDirty: true, localContent: '# Unsaved' }],
    ['read-only', { editable: false }],
    ['saving', { isDirty: true, saving: true }]
  ] as const)(
    'offers Copy on a ready %s document without saving or discarding',
    (_name, fields) => {
      const copy = pressables(mountTree(element({ ...doc, ...fields }))).find(
        (node) => node.props.accessibilityLabel === 'Copy Markdown source'
      )
      expect(copy).toBeDefined()
      expect(copy?.props.accessibilityRole).toBe('button')
      expect(copy?.props.disabled).not.toBe(true)
      act(() => copy?.props.onPress())
      expect(onCopy).toHaveBeenCalledOnce()
      expect(onSave).not.toHaveBeenCalled()
      expect(onDiscard).not.toHaveBeenCalled()
    }
  )

  it('keeps loading and error states free of copy actions', () => {
    const renderer = mountTree(element({ status: 'loading' }))
    expect(pressables(renderer)).toHaveLength(0)
    act(() => renderer.update(element({ status: 'error', message: 'Unavailable' })))
    expect(pressables(renderer)).toHaveLength(1)
    act(() => pressables(renderer)[0]!.props.onPress())
    expect(onRefresh).toHaveBeenCalledOnce()
    expect(onCopy).not.toHaveBeenCalled()
  })
})

function Probe({ doc }: { doc: MarkdownDocState }) {
  const scope: MobileSessionMarkdownActionsScope = {
    hostId: 'ssh-host',
    worktreeId: 'folder:remote',
    client: null,
    sessionTabs: [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Copy does not access the router; any unexpected navigation method throws in this probe.
    router: {} as MobileSessionMarkdownActionsScope['router'],
    markdownDocs: new Map([['doc', doc]]),
    setMarkdownDocs: vi.fn(),
    setDiscardMarkdownTarget: vi.fn(),
    discardMarkdownTarget: null,
    setLeaveDrafts: vi.fn(),
    markdownSaveSeqRef: { current: new Map() },
    markdownSaveInFlightRef: { current: new Set() },
    showToast,
    readMarkdownTab: vi.fn()
  }
  const actions = useMobileSessionMarkdownActions(scope)
  return createElement(MarkdownReader, {
    documentId: 'doc',
    doc,
    keyboardLift: 0,
    onChange: vi.fn(),
    onRefresh: vi.fn(),
    onSave: vi.fn(),
    onDiscard: vi.fn(),
    onCopy: () => {
      void actions.copyMarkdownLocalContent('doc')
    }
  })
}
describe('live reader copies through the existing local-content callback', () => {
  const unsaved: MarkdownDocState = {
    ...doc,
    localContent: '# Unsaved\n\n  local indentation',
    isDirty: true
  }
  let renderer: ReactTestRenderer
  const press = async () => {
    const copy = pressables(renderer).find((node) =>
      node
        .findAll((child) => String(child.type) === 'Text')
        .some((text) => text.props.children === 'Copy')
    )
    if (!copy) {
      throw new Error('Copy is hidden on the live editable document')
    }
    await act(async () => copy.props.onPress())
  }
  beforeEach(() => {
    vi.clearAllMocks()
    writeText.mockResolvedValue(undefined)
    renderer = mountTree(createElement(Probe, { doc: unsaved }))
  })

  it('copies the unsaved draft, then the newest local edit without a host connection', async () => {
    await press()
    expect(writeText.mock.calls).toEqual([[unsaved.localContent]])
    const updated = { ...unsaved, localContent: '# Latest\n\n| A | B |\n| - | - |\n| x | y |' }
    act(() => renderer.update(createElement(Probe, { doc: updated })))
    await press()
    expect(writeText.mock.calls[1]).toEqual([updated.localContent])
    expect(showToast.mock.calls).toEqual([['Copied'], ['Copied']])
    expect(success).toHaveBeenCalledTimes(2)
  })

  it('shows failure through existing feedback and never shows success on rejection', async () => {
    writeText.mockRejectedValue(new Error('Clipboard denied'))
    await press()
    expect(showToast.mock.calls).toEqual([["Couldn't copy", 1500]])
    expect(error).toHaveBeenCalledOnce()
    expect(success).not.toHaveBeenCalled()
  })
})

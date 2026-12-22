import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { colors } from '../theme/mobile-theme'
import { mountTree } from '../test-support/mounted-react'
import { chatMessage, hostNodes, proseMessage } from './mobile-native-chat-message-row.test-fixture'

const { writeText, alert } = vi.hoisted(() => ({
  writeText: vi.fn<(text: string) => Promise<void>>(),
  alert: vi.fn()
}))
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({ Alert: { alert } })
)
vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('../platform/clipboard', () => ({ useClipboardWriter: () => ({ writeText }) }))
vi.mock('./MobileNativeChatMessageActionsSheet', () => ({
  MobileNativeChatMessageActionsSheet: 'MessageActionsSheet'
}))
vi.mock('./MobileNativeChatReasoningRow', () => ({ MobileNativeChatReasoningRow: 'Reasoning' }))
vi.mock('./MobileNativeChatTurnStatus', () => ({ MobileNativeChatTurnStatus: 'TurnStatus' }))
vi.mock('./MobileNativeChatToolRun', () => ({ ToolRun: 'ToolRun' }))

import { MobileNativeChatMessage } from './MobileNativeChatMessage'
import { MobileNativeChatLongPressContent } from './MobileNativeChatLongPressContent'
import { deferredPromise } from '../test-support/deferred-promise'

const first = '# Answer\n\n- first\n  - nested\n\n```ts\n  const x = 1\n```'
const last = '| Name | Value |\n| --- | --- |\n| x | 1 |\n\nFinal paragraph.\n'
const message = proseMessage('assistant', 'Started', { id: 'reply' })
const element = (value: NativeChatMessage) =>
  createElement(MobileNativeChatMessage, { message: value })

describe('iOS whole-message copy', () => {
  let renderer: ReactTestRenderer
  const nodes = (type: string) => hostNodes(renderer.root, type)
  function copyButton() {
    const node = nodes('Pressable').find(
      (button) => button.props.accessibilityLabel === 'Copy message'
    )
    if (!node) {
      throw new Error('Copy message action is missing')
    }
    return node
  }
  const render = (value = message) => {
    renderer = mountTree(element(value))
  }
  const redraw = (value: NativeChatMessage) => act(() => renderer.update(element(value)))
  const redrawText = (text: string) => redraw(proseMessage('assistant', text, { id: 'reply' }))
  const pressCopy = () => act(async () => copyButton().props.onPress())
  const tapCopy = () => act(() => copyButton().props.onPress())
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  const expectFailureAlert = () =>
    expect(alert).toHaveBeenCalledExactlyOnceWith('Copy failed', 'Unavailable')
  function pendingWrite() {
    const { promise, resolve, reject } = deferredPromise<void>()
    const finish = (outcome: 'success' | 'failure') =>
      outcome === 'success' ? resolve() : reject(new Error('Unavailable'))
    return { promise, finish }
  }
  beforeEach(() => {
    vi.clearAllMocks()
    writeText.mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['user', 'assistant'] as const)(
    'copies current %s source outside the text after streaming',
    async (role) => {
      render({ ...message, role })
      const current: NativeChatMessage = {
        ...message,
        role,
        blocks: [
          { type: 'text', text: first },
          { type: 'tool-call', name: 'Read', input: { file_path: 'private.txt' } },
          { type: 'image-ref', path: '/attachment.png' },
          { type: 'text', text: last }
        ]
      }
      redraw(current)
      const copy = copyButton()
      expect(copy.props.accessibilityRole).toBe('button')
      expect(copy.props.style({ pressed: false })[0]).toMatchObject({ width: 24, height: 24 })
      expect(hostNodes(copy, 'Text')).toHaveLength(0)
      expect(nodes('Copy')[0]?.props).toMatchObject({ size: 14, color: colors.textMuted })
      expect(copy.props.onLongPress).toBeUndefined()
      const body = renderer.root.findByType(MobileNativeChatLongPressContent)
      expect(body.findAll((node) => node.props.accessibilityLabel === 'Copy message')).toHaveLength(
        0
      )
      expect(
        copy.findAll((node) => ['MobileMarkdown', 'ToolRun'].includes(String(node.type)))
      ).toHaveLength(0)
      for (const node of nodes('MobileMarkdown')) {
        expect(node.props.onLongPress).toBeUndefined()
      }
      // A held press selects text natively: the body claims no press of its own.
      expect(hostNodes(body, 'Pressable')).toHaveLength(0)
      await act(async () => copy.props.onPress())
      expect(writeText.mock.calls).toEqual([[first + '\n\n' + last]])
      expect(nodes('MessageActionsSheet')).toHaveLength(0)
      expect(nodes('Check')).toHaveLength(1)
      expect(nodes('Check')[0]?.props).toMatchObject({ size: 14, color: colors.statusGreen })
      expect(copyButton().props.accessibilityValue).toEqual({ text: 'Copied' })
      expect(copyButton().props.style({ pressed: false })[0]).toMatchObject({
        width: 24,
        height: 24
      })
      expect(hostNodes(copyButton(), 'Text')).toHaveLength(0)
    }
  )

  it.each(['user', 'assistant'] as const)(
    'shows the %s message copy button without a tap',
    (role) => {
      render({ ...message, role })
      expect(copyButton()).toBeDefined()
    }
  )

  it.each([
    'Please repair this chart:\n::quirky-visual{file="usage.html"}\nKeep this text.',
    '::quirky-visual{file="usage.html"}'
  ])('copies the entire visible own source %j', async (text) => {
    render({ ...message, role: 'user', blocks: [{ type: 'text', text }] })
    // Drawn as written: your own message never renders a visual.
    expect(nodes('MobileMarkdown')).toHaveLength(1)
    expect(nodes('MobileMarkdown')[0]?.props.content).toBe(text)
    expect(nodes('MobileMarkdown')[0]?.props.renderVisual).toBeUndefined()
    expect(copyButton().props.accessibilityRole).toBe('button')
    await pressCopy()
    expect(writeText.mock.calls).toEqual([[text]])
    expect(nodes('Check')).toHaveLength(1)
  })

  it('omits assistant visual directives while retaining literal fenced code', async () => {
    const text =
      'Chart:\n::quirky-visual{file="usage.html"}\nDone.\n```text\n::quirky-visual{file="example.html"}\n```'
    render({ ...message, blocks: [{ type: 'text', text }] })
    await pressCopy()
    expect(writeText.mock.calls).toEqual([
      ['Chart:\nDone.\n```text\n::quirky-visual{file="example.html"}\n```']
    ])
    expect(nodes('Check')).toHaveLength(1)
  })

  it('reports clipboard rejection without claiming Copied', async () => {
    writeText.mockRejectedValue(new Error('Clipboard unavailable'))
    render()
    await pressCopy()
    expect(alert).toHaveBeenCalledWith('Copy failed', 'Clipboard unavailable')
    expect(nodes('Check')).toHaveLength(0)
    expect(nodes('Text').some((node) => node.props.children === 'Copied')).toBe(false)
  })

  it('clears success when source changes and never creates idle-row timers', async () => {
    vi.useFakeTimers()
    render()
    expect(vi.getTimerCount()).toBe(0)
    await pressCopy()
    expect(nodes('Check')).toHaveLength(1)
    redrawText('New source')
    expect(nodes('Check')).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
    redraw(message)
    expect(nodes('Check')).toHaveLength(0)
    await pressCopy()
    act(() => renderer.unmount())
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['success', 'failure'] as const)(
    'drops late %s feedback after unmount',
    async (outcome) => {
      vi.useFakeTimers()
      const pending = pendingWrite()
      writeText.mockReturnValue(pending.promise)
      render()
      tapCopy()
      act(() => renderer.unmount())
      await act(async () => pending.finish(outcome))
      expect(alert).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it.each(['success', 'failure'] as const)(
    'suppresses stale success but reports %s after source changes',
    async (outcome) => {
      vi.useFakeTimers()
      const pending = pendingWrite()
      writeText.mockReturnValue(pending.promise)
      render()
      tapCopy()
      redrawText('Newest source')
      await act(async () => pending.finish(outcome))
      expect(writeText.mock.calls).toEqual([['Started']])
      expect(nodes('Check')).toHaveLength(0)
      if (outcome === 'failure') {
        expectFailureAlert()
      } else {
        expect(alert).not.toHaveBeenCalled()
      }
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('expires confirmation so later copies are still available', async () => {
    vi.useFakeTimers()
    render()
    await pressCopy()
    expect(nodes('Check')).toHaveLength(1)
    advance(1500)
    expect(nodes('Check')).toHaveLength(0)
    await pressCopy()
    expect(writeText).toHaveBeenCalledTimes(2)
  })

  it('keeps pending success stale when the original source returns', async () => {
    vi.useFakeTimers()
    const pending = pendingWrite()
    writeText.mockReturnValueOnce(pending.promise)
    render()
    tapCopy()
    redrawText('Changed source')
    redraw(message)
    await act(async () => pending.finish('success'))
    expect(nodes('Check')).toHaveLength(0)
    expect(alert).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['success', 'failure'] as const)(
    'ignores an older overlapping %s while the newest write is pending',
    async (outcome) => {
      vi.useFakeTimers()
      const older = pendingWrite()
      const newest = pendingWrite()
      writeText.mockReturnValueOnce(older.promise).mockReturnValueOnce(newest.promise)
      render()
      tapCopy()
      tapCopy()
      await act(async () => older.finish(outcome))
      expect(nodes('Check')).toHaveLength(0)
      expect(alert).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      await act(async () => newest.finish('failure'))
      expectFailureAlert()
      expect(nodes('Check')).toHaveLength(0)
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it.each([
    ['success', 'success'],
    ['success', 'failure'],
    ['failure', 'success'],
    ['failure', 'failure']
  ] as const)(
    'ignores repeated older %s results after the newest %s',
    async (olderOutcome, newestOutcome) => {
      vi.useFakeTimers()
      const older = pendingWrite()
      const middle = pendingWrite()
      const newest = pendingWrite()
      writeText
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(middle.promise)
        .mockReturnValueOnce(newest.promise)
      render()
      for (const text of ['Started', 'Middle source', 'Newest source']) {
        redrawText(text)
        tapCopy()
      }
      await act(async () => newest.finish(newestOutcome))
      await act(async () => middle.finish(olderOutcome))
      await act(async () => older.finish(olderOutcome))
      expect(writeText.mock.calls).toEqual([['Started'], ['Middle source'], ['Newest source']])
      expect(nodes('Check')).toHaveLength(newestOutcome === 'success' ? 1 : 0)
      if (newestOutcome === 'failure') {
        expectFailureAlert()
        expect(vi.getTimerCount()).toBe(0)
      } else {
        expect(alert).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(1)
        advance(1499)
        expect(nodes('Check')).toHaveLength(1)
        advance(1)
        expect(nodes('Check')).toHaveLength(0)
        expect(vi.getTimerCount()).toBe(0)
      }
    }
  )

  it('clears an earlier success when the next copy is rejected', async () => {
    vi.useFakeTimers()
    render()
    await pressCopy()
    expect(nodes('Check')).toHaveLength(1)
    writeText.mockRejectedValue(new Error('Clipboard unavailable'))
    await pressCopy()
    expect(nodes('Check')).toHaveLength(0)
    expect(alert).toHaveBeenCalledWith('Copy failed', 'Clipboard unavailable')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('has no copy footer for image-only or tool-only messages', () => {
    const only = (block: NativeChatMessage['blocks'][number]) =>
      chatMessage('assistant', [block], { id: 'reply' })
    render(only({ type: 'image-ref', path: '/attachment.png' }))
    expect(nodes('Pressable')).toHaveLength(0)
    redraw(only({ type: 'tool-call', name: 'Read', input: {} }))
    expect(nodes('Pressable')).toHaveLength(0)
  })
})

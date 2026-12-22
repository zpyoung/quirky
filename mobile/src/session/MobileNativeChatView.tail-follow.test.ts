import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  installChatViewHooks,
  advance,
  assistantTurn,
  labelled,
  list,
  pressSend,
  render,
  runPendingTimers,
  scrollAwayFromTail,
  scrollEvent,
  scrollToEnd,
  scrollToOffset,
  update
} from './MobileNativeChatView.harness.test-fixture'


describe('MobileNativeChatView: tail-follow', () => {
  installChatViewHooks()

  const toolTurn = (id: string): ReturnType<typeof assistantTurn> => ({
    ...assistantTurn(id, ''),
    blocks: [{ type: 'tool-call', name: 'Bash', callId: id, input: { command: 'ls' } }]
  })

  it('lets content growth own streaming tail-follow without a delayed animated command', async () => {
    vi.useFakeTimers()
    const folded = [assistantTurn('a1', 'Starting')]
    await render({ folded })
    await runPendingTimers()
    scrollToEnd.mockClear()

    await update({ folded, streaming: 'Streaming output' })
    act(() => list().props.onContentSizeChange(320, 900))

    expect(scrollToOffset).toHaveBeenCalledOnce()
    expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 900 })
    await advance(60)
    expect(scrollToOffset).toHaveBeenCalledOnce()
  })

  it('does not treat programmatic scroll metrics as user intent', async () => {
    const folded = [assistantTurn('a1', 'Latest')]
    await render({ folded })
    scrollToEnd.mockClear()

    act(() => {
      list().props.onScroll(scrollEvent(200, 1_200))
      list().props.onContentSizeChange(320, 1_300)
    })

    expect(scrollToOffset).toHaveBeenCalledOnce()
    expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 1_300 })
    expect(
      labelled('Scroll to latest')
    ).toHaveLength(0)
  })

  it('keeps tail-follow paused across the drag-to-momentum handoff', async () => {
    vi.useFakeTimers()
    const folded = [assistantTurn('a1', 'Latest')]
    await render({ folded })
    scrollToEnd.mockClear()

    act(() => list().props.onScrollBeginDrag?.({}))
    expect(
      labelled('Scroll to latest')
    ).toHaveLength(0)

    act(() => {
      list().props.onScroll(scrollEvent(700, 1_200))
      list().props.onScrollEndDrag?.(scrollEvent(700, 1_200))
      list().props.onContentSizeChange(320, 1_250)
      list().props.onMomentumScrollBegin?.({})
    })
    await advance(200)
    act(() => list().props.onContentSizeChange(320, 1_300))

    expect(scrollToEnd).not.toHaveBeenCalled()
    expect(scrollToOffset).not.toHaveBeenCalled()

    act(() => {
      list().props.onMomentumScrollEnd?.(scrollEvent(800, 1_300))
      list().props.onContentSizeChange(320, 1_350)
    })
    expect(scrollToEnd).toHaveBeenCalledOnce()
    expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 1_350 })
  })

  it('uses momentum-end metrics instead of a stale throttled scroll sample', async () => {
    const folded = [assistantTurn('a1', 'Latest')]
    await render({ folded })
    scrollToEnd.mockClear()

    act(() => {
      list().props.onScrollBeginDrag?.({})
      list().props.onScroll(scrollEvent(700, 1_200))
      list().props.onScrollEndDrag?.(scrollEvent(700, 1_200))
      list().props.onMomentumScrollBegin?.({})
      list().props.onMomentumScrollEnd?.(scrollEvent(200, 1_300))
      list().props.onContentSizeChange(320, 1_350)
    })

    expect(scrollToEnd).not.toHaveBeenCalled()
    expect(scrollToOffset).not.toHaveBeenCalled()
    expect(
      labelled('Scroll to latest')
    ).toHaveLength(1)
  })

  it('uses finger-release metrics when no momentum event follows', async () => {
    vi.useFakeTimers()
    const folded = [assistantTurn('a1', 'Latest')]
    await render({ folded })
    scrollToEnd.mockClear()

    act(() => {
      list().props.onScrollBeginDrag?.({})
      list().props.onScroll(scrollEvent(200, 1_200))
      list().props.onScrollEndDrag?.(scrollEvent(620, 1_200))
    })
    await advance(200)
    act(() => list().props.onContentSizeChange(320, 1_250))

    expect(scrollToEnd).toHaveBeenCalledOnce()
    expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 1_250 })
  })

  it('repins when content grows between tail release and drag settle', async () => {
    vi.useFakeTimers()
    const folded = [assistantTurn('a1', 'Latest')]
    await render({ folded })
    scrollToEnd.mockClear()

    act(() => {
      list().props.onScrollBeginDrag?.({})
      list().props.onScrollEndDrag?.(scrollEvent(700, 1_200))
      list().props.onContentSizeChange(320, 1_250)
    })

    expect(scrollToEnd).not.toHaveBeenCalled()
    expect(scrollToOffset).not.toHaveBeenCalled()

    await runPendingTimers()

    expect(scrollToEnd).toHaveBeenCalledOnce()
    expect(scrollToEnd).toHaveBeenLastCalledWith({ animated: false })
    expect(
      labelled('Scroll to latest')
    ).toHaveLength(0)
  })

  it('uses measured content height when the first message fills an empty transcript', async () => {
    await render()

    await pressSend()
    expect(scrollToEnd).not.toHaveBeenCalled()

    await update({ folded: [assistantTurn('a1', 'First response')] })
    act(() => list().props.onContentSizeChange(320, 1_200))

    expect(scrollToOffset).toHaveBeenCalledOnce()
    expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 1_200 })
  })

  it('routes an accepted send through the immediate nonanimated tail owner', async () => {
    vi.useFakeTimers()
    const folded = [assistantTurn('a1', 'History')]
    await render({ folded })
    await runPendingTimers()
    await scrollAwayFromTail()
    scrollToEnd.mockClear()

    await pressSend()

    expect(scrollToEnd).toHaveBeenCalledOnce()
    expect(scrollToEnd).toHaveBeenLastCalledWith({ animated: false })
    await advance(60)
    expect(scrollToEnd).toHaveBeenCalledOnce()
  })

  it('routes the latest-message chevron through the tail owner and resumes following', async () => {
    const folded = [assistantTurn('a1', 'History')]
    await render({ folded })
    await scrollAwayFromTail()
    scrollToEnd.mockClear()

    const [chevron] = labelled('Scroll to latest')
    act(() => chevron!.props.onPress())
    expect(scrollToEnd).toHaveBeenLastCalledWith({ animated: false })

    act(() => list().props.onContentSizeChange(320, 1_300))
    expect(scrollToEnd).toHaveBeenCalledOnce()
    expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 1_300 })
  })

  // The view stays mounted across chat tabs, so the reader's place in one must not carry over.
  it('opens another chat at its newest message, following', async () => {
    await render({ folded: [assistantTurn('a1', 'Chat A'), toolTurn('a2')] })
    await scrollAwayFromTail()
    expect(labelled('Scroll to latest')).toHaveLength(1)
    scrollToEnd.mockClear()

    await update({
      folded: [assistantTurn('b1', 'Chat B'), toolTurn('b2')],
      sendSurfaceId: 'tab-b'
    })

    expect(scrollToEnd).toHaveBeenCalledWith({ animated: false })
    expect(labelled('Scroll to latest')).toHaveLength(0)
    act(() => list().props.onContentSizeChange(320, 900))
    expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 900 })
  })

  it('starts an initially empty switched-to native chat following', async () => {
    await render({ folded: [toolTurn('a')] })
    await scrollAwayFromTail()
    await update({ sendSurfaceId: 'tab-b', folded: [] })
    await update({ sendSurfaceId: 'tab-b', folded: [toolTurn('b')] })
    act(() => list().props.onContentSizeChange(320, 1300))
    expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 1300 })
  })

  it('repins after a keyboard-driven viewport layout only while following', async () => {
    vi.useFakeTimers()
    const folded = [assistantTurn('a1', 'Latest')]
    await render({ folded })
    await runPendingTimers()
    scrollToEnd.mockClear()

    await update({ folded, keyboardInset: 320 })
    act(() => list().props.onLayout?.({ nativeEvent: { layout: { height: 400 } } }))

    expect(scrollToEnd).toHaveBeenCalledOnce()
    expect(scrollToEnd).toHaveBeenLastCalledWith({ animated: false })
    await advance(60)
    expect(scrollToEnd).toHaveBeenCalledOnce()

    await scrollAwayFromTail()
    scrollToEnd.mockClear()
    await update({ folded, keyboardInset: 0 })
    act(() => list().props.onLayout?.({ nativeEvent: { layout: { height: 700 } } }))
    expect(scrollToEnd).not.toHaveBeenCalled()
  })
})

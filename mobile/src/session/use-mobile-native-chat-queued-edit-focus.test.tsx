import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import { useMobileNativeChatQueuedEditFocus } from './use-mobile-native-chat-queued-edit-focus'
import type { MobileQueuedMessageEdit } from './use-mobile-structured-queued-message-controls'

const mount = (onEdit?: MobileQueuedMessageEdit) =>
  mountHookAsync(useMobileNativeChatQueuedEditFocus, onEdit)

/** Presses Edit on the queued card and lets the deferred focus run. */
async function editWithComposer(onEdit: MobileQueuedMessageEdit) {
  const hook = await mount(onEdit)
  const focus = vi.fn()
  const inputRef: { current: unknown } = hook.current.composerInputRef
  inputRef.current = { focus }
  let edited: boolean | undefined
  await act(async () => {
    edited = await hook.current.editQueuedMessage!('queued-1')
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return { focus, edited }
}

describe('useMobileNativeChatQueuedEditFocus', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 0)
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('focuses the composer after Edit copies a queued message into it', async () => {
    const onEdit = vi.fn<MobileQueuedMessageEdit>(async (_messageId, onCopied) => {
      onCopied?.()
      return false
    })
    const { focus, edited } = await editWithComposer(onEdit)
    expect(onEdit).toHaveBeenCalledWith('queued-1', expect.any(Function))
    // A failed Delete still leaves the copied text in the composer, so focus regardless.
    expect(focus).toHaveBeenCalledTimes(1)
    expect(edited).toBe(false)
  })

  it('leaves focus alone when Edit copied nothing', async () => {
    const { focus } = await editWithComposer(vi.fn<MobileQueuedMessageEdit>(async () => false))
    expect(focus).not.toHaveBeenCalled()
  })

  it('passes no Edit through when the cards offer none', async () => {
    expect((await mount()).current.editQueuedMessage).toBeUndefined()
  })
})

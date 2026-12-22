import { describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHook } from '../test-support/mounted-react'
import {
  getTerminalLiveAccessoryInactiveInputCommitResult,
  useTerminalLiveAccessoryInputCommit
} from './use-terminal-live-accessory-input-commit'

type HeldState = {
  composing?: boolean
  heldText?: string
  sentText?: string
  pendingHandle?: string | null
}

function mountAccessoryCommit({
  composing,
  heldText = '',
  sentText = '',
  pendingHandle = null
}: HeldState) {
  const applyLiveInputMirror = vi.fn(
    async (_handle: string, _fieldText: string, _composing?: boolean) => true
  )
  const options = {
    activeHandle: 'terminal-a',
    applyLiveInputMirror,
    clearPendingLiveInputCommit: vi.fn(),
    endLiveInputSessionThenSend: vi.fn(async () => true),
    heldLiveInputTextRef: { current: heldText },
    liveInputComposingRef: { current: composing },
    liveInputRef: { current: null },
    liveInputTerminalHandles: new Set(['terminal-a']),
    onInteraction: vi.fn(),
    pendingLiveInputHandleRef: { current: pendingHandle },
    queueLiveInputControl: vi.fn(async () => true),
    sentLiveInputTextRef: { current: sentText },
    setLiveInputCapture: vi.fn(),
    waitForPendingLiveInputFlush: vi.fn(async () => true)
  }
  const { current: commit } = mountHook(useTerminalLiveAccessoryInputCommit, options)
  return { commit, applyLiveInputMirror }
}

describe('terminal live accessory inactive input commit result', () => {
  it('Given live input is disabled with an active flush When accessory raw fallback is requested Then waits before allowing raw send', async () => {
    const deferredFlush = deferredPromise<boolean>()
    let settled = false

    const resultPromise = getTerminalLiveAccessoryInactiveInputCommitResult(
      () => deferredFlush.promise
    )
    void resultPromise.then(() => {
      settled = true
    })
    await Promise.resolve()

    expect(settled).toBe(false)
    deferredFlush.resolve(true)
    await expect(resultPromise).resolves.toEqual({ kind: 'allow-raw' })
  })

  it('Given live input is disabled with a failed active flush When accessory raw fallback is requested Then suppresses raw send', async () => {
    const waitForPendingLiveInputFlush = async (): Promise<boolean> => false

    const result = await getTerminalLiveAccessoryInactiveInputCommitResult(
      waitForPendingLiveInputFlush
    )

    expect(result).toEqual({ kind: 'suppress-raw' })
  })
})

describe('terminal live accessory input commit hook', () => {
  it.each([
    {
      name: 'with reported composition keeps the edited preedit held',
      held: { composing: true, heldText: 'ni hao' },
      mirrored: ['ni ha', true] as const
    },
    {
      name: 'with an unreported hold preserves the Android fallback',
      held: { heldText: '한글' },
      mirrored: ['한', undefined] as const
    },
    {
      name: 'with mirrored sent text mirrors the shortened field so the diff emits DEL',
      held: { composing: false, sentText: 'ab' },
      mirrored: ['a', false] as const
    }
  ])('accessory backspace $name', async ({ held, mirrored }) => {
    const { commit, applyLiveInputMirror } = mountAccessoryCommit({
      ...held,
      pendingHandle: 'terminal-a'
    })

    const result = await commit({ bytes: '\x7f', localEdit: 'backspace' })

    expect(applyLiveInputMirror).toHaveBeenCalledWith('terminal-a', ...mirrored)
    expect(result).toEqual({ kind: 'handled' })
  })
})

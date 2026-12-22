import { act, useRef, useState } from 'react'
import { describe, expect, it, vi, type Mock } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { idleRunnerParams } from './mobile-source-control-runners.test-fixture'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileGenerateCommitMessageResult } from './mobile-commit-message-ai'

vi.mock('expo-router', async () =>
  (await import('./mobile-source-control-runners.test-fixture')).inertExpoRouter()
)
const ai = vi.hoisted(() => {
  const held: {
    resolve: ((result: MobileGenerateCommitMessageResult) => void) | null
    cancel: Mock<() => void>
  } = { resolve: null, cancel: vi.fn<() => void>() }
  return held
})
vi.mock('./mobile-commit-message-ai', () => ({
  requestMobileCommitMessage: () =>
    new Promise<MobileGenerateCommitMessageResult>((resolve) => {
      ai.resolve = resolve
    }),
  cancelMobileCommitMessage: async () => ai.cancel()
}))

import { useRouteHandoff } from '../navigation/route-handoff'
import { useMobileSourceControlRunners } from './use-mobile-source-control-runners'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked AI module and the injected senders are the only things that would reach the client.
const client = {} as RpcClient

function useCommitBox() {
  const router = useRouteHandoff()
  const [commitMessage, setCommitMessage] = useState('')
  const [generatingMessage, setGeneratingMessage] = useState(false)
  const mountedRef = useRef(true)
  const busyActionRef = useRef<string | null>(null)
  const runners = useMobileSourceControlRunners({
    ...idleRunnerParams(),
    client,
    commitMessage,
    generatingMessage,
    router,
    sendCommitRequest: vi.fn().mockResolvedValue({ success: true }),
    mountedRef,
    busyActionRef,
    setCommitMessage,
    setGeneratingMessage
  })
  return { commitMessage, setCommitMessage, runners }
}

describe('committing while the AI is still writing a message', () => {
  it('cancels the generation so its late reply does not refill the emptied box', async () => {
    const box = mountHook(useCommitBox, undefined)
    let generating: Promise<void> | undefined
    act(() => {
      generating = box.current.runners.generateCommitMessage()
    })
    act(() => box.current.setCommitMessage('fix: my own words'))
    await act(async () => {
      await box.current.runners.commit()
    })
    expect(ai.cancel).toHaveBeenCalledTimes(1)
    expect(box.current.commitMessage).toBe('')

    await act(async () => {
      ai.resolve?.({ success: true, message: 'feat: generated for the old diff' })
      await generating
    })
    expect(box.current.commitMessage).toBe('')
  })
})

import { act, createElement, startTransition, Suspense, useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileGenerateCommitMessageResult } from './mobile-commit-message-ai'

const reply = vi.hoisted(() => {
  const held: {
    resolve: ((result: MobileGenerateCommitMessageResult) => void) | null
    reject: ((error: Error) => void) | null
    cancel: () => Promise<void>
  } = { resolve: null, reject: null, cancel: async () => {} }
  return held
})
vi.mock('./mobile-commit-message-ai', () => ({
  requestMobileCommitMessage: () =>
    new Promise<MobileGenerateCommitMessageResult>((resolve, reject) => {
      reply.resolve = resolve
      reply.reject = reject
    }),
  cancelMobileCommitMessage: () => reply.cancel()
}))

import { useMobileCommitMessageGeneration } from './use-mobile-commit-message-generation'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked request module never reaches the client.
const client = {} as RpcClient
type Box = ReturnType<typeof useMobileCommitMessageGeneration> & {
  generating: boolean
  message: string
  error: string | null
  type: (next: string) => void
}
let view: Box

const suspended = new Promise<void>(() => {})
const suspendedRender = vi.fn()

function Harness({ worktreeId = 'wt-1', suspend }: { worktreeId?: string; suspend?: boolean }) {
  const [message, setMessage] = useState('')
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const busyActionRef = useRef<string | null>(null)
  const generation = useMobileCommitMessageGeneration({
    client,
    worktreeId,
    generatingMessage: generating,
    mountedRef,
    busyActionRef,
    setGeneratingMessage: setGenerating,
    setCommitMessage: setMessage,
    setActionError: setError
  })
  if (suspend) {
    suspendedRender()
    throw suspended
  }
  view = { ...generation, generating, message, error, type: setMessage }
  return null
}

afterEach(() => {
  reply.resolve = null
  reply.reject = null
  reply.cancel = async () => {}
})

/** Starts a generation and hands back its promise without waiting for the reply. */
function startGeneration(): Promise<void> {
  let pending!: Promise<void>
  act(() => {
    pending = view.generateCommitMessage()
  })
  return pending
}

async function generateThen(typed: string | null): Promise<void> {
  mountTree(createElement(Harness))
  const pending = startGeneration()
  if (typed !== null) {
    act(() => view.type(typed))
  }
  await act(async () => {
    reply.resolve?.({ success: true, message: 'feat: generated' })
    await pending
  })
}

describe('useMobileCommitMessageGeneration', () => {
  it('keeps what the user typed while the agent ran, as desktop does', async () => {
    await generateThen('fix: my own words')
    expect(view.message).toBe('fix: my own words')
  })

  it('fills an empty box with the generated message', async () => {
    await generateThen(null)
    expect(view.message).toBe('feat: generated')
  })

  it.each(['success', 'failure'])(
    'does not publish the previous workspace generation %s into the new workspace',
    async (outcome) => {
      const tree = mountTree(createElement(Harness))
      const oldPending = startGeneration()
      const settleOld = reply.resolve
      act(() => tree.update(createElement(Harness, { worktreeId: 'wt-2' })))
      expect(view.generating).toBe(false)
      const newPending = startGeneration()
      const settleNew = reply.resolve
      await act(async () => {
        settleOld?.(
          outcome === 'success'
            ? { success: true, message: 'old workspace' }
            : { success: false, canceled: false, error: 'old error' }
        )
        await oldPending
      })
      expect(view.message).toBe('')
      expect(view.error).toBeNull()
      expect(view.generating).toBe(true)
      await act(async () => {
        settleNew?.({ success: true, message: 'new workspace' })
        await newPending
      })
      expect(view.message).toBe('new workspace')
      expect(view.generating).toBe(false)
    }
  )

  it('admits only one generation before React has rendered the loading state', async () => {
    mountTree(createElement(Harness))
    let first: Promise<void> | undefined
    let second: Promise<void> | undefined
    let settleFirst: typeof reply.resolve = null
    act(() => {
      first = view.generateCommitMessage()
      settleFirst = reply.resolve
      second = view.generateCommitMessage()
    })
    expect(reply.resolve).toBe(settleFirst)
    await act(async () => {
      reply.resolve?.({ success: true, message: 'one generation' })
      await Promise.all([first, second])
    })
    expect(view.message).toBe('one generation')
  })

  it('keeps the current generation when a workspace transition suspends before commit', async () => {
    const render = (suspend?: boolean) =>
      createElement(
        Suspense,
        { fallback: null },
        createElement(Harness, {
          worktreeId: suspend ? 'wt-2' : 'wt-1',
          suspend
        })
      )
    const tree = mountTree(render())
    const pending = startGeneration()
    suspendedRender.mockClear()
    act(() => {
      startTransition(() => tree.update(render(true)))
    })
    expect(suspendedRender).toHaveBeenCalled()
    expect(view.generating).toBe(true)
    await act(async () => {
      reply.resolve?.({ success: true, message: 'current workspace' })
      await pending
    })
    expect(view.message).toBe('current workspace')
    expect(view.generating).toBe(false)
  })

  it('shows no error from a run that was stopped and then failed', async () => {
    reply.cancel = () => Promise.reject(new Error('transport closed'))
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    mountTree(createElement(Harness))
    const pending = startGeneration()
    act(() => view.cancelGenerateCommitMessage())
    await act(async () => {
      reply.reject?.(new Error('transport closed'))
      await pending
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    process.off('unhandledRejection', unhandled)
    expect(view.error).toBeNull()
    expect(unhandled).not.toHaveBeenCalled()
  })
})

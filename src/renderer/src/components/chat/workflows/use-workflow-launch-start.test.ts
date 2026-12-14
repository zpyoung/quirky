// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useWorkflowLaunchStart } from './use-workflow-launch-start'

type LaunchProps = { fence: number | null; draft: boolean; starting: boolean; failed: boolean }

function renderLaunchStart(initial: LaunchProps) {
  const openChat = vi.fn(() => true)
  const start = vi.fn(async (_idea: string) => true)
  const view = renderHook(
    (props: LaunchProps) => useWorkflowLaunchStart({ ...props, openChat, start }),
    {
      initialProps: initial
    }
  )
  return { ...view, openChat, start }
}

const draftChat: LaunchProps = { fence: null, draft: true, starting: true, failed: false }

describe('useWorkflowLaunchStart', () => {
  it('creates a draft chat and starts the workflow once the chat has a fence', async () => {
    const { result, rerender, openChat, start } = renderLaunchStart(draftChat)

    let pending: Promise<boolean> = Promise.resolve(false)
    act(() => {
      pending = result.current('a tiny todo app')
    })
    expect(openChat).toHaveBeenCalledOnce()
    expect(start).not.toHaveBeenCalled()

    rerender({ fence: 1, draft: false, starting: false, failed: false })

    await expect(pending).resolves.toBe(true)
    expect(start).toHaveBeenCalledWith('a tiny todo app')
  })

  it('keeps the idea in the composer when the draft chat fails to start', async () => {
    const { result, rerender, start } = renderLaunchStart(draftChat)

    let pending: Promise<boolean> = Promise.resolve(true)
    act(() => {
      pending = result.current('a tiny todo app')
    })
    rerender({ fence: null, draft: false, starting: false, failed: true })

    await expect(pending).resolves.toBe(false)
    expect(start).not.toHaveBeenCalled()
  })

  it('relaunches a chat whose launch failed, then starts once it runs', async () => {
    const { result, rerender, openChat, start } = renderLaunchStart({
      fence: null,
      draft: false,
      starting: false,
      failed: true
    })

    let pending: Promise<boolean> = Promise.resolve(false)
    act(() => {
      pending = result.current('a tiny todo app')
    })
    expect(openChat).toHaveBeenCalledOnce()
    rerender({ fence: null, draft: false, starting: true, failed: false })
    expect(start).not.toHaveBeenCalled()
    rerender({ fence: 1, draft: false, starting: false, failed: false })

    await expect(pending).resolves.toBe(true)
    expect(start).toHaveBeenCalledWith('a tiny todo app')
  })

  it('waits for the existing launch without submitting twice', async () => {
    const { result, rerender, openChat, start } = renderLaunchStart({ ...draftChat, draft: false })
    const pending = result.current('existing')
    await expect(result.current('second')).resolves.toBe(false)
    expect(openChat).not.toHaveBeenCalled()
    rerender({ fence: 3, starting: false, draft: false, failed: false })
    await expect(pending).resolves.toBe(true)
    expect(start).toHaveBeenCalledExactlyOnceWith('existing')
  })
  it('starts at once in a chat that already runs', async () => {
    const { result, openChat, start } = renderLaunchStart({
      fence: 2,
      draft: false,
      starting: false,
      failed: false
    })

    await expect(result.current('a tiny todo app')).resolves.toBe(true)
    expect(openChat).not.toHaveBeenCalled()
    expect(start).toHaveBeenCalledOnce()
  })
})

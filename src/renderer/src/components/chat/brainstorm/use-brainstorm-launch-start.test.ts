// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useBrainstormLaunchStart } from './use-brainstorm-launch-start'

type LaunchProps = { fence: number | null; draft: boolean; starting: boolean; failed: boolean }

function renderLaunchStart(initial: LaunchProps) {
  const releaseDraft = vi.fn(() => true)
  const start = vi.fn(async (_idea: string) => true)
  const view = renderHook(
    (props: LaunchProps) => useBrainstormLaunchStart({ ...props, releaseDraft, start }),
    {
      initialProps: initial
    }
  )
  return { ...view, releaseDraft, start }
}

const draftChat: LaunchProps = { fence: null, draft: true, starting: true, failed: false }

describe('useBrainstormLaunchStart', () => {
  it('creates a draft chat and starts the brainstorm once the chat has a fence', async () => {
    const { result, rerender, releaseDraft, start } = renderLaunchStart(draftChat)

    let pending: Promise<boolean> = Promise.resolve(false)
    act(() => {
      pending = result.current('a tiny todo app')
    })
    expect(releaseDraft).toHaveBeenCalledOnce()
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

  it('starts at once in a chat that already runs', async () => {
    const { result, releaseDraft, start } = renderLaunchStart({
      fence: 2,
      draft: false,
      starting: false,
      failed: false
    })

    await expect(result.current('a tiny todo app')).resolves.toBe(true)
    expect(releaseDraft).not.toHaveBeenCalled()
    expect(start).toHaveBeenCalledOnce()
  })
})

// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { CommentReactions } from './CommentReactions'
import type { GitHubReaction, GitHubReactionContent } from '../../../../shared/github/comment-types'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const rocketReaction: GitHubReaction[] = [{ content: 'rocket', count: 1, viewerHasReacted: true }]

const deferredSample = Promise.withResolvers()
type DeferredResult = typeof deferredSample

function ReactionHarness({ result }: { result: DeferredResult }) {
  const [reactions, setReactions] = useState(rocketReaction)
  const handleReactionChange = async (
    _content: GitHubReactionContent,
    reacted: boolean
  ): Promise<boolean> => {
    setReactions(reacted ? rocketReaction : [])
    const ok = await result.promise
    if (!ok) {
      setReactions(rocketReaction)
    }
    return ok === true
  }
  return createElement(
    TooltipProvider,
    null,
    createElement(CommentReactions, {
      reactions,
      onReactionChange: handleReactionChange
    }),
    createElement('button', { type: 'button' }, 'Elsewhere')
  )
}

function captureAnimationFrames() {
  const callbacks: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    callbacks.push(cb)
    return callbacks.length
  })
  return () => {
    for (const cb of callbacks) {
      cb(0)
    }
  }
}

describe('CommentReactions failed removal focus', () => {
  it('restores Add reaction trigger focus when rollback drops it to the body', async () => {
    const runAnimationFrames = captureAnimationFrames()
    const result = Promise.withResolvers()
    render(createElement(ReactionHarness, { result }))

    const rocket = screen.getByRole('button', { name: '1 rocket reaction' })
    rocket.focus()
    fireEvent.click(rocket)

    const trigger = screen.getByRole('button', { name: 'Add reaction' })
    expect(document.activeElement).toBe(trigger)
    expect(screen.queryByRole('button', { name: '1 rocket reaction' })).toBeNull()

    // Simulate the rollback dropping focus from the trigger to the body.
    trigger.blur()
    await act(async () => {
      result.resolve(false)
    })
    act(() => {
      runAnimationFrames()
    })

    expect(screen.getByRole('button', { name: '1 rocket reaction' })).toBeTruthy()
    expect(document.activeElement).toBe(trigger)
  })

  it('does not steal focus back when the user moved during a failed removal', async () => {
    const runAnimationFrames = captureAnimationFrames()
    const result = Promise.withResolvers()
    render(createElement(ReactionHarness, { result }))

    const rocket = screen.getByRole('button', { name: '1 rocket reaction' })
    rocket.focus()
    fireEvent.click(rocket)

    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    elsewhere.focus()
    expect(document.activeElement).toBe(elsewhere)

    await act(async () => {
      result.resolve(false)
    })
    act(() => {
      runAnimationFrames()
    })

    expect(screen.getByRole('button', { name: '1 rocket reaction' })).toBeTruthy()
    expect(document.activeElement).toBe(elsewhere)
  })
})

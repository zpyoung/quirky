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

function AncestorReactionHarness({ result }: { result: DeferredResult }) {
  return createElement(
    'section',
    { tabIndex: -1, 'aria-label': 'Ancestor panel' },
    createElement(ReactionHarness, { result })
  )
}

function TwoCardReactionHarness({ result }: { result: DeferredResult }) {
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
    createElement(CommentReactions, { reactions, onReactionChange: handleReactionChange }),
    createElement(CommentReactions, { reactions: [], onReactionChange: handleReactionChange })
  )
}

describe('CommentReactions failed removal focus', () => {
  it('restores Add reaction trigger focus when rollback drops it to the body', async () => {
    const result = Promise.withResolvers()
    render(createElement(ReactionHarness, { result }))

    const rocket = screen.getByRole('button', { name: '1 rocket reaction' })
    rocket.focus()
    fireEvent.click(rocket)

    const trigger = screen.getByRole('button', { name: 'Add reaction' })
    expect(screen.getByRole('button', { name: 'Add reaction' })).toBe(trigger)
    expect(document.activeElement).toBe(trigger)
    expect(screen.queryByRole('button', { name: '1 rocket reaction' })).toBeNull()

    // Simulate the rollback dropping focus from the trigger to the body.
    trigger.blur()
    await act(async () => {
      result.resolve(false)
    })

    expect(screen.getByRole('button', { name: '1 rocket reaction' })).toBeTruthy()
    expect(document.activeElement).toBe(trigger)
  })

  it('does not steal focus back when the user moved during a failed removal', async () => {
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

    expect(screen.getByRole('button', { name: '1 rocket reaction' })).toBeTruthy()
    expect(document.activeElement).toBe(elsewhere)
  })

  it('keeps the lease across rerenders while the removal is pending', async () => {
    const result = Promise.withResolvers()
    const { rerender } = render(createElement(ReactionHarness, { result }))

    const rocket = screen.getByRole('button', { name: '1 rocket reaction' })
    rocket.focus()
    fireEvent.click(rocket)

    const trigger = screen.getByRole('button', { name: 'Add reaction' })
    trigger.blur()
    rerender(createElement(ReactionHarness, { result }))
    expect(document.activeElement).toBe(document.body)

    await act(async () => {
      result.resolve(false)
    })

    expect(screen.getByRole('button', { name: '1 rocket reaction' })).toBeTruthy()
    expect(document.activeElement).toBe(trigger)
  })

  it('restores trigger focus when automatic fallback lands on an ancestor container', async () => {
    const result = Promise.withResolvers()
    render(createElement(AncestorReactionHarness, { result }))

    const rocket = screen.getByRole('button', { name: '1 rocket reaction' })
    rocket.focus()
    fireEvent.click(rocket)

    const trigger = screen.getByRole('button', { name: 'Add reaction' })
    expect(document.activeElement).toBe(trigger)

    const ancestor = screen.getByRole('region', { name: 'Ancestor panel' })
    // Automatic fallback with no Tab or pointer intent, before the rollback settles.
    ancestor.focus()
    expect(document.activeElement).toBe(trigger)

    await act(async () => {
      result.resolve(false)
    })

    expect(screen.getByRole('button', { name: '1 rocket reaction' })).toBeTruthy()
    expect(document.activeElement).toBe(trigger)

    // Restoration ends the lease: its document listeners are removed, not left installed.
    ancestor.focus()
    expect(document.activeElement).toBe(ancestor)
  })

  it('does not steal focus back when the user deliberately moves to another card', async () => {
    const result = Promise.withResolvers()
    render(createElement(TwoCardReactionHarness, { result }))

    const rocket = screen.getByRole('button', { name: '1 rocket reaction' })
    rocket.focus()
    fireEvent.click(rocket)

    const otherTrigger = screen.getAllByRole('button', { name: 'Add reaction' })[1]
    fireEvent.keyDown(document, { key: 'Tab' })
    fireEvent.pointerDown(otherTrigger)
    otherTrigger.focus()
    expect(document.activeElement).toBe(otherTrigger)

    await act(async () => {
      result.resolve(false)
    })

    expect(screen.getByRole('button', { name: '1 rocket reaction' })).toBeTruthy()
    expect(document.activeElement).toBe(otherTrigger)
  })
})

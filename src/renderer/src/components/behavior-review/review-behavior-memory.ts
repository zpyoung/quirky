// What a viewer had open and what it had compared, kept while the reader looks at something else.

import { useCallback, useSyncExternalStore } from 'react'
import type { ShownReview } from '@/runtime/review-behavior-client'
import { withoutRequirements } from '../../../../shared/behavior-review/requirement-text'
import type { ReviewBehaviorState } from '../../../../shared/behavior-review/review-behavior-answer'

const MAX_REVIEWS = 50
/** The comparison on screen and the one before it. */
const MAX_KEPT = 2

export type KeptComparison = {
  key: string
  review: ShownReview
  state: Extract<ReviewBehaviorState, { state: 'ready' }>
}
type Memory = { open: boolean; kept: readonly KeptComparison[] }

const NOTHING: Memory = { open: false, kept: [] }
const memories = new Map<string, Memory>()
const listeners = new Set<() => void>()

function remember(subject: string, change: (memory: Memory) => Memory): void {
  const memory = change(memories.get(subject) ?? NOTHING)
  memories.delete(subject)
  memories.set(subject, memory)
  for (const [oldest] of memories) {
    if (memories.size <= MAX_REVIEWS) {
      break
    }
    memories.delete(oldest)
  }
  listeners.forEach((listener) => listener())
}

export function setReviewBehaviorOpen(subject: string, open: boolean): void {
  remember(subject, (memory) => ({ ...memory, open }))
}

/** Whether two answers are about the same code, whatever its commits are called. */
export function haveSameTrees(
  left: Pick<ReviewBehaviorState, 'pinned'> | null,
  right: Pick<ReviewBehaviorState, 'pinned'> | null
): boolean {
  return (
    left?.pinned !== undefined &&
    left.pinned !== null &&
    left.pinned.base.tree === right?.pinned?.base.tree &&
    left.pinned.head.tree === right.pinned.head.tree
  )
}

export function keepComparison(subject: string, { state, ...shown }: KeptComparison): void {
  // Nobody reads a kept comparison again, so it can't say what is verified.
  const comparison = { ...shown, state: withoutRequirements(state) }
  remember(subject, (memory) => ({
    ...memory,
    kept: [
      comparison,
      ...memory.kept.filter((one) => !haveSameTrees(one.state, comparison.state))
    ].slice(0, MAX_KEPT)
  }))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useReviewBehaviorMemory(subject: string | null): Memory {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => (subject === null ? NOTHING : (memories.get(subject) ?? NOTHING)), [subject])
  )
}

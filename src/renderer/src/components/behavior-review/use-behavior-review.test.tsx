// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  BehaviorReviewStateSchema,
  type BehaviorReviewState
} from '../../../../shared/behavior-review/behavior-review'
import { readyWithRequirements } from './behavior-review.test-fixture'
import { useBehaviorReview } from './use-behavior-review'

afterEach(cleanup)

function followed() {
  let answer: Promise<BehaviorReviewState> = Promise.resolve(
    BehaviorReviewStateSchema.parse(readyWithRequirements())
  )
  const read = () => answer
  const view = renderHook(
    ({ shown }: { shown: string | null }) =>
      useBehaviorReview({ key: shown, read, automatic: true }),
    { initialProps: { shown: 'pair' as string | null } }
  )
  const known = () => view.result.current.state
  return {
    ...view,
    known,
    verdicts: () => {
      const state = known()
      return state?.state === 'ready' ? state.requirements : undefined
    },
    neverAnswer: () => {
      answer = new Promise(() => {})
    }
  }
}

it('shows no verdict from before once the same versions come back', async () => {
  const { known, verdicts, rerender, neverAnswer } = followed()
  await waitFor(() => expect(verdicts()).toBeDefined())
  neverAnswer()

  rerender({ shown: null })
  expect(known()).toBeNull()
  rerender({ shown: 'pair' })
  // The comparison itself is about fixed versions, so it stays.
  expect(known()).toMatchObject({ state: 'ready' })
  expect(verdicts()).toBeUndefined()
})

it('keeps the verdicts on screen while the reader has it checked again', async () => {
  const { verdicts, result, neverAnswer } = followed()
  await waitFor(() => expect(verdicts()).toBeDefined())
  neverAnswer()
  act(() => result.current.check())
  expect(verdicts()).toBeDefined()
})

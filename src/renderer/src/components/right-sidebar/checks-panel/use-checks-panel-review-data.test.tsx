// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import React, { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { PRComment } from '../../../../../shared/github/comment-types'
import { PRCommentsList } from './comments-list'
import { useChecksPanelReviewData } from './use-checks-panel-review-data'

type ReviewDataInput = Parameters<typeof useChecksPanelReviewData>[0]

const offline = 'error connecting to api.github.com'
const loaded: PRComment = {
  id: 1,
  author: 'alice',
  authorAvatarUrl: '',
  body: 'Please rename this.',
  createdAt: '2026-05-14T00:00:00Z',
  url: ''
}
const model: Omit<ReviewDataInput, 'fetchPRComments' | 'setComments' | 'setCommentsError'> = {
  activeGitLabReview: null,
  activeWorktree: null,
  branch: 'main',
  fetchPRCheckDetails: async () => null,
  gitLabProjectRefRef: { current: null },
  isCurrentAsyncResult: () => true,
  isPanelVisible: true,
  pr: null,
  prCacheKey: 'cache',
  prNumber: 42,
  repo: { id: 'repo-1', path: '/workspace/repo', displayName: 'Repo', badgeColor: '', addedAt: 1 },
  setCommentsLoading: () => undefined
}
const addComment = async (): Promise<{ ok: true }> => ({ ok: true })
let refreshComments: () => Promise<void> = async () => undefined

function ReviewComments({
  fetchPRComments
}: Pick<ReviewDataInput, 'fetchPRComments'>): React.JSX.Element {
  const [comments, setComments] = useState<PRComment[]>([])
  const [commentsError, setCommentsError] = useState<string | null>(null)
  const { fetchComments } = useChecksPanelReviewData({
    ...model,
    fetchPRComments,
    setComments,
    setCommentsError
  })
  refreshComments = () => fetchComments({ force: true })
  return (
    <TooltipProvider>
      <PRCommentsList
        comments={comments}
        commentsError={commentsError}
        commentsLoading={false}
        onAddComment={addComment}
        onReply={addComment}
      />
    </TooltipProvider>
  )
}

async function renderComments(fetchPRComments: ReviewDataInput['fetchPRComments']): Promise<void> {
  await act(async () => {
    render(<ReviewComments fetchPRComments={fetchPRComments} />)
  })
}

function startDraft(button: string, text: string): void {
  fireEvent.click(screen.getByRole('button', { name: button }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.stubGlobal('api', { gh: { onWorkItemMutated: () => () => undefined } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('keeps loaded comments and a reply draft when a refresh fails', async () => {
  const fetchPRComments = vi
    .fn<ReviewDataInput['fetchPRComments']>()
    .mockResolvedValueOnce([loaded])
    .mockRejectedValueOnce(new Error(offline))
  await renderComments(fetchPRComments)
  startDraft('Reply', 'Half-typed reply')

  await act(() => refreshComments())

  expect(screen.getByText(loaded.body)).toBeTruthy()
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Half-typed reply')
  expect(screen.getByRole('alert').textContent).toContain(offline)
})

it('keeps a new comment draft when refreshing an empty list fails', async () => {
  const fetchPRComments = vi
    .fn<ReviewDataInput['fetchPRComments']>()
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error(offline))
  await renderComments(fetchPRComments)
  startDraft('Start conversation', 'Half-typed comment')

  await act(() => refreshComments())

  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Half-typed comment')
  expect(screen.getByRole('alert').textContent).toContain(offline)
})

it('shows the error, with expired cached comments, when the first read fails', async () => {
  await renderComments(async (_repoPath, _prNumber, options) => {
    options?.onStaleCache?.([loaded])
    throw new Error(offline)
  })

  expect(screen.getByText(loaded.body)).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain(offline)
})

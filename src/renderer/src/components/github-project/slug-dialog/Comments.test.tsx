// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubProjectCommentMutationResult } from '../../../../../shared/github/project-result-types'
import type { RuntimeRpcResponse } from '../../../../../shared/runtime-rpc-envelope'
import { NewCommentForm } from './Comments'

type CommentResponse = RuntimeRpcResponse<GitHubProjectCommentMutationResult>

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('NewCommentForm', () => {
  it('takes no new text while a comment is sending, so clearing the box loses nothing', async () => {
    const pending = Promise.withResolvers<CommentResponse>()
    vi.stubGlobal('api', { runtime: { call: () => pending.promise } })
    render(
      <NewCommentForm
        owner="o"
        repo="r"
        number={7}
        sourceTarget={{ kind: 'local' }}
        onAdded={() => {}}
      />
    )
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'First comment' } })

    fireEvent.click(screen.getByRole('button', { name: 'Comment' }))

    expect(box).toBeDisabled()
    expect(box).toHaveValue('First comment')

    await act(async () => {
      pending.resolve({
        id: 'req-1',
        ok: true,
        result: {
          ok: true,
          comment: {
            id: 1,
            author: 'octocat',
            authorAvatarUrl: '',
            body: 'First comment',
            createdAt: '2026-09-01T00:00:00Z',
            url: 'https://github.com/o/r/issues/7#issuecomment-1'
          }
        },
        _meta: { runtimeId: 'rt' }
      })
    })

    expect(box).toBeEnabled()
    expect(box).toHaveValue('')
  })
})

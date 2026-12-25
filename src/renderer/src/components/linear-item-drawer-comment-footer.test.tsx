// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import type { LinearCommentResult } from '@/runtime/runtime-linear-client'
import { LinearIssueCommentFooter } from './linear-item-drawer-comment-footer'

type CommentResponse = RuntimeRpcResponse<LinearCommentResult>

const SEND = '{Meta>}{Enter}{/Meta}'

let posts: { params: unknown; reply: PromiseWithResolvers<CommentResponse> }[]

beforeEach(() => {
  posts = []
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
  vi.stubGlobal('api', {
    runtime: {
      call: ({ params }: { params: unknown }) => {
        const reply = Promise.withResolvers<CommentResponse>()
        posts.push({ params, reply })
        return reply.promise
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function acceptPost(index: number): Promise<void> {
  await act(async () => {
    posts[index].reply.resolve({
      id: `req-${index}`,
      ok: true,
      result: { ok: true, id: `comment-${index}` },
      _meta: { runtimeId: 'rt' }
    })
  })
}

describe('LinearIssueCommentFooter', () => {
  it('posts once when the send shortcut is pressed again before the first post settles', async () => {
    const user = userEvent.setup()
    const onCommentAdded = vi.fn()
    render(<LinearIssueCommentFooter issueId="issue-1" onCommentAdded={onCommentAdded} />)
    await user.type(screen.getByRole('textbox'), 'First comment')

    await user.keyboard(SEND)
    await user.keyboard(SEND)

    expect(posts.map((post) => post.params)).toEqual([
      { issueId: 'issue-1', body: 'First comment' }
    ])
    await acceptPost(0)
    expect(onCommentAdded).toHaveBeenCalledOnce()

    await user.keyboard(`Second comment${SEND}`)
    expect(posts[1]?.params).toEqual({ issueId: 'issue-1', body: 'Second comment' })
  })

  it('takes no new text while a comment is sending, so clearing the box loses nothing', async () => {
    const user = userEvent.setup()
    render(<LinearIssueCommentFooter issueId="issue-1" onCommentAdded={() => {}} />)
    const box = screen.getByRole('textbox')
    await user.type(box, 'First comment')
    await user.keyboard(SEND)

    await user.keyboard(' and more')
    expect(box).toHaveValue('First comment')

    await acceptPost(0)
    expect(box).toHaveValue('')
    expect(box).toHaveFocus()
    await user.keyboard('Next')
    expect(box).toHaveValue('Next')
  })
})

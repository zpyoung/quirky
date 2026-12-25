// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { TiptapEditorHTMLElement } from '@tiptap/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GitHubCommentResult } from '../../../../../../shared/github/comment-types'

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: object) => unknown) => selector({})
}))
vi.mock('@/components/github/github-work-item-comment-mutations', () => ({
  addIssueCommentForRepo: vi.fn()
}))

import { addIssueCommentForRepo } from '@/components/github/github-work-item-comment-mutations'
import { TooltipProvider } from '@/components/ui/tooltip'
import { GHCommentComposer } from './composer'

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: {
        onRichMarkdownContextCommand: vi.fn(() => vi.fn()),
        setRichMarkdownContextMenuTarget: vi.fn()
      }
    }
  })
})

afterEach(cleanup)

it('empties the rich editor after the comment is posted', async () => {
  const post = Promise.withResolvers<GitHubCommentResult>()
  vi.mocked(addIssueCommentForRepo).mockReturnValueOnce(post.promise)
  const onCommentAdded = vi.fn()
  const { container } = render(
    <TooltipProvider>
      <GHCommentComposer
        repoPath="/repo"
        issueNumber={7}
        itemType="issue"
        richEditor
        mentionOptions={[]}
        onCommentAdded={onCommentAdded}
      />
    </TooltipProvider>
  )
  const { box, editor } = await waitFor(() => {
    const box = container.querySelector<TiptapEditorHTMLElement>('.ProseMirror')
    if (!box?.editor?.isInitialized) {
      throw new Error('Editor did not mount')
    }
    return { box, editor: box.editor }
  })
  const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send comment' })

  act(() => {
    editor.commands.insertContent('Hello comment')
  })
  expect(send.disabled).toBe(false)
  fireEvent.click(send)
  // The box must lock while posting, or unlocking it afterwards proves nothing.
  expect(box.contentEditable).toBe('false')

  await act(async () => {
    post.resolve({
      ok: true,
      comment: {
        id: 1,
        author: 'octo',
        authorAvatarUrl: '',
        body: 'Hello comment',
        createdAt: '2026-12-21T00:00:00Z',
        url: ''
      }
    })
  })

  expect(onCommentAdded).toHaveBeenCalledOnce()
  expect(box.contentEditable).toBe('true')
  expect(box.textContent).toBe('')
  expect(send.disabled).toBe(true)
})

// @vitest-environment happy-dom

import type React from 'react'
import { Editor } from '@tiptap/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-item-types'

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: object) => unknown) => selector({})
}))
vi.mock('@/components/sidebar/CommentMarkdown', () => ({ default: () => null }))
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => children,
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: () => null
}))

import { ConversationDescription } from './description'

beforeEach(() => {
  vi.stubGlobal('api', { ui: { onRichMarkdownContextCommand: () => () => {} } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const item: GitHubWorkItem = {
  id: 'issue:7',
  repoId: 'repo-1',
  type: 'issue',
  number: 7,
  title: 'Seats',
  state: 'open',
  url: 'https://github.com/acme/widgets/issues/7',
  labels: [],
  updatedAt: '2026-12-21T00:00:00Z',
  author: 'octo'
}

function openDescription(body: string, richEditor: boolean): (body: string) => Promise<boolean> {
  const onSave = vi.fn(async () => true)
  render(
    <ConversationDescription
      item={item}
      body={body}
      canEdit
      richEditor={richEditor}
      loading={false}
      detailsLoaded
      mentionOptions={[]}
      markdownGitHubRepo={null}
      onSave={onSave}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
  return onSave
}

it.each([
  ['\n', ''],
  ['\n', '\n'],
  ['\r\n', ''],
  ['\r\n', '\r\n']
])('saves only the edited text of a rich description (EOL %j, ending %j)', async (eol, ending) => {
  const body = [
    'Budget is $5 and $10 per seat.',
    '',
    '[![build](https://a/b.svg)](https://ci)',
    '',
    '[//]: # (keep)',
    '',
    'one &nbsp; line',
    'next line',
    '',
    'Last para'
  ].join(eol)
  const onSave = openDescription(`${body}${ending}`, true)
  const editor = await waitFor(() => {
    const dom = document.querySelector('.rich-markdown-editor')
    if (!dom || !('editor' in dom) || !(dom.editor instanceof Editor)) {
      throw new Error('The composer did not mount')
    }
    expect(dom.editor.isInitialized).toBe(true)
    return dom.editor
  })

  act(() => {
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, '!')
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(`${body}!${ending}`))
})

it('saves the plain field exactly as typed', async () => {
  const onSave = openDescription('* one', false)
  fireEvent.change(screen.getByPlaceholderText('Description'), { target: { value: '- one' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith('- one'))
})

// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Editor, TiptapEditorHTMLElement } from '@tiptap/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import type { LinearIssue } from '../../../shared/linear/issue-types'
import { LinearIssueTextEditor } from './LinearIssueTextEditor'

const { linearUpdateIssue } = vi.hoisted(() => ({ linearUpdateIssue: vi.fn() }))

vi.mock('@/runtime/runtime-linear-issue-mutations', () => ({ linearUpdateIssue }))

beforeEach(() => {
  linearUpdateIssue.mockReset().mockResolvedValue({ ok: true })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: {
        onRichMarkdownContextCommand: vi.fn(() => vi.fn()),
        setMarkdownEditorFocused: vi.fn(),
        setRichMarkdownContextMenuTarget: vi.fn()
      }
    }
  })
})

afterEach(cleanup)

function issueWithDescription(description: string): LinearIssue {
  return {
    id: 'issue-1',
    workspaceId: 'workspace-1',
    identifier: 'ENG-1',
    title: 'Issue',
    description,
    url: 'https://linear.app/issue/ENG-1',
    state: { name: 'Todo', type: 'unstarted', color: '#999999' },
    team: { id: 'team-1', name: 'Engineering', key: 'ENG' },
    labels: [],
    labelIds: [],
    priority: 0,
    updatedAt: '2026-08-01T00:00:00.000Z'
  }
}

function descriptionEditor(description: string): React.JSX.Element {
  return (
    <TooltipProvider>
      <LinearIssueTextEditor
        issue={issueWithDescription(description)}
        onIssueChange={vi.fn()}
        fields="description"
      />
    </TooltipProvider>
  )
}

function typeAtEnd(editor: Editor, text: string): void {
  act(() => {
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, text)
  })
}

it('stops undo at the refreshed description instead of saving the stale one', async () => {
  const view = render(descriptionEditor('Old text'))
  const field = await screen.findByLabelText<TiptapEditorHTMLElement>('Issue description')
  const editor = field.editor
  if (!editor) {
    throw new Error('Expected the description editor to be mounted')
  }

  view.rerender(descriptionEditor('Teammate text'))
  typeAtEnd(editor, '!')
  expect(editor.getMarkdown()).toBe('Teammate text!')

  act(() => void editor.commands.undo())
  act(() => void editor.commands.undo())
  expect(editor.getMarkdown()).toBe('Teammate text')
  fireEvent.blur(field)
  expect(linearUpdateIssue).not.toHaveBeenCalled()

  typeAtEnd(editor, '?')
  await act(async () => void fireEvent.blur(field))
  expect(linearUpdateIssue).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    'issue-1',
    { description: 'Teammate text?' },
    'workspace-1'
  )
})

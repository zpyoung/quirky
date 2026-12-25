// @vitest-environment happy-dom

import { Editor } from '@tiptap/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LinearIssue } from '../../../shared/linear/issue-types'

const mocks = vi.hoisted(() => ({
  linearUpdateIssue: vi.fn(),
  state: { settings: null, patchLinearIssue: () => {} }
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: object) => unknown) => selector(mocks.state)
}))
vi.mock('@/runtime/runtime-linear-issue-mutations', () => ({
  linearUpdateIssue: mocks.linearUpdateIssue
}))

import { TooltipProvider } from '@/components/ui/tooltip'
import { LinearIssueTextEditor } from './LinearIssueTextEditor'

const description = [
  'Budget is $5 and $10 per seat.',
  '[![build](https://a/b.svg)](https://ci)',
  '[//]: # (keep)',
  '* one &nbsp; two',
  'Last para'
].join('\n\n')

const issue: LinearIssue = {
  id: 'issue-1',
  workspaceId: 'workspace-1',
  identifier: 'QRK-1',
  title: 'Seats',
  url: 'https://linear.app/acme/issue/QRK-1',
  state: { name: 'Todo', type: 'unstarted', color: '#fff' },
  team: { id: 'team-1', name: 'Quirky', key: 'QRK' },
  labels: [],
  labelIds: [],
  priority: 0,
  updatedAt: '2026-12-21T00:00:00Z'
}

beforeEach(() => {
  mocks.linearUpdateIssue.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('api', {
    ui: {
      onRichMarkdownContextCommand: () => () => {},
      setMarkdownEditorFocused: vi.fn(),
      setRichMarkdownContextMenuTarget: vi.fn()
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function descriptionEditor(storedDescription: string): React.JSX.Element {
  return (
    <TooltipProvider>
      <LinearIssueTextEditor
        issue={{ ...issue, description: storedDescription }}
        onIssueChange={vi.fn()}
        fields="description"
      />
    </TooltipProvider>
  )
}

async function mountDescriptionEditor(
  storedDescription: string
): Promise<{ dom: HTMLElement; editor: Editor; refresh: (description: string) => void }> {
  const view = render(descriptionEditor(storedDescription))
  const dom = await screen.findByLabelText('Issue description')
  if (!('editor' in dom) || !(dom.editor instanceof Editor)) {
    throw new Error('The description editor did not mount')
  }
  return {
    dom,
    editor: dom.editor,
    refresh: (refreshed) => view.rerender(descriptionEditor(refreshed))
  }
}

function appendToLastParagraph(editor: Editor, text: string): void {
  act(() => {
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, text)
  })
}

it.each(['', '\n'])(
  'saves only the edited text, including on a second save (stored ending %j)',
  async (ending) => {
    const { dom, editor } = await mountDescriptionEditor(`${description}${ending}`)

    appendToLastParagraph(editor, '!')
    fireEvent.blur(dom)
    await waitFor(() => expect(mocks.linearUpdateIssue).toHaveBeenCalledOnce())
    expect(mocks.linearUpdateIssue.mock.lastCall?.[2]).toEqual({ description: `${description}!` })
    await waitFor(() => expect(editor.isEditable).toBe(true))

    appendToLastParagraph(editor, '?')
    fireEvent.blur(dom)
    await waitFor(() => expect(mocks.linearUpdateIssue).toHaveBeenCalledTimes(2))
    expect(mocks.linearUpdateIssue.mock.lastCall?.[2]).toEqual({ description: `${description}!?` })
  }
)

it('stops undo at the refreshed description instead of saving the stale one', async () => {
  const { dom, editor, refresh } = await mountDescriptionEditor('Old text')

  refresh('Teammate text')
  appendToLastParagraph(editor, '!')
  expect(editor.getMarkdown()).toBe('Teammate text!')

  act(() => void editor.commands.undo())
  act(() => void editor.commands.undo())
  expect(editor.getMarkdown()).toBe('Teammate text')
  fireEvent.blur(dom)
  expect(mocks.linearUpdateIssue).not.toHaveBeenCalled()

  appendToLastParagraph(editor, '?')
  await act(async () => void fireEvent.blur(dom))
  expect(mocks.linearUpdateIssue).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    'issue-1',
    { description: 'Teammate text?' },
    'workspace-1'
  )
})

it('carries edits into the refreshed source and keeps them when a save fails', async () => {
  const { dom, editor, refresh } = await mountDescriptionEditor('Old text')

  refresh(description)
  appendToLastParagraph(editor, '!')
  act(() => void editor.commands.undo())
  act(() => void editor.commands.undo())
  fireEvent.blur(dom)
  expect(mocks.linearUpdateIssue).not.toHaveBeenCalled()

  mocks.linearUpdateIssue.mockResolvedValueOnce({ ok: false, error: 'Offline' })
  appendToLastParagraph(editor, '?')
  // Blur outside the async act so the saving state renders before the save fails.
  fireEvent.blur(dom)
  expect(editor.isEditable).toBe(false)
  await act(async () => {})
  expect(mocks.linearUpdateIssue.mock.lastCall?.[2]).toEqual({ description: `${description}?` })
  expect(editor.isEditable).toBe(true)
  expect(editor.getMarkdown()).toMatch(/Last para\?$/)

  await act(async () => void fireEvent.blur(dom))
  expect(mocks.linearUpdateIssue).toHaveBeenCalledTimes(2)
  expect(mocks.linearUpdateIssue.mock.lastCall?.[2]).toEqual({ description: `${description}?` })
})

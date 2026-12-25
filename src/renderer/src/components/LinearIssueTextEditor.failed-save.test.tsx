// @vitest-environment happy-dom

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Editor, TiptapEditorHTMLElement } from '@tiptap/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import type { LinearIssue } from '../../../shared/linear/issue-types'
import { LinearIssueTextEditor } from './LinearIssueTextEditor'

const { linearUpdateIssue } = vi.hoisted(() => ({ linearUpdateIssue: vi.fn() }))

vi.mock('@/runtime/runtime-linear-issue-mutations', () => ({ linearUpdateIssue }))

const savedIssue: LinearIssue = {
  id: 'issue-1',
  workspaceId: 'workspace-1',
  identifier: 'ENG-1',
  title: 'Old title',
  description: 'Old text',
  url: 'https://linear.app/issue/ENG-1',
  state: { name: 'Todo', type: 'unstarted', color: '#999999' },
  team: { id: 'team-1', name: 'Engineering', key: 'ENG' },
  labels: [],
  labelIds: [],
  priority: 0,
  updatedAt: '2026-08-01T00:00:00.000Z'
}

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

type SaveFailure = (save: PromiseWithResolvers<{ ok: boolean; error?: string }>) => void

const failures: [string, SaveFailure][] = [
  ['the request is rejected', (save) => save.reject(new Error('Request timed out'))],
  ['Linear reports an error', (save) => save.resolve({ ok: false, error: 'Login expired' })]
]

function holdNextSave(): (fail: SaveFailure) => Promise<void> {
  const save = Promise.withResolvers<{ ok: boolean; error?: string }>()
  linearUpdateIssue.mockReturnValueOnce(save.promise)
  return (fail) => act(async () => fail(save))
}

function IssueEditor(): React.JSX.Element {
  const [issue, setIssue] = useState(savedIssue)
  return (
    <TooltipProvider>
      <h1>{issue.title}</h1>
      <LinearIssueTextEditor
        issue={issue}
        onIssueChange={(patch) => setIssue((current) => ({ ...current, ...patch }))}
      />
    </TooltipProvider>
  )
}

async function renderIssueEditor(): Promise<{
  title: HTMLTextAreaElement
  description: HTMLElement
  editor: Editor
}> {
  render(<IssueEditor />)
  const description = await screen.findByLabelText<TiptapEditorHTMLElement>('Issue description')
  if (!description.editor) {
    throw new Error('Expected the description editor to be mounted')
  }
  return {
    title: screen.getByLabelText<HTMLTextAreaElement>('Issue title'),
    description,
    editor: description.editor
  }
}

function typeInDescription(editor: Editor, text: string): void {
  act(() => {
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, text)
  })
}

it.each(failures)('keeps the typed title for another save when %s', async (_name, fail) => {
  const { title } = await renderIssueEditor()
  const failSave = holdNextSave()

  fireEvent.change(title, { target: { value: 'New title' } })
  fireEvent.blur(title)
  expect(screen.getByRole('heading').textContent).toBe('New title')
  await failSave(fail)

  expect(screen.getByRole('heading').textContent).toBe('Old title')
  expect(title.value).toBe('New title')

  await act(async () => void fireEvent.blur(title))
  expect(linearUpdateIssue.mock.calls.map((call) => call[2])).toEqual([
    { title: 'New title' },
    { title: 'New title' }
  ])
})

it.each(failures)('leaves the typed description and cursor alone when %s', async (_name, fail) => {
  const { description, editor } = await renderIssueEditor()
  const failSave = holdNextSave()

  typeInDescription(editor, ' typed')
  act(() => void editor.commands.setTextSelection(3))
  fireEvent.blur(description)
  expect(editor.isEditable).toBe(false)
  await failSave(fail)

  expect(editor.isEditable).toBe(true)
  expect(editor.getMarkdown()).toBe('Old text typed')
  expect(editor.state.selection.from).toBe(3)

  await act(async () => void fireEvent.blur(description))
  expect(linearUpdateIssue.mock.calls.map((call) => call[2])).toEqual([
    { description: 'Old text typed' },
    { description: 'Old text typed' }
  ])
})

it('keeps both typed fields when overlapping saves fail in order', async () => {
  const { title, description, editor } = await renderIssueEditor()
  const failTitleSave = holdNextSave()
  const failDescriptionSave = holdNextSave()

  fireEvent.change(title, { target: { value: 'New title' } })
  fireEvent.blur(title)
  typeInDescription(editor, ' typed')
  fireEvent.blur(description)
  await failTitleSave((save) => save.reject(new Error('Request timed out')))
  await failDescriptionSave((save) => save.reject(new Error('Request timed out')))

  expect(title.value).toBe('New title')
  expect(editor.getMarkdown()).toBe('Old text typed')
})

// @vitest-environment happy-dom

import type * as TiptapReact from '@tiptap/react'
import type { Editor, UseEditorOptions } from '@tiptap/react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { GitHubMarkdownComposer } from './GitHubMarkdownComposer'

const mounted = vi.hoisted((): { editor: Editor | null } => ({ editor: null }))

vi.mock('@tiptap/react', async (importOriginal) => {
  const actual = await importOriginal<typeof TiptapReact>()
  return {
    ...actual,
    useEditor: (options: UseEditorOptions) => {
      mounted.editor = actual.useEditor(options)
      return mounted.editor
    }
  }
})

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: { settings: null }) => unknown) => selector({ settings: null })
}))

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

it.each(['', 'Seed body'])(
  'reports edits but not locking or unlocking the composer: %j',
  async (value) => {
    const onChange = vi.fn()
    const composer = (disabled: boolean): React.JSX.Element => (
      <TooltipProvider>
        <GitHubMarkdownComposer
          value={value}
          onChange={onChange}
          placeholder="Description"
          disabled={disabled}
        />
      </TooltipProvider>
    )
    const view = render(composer(false))
    // Why: the composer ignores updates until the editor's delayed create event.
    await waitFor(() => expect(mounted.editor?.isInitialized).toBe(true))

    view.rerender(composer(true))
    expect(mounted.editor?.isEditable).toBe(false)
    view.rerender(composer(false))
    expect(mounted.editor?.isEditable).toBe(true)
    expect(onChange).not.toHaveBeenCalled()

    act(() => {
      mounted.editor?.commands.insertContent('Typed ')
    })
    expect(onChange).toHaveBeenCalledWith(expect.stringContaining('Typed'))
  }
)

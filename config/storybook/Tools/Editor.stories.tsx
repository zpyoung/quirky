import type { Meta, StoryObj } from '@storybook/react-vite'
import { Suspense, useState } from 'react'
import { expect, waitFor } from 'storybook/test'
import { EditorContent } from '@/components/editor/EditorContent'
import EditorViewToggle from '@/components/editor/EditorViewToggle'
import { EditorCommandOwnerContext } from '@/components/editor/editor-command-owner-context'
import { monaco } from '@/lib/monaco-setup'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  localText,
  storyEditorProps,
  storyFile,
  storyPath,
  useEditorStoryCleanup
} from './editor-data'

type Args = {
  scenario:
    | 'edit'
    | 'changes'
    | 'unchanged'
    | 'readOnly'
    | 'empty'
    | 'loading'
    | 'failed'
    | 'denied'
}
const cleanSource = 'northstar\nrelease-channel: staging\nverify-smoke-checks'
const changedSource = cleanSource.replace('staging', 'preview')

function findCodeEditor(surface: HTMLElement): monaco.editor.ICodeEditor {
  const editor = monaco.editor.getEditors().find((item) => item.getDomNode()?.contains(surface))
  if (!editor) {
    throw new Error('The file did not render its Monaco editing surface.')
  }
  return editor
}

function typeInMonaco(editor: monaco.editor.ICodeEditor, text: string): void {
  // Synthetic browser keystrokes cannot insert text through Monaco's native EditContext.
  editor.trigger('keyboard', 'type', { text })
}

function FileEditor({
  scenario,
  environment
}: Args & { environment: StoryEnvironment }): React.JSX.Element {
  const [isChangesMode, setChangesMode] = useState(
    scenario === 'changes' || scenario === 'unchanged'
  )
  const [draft, setDraft] = useState<string>()
  const [recovered, setRecovered] = useState(false)
  const file = {
    ...storyFile(storyPath(`${scenario}-release.conf`, environment), 'plaintext'),
    readOnly: scenario === 'readOnly' || scenario === 'denied'
  }
  useEditorStoryCleanup(file)
  const source = scenario === 'empty' ? '' : scenario === 'unchanged' ? cleanSource : changedSource
  const unavailable = !recovered && (scenario === 'failed' || scenario === 'denied')
  const content =
    scenario === 'loading'
      ? undefined
      : {
          ...localText(source),
          ...(unavailable && {
            loadError:
              scenario === 'denied'
                ? 'Permission denied for this file.'
                : 'The file could not be read.'
          })
        }
  const hasModes = content !== undefined && !unavailable && !file.readOnly
  return (
    <div className="flex h-[560px] flex-col overflow-hidden rounded-md border bg-background">
      {hasModes && (
        <div className="flex justify-end border-b px-3 py-2">
          <EditorViewToggle
            value={isChangesMode ? 'changes' : 'edit'}
            modes={['edit', 'changes']}
            onChange={(next) => setChangesMode(next === 'changes')}
          />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <EditorCommandOwnerContext.Provider value>
          <Suspense fallback={null}>
            <EditorContent
              {...storyEditorProps(file, content)}
              isChangesMode={isChangesMode}
              diffContents={{
                [file.id]: {
                  kind: 'text',
                  originalContent: cleanSource,
                  modifiedContent: source,
                  originalIsBinary: false,
                  modifiedIsBinary: false
                }
              }}
              editBuffers={draft === undefined ? {} : { [file.id]: draft }}
              handleContentChange={setDraft}
              reloadContent={() => setRecovered(scenario === 'failed')}
            />
          </Suspense>
        </EditorCommandOwnerContext.Provider>
      </div>
    </div>
  )
}

const meta: Meta<Args> = {
  title: 'Tools/Editor',
  render: ({ scenario }, { globals }) => (
    <FileEditor key={scenario} scenario={scenario} environment={storyEnvironment(globals)} />
  )
}
export default meta
type Story = StoryObj<Args>

export const Editing: Story = {
  args: { scenario: 'edit' },
  play: async ({ canvas, userEvent }) => {
    const line = await canvas.findByText('northstar', { selector: '.view-line span' })
    const editor = findCodeEditor(line)
    await userEvent.click(line)
    editor.setPosition({ lineNumber: 1, column: 'northstar'.length + 1 })
    typeInMonaco(editor, '-local')
    await waitFor(async () => {
      await expect(
        canvas.getByText('northstar-local', { selector: '.view-line span' })
      ).toBeVisible()
    })
    for (const _ of '-local') {
      editor.trigger('keyboard', 'deleteLeft', {})
    }
    await waitFor(async () => {
      await expect(canvas.getByText('northstar', { selector: '.view-line span' })).toBeVisible()
    })
  }
}

export const Changes: Story = {
  args: { scenario: 'changes' },
  play: async ({ canvasElement, canvas, userEvent }) => {
    await waitFor(async () => {
      const editor = canvasElement.querySelector('.monaco-diff-editor')
      await expect(editor).toHaveTextContent(/release-channel:\s*staging/)
      await expect(editor).toHaveTextContent(/release-channel:\s*preview/)
      await expect(editor?.querySelector('.gutter.monaco-editor')).toBeInTheDocument()
    })
    await userEvent.click(canvas.getByRole('radio', { name: 'Edit' }))
    await expect(
      await canvas.findByText('northstar', { selector: '.view-line span' })
    ).toBeVisible()
    await expect(canvasElement.querySelector('.monaco-diff-editor')).not.toBeInTheDocument()
  }
}

export const NoChanges: Story = {
  args: { scenario: 'unchanged' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No uncommitted changes.')).toBeVisible()
  }
}

export const ReadOnly: Story = {
  args: { scenario: 'readOnly' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const line = await canvas.findByText('northstar', { selector: '.view-line span' })
    const editor = findCodeEditor(line)
    await userEvent.click(line)
    editor.setPosition({ lineNumber: 1, column: 'northstar'.length + 1 })
    typeInMonaco(editor, '-local')
    await waitFor(async () => {
      const firstLine = canvasElement.querySelector('.view-line')
      await expect(firstLine).toBeVisible()
      await expect(firstLine).toHaveTextContent(/^northstar$/)
      await expect(canvas.queryByText('northstar-local')).not.toBeInTheDocument()
    })
  }
}

export const EmptyFile: Story = {
  args: { scenario: 'empty' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await waitFor(async () => {
      await expect(canvas.getByText('1', { selector: '.line-numbers' })).toBeVisible()
    })
    const surface = canvasElement.querySelector<HTMLElement>('.view-line')
    if (!surface) {
      throw new Error('The empty file did not render its editing surface.')
    }
    const editor = findCodeEditor(surface)
    await userEvent.click(surface)
    editor.setPosition({ lineNumber: 1, column: 1 })
    typeInMonaco(editor, 'release-notes')
    await waitFor(async () => {
      await expect(canvas.getByText('release-notes', { selector: '.view-line span' })).toBeVisible()
    })
  }
}

export const LoadingFile: Story = {
  args: { scenario: 'loading' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Loading...')).toBeVisible()
  }
}

export const FailedFileLoad: Story = {
  args: { scenario: 'failed' },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('Unable to load file')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(
      await canvas.findByText('northstar', { selector: '.view-line span' })
    ).toBeVisible()
    await expect(canvas.queryByText('Unable to load file')).not.toBeInTheDocument()
  }
}

export const FileAccessDenied: Story = {
  args: { scenario: 'denied' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Permission denied for this file.')).toBeVisible()
  }
}

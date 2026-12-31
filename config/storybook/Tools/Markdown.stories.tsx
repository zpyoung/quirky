import type { Meta, StoryObj } from '@storybook/react-vite'
import { Suspense, useEffect, useState } from 'react'
import { expect, fireEvent, waitFor, within } from 'storybook/test'
import { EditorContent } from '@/components/editor/EditorContent'
import EditorViewToggle from '@/components/editor/EditorViewToggle'
import { EditorCommandOwnerContext } from '@/components/editor/editor-command-owner-context'
import { EditorPanelActionsMenu } from '@/components/editor/EditorPanelActionsMenu'
import { getMarkdownRenderMode } from '@/components/editor/markdown-render-mode'
import { getMarkdownRichModeUnsupportedMessage } from '@/components/editor/markdown-rich-mode'
import '@/lib/monaco-setup'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  installEditorStoryApi,
  localText,
  markdownDocument,
  storyEditorProps,
  storyFile,
  storyPath,
  useEditorStoryCleanup
} from './editor-data'

type Args = {
  scenario:
    | 'rich'
    | 'source'
    | 'preview'
    | 'previewTab'
    | 'search'
    | 'outline'
    | 'frontMatter'
    | 'unsupported'
    | 'empty'
}
const modes: MarkdownViewMode[] = ['source', 'rich', 'preview']
const unsupportedSource =
  '# Release handbook\n\nReview the deployment checklist.[^release]\n\n[^release]: The staging build is the approval artifact.'
const frontMatterSource = `---\nrelease: northstar\nstatus: ready\n---\n\n${markdownDocument}`

function dispatchFindShortcut(target: Element): void {
  const mac = getShortcutPlatform() === 'darwin'
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'f',
      code: 'KeyF',
      metaKey: mac,
      ctrlKey: !mac
    })
  )
}

function MarkdownPane({
  scenario,
  environment
}: Args & { environment: StoryEnvironment }): React.JSX.Element {
  const [view, setView] = useState<MarkdownViewMode>(
    scenario === 'source'
      ? 'source'
      : scenario === 'preview' || scenario === 'previewTab'
        ? 'preview'
        : 'rich'
  )
  const [content, setContent] = useState(() => {
    switch (scenario) {
      case 'empty':
        return ''
      case 'unsupported':
        return unsupportedSource
      case 'frontMatter':
        return frontMatterSource
      default:
        return markdownDocument
    }
  })
  const [outline, setOutline] = useState(scenario === 'outline')
  const [frontMatterVisible, setFrontMatterVisible] = useState(scenario === 'frontMatter')
  const [wordWrap, setWordWrap] = useState(true)
  const [ready, setReady] = useState(false)
  const richModeUnsupportedMessage = getMarkdownRichModeUnsupportedMessage(content)
  const file = {
    ...storyFile(storyPath(`${scenario}-handbook.md`, environment), 'markdown'),
    mode: scenario === 'previewTab' ? 'markdown-preview' : 'edit'
  } satisfies OpenFile
  useEditorStoryCleanup(file)

  useEffect(() => {
    const restore = installEditorStoryApi({
      ui: {
        setMarkdownEditorFocused: () => {},
        setRichMarkdownContextMenuTarget: () => {}
      }
    })
    setReady(true)
    return restore
  }, [])

  return (
    <div className="flex h-[650px] flex-col overflow-hidden rounded-md border bg-background">
      {scenario !== 'previewTab' && (
        <div className="flex justify-end gap-2 border-b px-3 py-2">
          <EditorViewToggle
            value={view}
            modes={modes}
            onChange={(next) => {
              if (next !== 'edit' && next !== 'changes') {
                setView(next)
              }
            }}
          />
          {scenario === 'frontMatter' && (
            <EditorPanelActionsMenu
              isDiffSurface={false}
              diffWordWrap={false}
              diffShowWhitespace={false}
              editorWordWrap={wordWrap}
              shouldShowMarkdownExportAction={view === 'source'}
              canExportMarkdownToPdf={false}
              canShowMarkdownFrontmatterToggle={view !== 'source'}
              markdownFrontmatterVisible={frontMatterVisible}
              onToggleDiffWordWrap={() => {}}
              onToggleDiffWhitespace={() => {}}
              onToggleEditorWordWrap={() => setWordWrap((visible) => !visible)}
              onToggleMarkdownFrontmatter={() => setFrontMatterVisible((visible) => !visible)}
              onExportMarkdownToPdf={() => {}}
            />
          )}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        {ready && (
          <EditorCommandOwnerContext.Provider value>
            <Suspense fallback={null}>
              <EditorContent
                {...storyEditorProps(file, localText(content))}
                mdViewMode={view}
                inlineMarkdownRenderState={{
                  renderMode: getMarkdownRenderMode({
                    viewMode: view,
                    exceedsRichModeSizeLimit: false,
                    hasRichModeUnsupportedContent: richModeUnsupportedMessage !== null
                  }),
                  richModeUnsupportedMessage
                }}
                handleContentChange={setContent}
                showMarkdownTableOfContents={outline}
                showMarkdownFrontmatter={frontMatterVisible}
                onCloseMarkdownTableOfContents={() => setOutline(false)}
              />
            </Suspense>
          </EditorCommandOwnerContext.Provider>
        )}
      </div>
    </div>
  )
}

const meta: Meta<Args> = {
  title: 'Tools/Markdown',
  render: ({ scenario }, { globals }) => (
    <MarkdownPane key={scenario} scenario={scenario} environment={storyEnvironment(globals)} />
  )
}
export default meta
type Story = StoryObj<Args>

export const RichEditingAndToolbar: Story = {
  args: { scenario: 'rich' },
  play: async ({ canvas, userEvent }) => {
    const paragraph = await canvas.findByText(
      'The deployment checklist is shared by the release team.'
    )
    await userEvent.click(paragraph)
    const text = paragraph.firstChild
    const selection = paragraph.ownerDocument.getSelection()
    if (!(text instanceof Text) || !selection) {
      throw new Error('The Markdown paragraph did not expose selectable text.')
    }
    // Synthetic End/Shift+ArrowLeft do not support nested contenteditable text.
    selection.setBaseAndExtent(text, text.length - 'team.'.length, text, text.length)
    await fireEvent(paragraph.ownerDocument, new Event('selectionchange'))
    await userEvent.click(canvas.getByRole('button', { name: 'Bold' }))
    await waitFor(async () => {
      await expect(canvas.getByText('team.', { selector: 'strong' })).toBeVisible()
    })
  }
}

export const Source: Story = {
  args: { scenario: 'source' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await waitFor(
      async () => {
        const lines = canvasElement.querySelector('.view-lines')
        await expect(lines).toHaveTextContent(/#\s*Release handbook/)
      },
      { timeout: 5_000 }
    )
    await userEvent.click(canvas.getByRole('radio', { name: 'Preview' }))
    await expect(await canvas.findByRole('heading', { name: 'Release handbook' })).toBeVisible()
  }
}

export const Preview: Story = {
  args: { scenario: 'preview' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Release handbook' })).toBeVisible()
    await expect(canvas.getByRole('cell', { name: 'Scheduled' })).toBeVisible()
  }
}

export const PreviewTab: Story = {
  args: { scenario: 'previewTab' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Verify the rollout' })).toBeVisible()
    await expect(canvas.queryByRole('radio', { name: 'Rich Editor' })).not.toBeInTheDocument()
  }
}

export const SearchAndReset: Story = {
  args: { scenario: 'search' },
  play: async ({ canvas, userEvent }) => {
    const paragraphText = 'The deployment checklist is shared by the release team.'
    const paragraph = await canvas.findByText(paragraphText)
    await userEvent.click(paragraph)
    dispatchFindShortcut(paragraph)

    const searchName = 'Find in rich markdown editor'
    const search = await canvas.findByRole('textbox', { name: searchName })
    const query = 'deployment checklist'
    search.focus()
    // Deliver the full query to the controlled input even if the runner changes iframe focus.
    await fireEvent.input(search, { target: { value: query } })
    await expect(search).toHaveValue(query)
    // Results are debounced; wait for the complete query before navigating.
    await expect(await canvas.findByText('1/2')).toBeVisible()
    await fireEvent.keyDown(search, { key: 'Enter', code: 'Enter' })
    await expect(await canvas.findByText('2/2')).toBeVisible()
    await fireEvent.keyDown(search, { key: 'Escape', code: 'Escape' })
    await waitFor(async () => {
      await expect(search).not.toBeInTheDocument()
    })

    const resetParagraph = canvas.getByText(paragraphText)
    await userEvent.click(resetParagraph)
    dispatchFindShortcut(resetParagraph)
    await expect(await canvas.findByRole('textbox', { name: searchName })).toHaveValue('')
    await expect(await canvas.findByText('0/0')).toBeVisible()
  }
}

export const TableOfContents: Story = {
  args: { scenario: 'outline' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByLabelText('Table of contents')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Verify the rollout' })).toBeVisible()
  }
}

export const FrontMatterToolbar: Story = {
  // The interaction hides the front matter the preview is meant to show.
  tags: ['snapshot-initial'],
  args: { scenario: 'frontMatter' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(await canvas.findByText(/release: northstar/)).toBeVisible()
    const moreActions = canvas.getByRole('button', { name: 'More actions' })
    await userEvent.click(moreActions)
    const body = within(canvasElement.ownerDocument.body)
    const frontMatter = await waitFor(async () => {
      const item = within(body.getByRole('menu')).getByRole('menuitemcheckbox', {
        name: 'Front Matter'
      })
      await expect(item).toBeVisible()
      return item
    })
    await expect(frontMatter).toBeChecked()
    await userEvent.click(frontMatter)
    await waitFor(async () => {
      await expect(body.queryByRole('menu')).not.toBeInTheDocument()
      await expect(canvas.queryByText(/release: northstar/)).not.toBeInTheDocument()
    })
    await expect(canvas.getByRole('heading', { name: 'Release handbook' })).toBeVisible()
  }
}

export const UnsupportedRichSyntax: Story = {
  args: { scenario: 'unsupported' },
  play: async ({ canvas }) => {
    // The classifier matches populated footnote definitions as reference-style links first.
    await expect(
      await canvas.findByText(
        'Editable only in code mode because this file contains reference-style links.'
      )
    ).toBeVisible()
    await expect(canvas.getByRole('heading', { name: 'Release handbook' })).toBeVisible()
  }
}

export const EmptyDraft: Story = {
  args: { scenario: 'empty' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(await canvas.findByRole('button', { name: 'Bold' })).toBeVisible()
    const paragraph = await waitFor(async () => {
      const current = canvasElement.querySelector<HTMLElement>('.tiptap[contenteditable="true"] p')
      if (!current) {
        throw new Error('The empty Markdown document did not render its editing surface.')
      }
      await expect(current).toBeVisible()
      return current
    })
    await userEvent.click(paragraph)
    // fireEvent.paste clones DataTransfer's own properties, losing its native clipboard data.
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'Release draft')
    await fireEvent(
      paragraph,
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    )
    await expect(await canvas.findByText('Release draft')).toBeVisible()
  }
}

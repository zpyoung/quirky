import { useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, DragEvent } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { useAppStore } from '@/store'
import BrowserFind from '@/components/browser-pane/assemble-chrome/BrowserFind'
import { BrowserPageChromeHeader } from '@/components/browser-pane/assemble-chrome/browser-page-chrome-header'
import BrowserPane from '@/components/browser-pane/BrowserPane'
import { BrowserPageAnnotationTray } from '@/components/browser-pane/annotate/browser-page-annotation-tray'
import {
  createFindTarget,
  historyEntry,
  installStoryApi,
  pageAnnotation,
  pageId,
  pageUrl,
  worktreeId
} from './browser-data'

type HeaderProps = ComponentProps<typeof BrowserPageChromeHeader>
const page: HeaderProps['browserTab'] = {
  id: pageId,
  workspaceId: 'storybook-browser',
  worktreeId,
  url: pageUrl,
  title: 'Atlas overview',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  faviconUrl: null,
  loadError: null,
  createdAt: 1_800_000_000_000
}

function Chrome({ loading = false, blank = false, startFind = false, suggestions = false }) {
  const address = blank ? '' : pageUrl
  const [value, setValue] = useState(address)
  const [committed, setCommitted] = useState(address)
  const [findOpen, setFindOpen] = useState(startFind)
  const [reloadMenuOpen, setReloadMenuOpen] = useState(false)
  const [intent, setIntent] = useState<HeaderProps['elementTools']['activeIntent']>(null)
  const [drawing, setDrawing] = useState(false)
  const [notice, setNotice] = useState<HeaderProps['resourceNotice']>(null)
  const [findTarget] = useState(createFindTarget)
  const findRef = useRef(findTarget)
  const chromeHeaderRef = useRef<HTMLDivElement>(null)
  const webviewRef = useRef<Electron.WebviewTag>(null)
  const addressBarInputRef = useRef<HTMLInputElement>(null)
  const dismissAddressBarSuggestionsRef = useRef<(() => void) | null>(null)
  const handleInternalFileDragOverRef = useRef<(event: DragEvent<HTMLDivElement>) => void>(() => {})
  const handleInternalFileDropRef = useRef<(event: DragEvent<HTMLDivElement>) => void>(() => {})
  useLayoutEffect(
    () =>
      installStoryApi('browser', {
        sessionListProfiles: async () => [
          {
            id: 'default',
            scope: 'default',
            partition: 'persist:storybook-browser',
            label: 'Default',
            source: null
          }
        ],
        sessionDetectBrowsers: async () => [],
        openDevTools: async () => false
      }),
    []
  )
  useLayoutEffect(() => {
    if (!suggestions) {
      return
    }
    const { browserUrlHistory } = useAppStore.getState()
    useAppStore.setState({ browserUrlHistory: [historyEntry] })
    return () => useAppStore.setState({ browserUrlHistory })
  }, [suggestions])
  const navigate = (url: string) => {
    setCommitted(url)
    setValue(url)
  }
  return (
    <div className="relative h-72 w-full border border-border bg-background">
      <BrowserPageChromeHeader
        chromeHeaderRef={chromeHeaderRef}
        browserTab={{ ...page, url: committed, loading }}
        workspaceId="storybook-browser"
        worktreeId={worktreeId}
        sessionProfileId={null}
        isActive={false}
        webviewRef={webviewRef}
        addressBarInputRef={addressBarInputRef}
        dismissAddressBarSuggestionsRef={dismissAddressBarSuggestionsRef}
        reload={{
          reloadMenuOpen,
          setReloadMenuOpen,
          reloadButtonLabel: loading ? 'Stop loading' : 'Reload',
          reloadButtonLabelKind: loading ? 'stop' : 'reload',
          reloadShortcut: '⌘R',
          hardReloadShortcut: '⇧⌘R',
          runReloadTrigger: () => setReloadMenuOpen(false),
          reloadWebviewOrRecoverGuest: () => setValue(committed)
        }}
        nav={{
          addressBarValue: value,
          setAddressBarValue: setValue,
          submitAddressBar: () => navigate(value),
          navigateToUrl: navigate,
          visibleDownloads: [],
          handleOpenDownloadedFile: async () => {},
          handleShowDownloadedFile: async () => {},
          dismissBrowserDownload: () => {},
          handleInternalFileDragOverRef,
          handleInternalFileDropRef
        }}
        elementTools={{
          activeIntent: intent,
          onStartIntent: (next) => setIntent((current) => (current === next ? null : next)),
          disabled: blank,
          grabShortcutLabel: '⇧⌘G',
          annotationCount: 0
        }}
        notes={{ onCopyAll: () => {}, onClear: () => {} }}
        markup={{
          active: drawing,
          disabled: blank,
          canShowDiscoveryHint: false,
          onToggle: () => setDrawing((current) => !current)
        }}
        onOpenFind={() => setFindOpen(true)}
        currentBrowserUrl={committed}
        externalUrl={null}
        isBlankTab={blank}
        resourceNotice={notice}
        setResourceNotice={(text) => setNotice(text === null ? null : { kind: 'text', text })}
        extensionPanelSlot={null}
      />
      <BrowserFind
        browserPageId={pageId}
        isOpen={findOpen}
        onClose={() => setFindOpen(false)}
        webviewRef={findRef}
      />
    </div>
  )
}

function AnnotationTray() {
  const [annotations, setAnnotations] = useState([pageAnnotation])
  const [copied, setCopied] = useState(false)
  const [includeDetails, setIncludeDetails] = useState(true)
  return (
    <div className="relative h-96 bg-muted">
      {annotations.length ? (
        <BrowserPageAnnotationTray
          browserAnnotations={annotations}
          currentUrl={pageUrl}
          annotationTraySendOpen={false}
          handleAnnotationTraySendOpenChange={() => {}}
          worktreeId={worktreeId}
          activeGroupId={undefined}
          browserAnnotationsPrompt={annotations.map((note) => note.comment).join('\n')}
          includePageDetails={includeDetails}
          handleIncludePageDetailsChange={setIncludeDetails}
          handleBrowserAnnotationsSentToAgent={() => setAnnotations([])}
          handleBrowserAnnotationsHandedOff={() => {}}
          handleCopyBrowserAnnotations={() => setCopied(true)}
          browserAnnotationsCopied={copied}
          handleClearBrowserAnnotations={() => setAnnotations([])}
          handleDeleteBrowserAnnotation={(id) =>
            setAnnotations((current) => current.filter((note) => note.id !== id))
          }
          handleUpdateBrowserAnnotation={(id, comment, intent, imagePaths) => {
            setAnnotations((current) =>
              current.map((note) =>
                note.id === id ? { ...note, comment, intent, imagePaths } : note
              )
            )
          }}
        />
      ) : null}
    </div>
  )
}

const meta = { title: 'Tools/Browser', parameters: { layout: 'fullscreen' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const PageHeader: Story = {
  render: () => <Chrome />,
  async play({ canvas }) {
    await expect(canvas.getByRole('combobox', { name: 'Search or enter URL' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Reload' })).toBeVisible()
  }
}

export const LoadingPage: Story = {
  render: () => <Chrome loading />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Stop loading' })).toBeVisible()
  }
}

export const BlankAddress: Story = {
  render: () => <Chrome blank />,
  async play({ canvas }) {
    await expect(canvas.getByRole('combobox', { name: 'Search or enter URL' })).toHaveValue('')
  }
}

export const AddressSuggestions: Story = {
  render: () => <Chrome blank suggestions />,
  async play({ canvas, canvasElement, userEvent }) {
    const address = canvas.getByRole('combobox', { name: 'Search or enter URL' })
    await userEvent.type(address, 'atlas')
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByText('Atlas overview')).toBeVisible()
    await userEvent.keyboard('{Escape}{Escape}')
    await expect(address).toHaveAttribute('aria-expanded', 'false')
  }
}

export const FindMatches: Story = {
  render: () => <Chrome startFind />,
  async play({ canvas, userEvent }) {
    const find = canvas.getByPlaceholderText('Find in page...')
    await userEvent.type(find, 'atlas')
    await expect(await canvas.findByText('1 of 3')).toBeVisible()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByText('2 of 3')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect(find).not.toBeInTheDocument()
  }
}

export const FindNoMatches: Story = {
  render: () => <Chrome startFind />,
  async play({ canvas, userEvent }) {
    await userEvent.type(canvas.getByPlaceholderText('Find in page...'), 'missing')
    await expect(await canvas.findByText('No matches')).toBeVisible()
  }
}

export const Annotate: Story = {
  render: () => <Chrome />,
  async play({ canvas, userEvent }) {
    const annotate = canvas.getByRole('button', { name: 'Annotate page element' })
    await userEvent.click(annotate)
    await expect(annotate).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(annotate)
    await expect(annotate).toHaveAttribute('aria-pressed', 'false')
  }
}

export const SavedAnnotation: Story = {
  render: () => <AnnotationTray />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(pageAnnotation.comment)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Edit annotation 1' }))
    const comment = canvas.getByRole('textbox', { name: 'Annotation comment' })
    await userEvent.clear(comment)
    await userEvent.type(comment, 'Rename this section to Setup.')
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }))
    await expect(canvas.getByText('Rename this section to Setup.')).toBeVisible()
  }
}

export const NoPage: Story = {
  render: () => (
    <section aria-label="Browser workspace" className="h-72 border border-border bg-background">
      <BrowserPane
        browserTab={{
          ...page,
          id: 'storybook-empty-browser',
          worktreeId,
          url: '',
          title: '',
          pageIds: []
        }}
        isActive={false}
      />
    </section>
  ),
  async play({ canvas }) {
    const workspace = canvas.getByRole('region', { name: 'Browser workspace' })
    await expect(workspace).toBeVisible()
    await expect(within(workspace).queryByRole('combobox')).not.toBeInTheDocument()
  }
}

import { DndContext, useSensor, useSensors } from '@dnd-kit/core'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import type { BrowserTab } from '../../../src/shared/browser-workspace-types'
import { TabDragPointerSensor } from '@/components/tab-group/tab-drag-pointer-sensor'
import { TAB_DRAG_ACTIVATION_DISTANCE_PX } from '@/components/tab-group/useTabDragSplit'
import TabBar from '@/components/tab-bar/TabBar'
import RecentTabSwitcher from '@/components/tab-bar/RecentTabSwitcher'
import { storyEnvironment } from '../environment'
import {
  installShellApi,
  makeEditor,
  makeGroup,
  makeTerminal,
  makeUnifiedTerminal,
  primaryGroupId,
  useShellFixture,
  worktreeId
} from './tab-data'

const noop = () => undefined
const subscribe = () => noop
const pointerSensorOptions = {
  activationConstraint: { distance: TAB_DRAG_ACTIVATION_DISTANCE_PX }
}

function TabStrip({
  scenario,
  longNames = false
}: {
  scenario:
    | 'mixed'
    | 'overflow'
    | 'empty'
    | 'creation'
    | 'search-create'
    | 'terminal-only'
    | 'read-only'
    | 'recents'
  longNames?: boolean
}) {
  const [tabs, setTabs] = useState(() => {
    if (
      scenario === 'empty' ||
      scenario === 'creation' ||
      scenario === 'search-create' ||
      scenario === 'terminal-only'
    ) {
      return []
    }
    return scenario === 'overflow'
      ? Array.from({ length: 12 }, (_, index) => makeTerminal(index, `Build output ${index + 1}`))
      : [
          makeTerminal(0, 'Dev server'),
          makeTerminal(1, longNames ? 'Release · packaging and integration checks' : 'Git')
        ]
  })
  const [files, setFiles] = useState(() =>
    scenario === 'mixed' ? [makeEditor('notes.md', true)] : []
  )
  const [browsers, setBrowsers] = useState<BrowserTab[]>([])
  const [activeId, setActiveId] = useState(tabs[0]?.id ?? null)
  const [expandedPaneByTabId, setExpanded] = useState<Record<string, boolean>>({})
  const [canOpenEntry, setCanOpenEntry] = useState(false)
  const pointerSensor = useSensor(TabDragPointerSensor, pointerSensorOptions)
  const sensors = useSensors(pointerSensor)
  const ready = useShellFixture(
    () => {
      const unified = tabs.map((tab, index) => ({
        ...makeUnifiedTerminal(tab),
        isPinned: scenario === 'mixed' && index === 0
      }))
      return {
        unifiedTabsByWorktree: { [worktreeId]: unified },
        tabsByWorktree: { [worktreeId]: tabs },
        groupsByWorktree: { [worktreeId]: [makeGroup(primaryGroupId, unified)] },
        activeGroupIdByWorktree: { [worktreeId]: primaryGroupId },
        activeView: 'terminal',
        activeWorktreeId: worktreeId,
        activeTabId: activeId,
        activeTabType: 'terminal',
        openFiles: files
      }
    },
    scenario === 'recents'
      ? () => installShellApi({ ui: { onCtrlTabKeyDown: subscribe, onCtrlTabKeyUp: subscribe } })
      : undefined
  )
  if (!ready) {
    return null
  }
  const addFile = (name: string) => {
    const file = makeEditor(name)
    setFiles((previous) => [...previous.filter((entry) => entry.id !== file.id), file])
    setActiveId(file.tabId)
  }
  const addTerminal = () => {
    const tab = makeTerminal(tabs.length, `Terminal ${tabs.length + 1}`)
    setTabs((previous) => [...previous, tab])
    setActiveId(tab.id)
  }
  const addBrowser = () => {
    const browser: BrowserTab = {
      id: `storybook-browser-${browsers.length + 1}`,
      title: `Browser ${browsers.length + 1}`,
      worktreeId,
      url: 'about:blank',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: browsers.length
    }
    setBrowsers((previous) => [...previous, browser])
    setActiveId(browser.id)
  }
  const activeFile = files.find((file) => file.tabId === activeId)
  const activeBrowser = browsers.find((browser) => browser.id === activeId)
  return (
    <div className="min-h-80 bg-background p-5 text-foreground">
      <div
        className={`@container/tab-strip h-8 rounded border border-border bg-card ${scenario === 'overflow' ? 'w-[min(28rem,100%)]' : 'max-w-4xl'}`}
      >
        <DndContext sensors={sensors}>
          <TabBar
            worktreeId={worktreeId}
            groupId={primaryGroupId}
            tabs={tabs}
            editorFiles={files}
            browserTabs={browsers}
            activeTabId={activeId}
            activeFileId={activeFile?.tabId}
            activeBrowserTabId={activeBrowser?.id}
            activeTabType={activeFile ? 'editor' : activeBrowser ? 'browser' : 'terminal'}
            creationDisabled={scenario === 'read-only'}
            terminalOnly={scenario === 'terminal-only'}
            expandedPaneByTabId={expandedPaneByTabId}
            showAgentLaunchItems={false}
            onActivate={setActiveId}
            onClose={(id) => setTabs((previous) => previous.filter((tab) => tab.id !== id))}
            onCloseOthers={(id) => setTabs((previous) => previous.filter((tab) => tab.id === id))}
            onCloseToRight={(id) =>
              setTabs((previous) =>
                previous.slice(0, previous.findIndex((tab) => tab.id === id) + 1)
              )
            }
            onCloseToLeft={(id) =>
              setTabs((previous) => previous.slice(previous.findIndex((tab) => tab.id === id)))
            }
            onNewTerminalTab={addTerminal}
            onNewBrowserTab={addBrowser}
            onActivateBrowserTab={setActiveId}
            onCloseBrowserTab={(id) =>
              setBrowsers((previous) => previous.filter((tab) => tab.id !== id))
            }
            onNewFileTab={() => addFile('Untitled.md')}
            onOpenEntry={
              scenario === 'search-create'
                ? async ({ classification }) => {
                    if (classification?.kind !== 'explicit-url') {
                      throw new Error('Enter a complete URL.')
                    }
                    if (!canOpenEntry) {
                      setCanOpenEntry(true)
                      throw new Error('The browser tab could not be opened. Try again.')
                    }
                    // The strip receives a browser tab descriptor; no page is opened.
                    addBrowser()
                  }
                : undefined
            }
            onActivateFile={setActiveId}
            onCloseFile={(id) =>
              setFiles((previous) => previous.filter((file) => file.tabId !== id))
            }
            onSetCustomTitle={(id, customTitle) =>
              setTabs((previous) =>
                previous.map((tab) => (tab.id === id ? { ...tab, customTitle } : tab))
              )
            }
            onSetTabColor={(id, color) =>
              setTabs((previous) =>
                previous.map((tab) => (tab.id === id ? { ...tab, color } : tab))
              )
            }
            onTogglePaneExpand={(id) =>
              setExpanded((previous) => ({ ...previous, [id]: !previous[id] }))
            }
          />
        </DndContext>
      </div>
      {scenario === 'recents' ? <RecentTabSwitcher /> : null}
    </div>
  )
}

const meta = { title: 'Shell/Tabs' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const MixedTabs: Story = {
  // The play closes the editor, leaving only terminal tabs.
  tags: ['snapshot-initial'],
  render: (_, { globals }) => (
    <TabStrip scenario="mixed" longNames={storyEnvironment(globals).content === 'longNames'} />
  ),
  async play({ canvas, userEvent }) {
    const notes = await canvas.findByText('notes.md')
    // Focus the preview before pressing so its focus handoff cannot cancel the pointer gesture.
    notes.closest<HTMLElement>('[data-tab-id]')?.focus()
    await userEvent.click(notes)
    await waitFor(() =>
      expect(canvas.getByText('notes.md').closest('[data-tab-id]')).toHaveAttribute(
        'data-active',
        'true'
      )
    )
    const close = canvas.getByRole('button', { name: 'Close tab' })
    await expect(close).toHaveAttribute('data-tab-dirty', 'true')
    // The dirty close button accepts clicks only while its tab is hovered or focused.
    close.focus()
    await userEvent.click(close)
    await waitFor(() => expect(canvas.queryByText('notes.md')).not.toBeInTheDocument())
  }
}

export const PinnedTab: Story = {
  render: () => <TabStrip scenario="mixed" />,
  async play({ canvas }) {
    const terminal = await canvas.findByText('Dev server')
    await expect(terminal.closest('[data-tab-id]')).toHaveAttribute('data-pinned', 'true')
    await expect(
      canvas.queryByRole('button', { name: 'Close tab Dev server' })
    ).not.toBeInTheDocument()
  }
}

export const Overflow: Story = {
  render: () => <TabStrip scenario="overflow" />,
  async play({ canvas, userEvent }) {
    const next = await canvas.findByRole('button', { name: 'Scroll tabs right' })
    await userEvent.click(next)
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Scroll tabs left' })).toBeEnabled()
    )
  }
}

export const EmptyStrip: Story = {
  render: () => <TabStrip scenario="empty" />,
  async play({ canvas, canvasElement }) {
    await expect(await canvas.findByRole('button', { name: 'New tab' })).toBeVisible()
    await expect(canvasElement.querySelector('[data-tab-id]')).not.toBeInTheDocument()
  }
}

export const CreationMenu: Story = {
  render: () => <TabStrip scenario="creation" />,
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = await canvas.findByRole('button', { name: 'New tab' })
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu')
    await userEvent.click(within(menu).getByRole('menuitem', { name: /New Markdown/ }))
    await expect(await canvas.findByText('Untitled.md')).toBeVisible()
  }
}

export const RetryOpenUrl: Story = {
  render: () => <TabStrip scenario="search-create" />,
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = await canvas.findByRole('button', { name: 'New tab' })
    await userEvent.click(trigger)
    const body = within(canvasElement.ownerDocument.body)
    const input = await body.findByRole('combobox')
    await userEvent.type(input, 'https://example.test/docs')
    const entry = await body.findByRole('option', { name: /Open URL.*example\.test\/docs/i })
    await userEvent.click(entry)
    await expect(
      await body.findByText('The browser tab could not be opened. Try again.')
    ).toBeVisible()
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    input.focus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByText('Browser 1')).toBeVisible()
  }
}

export const TerminalOnlyMenu: Story = {
  render: () => <TabStrip scenario="terminal-only" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'New tab' }))
    const menu = within(await within(canvasElement.ownerDocument.body).findByRole('menu'))
    await expect(menu.queryByRole('menuitem', { name: /New Markdown/ })).not.toBeInTheDocument()
    await userEvent.click(menu.getByRole('menuitem', { name: /New Terminal/ }))
    await expect(await canvas.findByText('Terminal 1')).toBeVisible()
  }
}

export const CreationDisabled: Story = {
  render: () => <TabStrip scenario="read-only" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Dev server')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'New tab' })).not.toBeInTheDocument()
  }
}

export const RecentTabs: Story = {
  render: () => <TabStrip scenario="recents" />,
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('Dev server')).toBeVisible()
    await userEvent.keyboard('{Control>}{Tab}')
    const body = within(canvasElement.ownerDocument.body)
    const switcher = await body.findByRole('listbox', { name: 'Switch tabs' })
    await expect(
      within(switcher).getByRole('option', { name: 'Git', selected: true })
    ).toBeVisible()
    await userEvent.keyboard('{Escape}{/Control}')
    await expect(body.queryByRole('listbox', { name: 'Switch tabs' })).not.toBeInTheDocument()
  }
}

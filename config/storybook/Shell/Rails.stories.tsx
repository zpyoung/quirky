import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Plug } from 'lucide-react'
import { AppRailShell } from '@/app-shell/app-rail/AppRailShell'
import { RailWindowBar } from '@/app-shell/app-rail/RailWindowBar'
import { DEFAULT_DOCK_LAYOUT, type RailPageId } from '@/app-shell/app-rail/dock-layout'
import { getBuiltinRailPages, getBuiltinRailTools } from '@/app-shell/app-rail/rail-items'
import PluginsPage from '@/components/rail-page/PluginsPage'
import { RailPageHeader } from '@/components/rail-page/RailPage'
import { storyEnvironment } from '../environment'
import {
  dockWorkspace,
  scopeDockLayout,
  scopeWindowProperty,
  seedWindowState,
  StoryScope,
  workspaceScenario,
  type WorkspaceScenario
} from './window-data'

type RailArgs = {
  workspace?: WorkspaceScenario
  mode: 'standard' | 'overflow' | 'hidden' | 'failed' | 'page'
}

const releasePanel = 'plugin:storybook.release-monitor/health'

function RailWorkspace({ workspace = 'git', mode }: RailArgs) {
  const install = () => {
    const restoreLayout = scopeDockLayout({
      ...DEFAULT_DOCK_LAYOUT,
      hiddenPages: mode === 'hidden' ? ['artifacts'] : [],
      hiddenTools:
        workspace === 'folder'
          ? ['bots']
          : mode === 'failed'
            ? [...DEFAULT_DOCK_LAYOUT.hiddenTools, releasePanel]
            : DEFAULT_DOCK_LAYOUT.hiddenTools
    })
    const restoreState = seedWindowState({
      activeModal: 'none',
      modalData: {},
      needsYouHosts: {},
      runtimeEnvironments: [],
      settings: null,
      worktreeNavHistory: [],
      worktreeNavHistoryIndex: -1
    })
    const restoreBridge = scopeWindowProperty('api', {
      ...window.api,
      ui: {
        ...window.api?.ui,
        popupMenu: () => undefined
      } satisfies Pick<typeof window.api.ui, 'popupMenu'>
    })
    return () => {
      restoreBridge()
      restoreState()
      restoreLayout()
    }
  }
  const [activePage, selectPage] = useState<RailPageId | null>(mode === 'page' ? 'plugins' : null)
  const pages = getBuiltinRailPages()
  const tools = getBuiltinRailTools()
  if (mode === 'failed') {
    tools.push({ id: releasePanel, label: 'Release monitor', icon: Plug, failed: true })
  }
  const page = pages.find(({ id }) => id === activePage)
  const showWorkspace = () => selectPage(null)
  return (
    <StoryScope install={install}>
      <div
        className="flex w-full max-w-[1080px]"
        style={{ height: mode === 'overflow' ? 224 : 640 }}
      >
        <AppRailShell
          workspace={dockWorkspace(workspace)}
          tools={tools}
          pages={pages}
          activePage={activePage}
          pageOpen={page !== undefined}
          onBackToWorkspace={showWorkspace}
          onSelectRailPage={selectPage}
          onOpenToolPage={() => undefined}
          onVisibleToolsChange={() => undefined}
          renderTool={(id) =>
            id === 'worktrees' ? (
              <p className="p-3 text-xs text-muted-foreground">Main checkout</p>
            ) : null
          }
          windowBar={(open, toggleTool) => (
            <RailWindowBar
              pageOpen={page !== undefined}
              returnToWorkspace={showWorkspace}
              needsYouOpen={!page && Object.values(open).includes('needs-you')}
              toggleNeedsYou={() => toggleTool('needs-you')}
            />
          )}
          account={null}
          center={<RailPageHeader title="Orchard workspace" />}
          page={
            page?.id === 'plugins' ? (
              <PluginsPage onClose={showWorkspace} />
            ) : page ? (
              <RailPageHeader title={page.label} />
            ) : null
          }
        />
      </div>
    </StoryScope>
  )
}

const meta = {
  title: 'Shell/Rails',
  component: RailWorkspace,
  args: { mode: 'standard' },
  render: ({ mode, workspace }, { globals }) => {
    const scenario = workspace ?? workspaceScenario(storyEnvironment(globals))
    return <RailWorkspace key={`${scenario}:${mode}`} workspace={scenario} mode={mode} />
  }
} satisfies Meta<typeof RailWorkspace>

export default meta

type Story = StoryObj<typeof meta>

export const GitWorkspace: Story = {
  args: { workspace: 'git' },
  async play({ canvas, userEvent }) {
    const right = await canvas.findByRole('navigation', { name: 'Right stripe' })
    const source = within(right).getByRole('button', { name: 'Source control' })
    await expect(within(right).getByRole('button', { name: 'Checks' })).toBeVisible()
    await userEvent.click(source)
    await expect(source).toHaveAttribute('aria-pressed', 'true')
    await expect(canvas.getByRole('region', { name: 'Source control' })).toBeVisible()
    await userEvent.click(source)
    await expect(source).toHaveAttribute('aria-pressed', 'false')
  }
}

export const FolderWorkspace: Story = {
  args: { workspace: 'folder' },
  async play({ canvas }) {
    const right = await canvas.findByRole('navigation', { name: 'Right stripe' })
    await expect(within(right).getByRole('button', { name: 'Attached worktrees' })).toBeVisible()
    await expect(within(right).getByRole('button', { name: 'PR Checks' })).toBeVisible()
    await expect(within(right).queryByRole('button', { name: 'Checks' })).not.toBeInTheDocument()
  }
}

export const SshWorkspace: Story = {
  args: { workspace: 'ssh' },
  async play({ canvas, userEvent }) {
    const ports = await canvas.findByRole('button', { name: 'Ports' })
    await userEvent.click(ports)
    await expect(canvas.getByRole('region', { name: 'Ports' })).toBeVisible()
  }
}

export const ShortWindowOverflow: Story = {
  args: { workspace: 'git', mode: 'overflow' },
  async play({ canvas, canvasElement, userEvent }) {
    const stripe = await canvas.findByRole('navigation', { name: 'Left stripe' })
    const more = within(stripe).getByRole('button', { name: 'More' })
    await expect(within(stripe).queryByRole('button', { name: 'Tasks' })).not.toBeInTheDocument()
    more.focus()
    await userEvent.keyboard('{Enter}')
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(within(body.getByRole('menu')).getByText('Folded (window too short)')).toBeVisible()
    )
    const menu = body.getByRole('menu')
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Tasks' }))
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    await expect(canvas.getByRole('heading', { name: 'Tasks' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Go back' }))
    await expect(canvas.getByRole('heading', { name: 'Orchard workspace' })).toBeVisible()
  }
}

export const HiddenPageAndReset: Story = {
  args: { mode: 'hidden' },
  async play({ canvas, canvasElement, userEvent }) {
    const stripe = await canvas.findByRole('navigation', { name: 'Left stripe' })
    const more = within(stripe).getByRole('button', { name: 'More' })
    await expect(
      within(stripe).queryByRole('button', { name: 'Artifacts' })
    ).not.toBeInTheDocument()
    await userEvent.click(more)
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(
        within(body.getByRole('menu')).getByRole('menuitemcheckbox', { name: 'Artifacts' })
      ).toBeVisible()
    )
    const menu = body.getByRole('menu')
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Reset layout' }))
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    await expect(canvas.getByRole('button', { name: 'Artifacts' })).toBeVisible()
  }
}

export const UnavailablePluginTool: Story = {
  args: { workspace: 'git', mode: 'failed' },
  async play({ canvas, canvasElement, userEvent }) {
    const more = await canvas.findByRole('button', { name: 'More — Error' })
    await userEvent.click(more)
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(
        within(body.getByRole('menu')).getByRole('menuitemcheckbox', { name: 'Release monitor' })
      ).toBeVisible()
    )
  }
}

export const PluginsPageLoading: Story = {
  args: { mode: 'page' },
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByRole('status')).toHaveTextContent('Loading plugins…')
    const plugins = canvas.getByRole('button', { name: 'Plugins' })
    await expect(plugins).toHaveAttribute('aria-current', 'page')
    await userEvent.click(canvas.getByRole('button', { name: 'Go back' }))
    await expect(canvas.getByRole('heading', { name: 'Orchard workspace' })).toBeVisible()
    await expect(plugins).not.toHaveAttribute('aria-current')
    await userEvent.click(plugins)
    await expect(canvas.getByRole('status')).toHaveTextContent('Loading plugins…')
  }
}

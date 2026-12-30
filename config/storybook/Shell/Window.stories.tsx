import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { AppWorkspaceShell } from '@/app-shell/AppWorkspaceShell'
import { RailWindowBar } from '@/app-shell/app-rail/RailWindowBar'
import { TitlebarLeftControls } from '@/app-shell/TitlebarLeftControls'
import { TitlebarMainStrip } from '@/app-shell/TitlebarMainStrip'
import { WindowControls } from '@/app-shell/WindowControls'
import { useAppChromeLayout } from '@/app-shell/use-app-chrome-layout'
import { useFloatingWorkspacePanel } from '@/app-shell/use-floating-workspace-panel'
import { RailPageHeader } from '@/components/rail-page/RailPage'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  pickerState,
  scopeWindowProperty,
  seedWindowState,
  StoryScope,
  workspaceScenario,
  type WorkspaceScenario
} from './window-data'

type WindowArgs = {
  mode: 'desktop' | 'linux' | 'paired' | 'legacy-controls' | 'fullscreen' | 'narrow'
  workspace?: WorkspaceScenario
  maximized?: boolean
  content?: StoryEnvironment['content']
}

function PairedWorkspace() {
  const layout = useAppChromeLayout()
  const floatingWorkspace = useFloatingWorkspacePanel()
  return <AppWorkspaceShell layout={layout} floatingWorkspace={floatingWorkspace} />
}

function LegacyControls() {
  const layout = useAppChromeLayout()
  return (
    <div className="titlebar">
      <div className="mr-2 flex shrink-0 items-center">
        <TitlebarLeftControls layout={layout} />
      </div>
      <TitlebarMainStrip layout={layout} />
    </div>
  )
}

function WindowExample({
  mode,
  workspace = 'git',
  maximized = false,
  content = 'normal'
}: WindowArgs) {
  const install = () => {
    const paired = mode === 'paired'
    const legacy = mode === 'legacy-controls'
    const restorePlatform = scopeWindowProperty('__QUIRKY_WEB_CLIENT__', paired || legacy)
    const restoreState = seedWindowState({
      ...pickerState(paired ? 'empty' : workspace, content),
      activeView: paired ? 'settings' : 'terminal',
      isFullScreen: mode === 'fullscreen',
      worktreeNavHistory: [],
      worktreeNavHistoryIndex: -1,
      activeModal: 'none',
      modalData: {},
      needsYouHosts: {},
      ...(legacy ? { sidebarOpen: false, rightSidebarOpen: false } : {}),
      ...(paired
        ? {
            settings: null,
            runtimeEnvironmentCatalogSettled: false,
            fetchSettings: async () => undefined,
            fetchKeybindings: async () => undefined
          }
        : {})
    })
    let currentMaximized = maximized
    const listeners = new Set<(value: boolean) => void>()
    const restoreBridge = scopeWindowProperty('api', {
      ...window.api,
      ui: {
        ...window.api?.ui,
        popupMenu: () => undefined,
        minimize: () => undefined,
        requestClose: () => undefined,
        isMaximized: async () => currentMaximized,
        onMaximizeChanged: (listener: (value: boolean) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        maximize: () => {
          currentMaximized = !currentMaximized
          for (const listener of listeners) {
            listener(currentMaximized)
          }
        }
      } satisfies Pick<
        typeof window.api.ui,
        'popupMenu' | 'minimize' | 'requestClose' | 'isMaximized' | 'onMaximizeChanged' | 'maximize'
      >
    })
    return () => {
      restoreBridge()
      restoreState()
      restorePlatform()
    }
  }
  return (
    <StoryScope install={install}>
      <div
        className={`relative flex h-[460px] min-w-0 flex-col bg-background text-foreground${
          mode === 'linux' ? ' [--window-controls-width:138px]' : ''
        }`}
        style={mode === 'narrow' ? { width: 560, maxWidth: '100%' } : undefined}
      >
        {mode === 'paired' ? (
          <PairedWorkspace />
        ) : mode === 'legacy-controls' ? (
          <LegacyControls />
        ) : (
          <>
            <RailWindowBar
              pageOpen={false}
              returnToWorkspace={() => undefined}
              needsYouOpen={false}
              toggleNeedsYou={() => undefined}
            />
            {mode === 'linux' ? <WindowControls /> : null}
            <RailPageHeader title={workspace === 'empty' ? 'No workspace selected' : 'Workspace'} />
          </>
        )}
      </div>
    </StoryScope>
  )
}

const meta = {
  title: 'Shell/Window',
  component: WindowExample,
  args: { mode: 'desktop' },
  render: (args, { globals }) => {
    const environment = storyEnvironment(globals)
    const workspace = args.workspace ?? workspaceScenario(environment)
    const content = args.content ?? environment.content
    return (
      <WindowExample
        key={`${args.mode}:${workspace}:${content}:${Boolean(args.maximized)}`}
        {...args}
        workspace={workspace}
        content={content}
      />
    )
  }
} satisfies Meta<typeof WindowExample>

export default meta

type Story = StoryObj<typeof meta>

export const DesktopGitPicker: Story = {
  args: { workspace: 'git', content: 'normal' },
  async play({ canvas, canvasElement, userEvent }) {
    const switchWorktree = await canvas.findByRole('button', { name: 'Switch worktree' })
    const body = within(canvasElement.ownerDocument.body)
    await expect(switchWorktree).toHaveTextContent('Main checkout')
    switchWorktree.focus()
    await userEvent.keyboard('{Enter}')
    const picker = await body.findByRole('dialog')
    const filter = within(picker).getByRole('combobox')
    // cmdk's empty aria-labelledby target takes precedence over the input's aria-label.
    await expect(filter).toHaveAttribute('placeholder', 'Switch worktree')
    await waitFor(() =>
      expect(within(body.getByRole('dialog')).getByRole('combobox')).toBeVisible()
    )
    // The picker searches worktree IDs, so "review" also matches the main checkout's "/preview" path.
    await userEvent.type(filter, 'review-picker')
    await waitFor(() => {
      expect(body.getByRole('option', { name: 'Review picker' })).toBeVisible()
      expect(body.queryByRole('option', { name: 'Main checkout' })).not.toBeInTheDocument()
    })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => {
      expect(filter).not.toBeInTheDocument()
      expect(picker).not.toBeInTheDocument()
      expect(switchWorktree).toHaveFocus()
    })
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(body.getByRole('option', { name: 'Main checkout' })).toBeVisible())
  }
}

export const NarrowPicker: Story = {
  args: { mode: 'narrow', workspace: 'git', content: 'longPaths' },
  async play({ canvas, canvasElement, userEvent }) {
    const project = await canvas.findByRole('button', { name: 'Switch project' })
    const projectName = within(project).getByText('Orchard')
    await expect(projectName.getBoundingClientRect().width).toBeLessThanOrEqual(1)
    await userEvent.click(project)
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByRole('option', { name: 'Orchard' })).toBeVisible())
  }
}

export const FolderPicker: Story = {
  args: { workspace: 'folder' },
  async play({ canvas, canvasElement, userEvent }) {
    const switchWorktree = await canvas.findByRole('button', { name: 'Switch worktree' })
    await expect(switchWorktree).toHaveTextContent('Research folder')
    await userEvent.click(switchWorktree)
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByRole('option', { name: 'Research folder' })).toBeVisible())
  }
}

export const SshProjectPicker: Story = {
  args: { workspace: 'ssh' },
  async play({ canvas, canvasElement, userEvent }) {
    const project = await canvas.findByRole('button', { name: 'Switch project' })
    await expect(project).toHaveTextContent('Orchard · build-box')
    await userEvent.click(project)
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByRole('option', { name: 'Orchard · build-box' })).toBeVisible()
    )
  }
}

export const EmptyWindow: Story = {
  args: { workspace: 'empty' },
  async play({ canvas, canvasElement, userEvent }) {
    await expect(
      await canvas.findByRole('heading', { name: 'No workspace selected' })
    ).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'New agent' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'Go back' })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: 'Switch worktree' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('No matches')).toBeVisible())
  }
}

export const LinuxWindowed: Story = {
  args: { mode: 'linux' },
  async play({ canvas, userEvent }) {
    const maximize = await canvas.findByRole('button', { name: 'Maximize' })
    await expect(canvas.getByRole('button', { name: 'Minimize' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Close' })).toBeVisible()
    await userEvent.click(maximize)
    await expect(await canvas.findByRole('button', { name: 'Restore' })).toBeVisible()
  }
}

export const LinuxMaximized: Story = {
  args: { mode: 'linux', maximized: true },
  async play({ canvas, userEvent }) {
    const restore = await canvas.findByRole('button', { name: 'Restore' })
    restore.focus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByRole('button', { name: 'Maximize' })).toBeVisible()
  }
}

export const LegacySidebarControls: Story = {
  args: { mode: 'legacy-controls', workspace: 'git' },
  async play({ canvas, userEvent }) {
    const left = await canvas.findByRole('button', { name: 'Toggle sidebar' })
    await expect(left).toBeVisible()
    const right = canvas.getByRole('button', { name: 'Toggle right sidebar' })
    right.focus()
    await userEvent.keyboard('{Enter}')
    await expect(right).not.toBeInTheDocument()
  }
}

export const DesktopFullscreen: Story = {
  args: { mode: 'fullscreen' },
  parameters: {
    docs: {
      description: {
        story:
          'Fullscreen removes the desktop rail’s traffic-light reservation. Native controls are not painted by Storybook.'
      }
    }
  },
  async play({ canvas, canvasElement }) {
    await expect(await canvas.findByRole('button', { name: 'Switch project' })).toBeVisible()
    await expect(canvasElement.querySelector('.titlebar-traffic-light-pad')).not.toBeInTheDocument()
  }
}

export const PairedWebLegacyStrip: Story = {
  args: { mode: 'paired' },
  loaders: [
    async () => {
      // Warm the shell's lazy page only for this story, without adding Settings to every window story's startup.
      await import('@/components/settings/Settings')
      return {}
    }
  ],
  async play({ canvas, canvasElement }) {
    await waitFor(() => expect(canvas.getByText('Loading settings...')).toBeVisible())
    await expect(canvasElement.querySelector('.titlebar')).toBeVisible()
    await expect(canvasElement.querySelector('[data-rail-window-bar]')).not.toBeInTheDocument()
    await expect(canvas.queryByRole('button', { name: 'Maximize' })).not.toBeInTheDocument()
  }
}

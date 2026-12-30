import { useEffect } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import WorktreeJumpPalette from '@/components/WorktreeJumpPalette'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { resolveWindowShortcutAction } from '../../../src/shared/window-shortcut-policy'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { jumpFixture, usePaletteFixture, type JumpScene } from './palette-data'

type Args = { scene: JumpScene; shortcut?: boolean }

function JumpPreview({ scene, shortcut, environment }: Args & { environment: StoryEnvironment }) {
  const ready = usePaletteFixture(() => {
    const fixture = jumpFixture(scene, environment)
    return {
      ...fixture,
      state: { ...fixture.state, activeModal: shortcut ? 'none' : 'worktree-palette' }
    }
  })
  useEffect(() => {
    if (!ready || !shortcut) {
      return
    }
    // Desktop resolves this chord before sending the palette-toggle IPC event.
    // Use the same policy here; Storybook has no Electron keyboard bridge.
    function handleShortcut(event: KeyboardEvent): void {
      if (resolveWindowShortcutAction(event, 'darwin')?.type !== 'toggleWorktreePalette') {
        return
      }
      event.preventDefault()
      const state = useAppStore.getState()
      if (state.activeModal === 'worktree-palette') {
        state.closeModal()
      } else {
        state.openModal('worktree-palette')
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [ready, shortcut])
  if (!ready) {
    return null
  }
  return (
    <>
      <Button
        variant="outline"
        onClick={() => useAppStore.getState().openModal('worktree-palette')}
      >
        Jump to…
      </Button>
      <WorktreeJumpPalette />
    </>
  )
}

const meta: Meta<Args> = {
  title: 'Shell/Jump',
  render: (args, { globals }) => {
    const environment = storyEnvironment(globals)
    return (
      <JumpPreview key={JSON.stringify([args, environment])} {...args} environment={environment} />
    )
  }
}
export default meta
type Story = StoryObj<Args>

export const Recents: Story = {
  args: { scene: 'recents' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog', { name: 'Jump to...' }))
    await waitFor(() => expect(dialog.getByText('Recent Chats & Terminals')).toBeVisible())
    await expect(dialog.getByRole('option', { name: /Atlas build output/ })).toBeVisible()
    await expect(dialog.getByText('Recent Workspaces')).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Atlas docs/ })).toBeVisible()
  }
}

export const TypedResultGroups: Story = {
  args: { scene: 'recents' },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog', { name: 'Jump to...' }))
    await userEvent.type(dialog.getByRole('combobox'), 'Atlas')
    await expect(await dialog.findByText('Open Tabs')).toBeVisible()
    await expect(dialog.getByText('Workspaces', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Atlas build output/ })).toBeVisible()
    await expect(dialog.getByRole('option', { name: /Atlas docs/ })).toBeVisible()
    await expect(dialog.queryByText('Recent Workspaces')).not.toBeInTheDocument()
  }
}

const searchRemoteTasks: NonNullable<Story['play']> = async ({ canvasElement, userEvent }) => {
  const page = within(canvasElement.ownerDocument.body)
  const dialog = within(await page.findByRole('dialog', { name: 'Jump to...' }))
  await userEvent.type(dialog.getByRole('combobox'), 'Atlas')
  await expect(await dialog.findByText('Atlas: fix stale build output')).toBeVisible()
  await expect(await dialog.findByText(/Some task sources could not be searched/)).toBeVisible()
}

export const RemotePartialFailure: Story = {
  args: { scene: 'remote' },
  play: searchRemoteTasks
}

export const RetryRemoteSearch: Story = {
  args: { scene: 'remote' },
  play: async (context) => {
    await searchRemoteTasks(context)
    const page = within(context.canvasElement.ownerDocument.body)
    const dialog = within(page.getByRole('dialog', { name: 'Jump to...' }))
    await context.userEvent.click(dialog.getByRole('button', { name: 'Retry' }))
    await expect(await dialog.findByText('Atlas: update builder image')).toBeVisible()
    await expect(dialog.getByText('Atlas: fix stale build output')).toBeVisible()
    await expect(
      dialog.queryByText(/Some task sources could not be searched/)
    ).not.toBeInTheDocument()
  }
}

export const Empty: Story = {
  args: { scene: 'empty' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(page.getByText('No active worktrees, settings, actions, or open tabs')).toBeVisible()
    )
  }
}

export const Loading: Story = {
  args: { scene: 'loading' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByText('Loading jump targets')).toBeInTheDocument()
  }
}

export const CmdJ: Story = {
  args: { scene: 'recents', shortcut: true },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const launcher = await page.findByRole('button', { name: 'Jump to…' })
    launcher.focus()
    const chord = '{Meta>}[KeyJ]{/Meta}'
    await userEvent.keyboard(chord)
    const modal = await page.findByRole('dialog', { name: 'Jump to...' })
    const input = within(modal).getByRole('combobox')
    await userEvent.type(input, 'Atlas')
    await expect(input).toHaveValue('Atlas')
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await userEvent.keyboard(chord)
    const reopened = within(await page.findByRole('dialog', { name: 'Jump to...' }))
    await expect(reopened.getByRole('combobox')).toHaveValue('')
  }
}

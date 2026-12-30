import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { environmentDefaults, storyEnvironment } from '../environment'
import { SettingsFixture, settingsBridge } from './setup-data'

const meta = {
  title: 'Settings/General',
  component: SettingsFixture,
  args: { environment: environmentDefaults },
  parameters: { layout: 'fullscreen' },
  render: ({ store, api }, { globals }) => (
    <SettingsFixture environment={storyEnvironment(globals)} store={store} api={api} />
  )
} satisfies Meta<typeof SettingsFixture>
export default meta
type Story = StoryObj<typeof meta>

export const Overview: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByRole('heading', { name: 'Quirky CLI' })).toBeVisible())
    await expect(canvas.getByRole('button', { name: /Editor and diffs/ })).toBeVisible()
  }
}

export const WorkspaceFolder: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Workspace folder/i }))
    const nesting = await canvas.findByRole('switch', { name: /Nest Workspaces/i })
    const state = nesting.getAttribute('aria-checked') === 'true' ? 'true' : 'false'
    await userEvent.click(nesting)
    await expect(nesting).not.toHaveAttribute('aria-checked', state)
    await userEvent.click(nesting)
    await expect(nesting).toHaveAttribute('aria-checked', state)
  }
}

export const ExternalWorktrees: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', {
        name: 'Worktrees from other tools Claude Code, GSD and other locations'
      })
    )
    await waitFor(async () => {
      await expect(
        canvas.getByRole('heading', { name: 'Worktrees from other tools', level: 3 })
      ).toBeVisible()
      await expect(canvas.getByRole('region', { name: 'Sources' })).toBeVisible()
    })
  }
}

export const OpenInApplications: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Open in/i }))
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Add app' })).toBeVisible())
  }
}

export const EditorAndDiffs: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Editor and diffs/i }))
    await waitFor(() => expect(canvas.getByText('Markdown')).toBeVisible())
    await expect(canvas.getByText('Diffs', { exact: true })).toBeVisible()
  }
}

export const CleanupWithNoActivity: Story = {
  args: { store: { settingsNavigationTarget: { pane: 'workspace-cleanup', repoId: null } } },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText("Cleanup hasn't run yet.")).toBeVisible())
  }
}

export const CleanupReportUnavailable: Story = {
  render: (_, { globals }) => (
    <SettingsFixture
      environment={storyEnvironment(globals)}
      store={{ settingsNavigationTarget: { pane: 'workspace-cleanup', repoId: null } }}
      api={settingsBridge({ cleanup: 'unavailable' })}
    />
  ),
  play: async ({ canvas }) => {
    await waitFor(() =>
      expect(canvas.getByText("Couldn't load activity: Fixture host disconnected")).toBeVisible()
    )
  }
}

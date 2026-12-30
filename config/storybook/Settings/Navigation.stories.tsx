import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { environmentDefaults, storyEnvironment } from '../environment'
import { atlas, SettingsFixture } from './setup-data'

const meta = {
  title: 'Settings/Navigation',
  component: SettingsFixture,
  args: { environment: environmentDefaults },
  parameters: { layout: 'fullscreen' },
  render: (_, { globals }) => (
    <SettingsFixture environment={storyEnvironment(globals)} store={{ repos: [atlas] }} />
  )
} satisfies Meta<typeof SettingsFixture>
export default meta
type Story = StoryObj<typeof meta>

export const SettingsShell: Story = {
  play: async ({ canvas }) => {
    await waitFor(async () => {
      await expect(canvas.getByText('Set Up')).toBeVisible()
      await expect(canvas.getByText('Projects')).toBeVisible()
      await expect(canvas.getByRole('button', { name: 'General', current: 'page' })).toBeVisible()
      await expect(canvas.getByRole('button', { name: 'Close settings' })).toBeVisible()
    })
  }
}

export const OnboardingChecklist: Story = {
  render: (_, { globals }) => (
    <SettingsFixture
      environment={storyEnvironment(globals)}
      store={{
        settingsNavigationTarget: { pane: 'setup-guide', repoId: null }
      }}
    />
  ),
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText('Milestones')).toBeVisible())
  }
}

export const Loading: Story = {
  render: (_, { globals }) => (
    <SettingsFixture environment={storyEnvironment(globals)} store={{ settings: null }} />
  ),
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText('Loading settings...')).toBeVisible())
  }
}

export const SearchAndHighlight: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const search = await canvas.findByRole('combobox', { name: 'Search settings' })
    await userEvent.click(search)
    await userEvent.type(search, 'Nest Workspaces')
    await waitFor(() =>
      expect(
        canvas.getByRole('option', { name: 'Nest Workspaces General', selected: true })
      ).toBeVisible()
    )
    await userEvent.keyboard('{Enter}')
    await waitFor(() =>
      expect(canvasElement.querySelector('.settings-target-highlight')).toHaveTextContent(
        'Nest Workspaces'
      )
    )
    // Opening a result retains the sidebar query so users can pick another result.
    await expect(search).toHaveValue('Nest Workspaces')
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }))
    await expect(search).toHaveValue('')
  }
}

export const SearchNoMatches: Story = {
  play: async ({ canvas, userEvent }) => {
    const search = await canvas.findByRole('combobox', { name: 'Search settings' })
    await userEvent.type(search, 'zzzz-no-setting')
    await waitFor(() => expect(canvas.getByText(/No settings match/)).toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }))
    await expect(search).toHaveValue('')
    await expect(canvas.getByText('Set Up')).toBeVisible()
  }
}

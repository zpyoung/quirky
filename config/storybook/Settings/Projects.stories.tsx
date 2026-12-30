import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { environmentDefaults, storyEnvironment } from '../environment'
import { atlas, buildCheckout, notes, SettingsFixture, studio } from './setup-data'

const meta = {
  title: 'Settings/Projects',
  component: SettingsFixture,
  args: { environment: environmentDefaults },
  parameters: { layout: 'fullscreen' },
  render: ({ store }, { globals }) => (
    <SettingsFixture environment={storyEnvironment(globals)} store={store} />
  )
} satisfies Meta<typeof SettingsFixture>
export default meta
type Story = StoryObj<typeof meta>

export const EmptyProjects: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText('No projects added yet.')).toBeVisible())
  }
}

export const GitRepository: Story = {
  args: { store: { repos: [atlas], settingsNavigationTarget: { pane: 'repo', repoId: atlas.id } } },
  play: async ({ canvas, userEvent }) => {
    const name = await canvas.findByRole('textbox', { name: 'Display Name' })
    await expect(name).toHaveValue('Atlas')
    await userEvent.clear(name)
    await userEvent.type(name, 'Atlas Studio')
    await userEvent.tab()
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Atlas Studio', current: 'page' })).toBeVisible()
    )
  }
}

export const FolderInProjectGroup: Story = {
  args: { store: { repos: [atlas, notes], projectGroups: [studio] } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Field Notes' }))
    await expect(canvas.findByRole('textbox', { name: 'Display Name' })).resolves.toHaveValue(
      'Field Notes'
    )
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Field Notes', current: 'page' })).toBeVisible()
    )
  }
}

export const CheckoutOnMultipleHosts: Story = {
  args: {
    store: {
      repos: [atlas, buildCheckout],
      settingsNavigationTarget: { pane: 'repo', repoId: atlas.id },
      sshTargetLabels: new Map([['build', 'Build host']])
    }
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await waitFor(async () => {
      await expect(canvas.getByText('Available Hosts')).toBeVisible()
      await expect(canvas.getByText(buildCheckout.path)).toBeVisible()
    })
    await userEvent.click(canvas.getByRole('button', { name: 'Open' }))
    await waitFor(() =>
      expect(canvas.getByRole('textbox', { name: 'Display Name' })).toHaveValue(
        buildCheckout.displayName
      )
    )
    await expect(canvasElement).toHaveTextContent('Current')
  }
}

export const SshCheckoutDisconnected: Story = {
  args: {
    store: {
      repos: [buildCheckout],
      sshConnectionStates: new Map([
        [
          'build',
          {
            targetId: 'build',
            status: 'disconnected',
            error: null,
            reconnectAttempt: 0
          }
        ]
      ]),
      settingsNavigationTarget: { pane: 'repo', repoId: buildCheckout.id }
    }
  },
  play: async ({ canvas }) => {
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Build checkout SSH' })).toBeVisible()
    )
    await expect(canvas.findByRole('textbox', { name: 'Display Name' })).resolves.toHaveValue(
      buildCheckout.displayName
    )
  }
}

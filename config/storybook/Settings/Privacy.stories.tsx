import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { DeveloperPermissionsPane } from '@/components/settings/DeveloperPermissionsPane'
import { environmentDefaults, storyEnvironment, type StoryEnvironment } from '../environment'
import { HostSettings, permissionSession } from './host-data'

function Privacy({
  environment,
  state = 'mixed'
}: {
  environment: StoryEnvironment
  state?: 'mixed' | 'requesting' | 'retry' | 'attribution' | 'modules'
}) {
  return (
    <HostSettings
      key={`${state}:${environment.theme}`}
      environment={environment}
      session={() => permissionSession(state)}
    >
      <DeveloperPermissionsPane showMacPermissions={state !== 'modules'} />
    </HostSettings>
  )
}

const meta = {
  title: 'Settings/Privacy',
  component: Privacy,
  args: { environment: environmentDefaults },
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <Privacy {...args} environment={storyEnvironment(globals)} />
} satisfies Meta<typeof Privacy>
export default meta
type Story = StoryObj<typeof meta>

function microphoneRow(canvasElement: HTMLElement) {
  const row = canvasElement.querySelector<HTMLElement>(
    '[data-settings-section="developer-permissions-microphone"]'
  )
  if (!row) {
    throw new Error('Microphone permissions row was not rendered')
  }
  return within(row)
}

export const DeveloperPermissions: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Restricted')).toBeVisible()
    await expect(canvas.getByText(/Terminal hosts: Denied/)).toBeVisible()
    await expect(canvas.getByText('macOS only')).toBeVisible()
  }
}

export const RequestMicrophonePermission: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const microphone = microphoneRow(canvasElement)
    await expect(await microphone.findByText('Not requested')).toBeVisible()
    await userEvent.click(microphone.getByRole('button', { name: 'Request' }))
    await expect(await microphone.findByText('Granted')).toBeVisible()
  }
}

export const RequestInProgress: Story = {
  args: { state: 'requesting' },
  play: async ({ canvasElement, userEvent }) => {
    const microphone = microphoneRow(canvasElement)
    await expect(await microphone.findByText('Not requested')).toBeVisible()
    await userEvent.click(microphone.getByRole('button', { name: 'Request' }))
    await expect(microphone.getByRole('button', { name: 'Working...' })).toBeDisabled()
  }
}

export const PermissionsUnavailable: Story = {
  args: { state: 'retry' },
  play: async ({ canvas, userEvent }) => {
    await waitFor(() =>
      expect(canvas.getByText('Could not load developer permissions')).toBeVisible()
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh' }))
    await expect(await canvas.findByText('Restricted')).toBeVisible()
  }
}

export const TerminalAttributionLost: Story = {
  args: { state: 'attribution' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Open Manage Sessions' })).toBeVisible()
  }
}

export const LocalModulesWithoutBindings: Story = {
  args: { state: 'modules' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No source bindings.')).toBeVisible()
  }
}

export const LocalNetworkTestTimeout: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Test connection/i }))
    const host = canvas.getByLabelText('Host', { exact: true })
    const port = canvas.getByLabelText('Port', { exact: true })
    await userEvent.clear(host)
    await userEvent.type(host, '192.0.2.25')
    await userEvent.clear(port)
    await userEvent.type(port, '8080{Enter}')
    await expect(await canvas.findByText(/Connection timed out/)).toBeVisible()
  }
}

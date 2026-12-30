import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, screen, waitFor, within } from 'storybook/test'
import MobilePage from '@/components/mobile/MobilePage'
import { RailPageModeProvider } from '@/components/rail-page/rail-page-mode'
import { MobileSettingsPane } from '@/components/settings/MobileSettingsPane'
import { RuntimePairingUrlGenerator } from '@/components/settings/RuntimePairingUrlGenerator'
import { environmentDefaults, storyEnvironment, type StoryEnvironment } from '../environment'
import { HostSettings, mobileSession } from './host-data'

function Mobile({
  environment,
  surface = 'page',
  state = 'empty'
}: {
  environment: StoryEnvironment
  surface?: 'page' | 'settings' | 'access'
  state?:
    | 'empty'
    | 'paired'
    | 'waiting'
    | 'retry'
    | 'copy-only'
    | 'access'
    | 'loading-devices'
    | 'retry-devices'
}) {
  return (
    <HostSettings
      key={`${surface}:${state}:${environment.theme}`}
      environment={environment}
      session={() => mobileSession(state)}
    >
      {surface === 'settings' ? (
        <MobileSettingsPane />
      ) : surface === 'access' ? (
        <RuntimePairingUrlGenerator />
      ) : (
        <RailPageModeProvider value>
          <MobilePage />
        </RailPageModeProvider>
      )}
    </HostSettings>
  )
}

const meta = {
  title: 'Settings/Mobile',
  component: Mobile,
  args: { environment: environmentDefaults },
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <Mobile {...args} environment={storyEnvironment(globals)} />
} satisfies Meta<typeof Mobile>
export default meta
type Story = StoryObj<typeof meta>

export const DesktopMobilePage: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Get started' })).toBeVisible()
  }
}

export const DesktopInstallStep: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Get started' }))
    const next = canvas.getByRole('button', { name: 'Continue' })
    await expect(next).toBeEnabled()
    const actions = next.closest<HTMLElement>('.mp-flow-actions')
    if (!actions) {
      throw new Error('Mobile setup actions were not rendered')
    }
    await userEvent.click(within(actions).getByRole('button', { name: 'Back' }))
    await expect(canvas.getByRole('button', { name: 'Get started' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Get started' }))
  }
}

export const DesktopPairingCode: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Get started' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(canvas.getByRole('img', { name: 'Pairing QR' })).toBeVisible())
  }
}

export const LoadingPairedDevices: Story = {
  args: { state: 'loading-devices' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('status')).toHaveTextContent('Loading paired devices…')
  }
}

export const PairedDevicesUnavailable: Story = {
  args: { state: 'retry-devices' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Could not load paired devices.'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('Studio phone')).toBeVisible()
  }
}

export const DesktopPairedDevice: Story = {
  args: { state: 'paired' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Studio phone')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Pair another device' })).toBeVisible()
  }
}

export const RevokePhone: Story = {
  args: { state: 'paired' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Revoke Studio phone' }))
    await waitFor(() => expect(canvas.getByText('Device revoked')).toBeVisible())
    await expect(canvas.queryByText('Studio phone')).not.toBeInTheDocument()
  }
}

export const MobileSettings: Story = {
  args: { surface: 'settings' },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('No devices paired yet.')).toBeVisible()
    const updates = canvas.getByRole('switch', { name: 'Allow updates from paired phones' })
    await expect(updates).not.toBeChecked()
    updates.focus()
    await userEvent.keyboard(' ')
    await expect(updates).toBeChecked()
    await userEvent.keyboard(' ')
    await expect(updates).not.toBeChecked()
  }
}

export const RestoreTerminalFit: Story = {
  args: { surface: 'settings' },
  play: async ({ canvas, userEvent }) => {
    const fit = canvas.getByRole('combobox', { name: '' })
    await expect(fit).toHaveTextContent('Keep at phone size (default)')
    await userEvent.click(fit)
    await userEvent.click(await screen.findByRole('option', { name: 'After 5 minutes' }))
    await waitFor(() => expect(canvas.getByText('After 5 minutes')).toBeVisible())
  }
}

export const LegacyPairedPhone: Story = {
  args: { surface: 'settings', state: 'paired' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Studio phone')).toBeVisible()
    await expect(canvas.getByText(/Uses older encryption/)).toBeVisible()
  }
}

export const GeneratingPairingCode: Story = {
  args: { surface: 'settings', state: 'waiting' },
  play: async ({ canvas, userEvent }) => {
    const generate = await canvas.findByRole('button', { name: 'Generate QR code' })
    await waitFor(() => expect(generate).toBeEnabled())
    await userEvent.click(generate)
    await expect(generate).toBeDisabled()
  }
}

export const PairingUnavailable: Story = {
  args: { surface: 'settings', state: 'retry' },
  play: async ({ canvas, userEvent }) => {
    const generate = await canvas.findByRole('button', { name: 'Generate QR code' })
    await waitFor(() => expect(generate).toBeEnabled())
    await userEvent.click(generate)
    await waitFor(() =>
      expect(canvas.getByText('Pairing is unavailable on this interface.')).toBeVisible()
    )
  }
}

export const RetryPairing: Story = {
  args: { surface: 'settings', state: 'retry' },
  play: async ({ canvas, userEvent }) => {
    const generate = await canvas.findByRole('button', { name: 'Generate QR code' })
    await waitFor(() => expect(generate).toBeEnabled())
    await userEvent.click(generate)
    await waitFor(() =>
      expect(canvas.getByText('Pairing is unavailable on this interface.')).toBeVisible()
    )
    await userEvent.click(generate)
    await expect(
      await canvas.findByRole('img', { name: 'QR Code for mobile pairing' })
    ).toBeVisible()
  }
}

export const EnlargedPairingCode: Story = {
  args: { surface: 'settings' },
  play: async ({ canvas, userEvent }) => {
    const generate = canvas.getByRole('button', { name: 'Generate QR code' })
    await waitFor(() => expect(generate).toBeEnabled())
    await userEvent.click(generate)
    const qr = await canvas.findByRole('button', { name: 'QR Code for mobile pairing' })
    await userEvent.click(qr)
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Scan with Quirky Mobile' })).toBeVisible()
    )
  }
}

export const PairingCodeWithoutQr: Story = {
  args: { surface: 'settings', state: 'copy-only' },
  play: async ({ canvas, userEvent }) => {
    const generate = await canvas.findByRole('button', { name: 'Generate QR code' })
    await waitFor(() => expect(generate).toBeEnabled())
    await userEvent.click(generate)
    await expect(await canvas.findByText(/couldn’t be rendered as a QR code/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Copy pairing code' })).toBeEnabled()
  }
}

export const NoSharedAccess: Story = {
  args: { surface: 'access' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No active links.')).toBeVisible()
  }
}

export const CreateSharedAccess: Story = {
  args: { surface: 'access' },
  play: async ({ canvas, userEvent }) => {
    const create = canvas.getByRole('button', { name: 'Create link' })
    await waitFor(() => expect(create).toBeEnabled())
    await userEvent.click(create)
    await expect(await canvas.findByText('Studio access link')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Copy Access link' })).toBeEnabled()
  }
}

export const ActiveSharedAccess: Story = {
  args: { surface: 'access', state: 'access' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/Studio browser/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Revoke Studio browser' })).toBeEnabled()
  }
}

export const RevokeSharedAccess: Story = {
  args: { surface: 'access', state: 'access' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Revoke Studio browser' }))
    await expect(await canvas.findByText('No active links.')).toBeVisible()
  }
}

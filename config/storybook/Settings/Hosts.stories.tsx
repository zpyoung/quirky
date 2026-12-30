import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, screen, waitFor, within } from 'storybook/test'
import { SshPane } from '@/components/settings/SshPane'
import { RuntimeEnvironmentsPane } from '@/components/settings/RuntimeEnvironmentsPane'
import { RuntimeServersPageProvider } from '@/components/settings/runtime-servers-page-context'
import { RuntimeServersHeaderActions } from '@/components/settings/runtime-servers-header-actions'
import { RuntimeSshAccessControl } from '@/components/settings/RuntimeSshAccessControl'
import { updateSetupSettings } from '../Setup/setup-data'
import type { PublicKnownRuntimeEnvironment } from '../../../src/shared/runtime-environments'
import { environmentDefaults, storyEnvironment, type StoryEnvironment } from '../environment'
import { buildHost, HostSettings, sshSession, useHostSettings } from './host-data'
import { catalogServer, serverSession, studioAccessLink } from './server-data'

function Servers() {
  const settings = useHostSettings()
  return (
    <RuntimeServersPageProvider>
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Remote Quirky Servers</h1>
        <RuntimeServersHeaderActions canGeneratePairingUrl={false} />
      </div>
      <RuntimeEnvironmentsPane
        settings={settings}
        setActiveRuntimeEnvironmentPreference={async (activeRuntimeEnvironmentId) => {
          await updateSetupSettings({ activeRuntimeEnvironmentId })
          return true
        }}
        canGeneratePairingUrl={false}
      />
    </RuntimeServersPageProvider>
  )
}

function ServerSshAccess() {
  const [server, setServer] = useState(catalogServer)
  return (
    <RuntimeSshAccessControl
      environment={server}
      targets={[buildHost]}
      onChanged={() => {}}
      api={{
        linkSshAccess: async ({ sshTargetId, remotePort }) => {
          const updated: PublicKnownRuntimeEnvironment = {
            ...catalogServer,
            connectionDependency: 'ssh-tunnel',
            preferredEndpointId: 'tunnel',
            endpoints: [
              ...catalogServer.endpoints,
              {
                id: 'tunnel',
                kind: 'websocket',
                label: 'SSH tunnel',
                endpoint: 'ws://127.0.0.1:6768'
              }
            ],
            sshAccess: {
              sshTargetId,
              sshTargetGeneration: 1,
              localPort: 6768,
              remotePort,
              endpointId: 'tunnel',
              previousPreferredEndpointId: 'direct'
            }
          }
          setServer(updated)
          return updated
        },
        unlinkSshAccess: async () => {
          setServer(catalogServer)
          return catalogServer
        }
      }}
    />
  )
}

function Hosts({
  environment,
  surface = 'ssh',
  state = 'empty'
}: {
  environment: StoryEnvironment
  surface?: 'ssh' | 'servers' | 'tunnel'
  state?:
    | 'empty'
    | 'ready'
    | 'unavailable'
    | 'syncing'
    | 'restore'
    | 'offline'
    | 'checking'
    | 'pair-retry'
    | 'deploy-empty'
    | 'deploying'
    | 'managed-update'
    | 'managed-rollback'
    | 'managed-recovery'
    | 'managed-snapshot-recovery'
}) {
  const session =
    surface === 'ssh'
      ? () =>
          sshSession(
            state === 'ready' ||
              state === 'unavailable' ||
              state === 'syncing' ||
              state === 'restore'
              ? state
              : 'empty'
          )
      : () =>
          serverSession(
            state === 'unavailable' || state === 'syncing' || state === 'restore' ? 'empty' : state
          )
  return (
    <HostSettings
      key={`${surface}:${state}:${environment.theme}`}
      environment={environment}
      session={session}
    >
      {surface === 'ssh' ? <SshPane /> : surface === 'servers' ? <Servers /> : <ServerSshAccess />}
    </HostSettings>
  )
}

const meta = {
  title: 'Settings/Hosts',
  component: Hosts,
  args: { environment: environmentDefaults },
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => <Hosts {...args} environment={storyEnvironment(globals)} />
} satisfies Meta<typeof Hosts>
export default meta
type Story = StoryObj<typeof meta>

export const NoSshHosts: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText('No SSH targets configured.')).toBeVisible()
  }
}

export const SavedSshHosts: Story = {
  args: { state: 'ready' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Build workshop')).toBeVisible()
    await expect(canvas.getByText('Archive NAS')).toBeVisible()
  }
}

export const ConnectedSshHost: Story = {
  args: { state: 'ready' },
  play: async ({ canvas, userEvent }) => {
    const label = await canvas.findByText('Build workshop')
    const element = label.closest<HTMLElement>('[data-ssh-target-card]')
    if (!element) {
      throw new Error('Build workshop card was not rendered')
    }
    const host = within(element)
    await userEvent.click(host.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(host.getByRole('button', { name: 'Disconnect' })).toBeEnabled())
  }
}

export const SshAuthenticationRefused: Story = {
  args: { state: 'ready' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'More actions for Archive NAS' })
    )
    const testConnection = { name: 'Test connection' }
    await waitFor(() => expect(screen.getByRole('menuitem', testConnection)).toBeVisible())
    await userEvent.click(screen.getByRole('menuitem', testConnection))
    await waitFor(() =>
      expect(canvas.getByText('Authentication refused by Archive NAS')).toBeVisible()
    )
  }
}

export const AddSshHost: Story = {
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole('button', { name: 'Add host' })
    const addHost = { name: 'Add SSH host' }
    await userEvent.click(trigger)
    await waitFor(() => expect(screen.getByRole('dialog', addHost)).toBeVisible())
    const draftDialog = screen.getByRole('dialog', addHost)
    const draft = within(draftDialog)
    await userEvent.type(draft.getByLabelText('Label'), 'Stale draft')
    await userEvent.click(draft.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(draftDialog).not.toBeInTheDocument())
    await userEvent.click(trigger)
    await waitFor(() => expect(screen.getByRole('dialog', addHost)).toBeVisible())
    const addDialog = screen.getByRole('dialog', addHost)
    const dialog = within(addDialog)
    await expect(dialog.getByLabelText('Label')).toHaveValue('')
    await userEvent.type(dialog.getByLabelText('Label'), 'New workshop')
    await userEvent.type(dialog.getByLabelText(/Host or alias/), 'workshop.example.invalid')
    await userEvent.type(dialog.getByLabelText('Username'), 'builder')
    await userEvent.click(dialog.getByRole('button', { name: 'Add host' }))
    await waitFor(() => expect(addDialog).not.toBeInTheDocument())
    await expect(await canvas.findByText('New workshop')).toBeVisible()
  }
}

export const SyncSshConfig: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Sync ~/.ssh/config' }))
    await expect(await canvas.findByText('Archive NAS')).toBeVisible()
  }
}

export const RestoreRemovedSshHost: Story = {
  args: { state: 'restore' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'More SSH host actions' }))
    const restoreRemoved = { name: /Restore removed hosts \(1\)/ }
    await waitFor(() => expect(screen.getByRole('menuitem', restoreRemoved)).toBeVisible())
    const restore = screen.getByRole('menuitem', restoreRemoved)
    await expect(restore).toBeEnabled()
    await userEvent.click(restore)
    const restoreHosts = { name: 'Restore removed hosts?' }
    await waitFor(() =>
      expect(within(screen.getByRole('dialog', restoreHosts)).getByText('archive')).toBeVisible()
    )
    const restoreDialog = screen.getByRole('dialog', restoreHosts)
    await userEvent.click(within(restoreDialog).getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(restoreDialog).not.toBeInTheDocument())
    await expect(await canvas.findByText('Archive NAS')).toBeVisible()
  }
}

export const SshSyncInProgress: Story = {
  args: { state: 'syncing' },
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole('button', { name: 'Sync ~/.ssh/config' })
    await userEvent.click(button)
    await expect(button).toBeDisabled()
  }
}

export const SshHostsUnavailable: Story = {
  args: { state: 'unavailable' },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText('Failed to load SSH targets')).toBeVisible())
  }
}

export const NoSavedServers: Story = {
  args: { surface: 'servers' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('No saved servers')).toBeVisible()
  }
}

export const AddServer: Story = {
  args: { surface: 'servers' },
  play: async ({ userEvent, canvas }) => {
    const addServer = canvas.getByRole('button', { name: 'Add server' })
    const addServerDialog = { name: 'Add server' }
    await userEvent.click(addServer)
    await waitFor(() => expect(screen.getByRole('dialog', addServerDialog)).toBeVisible())
    const dialog = screen.getByRole('dialog', addServerDialog)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(addServer).toBeVisible()
    await userEvent.click(addServer)
    await waitFor(() => expect(screen.getByRole('dialog', addServerDialog)).toBeVisible())
  }
}

export const RetryServerPairing: Story = {
  args: { surface: 'servers', state: 'pair-retry' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Add server' }))
    const addServer = { name: 'Add server' }
    await waitFor(() => expect(screen.getByRole('dialog', addServer)).toBeVisible())
    const dialog = within(screen.getByRole('dialog', addServer))
    await userEvent.type(dialog.getByLabelText('Access link'), studioAccessLink)
    await userEvent.type(dialog.getByLabelText(/Name/), 'Studio server')
    const submit = dialog.getByRole('button', { name: 'Add server' })
    await userEvent.click(submit)
    await expect(await dialog.findByRole('alert')).toHaveTextContent('Host unavailable')
    await userEvent.click(submit)
    await expect(await canvas.findByText('Studio server')).toBeVisible()
  }
}

export const ServerSetupWithoutSshHosts: Story = {
  args: { surface: 'servers', state: 'deploy-empty' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'More ways to add a server' }))
    const setupMenuItem = { name: /Set up Quirky on an SSH host/ }
    await waitFor(() => expect(screen.getByRole('menuitem', setupMenuItem)).toBeVisible())
    await userEvent.click(screen.getByRole('menuitem', setupMenuItem))
    const setupDialog = { name: 'Set up Quirky on an SSH host' }
    await waitFor(() =>
      expect(
        within(screen.getByRole('dialog', setupDialog)).getByText(
          'No SSH hosts without an Quirky server.'
        )
      ).toBeVisible()
    )
    const dialog = within(screen.getByRole('dialog', setupDialog))
    await expect(dialog.getByRole('button', { name: 'Set up' })).toBeDisabled()
  }
}

export const SettingUpManagedServer: Story = {
  args: { surface: 'servers', state: 'deploying' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'More ways to add a server' }))
    const setupMenuItem = { name: /Set up Quirky on an SSH host/ }
    await waitFor(() => expect(screen.getByRole('menuitem', setupMenuItem)).toBeVisible())
    await userEvent.click(screen.getByRole('menuitem', setupMenuItem))
    const setupDialog = { name: 'Set up Quirky on an SSH host' }
    await waitFor(() => expect(screen.getByRole('dialog', setupDialog)).toBeVisible())
    const dialog = within(screen.getByRole('dialog', setupDialog))
    await userEvent.click(dialog.getByRole('combobox'))
    const host = { name: /Build workshop/ }
    await waitFor(() => expect(screen.getByRole('option', host)).toBeVisible())
    await userEvent.click(screen.getByRole('option', host))
    await userEvent.click(dialog.getByRole('button', { name: 'Set up' }))
    await expect(
      dialog.getByRole('button', { name: 'Setting up Quirky on Build workshop…' })
    ).toBeDisabled()
  }
}

export const ManagedServerUpdate: Story = {
  args: { surface: 'servers', state: 'managed-update' },
  play: async ({ canvas, userEvent }) => {
    const update = await canvas.findByRole('button', { name: 'Update' })
    await userEvent.click(update)
    await waitFor(() =>
      expect(canvas.queryByRole('button', { name: 'Update' })).not.toBeInTheDocument()
    )
  }
}

export const ManagedServerRollback: Story = {
  args: { surface: 'servers', state: 'managed-rollback' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText('v2026.12.29')).toBeVisible()
    const actions = await canvas.findByRole('button', { name: 'More actions for Build workshop' })
    await userEvent.click(actions)
    const rollBack = { name: 'Roll back' }
    await waitFor(() => expect(screen.getByRole('menuitem', rollBack)).toBeVisible())
    const rollback = screen.getByRole('menuitem', rollBack)
    await expect(rollback).toBeEnabled()
    await userEvent.click(rollback)
    await expect(await canvas.findByText('v2026.12.28')).toBeVisible()
    await userEvent.click(actions)
    await waitFor(() => expect(screen.getByRole('menu')).toBeVisible())
    await expect(screen.queryByRole('menuitem', { name: 'Roll back' })).not.toBeInTheDocument()
    const menu = screen.getByRole('menu')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(menu).not.toBeInTheDocument())
  }
}

export const ManagedServerRecovery: Story = {
  args: { surface: 'servers', state: 'managed-recovery' },
  play: async ({ canvas, userEvent }) => {
    const interrupted = 'A rollback was interrupted'
    await expect(await canvas.findByText(interrupted)).toBeVisible()
    const recover = canvas.getByRole('button', { name: 'Recover' })
    await expect(recover).toBeEnabled()
    await userEvent.click(recover)
    await expect(await canvas.findByText('v2026.12.28')).toBeVisible()
    await expect(canvas.queryByText(interrupted)).not.toBeInTheDocument()
    await expect(canvas.queryByRole('button', { name: 'Recover' })).not.toBeInTheDocument()
  }
}

export const ManagedServerSnapshotRecovery: Story = {
  args: { surface: 'servers', state: 'managed-snapshot-recovery' },
  play: async ({ canvas, userEvent }) => {
    const interrupted = 'An update was interrupted'
    const recover = { name: 'Recover' }
    const restore = { name: 'Restore snapshot and restart' }
    await expect(await canvas.findByText(interrupted)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', recover))
    await expect(await canvas.findByRole('button', restore)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Keep state' }))
    await expect(canvas.getByText(interrupted)).toBeVisible()
    await expect(canvas.queryByRole('button', restore)).not.toBeInTheDocument()
    await userEvent.click(await canvas.findByRole('button', recover))
    const confirm = await canvas.findByRole('button', restore)
    await waitFor(() => expect(confirm).toBeEnabled())
    await userEvent.click(confirm)
    await expect(await canvas.findByText('v2026.12.28')).toBeVisible()
    await expect(canvas.queryByText(interrupted)).not.toBeInTheDocument()
    await expect(canvas.queryByRole('button', restore)).not.toBeInTheDocument()
  }
}

export const ServerSshTunnel: Story = {
  args: { surface: 'tunnel' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Connect' }))
    await expect(
      await canvas.findByText('Reached through Build workshop, server port 6768.')
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Stop using SSH' }))
    await expect(canvas.getByRole('button', { name: 'Connect' })).toBeEnabled()
  }
}

export const SavedServer: Story = {
  args: { surface: 'servers', state: 'ready' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Studio server')).toBeVisible()
  }
}

export const CheckingServer: Story = {
  args: { surface: 'servers', state: 'checking' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Studio server')).toBeVisible()
    await expect(await canvas.findByText('Checking…')).toBeVisible()
  }
}

export const ServerUnreachable: Story = {
  args: { surface: 'servers', state: 'offline' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Unreachable')).toBeVisible()
  }
}

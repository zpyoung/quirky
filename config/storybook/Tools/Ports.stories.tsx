import { useCallback } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { SshPortsPanel } from '@/components/right-sidebar/ssh-ports-panel'
import { useAppStore } from '@/store'
import type {
  EnrichedDetectedPort,
  PortForwardEntry,
  SshConnectionState,
  UnrestoredPortForward
} from '../../../src/shared/ssh-types'
import { storyEnvironment } from '../environment'
import { installToolApi, installToolState, useToolFixture } from './file-data'

const connectionId = 'atlas-ssh'
const preview: PortForwardEntry = {
  id: 'preview',
  connectionId,
  localPort: 4300,
  remotePort: 3000,
  remoteHost: 'localhost',
  label: 'Atlas preview'
}
const detected: EnrichedDetectedPort = { port: 8080, host: 'localhost', processName: 'api-server' }
const saved: UnrestoredPortForward = {
  localPort: 5433,
  remotePort: 5432,
  remoteHost: 'localhost',
  label: 'Atlas database',
  error: 'Local address already in use'
}

type PortsArgs = {
  state?: 'typical' | 'empty' | 'reconnecting' | 'unrestored' | 'conflict' | 'submitting'
}

function PortsFixture({ state = 'typical' }: PortsArgs) {
  const setup = useCallback(() => {
    const connected: SshConnectionState = {
      targetId: connectionId,
      status: state === 'reconnecting' ? 'disconnected' : 'connected',
      error: null,
      reconnectAttempt: state === 'reconnecting' ? 2 : 0
    }
    const showServices = state === 'typical' || state === 'conflict' || state === 'submitting'
    const restoreState = installToolState({
      sshConnectionStates: new Map([[connectionId, connected]]),
      portForwardsByConnection: showServices ? { [connectionId]: [preview] } : {},
      detectedPortsByConnection: showServices ? { [connectionId]: [detected] } : {},
      unrestoredPortForwardsByConnection:
        state === 'unrestored' || state === 'reconnecting' ? { [connectionId]: [saved] } : {}
    })
    const restoreApi = installToolApi({
      shell: { openUrl: async () => {} },
      ui: { writeClipboardText: async () => {} },
      ssh: {
        addPortForward: async ({ targetId, ...change }) => {
          if (state === 'submitting') {
            return new Promise<never>(() => {})
          }
          if (state === 'conflict' && change.localPort === 8080) {
            throw new Error('EADDRINUSE')
          }
          const entry = { ...change, id: `forward-${change.localPort}`, connectionId: targetId }
          useAppStore.setState(({ portForwardsByConnection }) => ({
            portForwardsByConnection: {
              ...portForwardsByConnection,
              [targetId]: [...(portForwardsByConnection[targetId] ?? []), entry]
            }
          }))
          return entry
        },
        updatePortForward: async ({ id, targetId, ...change }) => {
          const entry = { ...change, id, connectionId: targetId }
          useAppStore.setState(({ portForwardsByConnection }) => ({
            portForwardsByConnection: {
              ...portForwardsByConnection,
              [targetId]: (portForwardsByConnection[targetId] ?? []).map((item) =>
                item.id === id ? entry : item
              )
            }
          }))
          return entry
        },
        removePortForward: async ({ id }) => {
          const removed = useAppStore
            .getState()
            .portForwardsByConnection[connectionId]?.find((item) => item.id === id)
          useAppStore.setState(({ portForwardsByConnection }) => ({
            portForwardsByConnection: {
              [connectionId]: (portForwardsByConnection[connectionId] ?? []).filter(
                (item) => item.id !== id
              )
            }
          }))
          return removed ?? null
        },
        removeSavedPortForward: async () => {
          useAppStore.setState({ unrestoredPortForwardsByConnection: {} })
        }
      }
    })
    return () => {
      restoreState()
      restoreApi()
    }
  }, [state])
  const ready = useToolFixture(setup)
  return (
    <div className="h-[540px] w-full max-w-sm border border-border bg-sidebar text-foreground">
      {ready && <SshPortsPanel activeConnectionId={connectionId} />}
    </div>
  )
}

const meta = {
  title: 'Tools/Ports',
  component: PortsFixture,
  render: (args, { globals }) => {
    const { connection, data } = storyEnvironment(globals)
    const state =
      args.state ??
      (connection === 'reconnecting' || connection === 'offline'
        ? 'reconnecting'
        : data === 'empty'
          ? 'empty'
          : data === 'error'
            ? 'unrestored'
            : 'typical')
    return <PortsFixture key={state} state={state} />
  }
} satisfies Meta<PortsArgs>
export default meta

type Story = StoryObj<typeof meta>

export const ForwardedAndDetected: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText('Atlas preview')).toBeVisible()
    await expect(canvas.getByText('api-server')).toBeVisible()
    const detectedSection = canvas.getByRole('button', { name: /Detected/ })
    await userEvent.click(detectedSection)
    await expect(canvas.queryByText('api-server')).not.toBeInTheDocument()
    await userEvent.click(detectedSection)
    await expect(canvas.getByText('api-server')).toBeVisible()
  }
}

export const EditForward: Story = {
  args: { state: 'typical' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(await canvas.findByTitle('Edit'))
    const dialog = within(await page.findByRole('dialog'))
    const label = dialog.getByRole('textbox', { name: 'Label (optional)' })
    await expect(label).toHaveValue('Atlas preview')
    await userEvent.clear(label)
    await userEvent.type(label, 'Atlas development')
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }))
    await expect(await canvas.findByText('Atlas development')).toBeVisible()
  }
}

export const EmptyForwardList: Story = {
  args: { state: 'empty' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await canvas.findByText('No forwarded ports')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Forward a Port' }))
    const dialogName = { name: 'Forward a Port' }
    await waitFor(() => expect(page.getByRole('dialog', dialogName)).toBeVisible())
    const dialog = page.getByRole('dialog', dialogName)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const Reconnecting: Story = {
  args: { state: 'reconnecting' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('SSH connection lost')).toBeVisible()
    await expect(canvas.getByText('Reconnecting...')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Remove' })).toBeVisible()
  }
}

export const SavedForwardUnavailable: Story = {
  args: { state: 'unrestored' },
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByText(/Couldn't start: Local address already in use/)
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Remove' }))
    await expect(await canvas.findByText('No forwarded ports')).toBeVisible()
  }
}

export const ForwardConflictAndRetry: Story = {
  args: { state: 'conflict' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(await canvas.findByRole('button', { name: 'Forward' }))
    const dialog = await page.findByRole('dialog', { name: 'Forward a Port' })
    const form = within(dialog)
    await expect(form.getByRole('textbox', { name: 'Remote Port' })).toHaveValue('8080')
    await userEvent.click(form.getByRole('button', { name: 'Forward' }))
    await expect(await form.findByText(/Port 8080 is already in use/)).toBeVisible()
    const localPort = form.getByRole('textbox', { name: 'Local Port' })
    await userEvent.clear(localPort)
    await userEvent.type(localPort, '8081')
    await userEvent.click(form.getByRole('button', { name: 'Forward' }))
    await expect(await canvas.findByText(':8081 → :8080')).toBeVisible()
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const ForwardInProgress: Story = {
  args: { state: 'submitting' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(await canvas.findByRole('button', { name: 'Forward' }))
    const form = within(await page.findByRole('dialog', { name: 'Forward a Port' }))
    await userEvent.click(form.getByRole('button', { name: 'Forward' }))
    await expect(await form.findByRole('button', { name: 'Forwarding...' })).toBeDisabled()
  }
}

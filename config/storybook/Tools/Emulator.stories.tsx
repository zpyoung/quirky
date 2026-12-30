import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import EmulatorPane from '@/components/emulator-pane/EmulatorPane'
import { EmulatorPaneToolbar } from '@/components/emulator-pane/emulator-pane-toolbar'
import { EmulatorDeviceFrame } from '@/components/emulator-pane/emulator-device-frame'
import {
  toSimulatorDeviceRows,
  type RawEmulatorDevice
} from '@/components/emulator-pane/emulator-device-row-mapping'
import { cancelPendingSimulatorPaneShutdown } from '@/lib/simulator-pane-shutdown-scheduler'
import { installStoryApi, runtimeStatus } from './browser-data'

const emulatorWorktree = 'storybook-emulator'
const phoneId = 'atlas-iphone'
const inventory: RawEmulatorDevice[] = [
  {
    id: phoneId,
    name: 'iPhone 16',
    backend: 'ios',
    state: 'booted',
    isAvailable: true,
    osVersion: '18.5'
  },
  {
    id: 'atlas-pixel',
    name: 'Pixel 9',
    backend: 'android',
    state: 'shutdown',
    isAvailable: true,
    apiLevel: '35'
  },
  {
    id: 'atlas-ipad',
    name: 'iPad Air',
    backend: 'ios',
    state: 'shutdown',
    isAvailable: false,
    availabilityError: 'iOS 17.5 runtime not installed'
  }
]
const devices = toSimulatorDeviceRows(inventory)

type FixtureMode = 'idle' | 'empty' | 'pending' | 'retry'
function Pane({ mode }: { mode: FixtureMode }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let attempts = 0
    const restore = installStoryApi('runtime', {
      getStatus: async () => runtimeStatus,
      call: async ({ method }) => {
        if (method === 'emulator.listDevices') {
          return {
            id: 'devices',
            ok: true,
            result: mode === 'empty' ? [] : inventory,
            _meta: { runtimeId: 'storybook' }
          }
        }
        if (method === 'emulator.attach') {
          if (mode === 'pending') {
            return new Promise(() => {})
          }
          if (mode === 'retry' && attempts++ > 0) {
            // The background pane does not subscribe to this stream or open a device socket.
            return {
              id: 'attach',
              ok: true,
              result: { attached: true, info: { deviceUdid: phoneId, streamUrl: 'about:blank' } },
              _meta: { runtimeId: 'storybook' }
            }
          }
          return {
            id: 'attach',
            ok: false,
            error: {
              code: 'emulator_attach_failed',
              message: 'The selected simulator did not respond.'
            }
          }
        }
        if (method === 'emulator.checkInput' || method === 'emulator.shutdown') {
          return { id: 'controls', ok: true, result: {}, _meta: { runtimeId: 'storybook' } }
        }
        return {
          id: 'unsupported',
          ok: false,
          error: { code: 'unsupported', message: 'Unavailable in this story' }
        }
      }
    })
    setReady(true)
    return () => {
      restore()
      // The pane's passive unmount effect schedules a delayed managed-device shutdown.
      queueMicrotask(() => cancelPendingSimulatorPaneShutdown(emulatorWorktree))
    }
  }, [mode])
  return (
    <div className="h-[34rem] w-full border border-border">
      {ready ? <EmulatorPane worktreeId={emulatorWorktree} isActive={false} /> : null}
    </div>
  )
}

function ConnectedFrame() {
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait')
  const [connected, setConnected] = useState(true)
  const [selected, setSelected] = useState(phoneId)
  const displayName = devices.find((device) => device.udid === selected)?.name ?? 'Mobile Emulator'
  return (
    <div className="flex h-[34rem] flex-col border border-border bg-background">
      <EmulatorPaneToolbar
        displayName={displayName}
        isLive={connected}
        loading={false}
        devices={devices}
        selectedUdid={selected}
        onSelectDevice={(id) => {
          setSelected(id)
          setOrientation('portrait')
        }}
        onAttach={() => setConnected(true)}
        onShutdown={() => setConnected(false)}
        onHome={() => setOrientation('portrait')}
        onRotate={() =>
          setOrientation((value) => (value === 'portrait' ? 'landscape' : 'portrait'))
        }
      />
      <div className="relative flex min-h-0 flex-1 flex-col bg-muted px-3 py-6">
        <EmulatorDeviceFrame
          worktreeId={emulatorWorktree}
          deviceName={displayName}
          loading={false}
          isLive={connected}
          visualOrientation={orientation}
          isActive={false}
          onTap={() => {}}
          onGesture={() => {}}
        />
      </div>
    </div>
  )
}

const meta = { title: 'Tools/Emulator', parameters: { layout: 'fullscreen' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const DevicePicker: Story = {
  render: () => <ConnectedFrame />,
  async play({ canvas, canvasElement, userEvent }) {
    const picker = canvas.getByRole('combobox', { name: 'Choose emulator' })
    await userEvent.click(picker)
    const body = within(canvasElement.ownerDocument.body)
    const search = await body.findByPlaceholderText('Search devices…')
    await waitFor(() => expect(search).toBeVisible())
    await userEvent.type(search, 'Pixel')
    await userEvent.click(await body.findByRole('option', { name: /Pixel 9/ }))
    await expect(picker).toHaveTextContent('Pixel 9')
    await waitFor(() => expect(search).not.toBeInTheDocument())
    await userEvent.click(picker)
    const reopened = await body.findByPlaceholderText('Search devices…')
    await expect(reopened).toHaveValue('')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(reopened).not.toBeInTheDocument())
  }
}

export const UnavailableDevice: Story = {
  render: () => <ConnectedFrame />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('combobox', { name: 'Choose emulator' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByRole('option', { name: 'Unavailable runtimes (1)' })).toBeVisible()
    )
    await userEvent.click(body.getByRole('option', { name: 'Unavailable runtimes (1)' }))
    const row = await body.findByRole('option', { name: /iPad Air/ })
    await expect(row).toHaveAttribute('aria-disabled', 'true')
    await expect(row).toHaveTextContent('iOS 17.5 runtime not installed')
  }
}

export const ConnectedToolbarAndFrame: Story = {
  render: () => <ConnectedFrame />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Emulator preview')).toBeVisible()
    await expect(canvas.getByText('Connected', { exact: true })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Rotate' })).toBeEnabled()
    await userEvent.click(canvas.getByRole('button', { name: 'Shut down emulator' }))
    await expect(canvas.getByText('Not connected')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Rotate' })).toBeDisabled()
  }
}

export const NoDevices: Story = {
  render: () => <Pane mode="empty" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('No emulator connected')).toBeVisible()
    await expect(canvas.getByRole('combobox', { name: 'Choose emulator' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'Connect' })).toBeDisabled()
  }
}

export const Disconnected: Story = {
  render: () => <Pane mode="idle" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('No emulator connected')).toBeVisible()
    await expect(canvas.getByText('Emulator preview')).toBeVisible()
  }
}

export const Connecting: Story = {
  render: () => <Pane mode="pending" />,
  async play({ canvas, userEvent }) {
    const connect = await canvas.findByRole('button', { name: 'Connect' })
    await waitFor(() => expect(connect).toBeEnabled())
    await userEvent.click(connect)
    await expect(await canvas.findByText('Connecting emulator…')).toBeVisible()
    await expect(canvas.getByRole('combobox', { name: 'Choose emulator' })).toBeDisabled()
  }
}

export const ConnectionFailedAndRetry: Story = {
  render: () => <Pane mode="retry" />,
  async play({ canvas, userEvent }) {
    const connect = await canvas.findByRole('button', { name: 'Connect' })
    await waitFor(() => expect(connect).toBeEnabled())
    await userEvent.click(connect)
    await expect(await canvas.findByText(/The selected simulator did not respond/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Connect' }))
    await expect(await canvas.findByText('Connected', { exact: true })).toBeVisible()
    await expect(
      canvas.queryByText(/The selected simulator did not respond/)
    ).not.toBeInTheDocument()
  }
}

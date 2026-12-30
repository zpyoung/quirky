import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn } from 'storybook/test'
import WebConnect from '@/web/WebConnect'
import { WebPairingSecurityNotice } from '@/web/WebPairingSecurityNotice'
import type { WebDeviceKeySupport } from '@/web/web-device-key'
import {
  readWebDeviceKeySupport,
  setWebDeviceKeySupportForTests
} from '@/web/web-device-key-support'
import type { WebPairingOffer } from '@/web/web-pairing'
import {
  clearStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment,
  type StoredWebRuntimeEnvironment
} from '@/web/web-runtime-environment'

const storageKey = 'quirky.web.runtimeEnvironment.v1'
const candidateEndpoint = 'wss://new-server.example.invalid/'
const placeholderKey = btoa('\0'.repeat(32))
const savedServer: StoredWebRuntimeEnvironment = {
  id: 'web-story-server',
  name: 'Studio Quirky',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  preferredEndpointId: 'studio-ws',
  endpoints: [
    {
      id: 'studio-ws',
      kind: 'websocket',
      label: 'WebSocket',
      endpoint: 'wss://studio.example.invalid/',
      deviceToken: 'storybook-token',
      publicKeyB64: placeholderKey
    }
  ]
}

function pairingLink(scope: WebPairingOffer['scope']): string {
  const offer: WebPairingOffer = {
    v: 2,
    endpoint: candidateEndpoint,
    deviceToken: 'storybook-offer',
    publicKeyB64: placeholderKey,
    scope
  }
  return `quirky://pair?code=${encodeURIComponent(btoa(JSON.stringify(offer)))}`
}

function pairingFixture({
  environment,
  support = 'token-insecure-origin'
}: {
  environment?: StoredWebRuntimeEnvironment
  support?: WebDeviceKeySupport
} = {}) {
  return () => {
    const storage = window.localStorage
    const storageMethods = Storage.prototype
    const { getItem, setItem, removeItem } = storageMethods
    const existingSupport = readWebDeviceKeySupport()
    const originalWebSocket = window.WebSocket
    let persisted: string | null = null

    storageMethods.getItem = function (this: Storage, key) {
      return this === storage && key === storageKey ? persisted : getItem.call(this, key)
    }
    storageMethods.setItem = function (this: Storage, key, value) {
      if (this === storage && key === storageKey) {
        persisted = value
      } else {
        setItem.call(this, key, value)
      }
    }
    storageMethods.removeItem = function (this: Storage, key) {
      if (this === storage && key === storageKey) {
        persisted = null
      } else {
        removeItem.call(this, key)
      }
    }

    // The runtime client still handles its normal unavailable path, but never opens a real socket.
    class UnavailableSocket {
      static CONNECTING = WebSocket.CONNECTING
      readyState: number = UnavailableSocket.CONNECTING
      onerror: (() => void) | null = null

      constructor() {
        queueMicrotask(() => this.onerror?.())
      }

      close(): void {
        this.readyState = originalWebSocket.CLOSED
        this.onerror = null
      }
    }
    Object.defineProperty(window, 'WebSocket', { value: UnavailableSocket })
    clearStoredWebRuntimeEnvironment()
    setWebDeviceKeySupportForTests(support)
    if (environment) {
      saveStoredWebRuntimeEnvironment(environment)
    }
    return () => {
      clearStoredWebRuntimeEnvironment()
      setWebDeviceKeySupportForTests(existingSupport)
      Object.defineProperty(window, 'WebSocket', { value: originalWebSocket })
      storageMethods.getItem = getItem
      storageMethods.setItem = setItem
      storageMethods.removeItem = removeItem
    }
  }
}

const meta = {
  title: 'Web/Pairing',
  component: WebConnect,
  tags: ['autodocs'],
  parameters: {
    controls: { disable: true },
    // Each preview needs its own browser-storage and transport fixture, including on the docs page.
    docs: { story: { inline: false } }
  },
  args: { initialPairingInput: null, onConnected: fn() }
} satisfies Meta<typeof WebConnect>

export default meta

type Story = StoryObj<typeof meta>

export const Initial: Story = {
  beforeEach: pairingFixture(),
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('heading', { name: 'Connect to Quirky' })).toBeVisible()
    const name = canvas.getByRole('textbox', { name: 'Server name' })
    await expect(name).toHaveValue('Quirky Server')
    await userEvent.tab()
    await expect(name).toHaveFocus()
    await userEvent.tab()
    await expect(canvas.getByRole('textbox', { name: 'Pairing URL or code' })).toHaveFocus()
    await expect(canvas.getByRole('button', { name: 'Connect' })).toBeDisabled()
  }
}

export const InvalidPairingInput: Story = {
  args: { initialPairingInput: 'quirky://pair?code=not-a-pairing-code' },
  beforeEach: pairingFixture(),
  async play({ args, canvas, userEvent }) {
    const input = canvas.getByRole('textbox', { name: 'Pairing URL or code' })
    await expect(input).toHaveValue(args.initialPairingInput)
    await expect(canvas.getByRole('button', { name: 'Connect' })).toBeDisabled()
    await expect(canvas.queryByText('Endpoint:')).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear saved server' }))
    await expect(input).toHaveValue('')
  }
}

export const KeepSavedServer: Story = {
  args: { initialPairingInput: pairingLink('runtime'), confirmReplacingSavedServer: true },
  beforeEach: pairingFixture({ environment: savedServer }),
  async play({ args, canvas, userEvent }) {
    await expect(canvas.getByText(/different server than "Studio Quirky"/)).toBeVisible()
    await expect(canvas.getByText(candidateEndpoint)).toBeVisible()
    await expect(args.onConnected).not.toHaveBeenCalled()
    await userEvent.click(canvas.getByRole('button', { name: 'Keep saved server' }))
    await expect(args.onConnected).toHaveBeenCalledOnce()
  }
}

export const ReplacementUnavailable: Story = {
  args: { initialPairingInput: pairingLink('runtime'), confirmReplacingSavedServer: true },
  beforeEach: pairingFixture({ environment: savedServer }),
  async play({ args, canvas, userEvent }) {
    const connect = canvas.getByRole('button', { name: 'Connect' })
    await userEvent.click(connect)
    await expect(
      await canvas.findByText(/could not connect to the remote Quirky runtime/i)
    ).toBeVisible()
    await expect(connect).toBeEnabled()
    await expect(canvas.getByRole('button', { name: 'Keep saved server' })).toBeEnabled()
    await expect(args.onConnected).not.toHaveBeenCalled()
  }
}

export const LegacyLinkUnavailable: Story = {
  args: { initialPairingInput: pairingLink(undefined) },
  beforeEach: pairingFixture(),
  async play({ canvas, userEvent }) {
    const unavailable = /could not connect to the remote Quirky runtime/i
    const connect = canvas.getByRole('button', { name: 'Connect' })
    await expect(await canvas.findByText(unavailable)).toBeVisible()
    await expect(connect).toBeEnabled()
    await userEvent.click(connect)
    await expect(await canvas.findByText(unavailable)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear saved server' }))
    await expect(canvas.queryByText(unavailable)).not.toBeInTheDocument()
    await expect(connect).toBeDisabled()
  }
}

export const MobileLinkRejected: Story = {
  args: { initialPairingInput: pairingLink('mobile') },
  beforeEach: pairingFixture(),
  async play({ canvas }) {
    await expect(
      await canvas.findByText(/this QR code grants limited \(mobile\) access/i)
    ).toBeVisible()
  }
}

export const SessionOnlyPairing: Story = {
  beforeEach: pairingFixture({ support: 'session-no-ed25519' }),
  async play({ canvas }) {
    await expect(canvas.getByText(/this pairing lasts only while this tab is open/i)).toBeVisible()
  }
}

export const ReusableCodeNotice: Story = {
  beforeEach: pairingFixture({ environment: savedServer, support: 'session-no-ed25519' }),
  render: () => <WebPairingSecurityNotice />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(/keeps a reusable pairing code/i)
    await userEvent.click(canvas.getByRole('button', { name: 'Hide' }))
    await expect(canvas.queryByRole('status')).not.toBeInTheDocument()
  }
}

export const SessionOnlyNotice: Story = {
  beforeEach: pairingFixture({
    environment: { ...savedServer, sessionOnly: true },
    support: 'session-no-ed25519'
  }),
  render: () => <WebPairingSecurityNotice />,
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(/only while this tab is open/i)
  }
}

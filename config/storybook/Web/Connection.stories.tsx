import { useState, type ComponentProps } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { RuntimeHostStatusRow } from '@/components/status-bar/RuntimeHostStatusRow'
import { runtimeHostBlockedCopy } from '@/components/status-bar/remote-host-connection-status'
import { TerminalRemoteRuntimeReconnectBanner } from '@/components/terminal-pane/TerminalRemoteRuntimeReconnectBanner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'

const hostLabel = 'Studio Quirky'

function DisconnectedHost({ onConnect }: { onConnect: () => void }): React.JSX.Element {
  const [state, setState] = useState<'disconnected' | 'connected'>('disconnected')
  return (
    <RuntimeHostStatusRow
      label={hostLabel}
      state={state}
      onConnect={async () => {
        onConnect()
        setState('connected')
      }}
      onDisconnect={async () => setState('disconnected')}
    />
  )
}

function WebContent({ failed }: { failed: boolean }): React.JSX.Element {
  if (failed) {
    throw new Error('Storybook fixture: renderer failed to open')
  }
  return <RuntimeHostStatusRow label={hostLabel} state="disconnected" />
}

function RecoverableWebRoot(): React.JSX.Element {
  const [failed, setFailed] = useState(true)
  return (
    <div className="w-full" onClickCapture={() => setFailed(false)}>
      <RecoverableRenderErrorBoundary
        boundaryId="web.root"
        surface="web-root"
        reportAsCrash={false}
        title={translate('app.recoverableError.webTitle', 'Quirky web hit a renderer error.')}
        description={translate(
          'app.recoverableError.webDescription',
          'Retry the web client or reconnect to the paired runtime.'
        )}
      >
        <WebContent failed={failed} />
      </RecoverableRenderErrorBoundary>
    </div>
  )
}

function RetryableTerminalConnection(
  props: ComponentProps<typeof TerminalRemoteRuntimeReconnectBanner>
): React.JSX.Element {
  const [phase, setPhase] = useState(props.phase)
  return (
    <TerminalRemoteRuntimeReconnectBanner
      {...props}
      phase={phase}
      onReconnect={() => {
        props.onReconnect()
        setPhase('recovering')
      }}
    />
  )
}

const meta = {
  title: 'Web/Connection',
  component: TerminalRemoteRuntimeReconnectBanner,
  tags: ['autodocs'],
  args: { phase: 'disconnected', onReconnect: fn() },
  decorators: [
    (Story) => (
      <div className="relative flex min-h-52 w-full max-w-2xl items-start bg-background p-6 text-foreground">
        <Story />
      </div>
    )
  ]
} satisfies Meta<typeof TerminalRemoteRuntimeReconnectBanner>

export default meta

type Story = StoryObj<typeof meta>

export const Disconnected: Story = {
  globals: { connection: 'offline' },
  render: ({ onReconnect }) => <DisconnectedHost onConnect={onReconnect} />,
  async play({ args, canvas, userEvent }) {
    await expect(canvas.getByText('Disconnected')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Connect' }))
    await expect(canvas.getByText('Connected')).toBeVisible()
    await expect(args.onReconnect).toHaveBeenCalledOnce()
    await userEvent.click(canvas.getByRole('button', { name: 'Disconnect' }))
    await expect(canvas.getByText('Disconnected')).toBeVisible()
  }
}

export const AccessRevoked: Story = {
  globals: { connection: 'offline' },
  render: ({ onReconnect }) => (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">Remote hosts</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <RuntimeHostStatusRow
          label={hostLabel}
          state="disconnected"
          blocked={{ ...runtimeHostBlockedCopy('access-revoked'), recovery: 'repair' }}
          onRecover={onReconnect}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  ),
  async play({ args, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    const revokedHostName = /Studio Quirky.*Access revoked/i
    const revokedHost = await page.findByRole('menuitem', { name: revokedHostName })
    await waitFor(() => expect(revokedHost).toBeVisible())
    await userEvent.keyboard('{ArrowDown}')
    await expect(revokedHost).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}')

    const submenu = within(await page.findByRole('menu', { name: revokedHostName }))
    // Radix mounts the portal before its fade-in makes the contents visible.
    await waitFor(() => expect(submenu.getByText(/re-pair with a new pairing link/i)).toBeVisible())
    const repair = submenu.getByRole('menuitem', { name: 'Re-pair…' })
    await expect(repair).toBeVisible()
    await expect(repair).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(args.onReconnect).toHaveBeenCalledOnce()
  }
}

export const ReconnectRequired: Story = {
  globals: { connection: 'offline' },
  render: (args) => <RetryableTerminalConnection key={args.phase} {...args} />,
  async play({ args, canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Remote runtime disconnected')
    await userEvent.click(canvas.getByRole('button', { name: 'Reconnect' }))
    await expect(canvas.getByRole('status')).toHaveTextContent('Reconnecting to remote runtime')
    await expect(args.onReconnect).toHaveBeenCalledOnce()
  }
}

export const AutomaticReconnect: Story = {
  args: { phase: 'backoff' },
  globals: { connection: 'reconnecting' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(/retrying automatically/i)
    await expect(canvas.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument()
  }
}

export const PairingRefused: Story = {
  args: { pairingRefused: true },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(/no longer accepts this computer/i)
    await expect(canvas.getByRole('button', { name: 'Reconnect' })).toBeEnabled()
  }
}

export const AwaitingSshSignIn: Story = {
  args: { awaitingSignIn: true },
  async play({ args, canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Waiting for SSH sign-in')
    await userEvent.click(canvas.getByRole('button', { name: 'Sign in' }))
    await expect(args.onReconnect).toHaveBeenCalledOnce()
  }
}

export const ReplacedRuntime: Story = {
  args: { pairingRefused: true, onOpenReplacedServerSettings: fn() },
  async play({ args, canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(/runs a different Quirky server/i)
    await userEvent.click(canvas.getByRole('button', { name: 'Open server settings' }))
    await expect(args.onOpenReplacedServerSettings).toHaveBeenCalledOnce()
    await expect(args.onReconnect).not.toHaveBeenCalled()
  }
}

export const RendererRecovery: Story = {
  render: () => <RecoverableWebRoot />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('alert')).toHaveTextContent(/Quirky web hit a renderer error/i)
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(canvas.getByText(hostLabel)).toBeVisible()
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

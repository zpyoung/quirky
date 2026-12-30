import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import { askBrowserPagePrompt } from '@/components/browser-pane/browser-page-prompts'
import { ClientHostedBrowserUnavailableNotice } from '@/components/browser-pane/client-hosted-browser-unavailable-notice'
import { BrowserLoadFailureOverlay } from '@/components/browser-pane/navigate/browser-load-failure-overlay'
import { SshRoutedBrowserPageGate } from '@/components/browser-pane/assemble-chrome/ssh-routed-browser-page-gate'
import { useAppStore } from '@/store'
import type {
  BrowserPagePromptKind,
  BrowserPagePromptRequest
} from '../../../src/shared/browser-page-prompt'
import { getDefaultSettings } from '../../../src/shared/constants'
import { installStoryApi, pageOrigin, pageUrl, runtimeStatus, worktreeId } from './browser-data'

function PagePrompt<K extends BrowserPagePromptKind>({
  request
}: {
  request: BrowserPagePromptRequest<K>
}) {
  const confirm = useConfirmationDialog()
  useEffect(() => {
    const controller = new AbortController()
    void askBrowserPagePrompt(confirm, request, controller.signal)
    return () => controller.abort()
  }, [confirm, request])
  return null
}

function LoadFailure() {
  const [failed, setFailed] = useState(true)
  return (
    <div className="relative h-80 bg-background">
      {failed ? (
        <BrowserLoadFailureOverlay
          loadError={{ code: -105, description: 'ERR_NAME_NOT_RESOLVED', validatedUrl: pageUrl }}
          onRetry={() => setFailed(false)}
        />
      ) : null}
    </div>
  )
}

const sshWorktreeId = 'storybook-ssh::/fixture/atlas'
const noPages: string[] = []

function SshRoute({ pending = false, forwardingBlocked = false }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const { repos, sshConnectionStates, settings, updateSettings } = useAppStore.getState()
    useAppStore.setState({
      repos: [
        {
          id: 'storybook-ssh',
          path: '/fixture/atlas',
          displayName: 'Atlas',
          badgeColor: 'blue',
          addedAt: 0,
          executionHostId: 'ssh:storybook-host'
        }
      ],
      settings: getDefaultSettings('/fixture'),
      updateSettings: async (updates) => {
        useAppStore.setState((state) => ({
          settings: { ...(state.settings ?? getDefaultSettings('/fixture')), ...updates }
        }))
      },
      sshConnectionStates: new Map(sshConnectionStates).set('storybook-host', {
        targetId: 'storybook-host',
        status: 'disconnected',
        error: null,
        reconnectAttempt: 0
      })
    })
    let attempts = 0
    const restore = installStoryApi('browser', {
      prepareSshWorkspacePartition: async () => {
        if (pending || attempts++ > 0) {
          return new Promise(() => {})
        }
        throw new Error(
          forwardingBlocked
            ? 'browser_local_route_forwarding_blocked'
            : 'browser_local_route_ssh_unavailable'
        )
      }
    })
    setReady(true)
    return () => {
      restore()
      useAppStore.setState({ repos, sshConnectionStates, settings, updateSettings })
    }
  }, [forwardingBlocked, pending])
  return (
    <div className="h-64 bg-background">
      {ready ? (
        <SshRoutedBrowserPageGate
          worktreeId={sshWorktreeId}
          sessionProfileId={null}
          pageIds={noPages}
        >
          {() => <div />}
        </SshRoutedBrowserPageGate>
      ) : null}
    </div>
  )
}

const pairedEnvironmentId = 'storybook-paired'
function PairedNotice({ noServerBrowser = false }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const { runtimeStatusByEnvironmentId } = useAppStore.getState()
    const restore = installStoryApi('runtimeEnvironments', {
      call: async () => ({
        id: 'paired',
        ok: false,
        error: { code: 'unavailable', message: 'No paired host in this story' }
      })
    })
    if (noServerBrowser) {
      useAppStore.setState({
        runtimeStatusByEnvironmentId: new Map(runtimeStatusByEnvironmentId).set(
          pairedEnvironmentId,
          { status: runtimeStatus, checkedAt: 0 }
        )
      })
    }
    setReady(true)
    return () => {
      restore()
      useAppStore.setState({ runtimeStatusByEnvironmentId })
    }
  }, [noServerBrowser])
  return (
    <div className="relative h-80 bg-background">
      {ready ? (
        <ClientHostedBrowserUnavailableNotice
          runtimeEnvironmentId={pairedEnvironmentId}
          worktreeId={worktreeId}
          lastCommittedUrl={pageUrl}
          placementHostClientId="storybook-other-desktop"
        />
      ) : null}
    </div>
  )
}

const meta = {
  title: 'Tools/Browser Overlays',
  parameters: { layout: 'fullscreen' }
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const SitePermission: Story = {
  render: () => (
    <PagePrompt<'site-permission'>
      request={{
        requestId: 'permission',
        kind: 'site-permission',
        details: { origin: pageOrigin, permissions: ['camera', 'microphone'] }
      }}
    />
  ),
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(body.getByText(/atlas\.example\.test wants to/)).toBeVisible()
      await expect(body.getByRole('button', { name: 'Block' })).toBeVisible()
      await expect(body.getByRole('button', { name: 'Allow' })).toBeVisible()
    })
  }
}

export const JavaScriptPrompt: Story = {
  render: () => (
    <PagePrompt<'javascript-dialog'>
      request={{
        requestId: 'js',
        kind: 'javascript-dialog',
        details: {
          origin: pageOrigin,
          type: 'prompt',
          message: 'Name this draft',
          defaultPromptText: 'Atlas draft'
        }
      }}
    />
  ),
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const answer = await body.findByRole('textbox', { name: 'Answer' })
    await expect(answer).toHaveValue('Atlas draft')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(answer).not.toBeInTheDocument())
  }
}

export const JavaScriptAlert: Story = {
  render: () => (
    <PagePrompt<'javascript-dialog'>
      request={{
        requestId: 'alert',
        kind: 'javascript-dialog',
        details: {
          origin: pageOrigin,
          type: 'alert',
          message: 'Draft saved.',
          defaultPromptText: ''
        }
      }}
    />
  ),
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(body.getByText('Draft saved.')).toBeVisible()
      await expect(body.getByRole('button', { name: 'OK' })).toBeVisible()
    })
    await expect(body.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
  }
}

export const JavaScriptConfirmation: Story = {
  render: () => (
    <PagePrompt<'javascript-dialog'>
      request={{
        requestId: 'confirm',
        kind: 'javascript-dialog',
        details: {
          origin: pageOrigin,
          type: 'confirm',
          message: 'Discard this draft?',
          defaultPromptText: ''
        }
      }}
    />
  ),
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(body.getByText('Discard this draft?')).toBeVisible()
      await expect(body.getByRole('button', { name: 'Cancel' })).toBeVisible()
    })
  }
}

export const HttpAuthentication: Story = {
  render: () => (
    <PagePrompt<'http-auth'>
      request={{
        requestId: 'auth',
        kind: 'http-auth',
        details: { origin: pageOrigin, retry: false }
      }}
    />
  ),
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(body.getByRole('textbox', { name: 'Username' })).toBeVisible()
      await expect(body.getByLabelText('Password')).toBeVisible()
    })
  }
}

export const RejectedCredentials: Story = {
  render: () => (
    <PagePrompt<'http-auth'>
      request={{
        requestId: 'auth-retry',
        kind: 'http-auth',
        details: { origin: pageOrigin, retry: true }
      }}
    />
  ),
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText(/username or password didn't work/)).toBeVisible())
  }
}

export const ExternalApplication: Story = {
  render: () => (
    <PagePrompt<'external-app'>
      request={{
        requestId: 'external',
        kind: 'external-app',
        details: {
          origin: pageOrigin,
          appName: 'Calendar',
          scheme: 'webcal',
          rememberSite: pageOrigin
        }
      }}
    />
  ),
  async play({ canvasElement }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(body.getByRole('button', { name: 'Open Calendar' })).toBeVisible()
      await expect(body.getByRole('checkbox')).toBeVisible()
    })
  }
}

export const PageLoadFailure: Story = {
  render: () => <LoadFailure />,
  async play({ canvas, userEvent }) {
    const retry = canvas.getByRole('button', { name: 'Retry' })
    await expect(retry).toBeVisible()
    await userEvent.click(retry)
    await expect(retry).not.toBeInTheDocument()
  }
}

export const PairedServerPage: Story = {
  render: () => <PairedNotice />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('This tab runs on your server')).toBeVisible()
    const details = canvas.getByRole('button', { name: 'Details' })
    await userEvent.click(details)
    await expect(details).toHaveAttribute('aria-expanded', 'true')
  }
}

export const PairedServerWithoutBrowser: Story = {
  render: () => <PairedNotice noServerBrowser />,
  async play({ canvas }) {
    await expect(await canvas.findByText('This server has no browser.')).toBeVisible()
  }
}

export const SshConnecting: Story = {
  render: () => <SshRoute pending />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Connecting through the SSH host')).toBeVisible()
  }
}

export const SshForwardingBlocked: Story = {
  render: () => <SshRoute forwardingBlocked />,
  async play({ canvas }) {
    await expect(await canvas.findByText('The SSH server blocks browser traffic')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Try anyway' })).toBeVisible()
  }
}

export const SshConnectionUnavailable: Story = {
  render: () => <SshRoute />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('SSH connection unavailable')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('Connecting through the SSH host')).toBeVisible()
  }
}

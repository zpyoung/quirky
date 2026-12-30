import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { McpOAuthDialog } from '@/components/settings/mcp-servers/McpOAuthDialog'
import { Button } from '@/components/ui/button'
import {
  ALL_MCP_SERVER_WORKSPACES,
  type McpOAuthAttemptStatus,
  type McpServer
} from '../../../src/shared/mcp-servers/mcp-servers'
import { installAiFixture, localHost, useAiFixture } from './ai-data'

const server: McpServer = {
  id: 'storybook-design-library',
  name: 'Design Library',
  detail: 'https://design.example.test/mcp',
  transport: 'http',
  secretNames: [],
  targetSealed: false,
  agentsOff: [],
  workspaces: ALL_MCP_SERVER_WORKSPACES,
  oauthSignedIn: false
}
const issuer = 'https://sign-in.example.test'
const authorizationUrl = `${issuer}/authorize`
const callbackAddress = 'http://127.0.0.1/storybook-callback?code=sample'
const failure = 'The authorization server did not respond. Try again.'

function field(params: unknown, key: string): unknown {
  return typeof params === 'object' && params !== null ? Reflect.get(params, key) : undefined
}

function McpSignIn({ failFirst = false }: { failFirst?: boolean }) {
  const [open, setOpen] = useState(true)
  const ready = useAiFixture(() => {
    let shouldFail = failFirst
    let nextAttempt = 0
    let activeAttempt: string | null = null
    let status: McpOAuthAttemptStatus = 'waiting'
    const assertAttempt = (params: unknown) => {
      if (activeAttempt === null || field(params, 'attemptId') !== activeAttempt) {
        throw new Error('Unknown story sign-in attempt.')
      }
    }
    return installAiFixture(
      {},
      {
        'mcpServers.oauth.start': (params) => {
          const requestedIssuer = field(params, 'issuer')
          if (
            field(params, 'id') !== server.id ||
            (requestedIssuer && requestedIssuer !== issuer)
          ) {
            throw new Error('Use the sample authorization server or leave it blank.')
          }
          if (shouldFail) {
            shouldFail = false
            throw new Error(failure)
          }
          activeAttempt = `storybook-sign-in-${++nextAttempt}`
          status = 'waiting'
          return { attemptId: activeAttempt, authorizationUrl }
        },
        'mcpServers.oauth.status': (params) => {
          assertAttempt(params)
          return { status }
        },
        'mcpServers.oauth.finish': (params) => {
          assertAttempt(params)
          if (field(params, 'redirect') !== callbackAddress) {
            throw new Error(`Use the sample callback: ${callbackAddress}`)
          }
          status = 'signed-in'
          return { status }
        },
        'mcpServers.oauth.cancel': (params) => {
          assertAttempt(params)
          activeAttempt = null
        }
      },
      {
        shell: {
          openUrl: async (url) => {
            if (url !== authorizationUrl || activeAttempt === null) {
              throw new Error('Unexpected story authorization address.')
            }
          }
        }
      }
    )
  })
  return ready ? (
    <>
      <Button onClick={() => setOpen(true)}>Sign in to Design Library</Button>
      {open && (
        <McpOAuthDialog host={localHost.target} server={server} onClose={() => setOpen(false)} />
      )}
    </>
  ) : null
}

const meta = {
  title: 'Settings/MCP Sign-in',
  component: McpSignIn,
  render: (args) => <McpSignIn key={String(args.failFirst)} {...args} />
} satisfies Meta<typeof McpSignIn>
export default meta

type Story = StoryObj<typeof meta>

export const Authorization: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog', { name: 'Sign in to Design Library' }))
    const issuerField = dialog.getByLabelText('Authorization server (optional)')
    await waitFor(() => expect(issuerField).toBeVisible())
    await userEvent.type(issuerField, issuer)
    await userEvent.click(dialog.getByRole('button', { name: 'Prepare sign-in' }))
    const browser = await dialog.findByRole('button', { name: 'Open sign-in page' })
    await waitFor(() => expect(browser).toBeEnabled())
    await userEvent.click(browser)
    await waitFor(() => expect(browser).toBeEnabled())
    await expect(dialog.queryByRole('alert')).not.toBeInTheDocument()
    await waitFor(() => expect(dialog.getByLabelText('Callback address')).toBeVisible())
  }
}

export const ManualCallback: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const modal = await page.findByRole('dialog', { name: 'Sign in to Design Library' })
    const dialog = within(modal)
    await waitFor(() => expect(modal).toBeVisible())
    await userEvent.click(dialog.getByRole('button', { name: 'Prepare sign-in' }))
    const callback = await dialog.findByLabelText('Callback address')
    const finish = dialog.getByRole('button', { name: 'Finish sign-in' })
    await waitFor(() => expect(callback).toBeEnabled())
    await expect(finish).toBeDisabled()
    await userEvent.type(callback, callbackAddress)
    await userEvent.click(finish)
    await waitFor(() => expect(modal).not.toBeInTheDocument())
    await userEvent.click(canvas.getByRole('button', { name: 'Sign in to Design Library' }))
    const reopened = within(await page.findByRole('dialog', { name: 'Sign in to Design Library' }))
    await userEvent.click(reopened.getByRole('button', { name: 'Prepare sign-in' }))
    const freshCallback = await reopened.findByLabelText('Callback address')
    await waitFor(() => expect(freshCallback).toBeEnabled())
    await expect(freshCallback).toHaveValue('')
    await userEvent.type(freshCallback, callbackAddress)
    await expect(reopened.getByRole('button', { name: 'Finish sign-in' })).toBeEnabled()
  }
}

export const FailedAndRetry: Story = {
  args: { failFirst: true },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const modal = await page.findByRole('dialog', { name: 'Sign in to Design Library' })
    const dialog = within(modal)
    await waitFor(() => expect(modal).toBeVisible())
    const prepare = dialog.getByRole('button', { name: 'Prepare sign-in' })
    await userEvent.click(prepare)
    const alert = await dialog.findByRole('alert')
    await waitFor(() => expect(alert).toBeVisible())
    await expect(alert).toHaveTextContent(failure)
    await waitFor(() => expect(prepare).toBeEnabled())
    await userEvent.click(prepare)
    await waitFor(() => expect(dialog.getByLabelText('Callback address')).toBeVisible())
    await expect(alert).not.toBeInTheDocument()
  }
}

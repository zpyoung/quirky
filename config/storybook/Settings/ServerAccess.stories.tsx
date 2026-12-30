import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { RemoteServerUpdateDialog } from '@/components/settings/RemoteServerUpdateDialog'
import { RuntimeRepairDialog } from '@/components/settings/RuntimeRepairDialog'
import { SshPassphraseDialog } from '@/components/settings/SshPassphraseDialog'
import { Toaster } from 'sonner'
import { useSetupSession } from '../Setup/setup-data'
import { storyEnvironment } from '../environment'
import {
  batchUpdateSession,
  credentialSession,
  repairServer,
  repairSession,
  wrongServerLink
} from './server-access-data'
import { studioAccessLink } from './server-data'

function CredentialPrompt({ mode }: { mode: Parameters<typeof credentialSession>[0] }) {
  const ready = useSetupSession(() => credentialSession(mode))
  return ready ? (
    <>
      <SshPassphraseDialog />
      <Toaster />
    </>
  ) : null
}

function RepairPrompt({ theme }: { theme: 'light' | 'dark' }) {
  const [open, setOpen] = useState(true)
  const ready = useSetupSession(repairSession)
  return ready ? (
    <>
      <RuntimeRepairDialog
        open={open}
        onOpenChange={setOpen}
        environmentId={repairServer.id}
        name={repairServer.name}
      />
      <Toaster theme={theme} />
    </>
  ) : null
}

function UpdatePrompt() {
  const ready = useSetupSession(batchUpdateSession)
  return ready ? <RemoteServerUpdateDialog /> : null
}

const meta = {
  title: 'Settings/Server Access',
  parameters: { layout: 'fullscreen' }
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

export const HostVerification: Story = {
  render: () => <CredentialPrompt mode="verification" />,
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'SSH Verification' })
    await waitFor(() => expect(dialog).toBeVisible())
    const prompt = within(dialog)
    await expect(prompt.getByText('Build workshop')).toBeVisible()
    await userEvent.type(prompt.getByRole('textbox', { name: 'Verification response' }), '246810')
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const KeyPassphraseQueue: Story = {
  render: () => <CredentialPrompt mode="key-queue" />,
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'SSH Key Passphrase' })
    await waitFor(() => expect(dialog).toBeVisible())
    const prompt = within(dialog)
    const unlock = prompt.getByRole('button', { name: 'Unlock' })
    await expect(unlock).toBeDisabled()
    await userEvent.type(prompt.getByLabelText('Passphrase for ~/.ssh/story_build'), 'sample-key')
    await userEvent.click(unlock)
    const nextKey = await prompt.findByLabelText('Passphrase for ~/.ssh/story_deploy')
    await expect(nextKey).toHaveValue('')
    await expect(unlock).toBeDisabled()
    await userEvent.click(prompt.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const RevokedSession: Story = {
  render: (_args, { globals }) => <RepairPrompt theme={storyEnvironment(globals).theme} />,
  parameters: {
    docs: { description: { story: `Synthetic replacement access link: \`${studioAccessLink}\`.` } }
  },
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'Re-pair Studio server' })
    await waitFor(() => expect(dialog).toBeVisible())
    const prompt = within(dialog)
    await expect(prompt.getByText(/Studio server no longer accepts this computer/)).toBeVisible()
    const input = prompt.getByRole('textbox', { name: 'Access link' })
    await expect(prompt.getByRole('button', { name: 'Re-pair' })).toBeDisabled()
    await userEvent.click(input)
    await userEvent.paste(studioAccessLink)
    await userEvent.click(prompt.getByRole('button', { name: 'Re-pair' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() => expect(body.getByText('Re-paired with Studio server')).toBeVisible())
  }
}

export const IncorrectServer: Story = {
  render: RevokedSession.render,
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'Re-pair Studio server' })
    await waitFor(() => expect(dialog).toBeVisible())
    const prompt = within(dialog)
    const input = prompt.getByRole('textbox', { name: 'Access link' })
    await userEvent.click(input)
    await userEvent.paste(wrongServerLink)
    await userEvent.click(prompt.getByRole('button', { name: 'Re-pair' }))
    await waitFor(() =>
      expect(
        within(prompt.getByRole('alert')).getByText('This link is for a different server')
      ).toBeVisible()
    )
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(prompt.getByRole('button', { name: 'Re-pair' })).toBeEnabled()
  }
}

export const BatchUpdate: Story = {
  render: () => <UpdatePrompt />,
  play: async ({ canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await body.findByRole('dialog', { name: 'Update Remote Quirky Servers' })
    const prompt = within(dialog)
    const update = await prompt.findByRole('button', { name: 'Update all 2 servers' })
    const warning = /may briefly disconnect/
    await waitFor(async () => {
      await expect(update).toBeEnabled()
      const restartWarning = prompt.getByText(warning)
      await expect(restartWarning).toBeVisible()
      await expect(restartWarning).toHaveTextContent(/\b3 live tabs\b/)
      await expect(restartWarning).toHaveTextContent(/\b5 (?:live|terminal) panes\b/)
    })
    await expect(prompt.getByText('Studio server')).toBeVisible()
    await expect(prompt.getByText('Render server')).toBeVisible()
    await userEvent.click(update)
    await waitFor(async () => {
      await expect(prompt.getByText('All servers are up to date.')).toBeVisible()
      const updated = prompt.getAllByText('Updated')
      await expect(updated).toHaveLength(2)
      for (const status of updated) {
        await expect(status).toBeVisible()
      }
      await expect(prompt.queryByText(warning)).not.toBeInTheDocument()
    })
  }
}

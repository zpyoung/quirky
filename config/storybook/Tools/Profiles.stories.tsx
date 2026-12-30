import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Toaster } from 'sonner'
import { BrowserToolbarProfileDialogs } from '@/components/browser-pane/assemble-chrome/browser-toolbar-profile-dialogs'
import { BrowserDataImportDialog } from '@/components/settings/BrowserDataImportDialog'
import { CookiesImportedBanner } from '@/components/browser-pane/assemble-chrome/browser-page-chrome-banners'
import { useAppStore } from '@/store'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { historyEntry, installStoryApi } from './browser-data'

function ProfileDialog({ switching = false, busy = false }) {
  const [open, setOpen] = useState(true)
  const [name, setName] = useState(busy ? 'Atlas QA' : '')
  return (
    <BrowserToolbarProfileDialogs
      pendingSwitchProfileId={switching && open ? 'atlas-qa' : undefined}
      onPendingSwitchChange={setOpen}
      onConfirmSwitch={() => setOpen(false)}
      newProfileDialogOpen={!switching && open}
      onNewProfileDialogOpenChange={setOpen}
      newProfileName={name}
      onNewProfileNameChange={setName}
      isCreatingProfile={busy}
      onCreateProfile={() => setOpen(false)}
      onCancelNewProfile={() => setOpen(false)}
    />
  )
}

type Discovery = 'available' | 'busy' | 'empty' | 'failed' | 'locked' | 'permission-denied'
function BrowserImport({
  discovery,
  theme
}: {
  discovery: Discovery
  theme?: StoryEnvironment['theme']
}) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const { browserUrlHistory } = useAppStore.getState()
    const restore = installStoryApi('browser', {
      sessionDetectBrowserDataSources: async () => {
        if (discovery === 'busy') {
          return new Promise(() => {})
        }
        if (discovery === 'failed') {
          throw new Error('Unavailable profile catalog')
        }
        return discovery === 'empty'
          ? []
          : [
              {
                family: 'chrome',
                label: 'Chrome',
                profiles: [
                  {
                    name: 'QA profile',
                    directory: 'Profile 1',
                    categories: { history: true, cookies: true }
                  }
                ]
              }
            ]
      },
      sessionImportBrowserData: async () =>
        discovery === 'locked' || discovery === 'permission-denied'
          ? { ok: true, history: { ok: false, reason: discovery } }
          : { ok: true, history: { ok: true, entries: [historyEntry], skippedCount: 0 } }
    })
    setReady(true)
    return () => {
      restore()
      useAppStore.setState({ browserUrlHistory })
    }
  }, [discovery])
  return ready ? (
    <>
      <BrowserDataImportDialog
        hostId="local"
        hostLabel="This computer"
        profileId="atlas-qa"
        profileLabel="Atlas QA"
      />
      <Toaster theme={theme} />
    </>
  ) : null
}

function ImportedCookies() {
  const [show, setShow] = useState(true)
  return show ? (
    <CookiesImportedBanner
      count={12}
      onReloadPage={() => setShow(false)}
      onDismiss={() => setShow(false)}
    />
  ) : null
}

const meta = { title: 'Tools/Browser Profiles' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const CreateProfile: Story = {
  render: () => <ProfileDialog />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const name = await body.findByPlaceholderText('Profile name')
    const create = body.getByRole('button', { name: 'Create' })
    await expect(create).toBeDisabled()
    await userEvent.type(name, 'Atlas QA')
    await expect(create).toBeEnabled()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(name).not.toBeInTheDocument())
  }
}

export const CreatingProfile: Story = {
  render: () => <ProfileDialog busy />,
  async play({ canvasElement }) {
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole('button', { name: 'Creating…' })
    ).toBeDisabled()
  }
}

export const SwitchProfile: Story = {
  render: () => <ProfileDialog switching />,
  async play({ canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText(/Any unsaved form data will be lost/)).toBeVisible())
    const cancel = body.getByRole('button', { name: 'Cancel' })
    await userEvent.click(cancel)
    await waitFor(() => expect(cancel).not.toBeInTheDocument())
  }
}

export const ImportBrowserData: Story = {
  render: (_args, { globals }) => (
    <BrowserImport discovery="available" theme={storyEnvironment(globals).theme} />
  ),
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import Browser Data…' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('QA profile')).toBeVisible())
    const submit = body.getByRole('button', { name: 'Import' })
    await expect(submit).toBeDisabled()
    await userEvent.click(body.getByRole('checkbox', { name: 'Browsing history' }))
    await userEvent.click(submit)
    await waitFor(() => expect(body.getByText(/New or updated history entries:/)).toBeVisible())
  }
}

export const DiscoveringImportSources: Story = {
  render: () => <BrowserImport discovery="busy" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import Browser Data…' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Looking for browsers…')).toBeVisible())
  }
}

export const NoImportSources: Story = {
  render: () => <BrowserImport discovery="empty" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import Browser Data…' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByText(/No browser profiles with importable data/)).toBeVisible()
    )
  }
}

export const ImportDiscoveryUnavailable: Story = {
  render: () => <BrowserImport discovery="failed" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import Browser Data…' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText(/Could not read browser profiles/)).toBeVisible())
  }
}

export const SourceBrowserLocked: Story = {
  render: (_args, { globals }) => (
    <BrowserImport discovery="locked" theme={storyEnvironment(globals).theme} />
  ),
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import Browser Data…' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByRole('checkbox', { name: 'Browsing history' })).toBeVisible()
    )
    await userEvent.click(body.getByRole('checkbox', { name: 'Browsing history' }))
    await userEvent.click(body.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(body.getByText(/Close the source browser completely/)).toBeVisible())
  }
}

export const ImportPermissionDenied: Story = {
  render: (_args, { globals }) => (
    <BrowserImport discovery="permission-denied" theme={storyEnvironment(globals).theme} />
  ),
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Import Browser Data…' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByRole('checkbox', { name: 'Browsing history' })).toBeVisible()
    )
    await userEvent.click(body.getByRole('checkbox', { name: 'Browsing history' }))
    await userEvent.click(body.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(body.getByText(/Allow Full Disk Access for Quirky/)).toBeVisible())
  }
}

export const CookiesImported: Story = {
  render: () => <ImportedCookies />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Imported 12 cookies')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Dismiss' }))
    await expect(canvas.queryByText('Imported 12 cookies')).not.toBeInTheDocument()
  }
}

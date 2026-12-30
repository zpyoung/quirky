import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { NotificationCardStack } from '@/components/NotificationCardStack'
import { UpdateCard } from '@/components/UpdateCard'
import { UpdateStatusSegment } from '@/components/status-bar/UpdateStatusSegment'
import { useAppStore } from '@/store'
import type { ChangelogData, UpdateStatus } from '../../../src/shared/update-status-types'
import { installToolApi, useToolFixture } from '../Tools/file-data'

const meta = { title: 'Shell/Updates' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

const version = '2026.12.3'
const changelog: ChangelogData = {
  release: {
    title: 'Faster workspace switching',
    description: 'Jump between workspaces without interrupting terminal sessions.',
    releaseNotesUrl: 'https://example.test/releases/2026.12.3'
  },
  releasesBehind: 3
}

function UpdateExample({ iconOnly = false }: { iconOnly?: boolean }) {
  return (
    <>
      <NotificationCardStack>
        <UpdateCard />
      </NotificationCardStack>
      <footer className="fixed inset-x-0 bottom-0 flex h-7 justify-end border-t border-border bg-background px-3">
        <UpdateStatusSegment compact={false} iconOnly={iconOnly} />
      </footer>
    </>
  )
}

function updateStory(
  status: UpdateStatus,
  options: {
    collapsed?: boolean
    iconOnly?: boolean
    reassurance?: boolean
    roleLabel: string
    visibleCopy?: string | RegExp
    action?:
      | 'download'
      | 'retryDownload'
      | 'recheck'
      | 'restart'
      | 'collapse'
      | 'expand'
      | 'waiting'
      | 'compatibility'
      | 'dismiss'
      | 'local'
  }
): Story {
  const setup = () => {
    const {
      setUpdateStatus,
      updateStatus,
      updateChangelog,
      updateCardCollapsed,
      dismissedUpdateVersion,
      updateUserInitiatedCycle,
      updateReassuranceSeen
    } = useAppStore.getState()
    useAppStore.setState({
      updateStatus: status,
      updateChangelog: status.state === 'available' ? status.changelog : null,
      updateCardCollapsed: options.collapsed ?? false,
      updateReassuranceSeen: !options.reassurance,
      updateUserInitiatedCycle: false,
      dismissedUpdateVersion: null
    })
    const restoreApi = installToolApi({
      updater: {
        check: async ({ localBuild } = {}) => {
          setUpdateStatus(
            localBuild
              ? { state: 'available', version, changelog: null, source: 'local' }
              : { state: 'checking', userInitiated: true }
          )
        },
        download: async () => setUpdateStatus({ state: 'downloading', version, percent: 37 }),
        quitAndInstall: async () =>
          setUpdateStatus({ state: 'downloaded', version, installing: true }),
        dismissAvailableUpdate: async () => {}
      },
      ui: { set: async () => {} },
      shell: { openUrl: async () => {} },
      settings: {
        set: async () => {
          throw new Error('Fixture settings are read-only')
        }
      },
      app: { relaunch: async () => {} }
    })
    return () => {
      restoreApi()
      useAppStore.setState({
        updateStatus,
        updateChangelog,
        updateCardCollapsed,
        dismissedUpdateVersion,
        updateUserInitiatedCycle,
        updateReassuranceSeen
      })
    }
  }
  function UpdateFixture() {
    const ready = useToolFixture(setup)
    return ready ? <UpdateExample iconOnly={options.iconOnly} /> : null
  }
  return {
    render: () => <UpdateFixture />,
    async play({ canvas, userEvent }) {
      const lookup = { name: options.roleLabel }
      const downloadSegment = { name: 'Update downloading, 37 percent. Click to expand.' }
      if (options.action === 'expand') {
        const segment = await canvas.findByRole('button', downloadSegment)
        await expect(segment).toHaveAttribute('aria-expanded', 'false')
        await expect(canvas.queryByRole('complementary', lookup)).not.toBeInTheDocument()
        await userEvent.click(segment)
        await expect(segment).toHaveAttribute('aria-expanded', 'true')
      }
      const cardScope = () => within(canvas.getByRole('complementary', lookup))
      const { visibleCopy } = options
      await waitFor(() =>
        expect(
          visibleCopy
            ? cardScope().getByText(visibleCopy)
            : canvas.getByRole('complementary', lookup)
        ).toBeVisible()
      )
      const card = cardScope()
      switch (options.action) {
        case 'download':
          await waitFor(() =>
            expect(canvas.getByText(/terminal sessions won't be interrupted/i)).toBeVisible()
          )
          await userEvent.click(card.getByRole('button', { name: 'Update' }))
          await waitFor(() => expect(canvas.getByRole('progressbar')).toBeVisible())
          await waitFor(() => expect(canvas.getByText(/downloading\.\.\. 37%/i)).toBeVisible())
          break
        case 'retryDownload':
          await userEvent.click(card.getByRole('button', { name: 'Show details' }))
          await waitFor(() =>
            expect(cardScope().getByText('The network connection dropped.')).toBeVisible()
          )
          await userEvent.click(card.getByRole('button', { name: 'Retry Download' }))
          await waitFor(() => expect(canvas.getByRole('progressbar')).toBeVisible())
          break
        case 'recheck':
          await userEvent.click(card.getByRole('button', { name: 'Re-check' }))
          await waitFor(() =>
            expect(
              canvas.getByRole('complementary', { name: 'Checking for updates' })
            ).toBeVisible()
          )
          break
        case 'restart':
        case 'waiting':
          await userEvent.click(
            card.getByRole('button', {
              name: options.action === 'restart' ? 'Restart to Update' : 'Retry installation'
            })
          )
          await waitFor(() => expect(canvas.getByText('Preparing your update')).toBeVisible())
          break
        case 'collapse': {
          const button = card.getByRole('button', { name: 'Minimize to status bar' })
          button.focus()
          await userEvent.keyboard('{Escape}')
          await waitFor(() =>
            expect(canvas.queryByRole('complementary', lookup)).not.toBeInTheDocument()
          )
          const segment = canvas.getByRole('button', downloadSegment)
          await expect(segment).toHaveAttribute('aria-expanded', 'false')
          await userEvent.click(segment)
          await waitFor(() => expect(canvas.getByRole('progressbar')).toBeVisible())
          break
        }
        case 'compatibility':
          await userEvent.click(card.getByRole('button', { name: 'Enable & Restart' }))
          await userEvent.click(card.getByRole('button', { name: 'Show details' }))
          await waitFor(() =>
            expect(cardScope().getByText(/fixture settings are read-only/i)).toBeVisible()
          )
          break
        case 'dismiss':
          await expect(card.queryByRole('button', { name: 'Update' })).not.toBeInTheDocument()
          await userEvent.click(card.getByRole('button', { name: 'Dismiss update' }))
          await waitFor(() =>
            expect(canvas.queryByRole('complementary', lookup)).not.toBeInTheDocument()
          )
          break
        case 'local':
          await userEvent.click(card.getByRole('button', { name: 'Choose Another Build' }))
          await waitFor(() =>
            expect(canvas.getByText(`Quirky v${version} is ready.`)).toBeVisible()
          )
          break
      }
    }
  }
}

export const CheckingForUpdates = updateStory(
  { state: 'checking', userInitiated: true },
  { roleLabel: 'Checking for updates' }
)
export const LatestVersion = updateStory(
  { state: 'not-available', userInitiated: true },
  { roleLabel: "You're on the latest version" }
)
export const Available = updateStory(
  { state: 'available', version, changelog: null },
  {
    roleLabel: 'Update available',
    visibleCopy: `Quirky v${version} is ready.`,
    reassurance: true,
    action: 'download'
  }
)
export const AvailableWithReleaseNotes = updateStory(
  { state: 'available', version, changelog },
  { roleLabel: 'Update available', visibleCopy: /faster workspace switching/i }
)
export const PackageManagedRelease = updateStory(
  { state: 'available', version, changelog: null, externallyManaged: true },
  {
    roleLabel: 'Update available',
    visibleCopy: /system package manager installed quirky/i,
    action: 'dismiss'
  }
)
export const Downloading = updateStory(
  { state: 'downloading', version, percent: 37 },
  { roleLabel: 'Downloading update', visibleCopy: /downloading\.\.\. 37%/i, action: 'collapse' }
)
export const DownloadMinimized = updateStory(
  { state: 'downloading', version, percent: 37 },
  {
    roleLabel: 'Downloading update',
    visibleCopy: /downloading\.\.\. 37%/i,
    collapsed: true,
    iconOnly: true,
    action: 'expand'
  }
)
export const ReadyToInstall = updateStory(
  { state: 'downloaded', version },
  {
    roleLabel: 'Update ready to install',
    visibleCopy: /restart when you're ready/i,
    action: 'restart'
  }
)
export const PreparingToInstall = updateStory(
  { state: 'downloaded', version, installing: true },
  { roleLabel: 'Update ready to install', visibleCopy: 'Preparing your update' }
)
export const CheckFailed = updateStory(
  { state: 'error', userInitiated: true, message: 'The update endpoint did not respond.' },
  { roleLabel: 'Update error', visibleCopy: 'Update Check Failed', action: 'recheck' }
)
export const DownloadFailed = updateStory(
  { state: 'error', message: 'The network connection dropped.', version, retryable: true },
  {
    roleLabel: 'Update error',
    visibleCopy: 'Could not complete the update.',
    action: 'retryDownload'
  }
)
export const DownloadCannotRetry = updateStory(
  {
    state: 'error',
    message: 'This update does not support this architecture.',
    version,
    retryable: false
  },
  { roleLabel: 'Update error', visibleCopy: 'This update does not support this architecture.' }
)
export const LocalBuildFailed = updateStory(
  { state: 'error', source: 'local', message: 'The requested build is unavailable.' },
  { roleLabel: 'Update error', visibleCopy: 'Could Not Use Local Build', action: 'local' }
)
export const Http2DownloadBlocked = updateStory(
  { state: 'error', message: 'ERR_HTTP2_PROTOCOL_ERROR', version },
  { roleLabel: 'Update error', visibleCopy: 'HTTP/2 Download Blocked' }
)
export const CompatibilitySetupFailed = updateStory(
  { state: 'error', message: 'ERR_HTTP2_PROTOCOL_ERROR', version },
  { roleLabel: 'Update error', visibleCopy: 'HTTP/2 Download Blocked', action: 'compatibility' }
)
export const InstallWaitingForInstances = updateStory(
  {
    state: 'error',
    message: 'Another window must close.',
    version,
    retryAction: 'install',
    retryable: true,
    installBlock: {
      reason: 'running-instances',
      instances: [
        { pid: 1002, kind: 'window' },
        { pid: 1003, kind: 'server' }
      ]
    }
  },
  {
    roleLabel: 'Update waiting',
    visibleCopy: 'Quirky stays open. No need to download again.',
    action: 'waiting'
  }
)
export const InstallationFailed = updateStory(
  {
    state: 'error',
    message: 'Could not replace the app bundle.',
    version,
    retryAction: 'install',
    retryable: true
  },
  { roleLabel: 'Update error', visibleCopy: 'Could not replace the app bundle.' }
)
export const InstallationBusy = updateStory(
  {
    state: 'error',
    message: 'An update is in progress.',
    version,
    retryAction: 'install',
    installBlock: { reason: 'busy', instances: [] }
  },
  { roleLabel: 'Update waiting', visibleCopy: 'Another Quirky is updating' }
)
export const BackgroundServerUnresponsive = updateStory(
  {
    state: 'error',
    message: 'Could not pause the server.',
    version,
    retryAction: 'install',
    installBlock: { reason: 'unresponsive', instances: [{ pid: 1003, kind: 'server' }] }
  },
  { roleLabel: 'Update waiting', visibleCopy: 'Waiting for background servers' }
)

import { useEffect, useRef, useState, type ComponentProps } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import Landing from '@/components/Landing'
import { NotificationCardStack } from '@/components/NotificationCardStack'
import { UpdateCard } from '@/components/UpdateCard'
import { ZoomOverlay } from '@/components/ZoomOverlay'
import {
  LinkRoutingPreferenceDialogProvider,
  useLinkRoutingPreferenceDialog
} from '@/components/link-routing-preference-dialog'
import { NeedsYouHostBanners } from '@/components/needs-you/NeedsYouHostBanners'
import { FoldedAttentionCount } from '@/components/sidebar/workspace-attention/FoldedAttentionCount'
import { Button } from '@/components/ui/button'
import { WorkspaceCleanupRunCard } from '@/components/workspace-cleanup/WorkspaceCleanupRunCard'
import { useWorkspaceCleanupRunStore } from '@/components/workspace-cleanup/workspace-cleanup-run-store'
import { dispatchZoomLevelChanged, type ZoomTargetType } from '@/lib/zoom-events'
import { useAppStore } from '@/store'
import type { PreflightStatus } from '../../../src/preload/api/preflight-api'
import { storyEnvironment } from '../environment'
import { installToolApi, useToolFixture } from '../Tools/file-data'

const meta = { title: 'Shell/Notifications' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

function LinkRequest({ keepQuirky, host }: { keepQuirky: boolean; host: string }) {
  const request = useLinkRoutingPreferenceDialog()
  const requestRef = useRef<Promise<boolean> | null>(null)
  const [choice, setChoice] = useState<boolean | null>(null)
  useEffect(() => {
    let current = true
    // Strict Mode re-subscribes to the request without enqueueing a duplicate modal.
    requestRef.current ??= request({
      url: `https://${host}/reviews/42`,
      openLinksInAppDefault: keepQuirky
    })
    void requestRef.current.then((inApp) => {
      if (current) {
        setChoice(inApp)
      }
    })
    return () => {
      current = false
    }
  }, [host, keepQuirky, request])
  return choice === null ? null : (
    <output>{choice ? 'Quirky selected' : 'System browser selected'}</output>
  )
}

function linkRoutingStory(keepQuirky: boolean): Story {
  return {
    render: (_, { globals }) => {
      const { content } = storyEnvironment(globals)
      const host =
        content === 'longNames' ? 'build-review-archive.tools.example.test' : 'reviews.example.test'
      return (
        <LinkRoutingPreferenceDialogProvider key={host}>
          <LinkRequest keepQuirky={keepQuirky} host={host} />
        </LinkRoutingPreferenceDialogProvider>
      )
    },
    async play({ canvas, canvasElement, globals, userEvent }) {
      const body = within(canvasElement.ownerDocument.body)
      const lookup = { name: keepQuirky ? /keep terminal links/i : /open terminal links/i }
      const host =
        storyEnvironment(globals).content === 'longNames'
          ? 'build-review-archive.tools.example.test'
          : 'reviews.example.test'
      await waitFor(() =>
        expect(within(body.getByRole('dialog', lookup)).getByText(host)).toBeVisible()
      )
      const dialog = within(body.getByRole('dialog', lookup))
      const primary = dialog.getByRole('button', {
        name: keepQuirky ? 'Keep Quirky' : 'Open in Quirky'
      })
      if (keepQuirky) {
        await userEvent.keyboard('{Escape}')
        await expect(await canvas.findByText('System browser selected')).toBeVisible()
      } else {
        await userEvent.click(primary)
        await expect(await canvas.findByText('Quirky selected')).toBeVisible()
      }
      await waitFor(() => expect(body.queryByRole('dialog', lookup)).not.toBeInTheDocument())
    }
  }
}

export const LinkRouting = linkRoutingStory(false)
export const KeepQuirkyBrowser = linkRoutingStory(true)

const buildHost = {
  label: 'Build server',
  hostKey: 'runtime:build',
  environmentId: 'build'
} satisfies ComponentProps<typeof NeedsYouHostBanners>['banners'][number]['host']

export const HostOffline: Story = {
  render: () => (
    <NeedsYouHostBanners
      banners={[{ kind: 'no-contact', host: buildHost, lastContactAt: null }]}
      now={1_800_000_000_000}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('No contact with Build server')
  }
}

export const HostVersionBehind: Story = {
  render: () => (
    <NeedsYouHostBanners
      banners={[{ kind: 'older-version', host: buildHost, version: '2026.12.1' }]}
      now={1_800_000_000_000}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Only its pending asks show here.')
  }
}

function preflightStory(
  status: PreflightStatus,
  title: string,
  providerIssue?: 'gh' | 'gh-auth'
): Story {
  const openUrl = fn<Window['api']['shell']['openUrl']>(async () => {})
  const setup = () => {
    const { settings, repos, preflightStatus, refreshPreflightStatus, openModal } =
      useAppStore.getState()
    useAppStore.setState({
      settings: null,
      repos: providerIssue
        ? [
            {
              id: 'shell-preflight-project',
              displayName: 'Relay',
              path: '/fixture/relay',
              kind: 'git',
              badgeColor: '#64748b',
              addedAt: 1_800_000_000_000,
              gitRemoteIdentity: {
                canonicalKey: 'github.com/example/relay',
                remoteName: 'origin',
                remoteUrl: 'https://github.com/example/relay.git'
              }
            }
          ]
        : [],
      preflightStatus: status,
      refreshPreflightStatus: async () => {},
      openModal: () => {}
    })
    const restoreApi = installToolApi({ shell: { openUrl } })
    const storageKey = providerIssue ? `quirky.preflightBanner.dismissed.${providerIssue}` : null
    const previousDismissal = storageKey ? localStorage.getItem(storageKey) : null
    if (storageKey) {
      localStorage.removeItem(storageKey)
    }
    openUrl.mockClear()
    return () => {
      useAppStore.setState({
        settings,
        repos,
        preflightStatus,
        refreshPreflightStatus,
        openModal
      })
      restoreApi()
      if (storageKey) {
        if (previousDismissal === null) {
          localStorage.removeItem(storageKey)
        } else {
          localStorage.setItem(storageKey, previousDismissal)
        }
      }
    }
  }
  function PreflightExample() {
    const ready = useToolFixture(setup)
    return ready ? <Landing /> : null
  }
  return {
    render: () => <PreflightExample />,
    async play({ canvas, userEvent }) {
      await waitFor(() => expect(canvas.getByText(title)).toBeVisible())
      if (providerIssue) {
        await userEvent.click(canvas.getByRole('button', { name: 'Dismiss' }))
        await expect(canvas.queryByText(title)).not.toBeInTheDocument()
      } else {
        await userEvent.click(canvas.getByRole('button', { name: 'Install Git' }))
        await expect(openUrl).toHaveBeenCalledWith('https://git-scm.com/downloads')
        await expect(canvas.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
      }
    }
  }
}

export const GitMissing = preflightStory(
  { git: { installed: false }, gh: { installed: true, authenticated: true } },
  'Git is not installed'
)
export const GitHubCliMissing = preflightStory(
  { git: { installed: true }, gh: { installed: false, authenticated: false } },
  'GitHub CLI is not installed',
  'gh'
)
export const GitHubCliSignedOut = preflightStory(
  { git: { installed: true }, gh: { installed: true, authenticated: false } },
  'GitHub CLI is not authenticated',
  'gh-auth'
)

export const StackedNotificationCards: Story = {
  beforeEach() {
    const { activeModal, updateStatus, openModal, dismissUpdate } = useAppStore.getState()
    const { run } = useWorkspaceCleanupRunStore.getState()
    useAppStore.setState({
      activeModal: 'none',
      updateStatus: { state: 'checking', userInitiated: true },
      openModal: (nextModal) => useAppStore.setState({ activeModal: nextModal }),
      dismissUpdate: () => useAppStore.setState({ updateStatus: { state: 'idle' } })
    })
    useWorkspaceCleanupRunStore.setState({
      run: {
        id: 12,
        rows: [
          {
            identity: 'local:relay::/fixture/relay-old',
            candidate: {
              worktreeId: 'relay::/fixture/relay-old',
              repoId: 'relay',
              repoName: 'Relay',
              connectionId: null,
              displayName: 'Old review',
              branch: 'old-review',
              path: '/fixture/relay-old',
              tier: 'ready',
              selectedByDefault: true,
              reasons: ['merged'],
              blockers: [],
              lastActivityAt: 1_800_000_000_000,
              localContext: {
                terminalTabCount: 0,
                cleanEditorTabCount: 0,
                browserTabCount: 0,
                diffCommentCount: 0,
                newestDiffCommentAt: null,
                retainedDoneAgentCount: 0
              },
              git: {
                clean: true,
                upstreamAhead: 0,
                upstreamBehind: 0,
                checkedAt: 1_800_000_000_000
              },
              fingerprint: 'merged-clean-review'
            },
            status: 'deleted',
            failure: null,
            attempt: 1
          }
        ]
      }
    })
    return () => {
      useAppStore.setState({ activeModal, updateStatus, openModal, dismissUpdate })
      useWorkspaceCleanupRunStore.setState({ run })
    }
  },
  render: () => (
    <NotificationCardStack>
      <WorkspaceCleanupRunCard />
      <UpdateCard />
    </NotificationCardStack>
  ),
  async play({ canvas, userEvent }) {
    const cleanup = { name: /deleted 1 of 1 workspace/i }
    const checking = { name: 'Checking for updates' }
    await waitFor(() => expect(canvas.getByRole('group', cleanup)).toBeVisible())
    await waitFor(() => expect(canvas.getByRole('complementary', checking)).toBeVisible())
    await userEvent.click(
      within(canvas.getByRole('group', cleanup)).getByRole('button', { name: 'Dismiss' })
    )
    await waitFor(() => expect(canvas.queryByRole('group', cleanup)).not.toBeInTheDocument())
    await expect(canvas.getByRole('complementary', checking)).toBeVisible()
  }
}

function ZoomExample({ target, percent }: { target: ZoomTargetType; percent: number }) {
  return (
    <div className="p-6">
      <Button variant="outline" onClick={() => dispatchZoomLevelChanged(target, percent)}>
        Show zoom
      </Button>
      <ZoomOverlay />
    </div>
  )
}

function zoomStory(
  target: ZoomTargetType,
  percent: number,
  title: string,
  checkExpiry = false
): Story {
  return {
    render: () => <ZoomExample target={target} percent={percent} />,
    async play({ canvas, userEvent }) {
      await userEvent.click(canvas.getByRole('button', { name: 'Show zoom' }))
      await expect(canvas.getByText(title)).toBeVisible()
      await expect(canvas.getByText(`${percent}%`)).toBeVisible()
      if (checkExpiry) {
        await waitFor(() => expect(canvas.queryByText(title)).not.toBeInTheDocument(), {
          timeout: 2500
        })
        await userEvent.keyboard('{Enter}')
        await expect(canvas.getByText(title)).toBeVisible()
      }
    }
  }
}

export const WindowZoom = zoomStory('ui', 110, 'UI Zoom', true)
export const EditorZoom = zoomStory('editor', 125, 'Editor Zoom')
export const TerminalZoom = zoomStory('terminal', 90, 'Terminal Zoom')

function attentionStory(count: number, tone: 'amber' | 'red', label: string): Story {
  return {
    render: () => (
      <div className="p-6">
        <FoldedAttentionCount count={count} tone={tone} />
      </div>
    ),
    async play({ canvas }) {
      await expect(canvas.getByTitle(label)).toBeVisible()
    }
  }
}

export const AttentionWaiting = attentionStory(1, 'amber', '1 needs attention')
export const AttentionFailed = attentionStory(4, 'red', '4 need attention')

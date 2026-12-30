import { useCallback, useLayoutEffect, useRef } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { HostedReviewSitterReviewPanel } from '@/fork-hosted-review-sitter/HostedReviewSitterPanel'
import { useAppStore } from '@/store'
import {
  attempt,
  escalation,
  fixtureApi,
  installAutomationFixture,
  observedAt,
  repoId,
  repoPath,
  reviewContract,
  useAutomationFixture,
  watcher,
  worktreeId
} from './objective-data'

const meta = {
  title: 'Automation/Review Sitter',
  parameters: { layout: 'fullscreen' }
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>
type Mode =
  | 'enrollment'
  | 'loading'
  | 'unavailable'
  | 'closed'
  | 'active'
  | 'read-only'
  | 'approval'
  | 'stopped'
  | 'history-failure'
  | 'retry'

function SitterPreview({
  mode,
  gitlab = false
}: {
  mode: Mode
  gitlab?: boolean
}): React.JSX.Element | null {
  const root = useRef<HTMLDivElement>(null)
  const provider = gitlab ? 'gitlab' : reviewContract.provider
  const reviewUrl = gitlab
    ? 'https://gitlab.com/example/atlas/-/merge_requests/42'
    : reviewContract.reviewUrl
  const install = useCallback(() => {
    let row = watcher('hosted-review')
    row.entry.enrollment.kindPayload = { ...reviewContract, provider, reviewUrl }
    let entries = ['active', 'read-only', 'approval', 'stopped', 'history-failure'].includes(mode)
      ? [row]
      : []
    let ledger = mode === 'approval' || mode === 'read-only' ? [attempt, escalation] : [attempt]
    if (mode === 'stopped') {
      row.entry.status.state = 'disabled'
      row.entry.status.enabled = false
      row.entry.enrollment.enabled = false
    } else if (mode === 'read-only') {
      row.contact = 'unverifiable'
      row.readOnlyReason = 'The review owner has gone offline.'
    } else if (mode === 'approval') {
      row.entry.status.state = 'escalated'
    }
    let attempts = 0
    const snapshot = () => ({ entries, generatedAtMs: observedAt })
    const api = fixtureApi(row)
    api.fleet = async () => snapshot()
    api.detail = async () => {
      if (mode === 'history-failure') {
        throw new Error('The review owner did not return activity.')
      }
      return {
        watcher: row,
        ledger: { watcherId: row.target.watcherId, entries: ledger },
        traces: [],
        workers: []
      }
    }
    api.enroll = async (input) => {
      if (
        input.kind !== 'hosted-review' ||
        input.repoId !== repoId ||
        input.worktreeId !== worktreeId
      ) {
        throw new Error('This preview only enrolls the Atlas review.')
      }
      attempts += 1
      if (mode === 'retry' && attempts === 1) {
        throw new Error('The review owner did not confirm enrollment. Try again.')
      }
      const status = entries.length > 0 ? 're-armed' : 'enrolled'
      row = {
        ...row,
        entry: {
          ...row.entry,
          enrollment: {
            ...row.entry.enrollment,
            enabled: true,
            budget: input.budget,
            capabilities: input.capabilities,
            kindPayload: input.kindPayload
          },
          status: { ...row.entry.status, enabled: true, state: 'watching' }
        }
      }
      entries = [row]
      return { status, entry: row.entry }
    }
    api.command = async ({ command }) => {
      if (command.kind === 'disarm') {
        row = {
          ...row,
          entry: {
            ...row.entry,
            enrollment: { ...row.entry.enrollment, enabled: false },
            status: { ...row.entry.status, enabled: false, state: 'disabled' }
          }
        }
      } else if (
        command.kind === 'approve' &&
        command.scope.contentIdentity === escalation.approvalScope?.contentIdentity
      ) {
        ledger = [attempt]
        row = {
          ...row,
          entry: { ...row.entry, status: { ...row.entry.status, state: 'watching' } }
        }
      } else {
        return {
          status: 'refused',
          reason: 'unsupported-capability',
          detail: 'This preview only simulates stopping and approving the Atlas sitter.'
        }
      }
      entries = [row]
      return { status: 'applied', appliedAtMs: observedAt }
    }
    const hydrateHeimdallFleet = async (): Promise<void> => {
      if (mode !== 'loading') {
        useAppStore.setState({ heimdallFleet: snapshot() })
      }
    }
    return installAutomationFixture(
      { heimdallFleet: mode === 'loading' ? null : snapshot(), hydrateHeimdallFleet },
      mode === 'unavailable' ? null : api,
      entries.length > 0 || mode === 'enrollment' || mode === 'retry'
    )
  }, [mode, provider, reviewUrl])
  const ready = useAutomationFixture(install)
  useLayoutEffect(() => {
    // The production panel owns dialog state; open through its actual trigger for direct story loads.
    const trigger = root.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')
    if (ready && trigger?.getAttribute('aria-expanded') === 'false') {
      trigger.click()
    }
  }, [ready])
  return ready ? (
    <div ref={root} className="mx-auto max-w-2xl bg-background p-4 text-foreground">
      <HostedReviewSitterReviewPanel
        repoId={repoId}
        worktreeId={worktreeId}
        repoPath={repoPath}
        branch={reviewContract.branch}
        reviewProvider={provider}
        reviewNumber={reviewContract.reviewNumber}
        reviewUrl={reviewUrl}
        reviewState={mode === 'closed' ? 'closed' : 'open'}
      />
    </div>
  ) : null
}

async function sitterDialog(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body)
  const getDialog = (): HTMLElement => body.getByRole('dialog', { name: 'PR Sitter' })
  await waitFor(() => expect(getDialog()).toBeVisible())
  return within(getDialog())
}

export const Enrollment: Story = {
  render: () => <SitterPreview mode="enrollment" />,
  async play({ canvasElement, userEvent }) {
    const dialog = await sitterDialog(canvasElement)
    const arm = dialog.getByRole('button', { name: 'Arm PR Sitter' })
    await expect(arm).toBeEnabled()
    await userEvent.click(arm)
    await expect(await dialog.findByRole('button', { name: 'Stop this sitter' })).toBeEnabled()
  }
}

export const GitLabEnrollment: Story = {
  render: () => <SitterPreview mode="enrollment" gitlab />,
  async play({ canvasElement }) {
    const dialog = await sitterDialog(canvasElement)
    await expect(dialog.getByText(/Watch this merge request/)).toBeVisible()
  }
}

export const LoadingStatus: Story = {
  render: () => <SitterPreview mode="loading" />,
  async play({ canvasElement }) {
    const dialog = await sitterDialog(canvasElement)
    await waitFor(() => expect(dialog.getByText('Loading sitter status…')).toBeVisible())
  }
}

export const ServiceUnavailable: Story = {
  render: () => <SitterPreview mode="unavailable" />,
  async play({ canvasElement }) {
    const dialog = await sitterDialog(canvasElement)
    await expect(dialog.getByRole('status')).toHaveTextContent(
      'does not provide the PR Sitter service'
    )
  }
}

export const ClosedReview: Story = {
  render: () => <SitterPreview mode="closed" />,
  async play({ canvasElement }) {
    const dialog = await sitterDialog(canvasElement)
    await expect(dialog.getByText('Only an open review can be armed.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Arm PR Sitter' })).toBeDisabled()
  }
}

export const Watching: Story = {
  render: () => <SitterPreview mode="active" />,
  async play({ canvasElement, userEvent }) {
    const dialog = await sitterDialog(canvasElement)
    await waitFor(() => expect(dialog.getByText('Active budget remaining')).toBeVisible())
    await userEvent.click(dialog.getByRole('button', { name: 'Activity ledger' }))
    await waitFor(() => expect(dialog.getByText(/Export compatibility check rerun/)).toBeVisible())
    await userEvent.click(dialog.getByRole('button', { name: 'Stop this sitter' }))
    await expect(await dialog.findByRole('button', { name: 'Re-arm PR Sitter' })).toBeEnabled()
  }
}

export const AwaitingApproval: Story = {
  render: () => <SitterPreview mode="approval" />,
  async play({ canvasElement, userEvent }) {
    const dialog = await sitterDialog(canvasElement)
    const approve = await dialog.findByRole('button', { name: 'Approve this action' })
    await waitFor(() => expect(dialog.getByText('atlas-review-head')).toBeVisible())
    await userEvent.click(approve)
    await waitFor(() =>
      expect(dialog.queryByRole('button', { name: 'Approve this action' })).not.toBeInTheDocument()
    )
  }
}

export const OwnerReadOnly: Story = {
  render: () => <SitterPreview mode="read-only" />,
  async play({ canvasElement }) {
    const dialog = await sitterDialog(canvasElement)
    await waitFor(() => expect(dialog.getByText(/The review owner has gone offline/)).toBeVisible())
    await expect(dialog.getByRole('button', { name: 'Stop this sitter' })).toBeDisabled()
    await expect(await dialog.findByRole('button', { name: 'Approve this action' })).toBeDisabled()
  }
}

export const Stopped: Story = {
  render: () => <SitterPreview mode="stopped" />,
  async play({ canvasElement }) {
    const dialog = await sitterDialog(canvasElement)
    await expect(dialog.getByRole('button', { name: 'Re-arm PR Sitter' })).toBeEnabled()
  }
}

export const ActivityUnavailable: Story = {
  render: () => <SitterPreview mode="history-failure" />,
  async play({ canvasElement }) {
    const dialog = await sitterDialog(canvasElement)
    await expect(await dialog.findByRole('alert')).toHaveTextContent(
      'Activity unavailable: The review owner did not return activity.'
    )
  }
}

export const EnrollmentRetry: Story = {
  render: () => <SitterPreview mode="retry" />,
  async play({ canvasElement, userEvent }) {
    const dialog = await sitterDialog(canvasElement)
    const arm = dialog.getByRole('button', { name: 'Arm PR Sitter' })
    await userEvent.click(arm)
    await expect(await dialog.findByRole('alert')).toHaveTextContent('Try again.')
    await userEvent.click(arm)
    await expect(await dialog.findByRole('button', { name: 'Stop this sitter' })).toBeEnabled()
  }
}

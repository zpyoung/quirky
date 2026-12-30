import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { Toaster } from '@/components/ui/sonner'
import DeleteWorktreeDialog from '@/components/sidebar/DeleteWorktreeDialog'
import { DeleteNestedWorktreesDialog } from '@/components/sidebar/DeleteNestedWorktreesDialog'
import ForgetSshWorkspaceDialog from '@/components/sidebar/ForgetSshWorkspaceDialog'
import SleepTwinWorkspaceDialog from '@/components/sidebar/SleepTwinWorkspaceDialog'
import { toWorktreeDeleteIdentities } from '@/components/sidebar/worktree-delete-request'
import { clearWorktreeSleepIntent } from '@/lib/worktree-sleep-intent'
import type { GitStatusEntry } from '../../../src/shared/git-status-types'
import { toSshExecutionHostId } from '../../../src/shared/execution-host'
import { storyEnvironment } from '../environment'
import {
  cleanupCandidate,
  cleanupScan,
  installWorkspaceStoryApi,
  repo,
  storyWorkspaceName,
  useWorkspaceStorySeed,
  workspace
} from './cleanup-data'

type Args = {
  state:
    | 'clean'
    | 'dirty'
    | 'batch'
    | 'force'
    | 'blocked'
    | 'deleting'
    | 'stale'
    | 'sleep'
    | 'saved-ssh'
    | 'removed-ssh'
    | 'nested-review'
}
const sshTarget = 'studio-builder'
const sshHost = toSshExecutionHostId(sshTarget)
const forceError = 'The worktree contains modified or untracked files.'

function RemovalScene({ state, name }: Args & { name: string }) {
  const remote = state === 'saved-ssh' || state === 'removed-ssh'
  const row = workspace('preview', name, {
    isMainWorktree: state === 'blocked',
    ...(remote && { hostId: sshHost })
  })
  const extra = workspace('search', 'Archive search migration')
  const nested = workspace('preview/nested', 'Nested layout experiment')
  const ready = useWorkspaceStorySeed(
    () => {
      const rows =
        state === 'batch' ? [row, extra] : state === 'nested-review' ? [row, nested] : [row]
      const dirty = state === 'dirty' || state === 'force'
      const entries: GitStatusEntry[] = dirty
        ? [
            { path: 'src/preview.tsx', status: 'modified', area: 'unstaged' },
            { path: 'notes/layout.md', status: 'untracked', area: 'untracked' }
          ]
        : []
      const ids = toWorktreeDeleteIdentities(rows)
      const deleting = state === 'deleting'
      const force = state === 'force'
      const currentRow = state === 'stale' ? { ...row, instanceId: 'new-preview-instance' } : row
      return {
        activeModal: remote
          ? 'forget-ssh-workspace'
          : state === 'sleep'
            ? 'confirm-sleep-twin'
            : state === 'nested-review'
              ? 'none'
              : 'delete-worktree',
        modalData: remote
          ? {
              worktreeId: row.id,
              worktreeDeleteIdentities: ids,
              displayName: row.displayName,
              resolution: { kind: state === 'saved-ssh' ? 'saved' : 'ghost', targetId: sshTarget }
            }
          : state === 'sleep'
            ? {
                worktreeIds: [row.id],
                hostIds: [sshHost]
              }
            : {
                worktreeId: row.id,
                worktreeIds: rows.map((item) => item.id),
                worktreeDeleteIdentities: ids
              },
        activeWorktreeId: null,
        repos: [remote ? { ...repo, connectionId: sshTarget } : repo],
        worktreesByRepo: { [repo.id]: [currentRow, ...rows.slice(1)] },
        sshTargetLabels: new Map(state === 'removed-ssh' ? [] : [[sshTarget, 'Studio Builder']]),
        worktreeLineageById: {},
        gitStatusByWorktree: { [row.id]: entries, [extra.id]: [] },
        deleteStateByWorktreeId:
          deleting || force
            ? {
                [row.id]: {
                  isDeleting: deleting,
                  error: force ? forceError : null,
                  canForceDelete: force,
                  forceDeleteReason: force ? 'dirty' : null
                }
              }
            : {},
        scanWorkspaceCleanup: async () => cleanupScan([cleanupCandidate(row, dirty)]),
        shutdownWorktreeBrowsers: () => undefined,
        shutdownWorktreeTerminals: async () => undefined,
        fetchAllWorktrees: async () => undefined,
        updateSettings: async () => undefined,
        updateSettingsOrThrow: async () => undefined,
        removeWorktree: async (target, _force, options) => {
          const removed = new Set([target.id])
          if (options?.approvedNestedWorktrees) {
            for (const approved of options.approvedNestedWorktrees) {
              removed.add(`${repo.id}::${approved.path}`)
            }
          }
          useAppStore.setState((current) => ({
            worktreesByRepo: {
              [repo.id]: (current.worktreesByRepo[repo.id] ?? []).filter(
                (item) => !removed.has(item.id)
              )
            },
            deleteStateByWorktreeId: {}
          }))
          return { ok: true }
        }
      }
    },
    () => {
      let attempt = 0
      const restoreApi = installWorkspaceStoryApi((api) => ({
        workspaceCleanup: {
          ...api?.workspaceCleanup,
          beginRemovalSnapshotPruneBatch: undefined,
          recordRemovalSnapshotPrune: undefined,
          finishRemovalSnapshotPruneBatch: undefined
        },
        ephemeralVm: { ...api?.ephemeralVm, suspendWorkspace: undefined },
        worktrees: {
          ...api?.worktrees,
          previewNestedRemoval: async () => {
            if (attempt++ === 0) {
              throw new Error('Could not read nested worktrees.')
            }
            return [nested, row]
          }
        }
      }))
      return () => {
        clearWorktreeSleepIntent(row.id)
        restoreApi()
        for (const notification of toast.getToasts()) {
          if ('title' in notification && notification.title === 'Workspace list changed') {
            toast.dismiss(notification.id)
          }
        }
      }
    }
  )
  if (!ready) {
    return null
  }
  return (
    <>
      {remote ? (
        <ForgetSshWorkspaceDialog />
      ) : state === 'sleep' ? (
        <SleepTwinWorkspaceDialog />
      ) : state === 'nested-review' ? (
        <DeleteNestedWorktreesDialog
          target={{ id: row.id, executionHostId: null }}
          worktreeName={row.displayName}
          dismissToast={() => undefined}
        />
      ) : (
        <DeleteWorktreeDialog />
      )}
      <Toaster />
    </>
  )
}

const meta: Meta<Args> = {
  title: 'Workspaces/Removal',
  render: ({ state }, { globals }) => {
    const name = storyWorkspaceName(storyEnvironment(globals))
    return <RemovalScene key={`${state}:${name}`} state={state} name={name} />
  }
}
export default meta
type Story = StoryObj<Args>
const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body)

export const ConfirmDelete: Story = {
  args: { state: 'clean' },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog', {
      name: /^Delete Refresh preview cards/
    })
    const remove = within(dialog).getByRole('button', { name: 'Delete Workspace' })
    await expect(remove).toBeEnabled()
    await waitFor(() => expect(remove).toHaveFocus())
  }
}
export const DirtyChanges: Story = {
  args: { state: 'dirty' },
  play: async ({ canvasElement, userEvent }) => {
    const page = body(canvasElement)
    await userEvent.click(
      await page.findByRole('button', {
        name: /2 uncommitted or untracked changes: Show loaded paths/
      })
    )
    const paths = page.getByRole('region', { name: 'Loaded changed paths' })
    const changes = within(paths)
    await waitFor(() => expect(changes.getByText('src/preview.tsx')).toBeVisible())
    await waitFor(() => expect(changes.getByText('notes/layout.md')).toBeVisible())
  }
}
export const BatchDelete: Story = {
  args: { state: 'batch' },
  play: async ({ canvasElement }) =>
    expect(
      await body(canvasElement).findByRole('button', { name: 'Delete 2 Workspaces' })
    ).toBeEnabled()
}
export const ForceDelete: Story = {
  args: { state: 'force' },
  play: async ({ canvasElement }) => {
    const page = body(canvasElement)
    await waitFor(() => expect(page.getByText(forceError)).toBeVisible())
    await expect(page.getByRole('button', { name: 'Force Delete' })).toBeEnabled()
  }
}
export const MainCheckoutBlocked: Story = {
  args: { state: 'blocked' },
  play: async ({ canvasElement }) => {
    const page = body(canvasElement)
    await waitFor(() => expect(page.getByText('main worktree')).toBeVisible())
    await expect(page.queryByRole('button', { name: 'Delete Workspace' })).not.toBeInTheDocument()
  }
}
export const Deleting: Story = {
  args: { state: 'deleting' },
  play: async ({ canvasElement }) =>
    expect(await body(canvasElement).findByRole('button', { name: 'Deleting...' })).toBeDisabled()
}
export const StaleSelection: Story = {
  args: { state: 'stale' },
  play: async ({ canvasElement, userEvent }) => {
    const page = body(canvasElement)
    await userEvent.click(await page.findByRole('button', { name: 'Delete Workspace' }))
    await waitFor(() => expect(page.getByText('Workspace list changed')).toBeVisible())
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}
export const SleepTwin: Story = {
  args: { state: 'sleep' },
  play: async ({ canvasElement }) =>
    waitFor(() =>
      expect(body(canvasElement).getByText('Also sleeps the copy on Studio Builder')).toBeVisible()
    )
}
export const ForgetSavedSsh: Story = {
  args: { state: 'saved-ssh' },
  play: async ({ canvasElement }) =>
    waitFor(() =>
      expect(
        body(canvasElement).getByText(
          /the Git worktree, and branches on Studio Builder are left untouched/
        )
      ).toBeVisible()
    )
}
export const ForgetRemovedSsh: Story = {
  args: { state: 'removed-ssh' },
  play: async ({ canvasElement }) =>
    waitFor(() =>
      expect(body(canvasElement).getByText(/is no longer a saved SSH host/)).toBeVisible()
    )
}
export const RetryNestedReview: Story = {
  args: { state: 'nested-review' },
  play: async ({ canvasElement, userEvent }) => {
    const page = body(canvasElement)
    await userEvent.click(await page.findByRole('button', { name: 'Delete all' }))
    await expect(await page.findByRole('alert')).toHaveTextContent(
      'Could not read nested worktrees.'
    )
    await userEvent.click(page.getByRole('button', { name: 'Review again' }))
    await waitFor(() => expect(page.getByText('/fixture/studio/preview/nested')).toBeVisible())
    await expect(page.getByRole('button', { name: 'Delete all listed worktrees' })).toBeEnabled()
  }
}

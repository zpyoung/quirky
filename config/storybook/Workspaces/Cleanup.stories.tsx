import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import WorkspaceCleanupDialog from '@/components/workspace-cleanup/WorkspaceCleanupDialog'
import { WorkspaceCleanupFooter } from '@/components/sidebar/WorkspaceCleanupFooter'
import { WorkspaceCleanupRunCard } from '@/components/workspace-cleanup/WorkspaceCleanupRunCard'
import { WorkspaceCleanupNavProgress } from '@/components/workspace-cleanup/WorkspaceCleanupNavProgress'
import { WorkspaceCleanupConfirmStep } from '@/components/workspace-cleanup/workspace-cleanup-confirm-step'
import { WorkspaceCleanupConfirmStopAgents } from '@/components/workspace-cleanup/workspace-cleanup-confirm-stop-agents'
import {
  useWorkspaceCleanupRunStore,
  type WorkspaceCleanupRun
} from '@/components/workspace-cleanup/workspace-cleanup-run-store'
import { getWorkspaceCleanupCandidateIdentity } from '../../../src/shared/workspace-cleanup-host-identity'
import { createDefaultWorkspaceCleanupBrowseState } from '../../../src/shared/workspace-cleanup-browse-state'
import { storyEnvironment } from '../environment'
import {
  cleanupCandidate,
  cleanupScan,
  installWorkspaceStoryApi,
  repo,
  scannedAt,
  spaceAnalysis,
  storyWorkspaceName,
  useWorkspaceStorySeed,
  workspace
} from './cleanup-data'

type Args = {
  state:
    | 'browse'
    | 'empty'
    | 'filtered'
    | 'scanning'
    | 'stale'
    | 'failed'
    | 'running'
    | 'finished'
    | 'background'
    | 'review'
    | 'agents'
    | 'sidebar'
}
const scanError = 'Workspace scan was interrupted.'

function CleanupScene({ state, name }: Args & { name: string }) {
  const ready = useWorkspaceStorySeed(
    () => {
      const rows = [
        workspace('preview', name),
        workspace('draft', 'Draft keyboard shortcuts'),
        workspace('main', 'Main checkout', { isMainWorktree: true })
      ]
      const candidates = rows.map((row, index) => cleanupCandidate(row, index === 1))
      const scan = cleanupScan(candidates)
      const browse = createDefaultWorkspaceCleanupBrowseState()
      if (state === 'filtered') {
        browse.filters.query = 'release-notes'
      }
      let failNextScan = state === 'failed'
      return {
        activeModal: state === 'background' || state === 'sidebar' ? 'none' : 'workspace-cleanup',
        modalData: { workspaceCleanupView: 'run' },
        repos: [repo],
        worktreesByRepo: { [repo.id]: rows },
        deleteStateByWorktreeId: {},
        workspaceCleanupBrowse: browse,
        workspaceCleanupDismissals: {},
        workspaceCleanupViewedCandidates: {},
        workspaceCleanupScan:
          state === 'scanning' || failNextScan ? null : state === 'empty' ? cleanupScan([]) : scan,
        workspaceCleanupLoading: state === 'scanning' || state === 'stale',
        workspaceCleanupError: null,
        workspaceCleanupProgress:
          state === 'scanning'
            ? {
                ...cleanupScan([]),
                scanId: 'cleanup-fixture',
                scannedWorktreeCount: 1,
                totalWorktreeCount: 3
              }
            : null,
        workspaceSpaceAnalysis: null,
        workspaceSpaceScanning: false,
        workspaceSpaceScanProgress: null,
        workspaceSpaceScanError: null,
        hydrateWorkspaceCleanupFromCache: async () => state === 'sidebar',
        hydrateWorkspaceSpaceFromCache: async () => false,
        scanWorkspaceCleanup: async (args) => {
          if (args?.worktreeIds) {
            return cleanupScan(
              candidates.filter((row) => args.worktreeIds?.includes(row.worktreeId))
            )
          }
          if (args?.worktreeId) {
            return cleanupScan(candidates.filter((row) => row.worktreeId === args.worktreeId))
          }
          // Refresh holds the old groups until it observes a scan start and then settle.
          flushSync(() => {
            useAppStore.setState({ workspaceCleanupLoading: true, workspaceCleanupError: null })
          })
          if (failNextScan) {
            failNextScan = false
            useAppStore.setState({
              workspaceCleanupLoading: false,
              workspaceCleanupError: scanError
            })
            throw new Error(scanError)
          }
          const result = state === 'empty' ? cleanupScan([]) : scan
          useAppStore.setState({ workspaceCleanupScan: result, workspaceCleanupLoading: false })
          return result
        },
        refreshWorkspaceSpace: async () => {
          const analysis = spaceAnalysis(rows, false)
          useAppStore.setState({ workspaceSpaceAnalysis: analysis })
          return analysis
        },
        updateWorkspaceCleanupBrowseState: (update) =>
          useAppStore.setState((current) => ({
            workspaceCleanupBrowse:
              typeof update === 'function' ? update(current.workspaceCleanupBrowse) : update
          })),
        removeWorkspaceCleanupCandidates: async (ids) => {
          const removed = candidates.filter((row) => ids.includes(row.worktreeId))
          useAppStore.setState((current) => ({
            workspaceCleanupScan: cleanupScan(
              (current.workspaceCleanupScan?.candidates ?? []).filter(
                (row) => !ids.includes(row.worktreeId)
              )
            )
          }))
          return {
            removedIds: [...ids],
            removedIdentities: removed.map(getWorkspaceCleanupCandidateIdentity),
            failures: []
          }
        }
      }
    },
    () => {
      const previous = useWorkspaceCleanupRunStore.getState().run
      const finished = state === 'finished'
      const runRows: WorkspaceCleanupRun['rows'] = ['preview', 'archive'].map((slug, index) => {
        const candidate = cleanupCandidate(
          workspace(slug, index === 0 ? name : 'Archive search migration')
        )
        return {
          identity: getWorkspaceCleanupCandidateIdentity(candidate),
          candidate,
          attempt: 1,
          status: index === 0 ? 'deleted' : finished ? 'failed' : 'deleting',
          failure:
            finished && index === 1
              ? {
                  worktreeId: candidate.worktreeId,
                  displayName: candidate.displayName,
                  message: 'The checkout is locked by Git.'
                }
              : null
        }
      })
      useWorkspaceCleanupRunStore.setState({
        run:
          finished || state === 'running' || state === 'background'
            ? { id: -1, rows: runRows }
            : null
      })
      const restoreApi = installWorkspaceStoryApi((api) => ({
        workspaceCleanup: {
          ...api?.workspaceCleanup,
          dismiss: async () => undefined,
          beginRemovalSnapshotPruneBatch: undefined,
          recordRemovalSnapshotPrune: undefined,
          finishRemovalSnapshotPruneBatch: undefined
        }
      }))
      return () => {
        useWorkspaceCleanupRunStore.setState({ run: previous })
        restoreApi()
      }
    }
  )
  if (!ready) {
    return null
  }
  return (
    <>
      {state === 'sidebar' && (
        <div className="max-w-xs">
          <WorkspaceCleanupFooter />
        </div>
      )}
      {state === 'background' && <WorkspaceCleanupNavProgress />}
      <WorkspaceCleanupDialog />
      <WorkspaceCleanupRunCard />
    </>
  )
}

function ReviewScene({ state, name }: Args & { name: string }) {
  const [open, setOpen] = useState(true)
  const clean = cleanupCandidate(workspace('preview', name))
  const draft = cleanupCandidate(workspace('draft', 'Draft keyboard shortcuts'), true)
  const close = () => setOpen(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button onClick={() => setOpen(true)}>Review workspaces</Button>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex h-96 max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        {state === 'agents' ? (
          <WorkspaceCleanupConfirmStopAgents
            request={{
              candidates: [{ ...draft, blockers: ['live-agent', 'dirty-files'] }],
              unverifiedCandidate: null
            }}
            activeGroup="local-files"
            onBack={close}
            onConfirm={close}
          />
        ) : (
          <WorkspaceCleanupConfirmStep
            candidates={[clean, draft]}
            now={scannedAt}
            onBack={close}
            onClose={close}
            onConfirm={close}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

const meta: Meta<Args> = {
  title: 'Workspaces/Cleanup',
  parameters: { layout: 'padded' },
  render: ({ state }, { globals }) => {
    const name = storyWorkspaceName(storyEnvironment(globals))
    return state === 'review' || state === 'agents' ? (
      <ReviewScene key={state} state={state} name={name} />
    ) : (
      <CleanupScene key={`${state}:${name}`} state={state} name={name} />
    )
  }
}
export default meta
type Story = StoryObj<Args>
const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body)

export const BrowseAndSelect: Story = {
  args: { state: 'browse' },
  play: async ({ canvasElement, userEvent }) => {
    const page = body(canvasElement)
    const dialog = await page.findByRole('dialog', { name: 'Review workspaces' })
    const review = within(dialog)
    const checkbox = await review.findByRole('checkbox', { name: /^Select Refresh preview cards/ })
    await userEvent.click(checkbox)
    const remove = review.getByRole('button', { name: 'Delete 1 workspace' })
    await userEvent.click(remove)
    const back = await review.findByRole('button', { name: 'Back' })
    await expect(back).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    const selected = await review.findByRole('checkbox', { name: /^Select Refresh preview cards/ })
    await expect(selected).toBeChecked()
    await userEvent.click(selected)
    await waitFor(() => expect(review.getByText('0 selected')).toBeVisible())
  }
}
export const SidebarReviewEntry: Story = {
  args: { state: 'sidebar' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /can be deleted.*Review/ }))
    const page = body(canvasElement)
    await waitFor(() =>
      expect(page.getByRole('dialog', { name: 'Review workspaces' })).toBeVisible()
    )
  }
}
export const Empty: Story = {
  args: { state: 'empty' },
  play: async ({ canvasElement }) =>
    waitFor(() => expect(body(canvasElement).getByText('No workspaces found.')).toBeVisible())
}
export const NoFilterMatches: Story = {
  args: { state: 'filtered' },
  play: async ({ canvasElement, userEvent }) => {
    const page = body(canvasElement)
    const panel = within(await page.findByRole('tabpanel'))
    await waitFor(() => expect(panel.getByText('No workspaces match these filters.')).toBeVisible())
    await userEvent.click(panel.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() =>
      expect(panel.getByRole('checkbox', { name: /^Select Refresh preview cards/ })).toBeVisible()
    )
  }
}
export const ReviewProtectedWorkspaces: Story = {
  args: { state: 'browse' },
  play: async ({ canvasElement, userEvent }) => {
    const page = body(canvasElement)
    await userEvent.click(await page.findByRole('tab', { name: /^Nothing local/ }))
    await userEvent.keyboard('{End}')
    await expect(page.getByRole('tab', { name: /^Can.t delete/ })).toHaveFocus()
    const panel = within(page.getByRole('tabpanel'))
    await waitFor(() => expect(panel.getByText('Main checkout')).toBeVisible())
    await expect(
      panel.queryByRole('checkbox', { name: /^Select Main checkout/ })
    ).not.toBeInTheDocument()
  }
}
export const InitialScan: Story = {
  args: { state: 'scanning' },
  play: async ({ canvasElement }) =>
    waitFor(() => expect(body(canvasElement).getByText('Scanning workspaces (1/3)')).toBeVisible())
}
export const CachedDuringRefresh: Story = {
  args: { state: 'stale' },
  play: async ({ canvasElement }) =>
    expect(
      await body(canvasElement).findByRole('checkbox', { name: /^Select Refresh preview cards/ })
    ).toBeEnabled()
}
export const ScanFailure: Story = {
  args: { state: 'failed' },
  play: async ({ canvasElement, userEvent }) => {
    const page = body(canvasElement)
    await waitFor(() => expect(page.getByText(scanError)).toBeVisible())
    await userEvent.click(page.getByRole('button', { name: 'Refresh' }))
    await waitFor(() =>
      expect(page.getByRole('checkbox', { name: /^Select Refresh preview cards/ })).toBeVisible()
    )
    await expect(page.queryByText(scanError)).not.toBeInTheDocument()
  }
}
export const ReviewLocalFiles: Story = {
  args: { state: 'review' },
  play: async ({ canvasElement }) =>
    waitFor(() =>
      expect(
        body(canvasElement).getByRole('region', { name: 'Local files will be lost' })
      ).toBeVisible()
    )
}
export const StopActiveAgent: Story = {
  args: { state: 'agents' },
  play: async ({ canvasElement }) =>
    waitFor(() =>
      expect(
        body(canvasElement).getByText("Deleting will stop the agent's current work.")
      ).toBeVisible()
    )
}
export const Deleting: Story = {
  args: { state: 'running' },
  play: async ({ canvasElement }) =>
    waitFor(() => expect(body(canvasElement).getByText('1 of 2 deleted')).toBeVisible())
}
export const BackgroundProgress: Story = {
  args: { state: 'background' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const card = await canvas.findByRole('group', { name: 'Deleting workspaces' })
    await expect(card).toBeVisible()
    await userEvent.click(within(card).getByRole('button', { name: 'Show' }))
    const page = body(canvasElement)
    await waitFor(() => expect(page.getByText('1 of 2 deleted')).toBeVisible())
  }
}
export const PartialCompletion: Story = {
  args: { state: 'finished' },
  play: async ({ canvasElement, userEvent }) => {
    const page = body(canvasElement)
    await waitFor(() => expect(page.getByText('The checkout is locked by Git.')).toBeVisible())
    await userEvent.click(page.getByRole('button', { name: 'Done' }))
    await waitFor(() =>
      expect(page.getByRole('dialog', { name: 'Review workspaces' })).toBeVisible()
    )
  }
}

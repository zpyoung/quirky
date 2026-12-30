import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { useState } from 'react'
import { useAppStore } from '@/store'
import { WorkspaceSpaceManagerPanel } from '@/components/status-bar/WorkspaceSpaceManagerPanel'
import WorkspaceSpacePage from '@/components/workspace-space/WorkspaceSpacePage'
import DeleteWorktreeDialog from '@/components/sidebar/DeleteWorktreeDialog'
import { Toaster } from '@/components/ui/sonner'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import type { GitStatusResult } from '../../../src/shared/git-status-types'
import { storyEnvironment } from '../environment'
import {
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
    | 'panel'
    | 'page'
    | 'window'
    | 'empty'
    | 'scanning'
    | 'stopping'
    | 'stale'
    | 'failed'
    | 'denied'
}
const failure = 'Could not read workspace sizes after the scan was interrupted.'

function SpaceScene({ state, name }: Args & { name: string }) {
  const [closed, setClosed] = useState(false)
  const ready = useWorkspaceStorySeed(
    () => {
      const rows = [
        workspace('preview', name),
        workspace('main', 'Main checkout', { isMainWorktree: true })
      ]
      const analysis = spaceAnalysis(rows, state === 'denied')
      const workspaceSpaceScanning =
        state === 'scanning' || state === 'stale' || state === 'stopping'
      return {
        repos: [repo],
        worktreesByRepo: { [repo.id]: rows },
        activeModal: 'none',
        modalData: {},
        activeWorktreeId: null,
        deleteStateByWorktreeId: {},
        gitStatusByWorktree: Object.fromEntries(rows.map((row) => [row.id, []])),
        workspaceSpaceAnalysis:
          state === 'empty' || state === 'scanning' || state === 'stopping' ? null : analysis,
        workspaceSpaceScanning,
        workspaceSpaceMeasurements: [],
        workspaceSpaceScanError: state === 'failed' ? failure : null,
        workspaceSpaceScanProgress: workspaceSpaceScanning
          ? {
              scanId: 'space-fixture',
              state: state === 'stopping' ? 'cancelling' : 'running',
              startedAt: scannedAt,
              updatedAt: scannedAt,
              totalRepoCount: 1,
              scannedRepoCount: 0,
              totalWorktreeCount: 2,
              scannedWorktreeCount: 1,
              currentRepoDisplayName: repo.displayName,
              currentWorktreeDisplayName: name
            }
          : null,
        refreshWorkspaceSpace: async () => {
          useAppStore.setState({
            workspaceSpaceAnalysis: analysis,
            workspaceSpaceScanError: null,
            workspaceSpaceScanning: false,
            workspaceSpaceScanProgress: null
          })
          return analysis
        },
        cancelWorkspaceSpaceScan: async () => {
          useAppStore.setState({ workspaceSpaceScanning: false, workspaceSpaceScanProgress: null })
          return true
        },
        closeSpacePage: () => setClosed(true),
        scanWorkspaceCleanup: async () => cleanupScan([]),
        removeWorktree: async (target) => {
          useAppStore.setState((current) => ({
            worktreesByRepo: {
              [repo.id]: (current.worktreesByRepo[repo.id] ?? []).filter(
                (row) => row.id !== target.id
              )
            }
          }))
          return { ok: true }
        }
      }
    },
    () => {
      const restoreApi = installWorkspaceStoryApi((api) => ({
        workspaceSpace: {
          ...api?.workspaceSpace,
          publishWindowAnalysis: async () => undefined,
          requestWorktreeRefresh: async () => undefined,
          revealWorktree: async () => undefined
        },
        runtime: {
          ...api?.runtime,
          call: async ({
            method
          }: {
            method: string
          }): Promise<RuntimeRpcResponse<GitStatusResult>> => {
            if (method === 'git.status') {
              return {
                id: 'space-fixture',
                ok: true,
                result: { entries: [], conflictOperation: 'unknown' },
                _meta: { runtimeId: 'studio' }
              }
            }
            return {
              id: 'space-fixture',
              ok: false,
              error: { code: 'unavailable', message: 'Unavailable in the Space preview.' }
            }
          }
        }
      }))
      const url = window.location.href
      const historyState: unknown = window.history.state
      if (state === 'window') {
        window.history.replaceState(historyState, '', '/space.html')
      }
      return () => {
        if (state === 'window') {
          window.history.replaceState(historyState, '', url)
        }
        restoreApi()
      }
    }
  )
  if (!ready || closed) {
    return null
  }
  return (
    <div className="flex h-[min(720px,100vh)] min-h-0 flex-col bg-background p-3">
      {state === 'page' || state === 'window' ? (
        <WorkspaceSpacePage />
      ) : (
        <WorkspaceSpaceManagerPanel />
      )}
      <DeleteWorktreeDialog />
      <Toaster />
    </div>
  )
}

const meta: Meta<Args> = {
  title: 'Workspaces/Space',
  parameters: { layout: 'fullscreen' },
  render: ({ state }, { globals }) => {
    const name = storyWorkspaceName(storyEnvironment(globals))
    return <SpaceScene key={`${state}:${name}`} state={state} name={name} />
  }
}
export default meta
type Story = StoryObj<Args>

export const ManagerPanel: Story = {
  args: { state: 'panel' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(await canvas.findByPlaceholderText('Filter workspaces')).toBeVisible()
    const select = canvas.getByRole('button', { name: 'Select visible deletable workspaces' })
    await waitFor(() => expect(select).toBeEnabled())
    await userEvent.click(select)
    await expect(canvas.getByText('1 selected')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Delete selected' }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(page.getByRole('dialog', { name: /^Delete Refresh preview cards/ })).toBeVisible()
    )
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Clear' }))
    await expect(canvas.queryByRole('button', { name: 'Delete selected' })).not.toBeInTheDocument()
  }
}
export const InAppPage: Story = {
  args: { state: 'page' },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Back' })).toBeVisible()
}
export const SeparateWindow: Story = {
  args: { state: 'window' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByPlaceholderText('Filter workspaces')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
  }
}
export const BeforeFirstScan: Story = {
  args: { state: 'empty' },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Scan workspaces' })).toBeVisible()
}
export const Scanning: Story = {
  args: { state: 'scanning' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Cancel' }))
    await expect(await canvas.findByRole('button', { name: 'Scan workspaces' })).toBeVisible()
  }
}
export const Stopping: Story = {
  args: { state: 'stopping' },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Stopping' })).toBeDisabled()
}
export const CachedDuringScan: Story = {
  args: { state: 'stale' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/the last result stays visible/i)).toBeVisible()
    await expect(canvas.getByPlaceholderText('Filter workspaces')).toBeVisible()
  }
}
export const ScanFailure: Story = {
  args: { state: 'failed' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/Last successful results remain visible/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh' }))
    await expect(
      canvas.queryByText(/Last successful results remain visible/)
    ).not.toBeInTheDocument()
    await expect(canvas.getByPlaceholderText('Filter workspaces')).toBeVisible()
  }
}
export const PermissionDenied: Story = {
  args: { state: 'denied' },
  play: async ({ canvas }) => expect(await canvas.findByText('No access')).toBeVisible()
}

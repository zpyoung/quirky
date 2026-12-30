import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { toast } from 'sonner'
import WorktreeCreationPanel from '@/components/worktree-creation/WorktreeCreationPanel'
import { Toaster } from '@/components/ui/sonner'
import { showWorktreeCreationReadyToast } from '@/lib/worktree-creation-ready-toast'
import type { PendingWorktreeCreation } from '@/lib/pending-worktree-creation'
import { useAppStore } from '@/store'
import type { Repo } from '../../../src/shared/repo-types'
import {
  folderProject,
  gitProject,
  seedWorkspaceBridge,
  seedWorkspaceStore,
  useWorkspaceFixture
} from './workspace-data'

type Mode =
  | 'preparing'
  | 'fetching'
  | 'checkout'
  | 'vm-waiting'
  | 'vm-log'
  | 'vm-failed'
  | 'git-failed'
  | 'ready'
  | 'folder-ready'
type Args = { mode: Mode }

const creationId = 'storybook-creation'
const workspaceName = 'Sync diagnostics'
const vmError = 'The build pool has no capacity for this recipe.'
const gitError = 'Could not resolve the requested base branch.'
const recipeOutput = 'Reserving a builder…\nInstalling the workspace image…'

function installProvisioning(mode: Mode, readyProject: Repo | null): () => void {
  const vm = mode.startsWith('vm-')
  const failed = mode === 'vm-failed' || mode === 'git-failed'
  const entry: PendingWorktreeCreation = {
    creationId,
    status: failed ? 'error' : 'creating',
    phase: vm
      ? 'provisioning-vm'
      : mode === 'fetching'
        ? 'fetching'
        : mode === 'preparing'
          ? 'preparing'
          : 'creating',
    startedAt: Date.now(),
    indeterminate: false,
    loaderVisible: true,
    error: failed ? (vm ? vmError : gitError) : undefined,
    provisioningLog: mode === 'vm-log' || mode === 'vm-failed' ? recipeOutput : undefined,
    checkoutProgress:
      mode === 'checkout' ? { percent: 64, completed: 640, total: 1000 } : undefined,
    request: {
      repoId: gitProject.id,
      name: 'sync-diagnostics',
      displayName: workspaceName,
      agent: null,
      setupDecision: 'skip',
      startupPlan: null,
      note: '',
      quickPrompt: '',
      quickTelemetry: null,
      pendingFirstAgentMessageRename: false,
      ...(vm
        ? {
            ephemeralVmRecipe: {
              sourceRepoId: gitProject.id,
              projectId: gitProject.id,
              recipeId: 'linux-builder'
            }
          }
        : {})
    }
  }
  let active = true
  let provisionListener: Parameters<Window['api']['ephemeralVm']['onProvisionEvent']>[0] | undefined
  const restoreBridge = seedWorkspaceBridge({
    ephemeralVm: {
      onProvisionEvent(callback) {
        provisionListener = callback
        return () => {
          provisionListener = undefined
        }
      },
      async provision({ provisionId }) {
        if (active && provisionId) {
          provisionListener?.({
            provisionId,
            stream: 'stderr',
            chunk: 'Retrying builder reservation…'
          })
        }
        return { ok: false, error: vmError, stdout: '', stderr: '' }
      },
      async cancelProvision() {
        return { cancelled: true }
      }
    }
  })
  const restoreStore = seedWorkspaceStore(
    [
      'repos',
      'worktreesByRepo',
      'pendingWorktreeCreations',
      'activePendingCreationId',
      'activeView',
      'sidebarOpen',
      'createWorktree'
    ],
    {
      repos: [readyProject ?? gitProject],
      worktreesByRepo: {},
      pendingWorktreeCreations: readyProject ? {} : { [creationId]: entry },
      activePendingCreationId: readyProject ? null : creationId,
      activeView: 'terminal',
      createWorktree: async () => {
        throw new Error(gitError)
      }
    }
  )

  return () => {
    active = false
    restoreStore()
    restoreBridge()
  }
}

function ReadyNotification({ project }: { project: Repo }) {
  // Render after the Toaster so the notification is published to its active subscription.
  useEffect(() => {
    let unsubscribeReady: (() => void) | undefined
    let toastId: string | number | undefined
    const subscribe = useAppStore.subscribe
    // Capture just the readiness notification's subscription so it cannot survive this canvas.
    useAppStore.subscribe = (listener) => {
      unsubscribeReady = subscribe(listener)
      return unsubscribeReady
    }
    try {
      showWorktreeCreationReadyToast(
        {
          id: `${project.id}::${project.path}/sync-diagnostics`,
          repoId: project.id,
          displayName: workspaceName,
          branch: project.kind === 'folder' ? '' : 'refs/heads/sync-diagnostics',
          path: `${project.path}/sync-diagnostics`
        },
        'local'
      )
      toastId = toast.getToasts().at(-1)?.id
    } finally {
      useAppStore.subscribe = subscribe
    }
    return () => {
      unsubscribeReady?.()
      if (toastId !== undefined) {
        toast.dismiss(toastId)
      }
    }
  }, [project])
  return null
}

function ProvisioningPreview({ mode }: Args) {
  const readyProject =
    mode === 'ready' ? gitProject : mode === 'folder-ready' ? folderProject : null
  const [install] = useState(() => () => installProvisioning(mode, readyProject))
  const ready = useWorkspaceFixture(install)
  return (
    <div className="relative min-h-[520px] bg-background text-foreground">
      {ready && !readyProject ? <WorktreeCreationPanel creationId={creationId} /> : null}
      {readyProject ? <Toaster closeButton /> : null}
      {ready && readyProject ? <ReadyNotification project={readyProject} /> : null}
    </div>
  )
}

const meta = {
  title: 'Workspaces/Provisioning',
  tags: ['autodocs'],
  parameters: { docs: { story: { inline: false } } },
  args: { mode: 'preparing' },
  render: (args) => <ProvisioningPreview key={args.mode} {...args} />
} satisfies Meta<Args>

export default meta
type Story = StoryObj<typeof meta>

export const Preparing: Story = {
  async play({ canvas }) {
    await expect(await canvas.findByText('Preparing workspace…')).toBeVisible()
  }
}

export const FetchingBaseBranch: Story = {
  args: { mode: 'fetching' },
  async play({ canvas }) {
    await expect(await canvas.findByText('Fetching base branch…')).toBeVisible()
  }
}

export const CheckoutProgress: Story = {
  args: { mode: 'checkout' },
  async play({ canvas }) {
    await expect(
      await canvas.findByRole('progressbar', { name: 'Checking out files… 64%' })
    ).toHaveAttribute('aria-valuenow', '64')
  }
}

export const WaitingForRecipe: Story = {
  args: { mode: 'vm-waiting' },
  async play({ canvas }) {
    await expect(await canvas.findByText('Waiting for recipe output…')).toBeVisible()
  }
}

export const ProvisioningLog: Story = {
  args: { mode: 'vm-log' },
  async play({ canvas }) {
    await expect(await canvas.findByText('Provisioning VM')).toBeVisible()
    await expect(canvas.getByText(/Installing the workspace image/)).toBeVisible()
  }
}

export const ProvisioningFailed: Story = {
  args: { mode: 'vm-failed' },
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(vmError)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('Retrying builder reservation…')).toBeVisible()
    await expect(canvas.queryByText(/Installing the workspace image/)).not.toBeInTheDocument()
    await expect(canvas.getByText(vmError)).toBeVisible()
  }
}

export const CheckoutFailed: Story = {
  args: { mode: 'git-failed' },
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(gitError)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Dismiss' }))
    await expect(canvas.queryByText(gitError)).not.toBeInTheDocument()
  }
}

export const Ready: Story = {
  args: { mode: 'ready' },
  async play({ canvas }) {
    await waitFor(() =>
      expect(canvas.getByText(`Worktree ${workspaceName} is ready`)).toBeVisible()
    )
  }
}

export const FolderReady: Story = {
  args: { mode: 'folder-ready' },
  async play({ canvas }) {
    await waitFor(() =>
      expect(canvas.getByText(`Workspace ${workspaceName} is ready`)).toBeVisible()
    )
  }
}

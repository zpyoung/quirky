import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Toaster, toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { AgentSessionContinuationDialog } from '@/components/agent-session-continuation/AgentSessionContinuationDialog'
import { AgentSessionContinuationDialog as HandoffDialog } from '@/components/agent-session-continuation/fork-session-handoff/AgentSessionContinuationDialog'
import { TerminalAgentSessionForkDialog } from '@/components/terminal-pane/TerminalAgentSessionForkDialog'
import type { PreparedAgentSessionFork } from '@/components/terminal-pane/terminal-agent-session-fork'
import { isTerminalLeafId } from '../../../src/shared/stable-pane-id'
import { getDefaultRepoHookSettings } from '../../../src/shared/constants'
import type { Repo } from '../../../src/shared/repo-types'
import {
  agentRepo,
  agentWorkspace,
  continuationRequest,
  rpcSuccess,
  sampleRuntimeStatus,
  seedAgentBridge,
  seedAgentSettings,
  seedAgentStore,
  useAgentFixture
} from './agent-data'

type ContinuationProps = {
  state?: 'focused' | 'full' | 'missing' | 'detecting' | 'detect-failed' | 'fork' | 'handoff'
}

function createFork(): PreparedAgentSessionFork {
  const leafId = '11111111-1111-4111-8111-111111111111'
  if (!isTerminalLeafId(leafId)) {
    throw new Error('Invalid sample terminal leaf')
  }
  return {
    prompt: continuationRequest.source.capturedText,
    agent: 'claude',
    worktreeId: agentWorkspace.id,
    pane: {
      id: 1,
      leafId,
      stablePaneId: leafId,
      terminal: new Terminal(),
      container: document.createElement('div'),
      linkTooltip: document.createElement('div'),
      fitAddon: new FitAddon(),
      searchAddon: new SearchAddon(),
      serializeAddon: new SerializeAddon()
    }
  }
}

function ContinuationStory({ state = 'focused' }: ContinuationProps) {
  const [open, setOpen] = useState(true)
  const [fork] = useState(() => (state === 'fork' ? createFork() : null))
  const [request] = useState(() =>
    state === 'full'
      ? {
          ...continuationRequest,
          source: {
            ...continuationRequest.source,
            transcriptPath: '/work/atlas/transcripts/keyboard-audit.jsonl'
          }
        }
      : continuationRequest
  )
  if (!useAgentFixture(state, setupContinuation)) {
    return null
  }
  return (
    <div className="p-4">
      <Toaster />
      {!open && (
        <Button onClick={() => setOpen(true)}>
          {state === 'fork' ? 'Fork Agent Session' : 'Review handoff'}
        </Button>
      )}
      {fork ? (
        <TerminalAgentSessionForkDialog open={open} fork={fork} onOpenChange={setOpen} />
      ) : state === 'handoff' ? (
        <HandoffDialog open={open} request={request} onOpenChange={setOpen} />
      ) : (
        <AgentSessionContinuationDialog open={open} request={request} onOpenChange={setOpen} />
      )}
    </div>
  )
}

function setupContinuation(state: NonNullable<ContinuationProps['state']>): () => void {
  const repo: Repo = {
    ...agentRepo,
    hookSettings: { ...getDefaultRepoHookSettings(), commandSourcePolicy: 'local-only' }
  }
  const restoreSettings = seedAgentSettings({ defaultTuiAgent: 'claude' })
  const restoreStore = seedAgentStore({
    repos: [repo],
    worktreesByRepo: { [repo.id]: [agentWorkspace] },
    detectedAgentIds: state === 'missing' ? [] : ['claude'],
    ensureDetectedAgents: async () => {
      if (state === 'detect-failed') {
        throw new Error('The sample agent inventory is unavailable.')
      }
      if (state === 'detecting') {
        return new Promise<never>(() => {})
      }
      return state === 'missing' ? [] : ['claude']
    },
    createTab: (worktreeId) => ({
      id: 'story-continuation-tab',
      worktreeId,
      ptyId: null,
      title: 'Handoff draft',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0,
      launchAgent: 'claude'
    }),
    createWorktree: async () => {
      throw new Error('The sample workspace is read-only.')
    },
    queueTabInitialCwd: () => undefined,
    setActiveTabType: () => undefined,
    setTabBarOrder: () => undefined,
    seedNativeChatLaunchDraft: () => undefined
  })
  const restoreBridge = seedAgentBridge({
    runtime: {
      call: async ({ method }) => {
        if (method === 'git.status') {
          return rpcSuccess({ branch: agentWorkspace.branch, entries: [] })
        }
        if (method === 'agentSession.modelCatalog') {
          return rpcSuccess({ origin: 'unknown' })
        }
        throw new Error(`Unexpected continuation story request: ${method}`)
      },
      getStatus: async () => sampleRuntimeStatus
    },
    ui: { writeTerminalClipboardText: async () => undefined }
  })
  return () => {
    toast.dismiss()
    restoreBridge()
    restoreStore()
    restoreSettings()
  }
}

const meta = {
  title: 'Agents/Continuation',
  component: ContinuationStory,
  render: (args) => <ContinuationStory key={args.state} {...args} />
} satisfies Meta<typeof ContinuationStory>
export default meta

type Story = StoryObj<typeof meta>

export const FocusedContinuation: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const modal = await page.findByRole('dialog', { name: 'Hand Off to Another Agent' })
    const dialog = within(modal)
    await waitFor(() => expect(dialog.getByText('Keyboard focus audit')).toBeVisible())
    await waitFor(() =>
      expect(dialog.getByText('/work/atlas/accessibility/packages/renderer')).toBeVisible()
    )
    const start = dialog.getByRole('button', { name: 'Start New Session' })
    await waitFor(() => expect(start).toBeEnabled())
    await userEvent.click(start)
    await waitFor(() => expect(modal).not.toBeInTheDocument())
    await expect(await canvas.findByRole('button', { name: 'Review handoff' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Review handoff' }))
    const reopened = within(await page.findByRole('dialog', { name: 'Hand Off to Another Agent' }))
    await expect(reopened.getByRole('combobox')).toHaveTextContent('Focused handoff')
  }
}

export const FullTranscript: Story = {
  args: { state: 'full' },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog', { name: 'Hand Off to Another Agent' }))
    await userEvent.click(dialog.getByRole('combobox'))
    await waitFor(() =>
      expect(page.getByRole('option', { name: 'Full session transcript' })).toBeVisible()
    )
    await userEvent.click(page.getByRole('option', { name: 'Full session transcript' }))
    await waitFor(() =>
      expect(dialog.getByRole('combobox')).toHaveTextContent('Full session transcript')
    )
    await waitFor(() =>
      expect(dialog.getByText(/significant context, plan usage, or API credits/)).toBeVisible()
    )
  }
}

export const DetectingAgents: Story = {
  args: { state: 'detecting' },
  play: async ({ canvasElement }) => {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await waitFor(() =>
      expect(dialog.getByText(/Detecting Agents on this workspace host/)).toBeVisible()
    )
    await expect(dialog.getByRole('button', { name: 'Start New Session' })).toBeDisabled()
  }
}

export const NoEnabledAgents: Story = {
  args: { state: 'missing' },
  play: async ({ canvasElement }) => {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await waitFor(() =>
      expect(
        dialog.getByText('No enabled Agents were detected on this workspace host.')
      ).toBeVisible()
    )
    await expect(dialog.getByRole('button', { name: 'Start New Session' })).toBeDisabled()
  }
}

export const DetectionFailed: Story = {
  args: { state: 'detect-failed' },
  play: async ({ canvasElement }) => {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await waitFor(() =>
      expect(dialog.getByText('Could not detect Agents on this workspace host.')).toBeVisible()
    )
    await expect(dialog.getByRole('button', { name: 'Start New Session' })).toBeDisabled()
  }
}

export const ForkSession: Story = {
  args: { state: 'fork' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const modal = await page.findByRole('dialog', { name: 'Fork Agent Session' })
    const dialog = within(modal)
    await waitFor(() => expect(dialog.getByText('Top-level fork')).toBeVisible())
    await userEvent.click(dialog.getByRole('button', { name: 'Copy context' }))
    await waitFor(() => expect(modal).not.toBeInTheDocument())
    await expect(await canvas.findByRole('button', { name: 'Fork Agent Session' })).toBeVisible()
    await waitFor(() => expect(page.getByText(/Fork context copied/)).toBeVisible())
  }
}

export const ForkWorkspaceReadOnly: Story = {
  args: { state: 'fork' },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog', { name: 'Fork Agent Session' }))
    await userEvent.click(dialog.getByRole('button', { name: 'Create fork' }))
    await waitFor(() => expect(page.getByText('The sample workspace is read-only.')).toBeVisible())
    await expect(dialog.getByRole('button', { name: 'Copy context' })).toBeEnabled()
  }
}

export const HandoffBrief: Story = {
  args: { state: 'handoff' },
  beforeEach: async () => {
    // Warm the lazy preview only for this story; a static import would load Monaco for every variant.
    await import('@/components/agent-session-continuation/fork-session-handoff/HandoffPreviewEditor')
  },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog', { name: 'Continue in New Session' }))
    await waitFor(() => expect(dialog.getByText(/This source has no live pane/)).toBeVisible())
    await waitFor(() =>
      expect(dialog.getByRole('heading', { name: 'Brief preview' })).toBeVisible()
    )
    await expect(dialog.getByRole('combobox', { name: 'Worktree' })).toHaveTextContent(
      agentWorkspace.displayName
    )
    const relationship = dialog.getByRole('combobox', { name: 'Relationship' })
    await userEvent.click(relationship)
    await waitFor(() => expect(page.getByRole('option', { name: 'Branches from' })).toBeVisible())
    await userEvent.click(page.getByRole('option', { name: 'Branches from' }))
    await waitFor(() =>
      expect(dialog.getByRole('combobox', { name: 'Relationship' })).toHaveTextContent(
        'Branches from'
      )
    )
    await userEvent.click(dialog.getByRole('button', { name: 'Create a new worktree' }))
    await userEvent.type(
      dialog.getByRole('textbox', { name: 'Worktree name' }),
      'keyboard-follow-up'
    )
    await expect(dialog.getByRole('textbox', { name: 'Worktree name' })).toHaveValue(
      'keyboard-follow-up'
    )
    await userEvent.click(dialog.getByRole('button', { name: 'Use an existing worktree' }))
    await expect(dialog.queryByRole('textbox', { name: 'Worktree name' })).not.toBeInTheDocument()
  }
}

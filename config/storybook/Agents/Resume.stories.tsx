import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within, waitFor } from 'storybook/test'
import { NativeChatResumeOnRestartModal } from '@/components/NativeChatResumeOnRestartModal'
import { NativeChatResumeStatusSegment } from '@/components/status-bar/NativeChatResumeStatusSegment'
import { consumeNativeChatResumeOnRestartDialogRequest } from '@/components/native-chat-resume-on-restart-dialog'
import { _resetNativeChatLaunchResumeDecision } from '@/components/native-chat-launch-resume-decision'
import {
  _resetNativeChatRestartOffer,
  reopenNativeChatRestartOffer
} from '@/components/native-chat-resume-on-restart-store'
import type {
  ResumeCandidate,
  ResumeFailure
} from '@/components/native-chat-resume-on-restart-grouping'
import {
  agentRepo,
  agentWorkspace,
  restartCandidates,
  restartFailure,
  rpcSuccess,
  sampleRuntimeStatus,
  seedAgentBridge,
  seedAgentSettings,
  seedAgentStore,
  useAgentFixture
} from './agent-data'

type ResumeProps = { state?: 'selection' | 'retryable' | 'manual' | 'busy' }

function ResumeStory({ state = 'selection' }: ResumeProps) {
  if (!useAgentFixture(state, setupResume)) {
    return null
  }
  return (
    <div className="flex min-h-72 items-end px-4 pb-3 text-muted-foreground">
      <NativeChatResumeStatusSegment iconOnly={false} />
      <NativeChatResumeOnRestartModal />
    </div>
  )
}

function selectedSessions(params: unknown): string[] {
  if (
    typeof params === 'object' &&
    params !== null &&
    'sessionIds' in params &&
    Array.isArray(params.sessionIds)
  ) {
    return params.sessionIds.filter((id): id is string => typeof id === 'string')
  }
  return []
}

function setupResume(state: NonNullable<ResumeProps['state']>): () => void {
  _resetNativeChatRestartOffer()
  consumeNativeChatResumeOnRestartDialogRequest()
  let sessions: ResumeCandidate[] =
    state === 'retryable' || state === 'manual' ? [] : [...restartCandidates]
  let failed: ResumeFailure[] =
    state === 'retryable'
      ? [restartFailure]
      : state === 'manual'
        ? [
            {
              ...restartFailure,
              outcome: 'unconfirmed',
              reason: 'agent_session_delivery_unconfirmed',
              retryable: false
            }
          ]
        : []
  const restoreStore = seedAgentStore({
    repos: [agentRepo],
    worktreesByRepo: { [agentRepo.id]: [agentWorkspace] }
  })
  const restoreSettings = seedAgentSettings({ nativeChatResumeWorkOnRestart: false })
  const restoreBridge = seedAgentBridge({
    runtime: {
      call: async ({ method, params }) => {
        const ids = selectedSessions(params)
        switch (method) {
          case 'agentSession.restartResumable':
            return rpcSuccess({ sessions, failed })
          case 'agentSession.restartContinue':
            if (state === 'busy') {
              return new Promise<never>(() => {})
            }
            sessions = sessions.filter((row) => !ids.includes(row.sessionId))
            failed = failed.filter((row) => !ids.includes(row.sessionId))
            return rpcSuccess({
              sessions,
              failed,
              continued: ids.map((sessionId) => ({ sessionId, outcome: 'continued' }))
            })
          case 'agentSession.restartResumableDismiss':
            sessions = sessions.filter((row) => ids.length > 0 && !ids.includes(row.sessionId))
            failed = failed.filter((row) => ids.length > 0 && !ids.includes(row.sessionId))
            return rpcSuccess({ sessions, failed })
          default:
            throw new Error(`Unexpected resume story request: ${method}`)
        }
      },
      subscribe: async ({ method }, report) => {
        if (method !== 'agentSession.subscribeStatus') {
          throw new Error(`Unexpected resume story subscription: ${method}`)
        }
        report(rpcSuccess({ type: 'snapshot', sessions: [] }))
        return { unsubscribe: () => undefined, sendBinary: () => undefined }
      },
      getStatus: async () => sampleRuntimeStatus
    }
  })
  void reopenNativeChatRestartOffer()
  return () => {
    consumeNativeChatResumeOnRestartDialogRequest()
    _resetNativeChatRestartOffer()
    _resetNativeChatLaunchResumeDecision()
    restoreBridge()
    restoreSettings()
    restoreStore()
  }
}

const meta = {
  title: 'Agents/Resume',
  component: ResumeStory,
  render: (args) => <ResumeStory key={args.state} {...args} />
} satisfies Meta<typeof ResumeStory>
export default meta

type Story = StoryObj<typeof meta>

export const InterruptedChats: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const modal = await page.findByRole('dialog', { name: 'Resume interrupted chats?' })
    const dialog = within(modal)
    const selectAll = dialog.getByRole('checkbox', { name: 'Select all chats' })
    await expect(selectAll).toBeChecked()
    await userEvent.click(selectAll)
    await expect(dialog.getByRole('button', { name: /Resume 0 chats/ })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(modal).not.toBeInTheDocument())
    await userEvent.click(canvas.getByRole('button', { name: '2 chats available to resume' }))
    const reopened = within(await page.findByRole('dialog', { name: 'Resume interrupted chats?' }))
    await expect(reopened.getByRole('button', { name: 'Resume 2 chats' })).toBeEnabled()
  }
}

export const RetryableFailure: Story = {
  args: { state: 'retryable' },
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog'))
    await waitFor(() => expect(dialog.getByText(/The chat didn’t reconnect/)).toBeVisible())
    await userEvent.click(dialog.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Done' })).toBeVisible())
    await expect(dialog.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  }
}

export const UnconfirmedDelivery: Story = {
  args: { state: 'manual' },
  play: async ({ canvasElement }) => {
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await waitFor(() => expect(dialog.getByText(/check before sending another/)).toBeVisible())
    await expect(dialog.getByRole('button', { name: 'Open chat' })).toBeEnabled()
    await expect(dialog.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  }
}

export const ResumeInProgress: Story = {
  args: { state: 'busy' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const modal = await page.findByRole('dialog', { name: 'Resume interrupted chats?' })
    await userEvent.click(within(modal).getByRole('button', { name: 'Resume 2 chats' }))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(modal).not.toBeInTheDocument())
    const progress = await canvas.findByRole('button', { name: /Resuming chats, 0 of 2 done/ })
    await userEvent.click(progress)
    const dialog = within(await page.findByRole('dialog'))
    await waitFor(() =>
      expect(dialog.getByRole('tree', { name: 'Chats in this resume' })).toBeVisible()
    )
  }
}

import type { ComponentProps } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { AgentStateDot, type AgentDotState } from '@/components/AgentStateDot'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { IntegrationStatusPill } from '@/components/integration-status-pill'
import { ReviewLoading } from '@/components/review-loading'
import StatusIndicator from '@/components/sidebar/StatusIndicator'

const meta = {
  title: 'Controls/Indicators',
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="max-w-xl p-6">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

function agentState(state: AgentDotState, label: string): Story {
  return {
    render: () => (
      <div className="flex items-center gap-2 text-sm">
        <AgentStateDot state={state} size="md" />
        <span>{label}</span>
      </div>
    ),
    async play({ canvas }) {
      await expect(canvas.getByLabelText(label)).toBeVisible()
    }
  }
}

export const AgentIdle: Story = agentState('idle', 'Idle')
export const AgentWorking: Story = agentState('working', 'Working')
export const AgentMonitoring: Story = agentState('monitoring', 'Monitoring background tasks')
export const AgentBlocked: Story = agentState('blocked', 'Blocked')
export const AgentQuestion: Story = agentState('waiting', 'Waiting for input')
export const AgentPermission: Story = agentState('permission', 'Needs attention')
export const AgentInterrupted: Story = agentState('interrupted', 'Interrupted')
export const AgentFailed: Story = agentState('failed', 'Failed')
export const AgentDone: Story = agentState('done', 'Done')
export const AgentStale: Story = agentState('unverifiable', 'No recent update')
export const AgentUnconfirmed: Story = agentState('unconfirmed', 'Couldn’t confirm')

export const AgentProgress: Story = {
  render: () => (
    <div className="flex items-center gap-2 text-sm">
      <AgentStateDot state="working" progress={42} size="md" />
      <span>Running checks</span>
    </div>
  ),
  async play({ canvas, canvasElement, userEvent }) {
    const ring = canvas.getByRole('progressbar', { name: 'Working · 42%' })
    await expect(ring).toBeVisible()
    await expect(ring).toHaveAttribute('aria-valuenow', '42')
    await userEvent.hover(ring)
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole('tooltip')
    ).toHaveTextContent('Working · 42%')
    await userEvent.unhover(ring)
  }
}

export const AgentProgressPaused: Story = {
  render: () => (
    <div className="flex items-center gap-2 text-sm">
      <AgentStateDot state="waiting" progress={68} size="md" />
      <span>Waiting to continue</span>
    </div>
  ),
  async play({ canvas }) {
    const ring = canvas.getByRole('progressbar', { name: 'Waiting for input · 68%' })
    await expect(ring).toBeVisible()
    await expect(ring).toHaveAttribute('aria-valuenow', '68')
  }
}

function worktreeStatuses(
  ...rows: { status: ComponentProps<typeof StatusIndicator>['status']; label: string }[]
): Story {
  return {
    render: () => (
      <ul className="space-y-2 text-sm">
        {rows.map(({ status, label }) => (
          <li className="flex items-center gap-2" key={status}>
            <StatusIndicator status={status} />
            {label}
          </li>
        ))}
      </ul>
    ),
    async play({ canvas }) {
      for (const { label } of rows) {
        await expect(canvas.getByRole('img', { name: label })).toBeVisible()
      }
    }
  }
}

export const WorktreeActivity: Story = worktreeStatuses(
  { status: 'inactive', label: 'Inactive' },
  { status: 'active', label: 'Active' },
  { status: 'working', label: 'Working' },
  { status: 'monitoring', label: 'Monitoring background tasks' },
  { status: 'done', label: 'Done' }
)
export const WorktreeNeedsPermission: Story = worktreeStatuses({
  status: 'permission',
  label: 'Needs permission'
})
export const WorktreeFailure: Story = worktreeStatuses({ status: 'failed', label: 'Failed' })
export const WorktreeInterrupted: Story = worktreeStatuses({
  status: 'interrupted',
  label: 'Interrupted'
})
export const WorktreeUnconfirmed: Story = worktreeStatuses({
  status: 'unconfirmed',
  label: 'Couldn’t confirm'
})

export const Loading: Story = {
  render: () => (
    <div role="status" className="flex items-center gap-2 text-sm">
      <LoadingSpinner className="size-4" />
      Loading results
    </div>
  ),
  async play({ canvas }) {
    const status = canvas.getByRole('status')
    await expect(status).toHaveTextContent('Loading results')
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    await expect(
      status.querySelector(reducedMotion ? '.lucide-hourglass' : 'svg.animate-spin')
    ).toBeVisible()
  }
}

function reviewLoading(
  section: ComponentProps<typeof ReviewLoading>['section'],
  label: string
): Story {
  return {
    render: () => <ReviewLoading section={section} />,
    async play({ canvas }) {
      await expect(canvas.getByRole('status', { name: label })).toBeVisible()
    }
  }
}

export const LoadingReviewDescription: Story = reviewLoading('description', 'Loading description')
export const LoadingReviewConversation: Story = reviewLoading('comments', 'Loading conversation')
export const LoadingReviewFiles: Story = reviewLoading('files', 'Loading changed files')
export const LoadingReviewChecks: Story = reviewLoading('checks', 'Loading checks')

function integrationStatus(
  tone: ComponentProps<typeof IntegrationStatusPill>['tone'],
  label: string
): Story {
  return {
    render: () => <IntegrationStatusPill tone={tone}>{label}</IntegrationStatusPill>,
    async play({ canvas }) {
      await expect(canvas.getByText(label)).toBeVisible()
    }
  }
}

export const IntegrationConnected: Story = integrationStatus('connected', 'Connected')
export const IntegrationNeedsAttention: Story = integrationStatus('attention', 'Needs attention')
export const IntegrationDisconnected: Story = integrationStatus('neutral', 'Not connected')

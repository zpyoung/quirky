import { useRef } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { ChecksList } from '@/components/right-sidebar/checks-panel/checks-list'
import { CheckRunDetails } from '@/components/right-sidebar/checks-panel/check-run-details'
import { CheckJobLogTail } from '@/components/right-sidebar/check-job-log-tail'
import {
  checkLog,
  failedCheck,
  failedCheckDetails,
  failedJob,
  passingCheck,
  pendingCheck
} from './source-data'

const meta = {
  title: 'Review/Checks',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="w-[28rem] max-w-full rounded-md border bg-background">
        <Story />
      </div>
    )
  ]
} satisfies Meta

export default meta

type Story = StoryObj<typeof meta>

export const MixedResults: Story = {
  render: () => (
    <ChecksList
      checks={[passingCheck, failedCheck, pendingCheck]}
      checksLoading={false}
      checkDetailsContextKey="storybook:checks:mixed"
      onLoadCheckDetails={async (check) =>
        check.checkRunId === failedCheck.checkRunId ? failedCheckDetails : null
      }
    />
  ),
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('1 passing')).toBeVisible()
    await expect(canvas.getByText('1 pending')).toBeVisible()
    await expect(await canvas.findByText(/Expected the expired session/)).toBeVisible()
    const summary = canvas.getByRole('button', { name: /1 failing/ })
    summary.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.queryByText('Build desktop')).not.toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText('Build desktop')).toBeVisible()
  }
}

export const AllPassing: Story = {
  render: () => (
    <ChecksList
      checks={[passingCheck]}
      checksLoading={false}
      checkDetailsContextKey="storybook:checks:passing"
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: '1 passing' })).toBeVisible()
    await expect(canvas.getByText('Typecheck')).toBeVisible()
  }
}

export const GitLabPipeline: Story = {
  render: () => (
    <ChecksList
      checks={[pendingCheck]}
      pipelineCheck={{ ...pendingCheck, name: 'Pipeline #81' }}
      checksLoading={false}
      checkDetailsContextKey="storybook:checks:gitlab"
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('Pipeline #81')).toBeVisible()
    await expect(canvas.getByText('Build desktop')).toBeVisible()
    await expect(canvas.getByRole('button', { name: '1 pending' })).toBeVisible()
  }
}

export const Empty: Story = {
  render: () => (
    <ChecksList checks={[]} checksLoading={false} checkDetailsContextKey="storybook:checks:empty" />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('No checks configured')).toBeVisible()
  }
}

export const Loading: Story = {
  render: () => (
    <ChecksList checks={[]} checksLoading checkDetailsContextKey="storybook:checks:loading" />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('status', { name: 'Loading checks' })).toBeVisible()
  }
}

export const ChecksUnavailable: Story = {
  render: () => (
    <ChecksList
      checks={[]}
      checksLoading={false}
      checksError="You do not have permission to read these checks."
      checkDetailsContextKey="storybook:checks:unavailable"
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('alert')).toHaveTextContent(
      'You do not have permission to read these checks.'
    )
  }
}

const retryChecks = [failedCheck]

function RetryDetails() {
  const attempts = useRef(0)
  return (
    <ChecksList
      checks={retryChecks}
      checksLoading={false}
      checkDetailsContextKey="storybook:checks:retry"
      onLoadCheckDetails={async () => {
        if (attempts.current++ === 0) {
          throw new Error('The check details could not be loaded.')
        }
        return failedCheckDetails
      }}
    />
  )
}

export const RetryCheckDetails: Story = {
  render: () => <RetryDetails />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'The check details could not be loaded.'
    )
    const retry = canvas.getByRole('button', { name: 'Retry' })
    retry.focus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByText('Failed jobs')).toBeVisible()
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const RetryingCheckDetails: Story = {
  render: () => (
    <CheckRunDetails
      check={failedCheck}
      checkDetailsContextKey="storybook:checks:retrying"
      worktreeId={null}
      state={{ details: null, loading: true, error: 'The check details could not be loaded.' }}
      onRetry={() => undefined}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Retrying…' })).toBeDisabled()
  }
}

export const JobLog: Story = {
  render: () => <CheckJobLogTail job={failedJob} surface="details" expanded />,
  async play({ canvas }) {
    await expect(canvas.getByText(/Process completed with exit code 1/)).toHaveTextContent(
      checkLog.replaceAll('\n', ' ')
    )
    await expect(canvas.getByRole('button', { name: 'Copy log excerpt' })).toBeVisible()
  }
}

export const EmptyJobLog: Story = {
  render: () => (
    <CheckJobLogTail job={{ ...failedJob, logTail: null, logState: 'empty' }} surface="details" />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('No log output was returned.')).toBeVisible()
  }
}

export const PendingJobLog: Story = {
  render: () => <CheckJobLogTail job={{ ...pendingCheck, logTail: null }} surface="details" />,
  async play({ canvas }) {
    await expect(canvas.getByText('Log output is not available yet.')).toBeVisible()
  }
}

export const JobLogNotRequested: Story = {
  render: () => (
    <CheckJobLogTail
      job={{ ...failedJob, logTail: null, logState: 'not_requested' }}
      surface="sidebar"
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText(/Log excerpt wasn't requested/)).toBeVisible()
  }
}

export const JobLogUnavailable: Story = {
  render: () => (
    <CheckJobLogTail job={{ ...failedJob, logTail: null, logState: 'error' }} surface="details" />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText("Couldn't load logs. Use Refresh to retry.")).toBeVisible()
  }
}

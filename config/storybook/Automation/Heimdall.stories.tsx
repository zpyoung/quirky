import { useCallback, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { useAppStore } from '@/store'
import HeimdallPage from '@/fork-heimdall/HeimdallPage'
import { HeimdallBudgetCard } from '@/fork-heimdall/HeimdallBudgetCard'
import { HeimdallEscalations } from '@/fork-heimdall/HeimdallEscalations'
import { HeimdallFleetActivity } from '@/fork-heimdall/HeimdallFleetActivity'
import { HeimdallWorkers } from '@/fork-heimdall/HeimdallWorkers'
import type { BudgetPolicy } from '../../../src/shared/fork-heimdall/budget'
import type { WatcherDetail as WatcherDetailData } from '../../../src/shared/fork-heimdall/fleet-types'
import {
  createTickTrace,
  type WatcherTickTrace
} from '../../../src/shared/fork-heimdall/tick-trace'
import { storyEnvironment } from '../environment'
import {
  attempt,
  budget,
  escalation,
  fixtureApi,
  installAutomationFixture,
  observedAt,
  usage,
  useAutomationFixture,
  watcher,
  worker
} from './objective-data'

const meta = {
  title: 'Automation/Heimdall',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="mx-auto h-dvh max-w-[1200px] bg-background p-4 text-foreground">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>
type FleetMode =
  | 'fleet'
  | 'empty'
  | 'refresh-failure'
  | 'refreshing'
  | 'detail'
  | 'unreachable'
  | 'detail-failure'
  | 'detail-loading'

function FleetPreview({
  mode,
  name,
  offline
}: {
  mode: FleetMode
  name?: string
  offline?: boolean
}): React.JSX.Element | null {
  const install = useCallback(() => {
    const review = watcher('hosted-review')
    if (name) {
      review.entry.name = name
    }
    if (mode === 'unreachable' || offline) {
      review.contact = 'unverifiable'
      review.readOnlyReason = 'The review owner has gone offline.'
    }
    const rows = mode === 'empty' ? [] : [review, watcher('objective')]
    const snapshot = { entries: rows, generatedAtMs: observedAt }
    let currentRow = review
    const traces: WatcherTickTrace[] = [
      {
        ...createTickTrace(7, attempt.atMs, {
          consecutiveErrors: 0,
          lastFullResyncAtMs: observedAt - 60_000,
          reconcileAgain: false
        }),
        durationMs: 340,
        exitPath: 'acted',
        snapshotReadCount: 1,
        snapshot: { checks: '1 failed, 2 passed', review: 'open' },
        decision: { action: attempt.action },
        budget: usage
      }
    ]
    const fleet = () => ({
      ...snapshot,
      entries: rows.map((row) => (row === review ? currentRow : row))
    })
    const api = fixtureApi(review)
    api.fleet = async () => fleet()
    api.detail = async (target) => {
      const row =
        currentRow.target.watcherId === target.watcherId
          ? currentRow
          : (rows.find((candidate) => candidate.target.watcherId === target.watcherId) ??
            currentRow)
      if (row === currentRow && mode === 'detail-failure') {
        throw new Error('Owner history timed out.')
      }
      if (row === currentRow && mode === 'detail-loading') {
        return new Promise<WatcherDetailData>(() => {})
      }
      return {
        watcher: row,
        ledger: {
          watcherId: row.target.watcherId,
          entries: row === currentRow ? [attempt, escalation] : []
        },
        traces: row === currentRow ? traces : [],
        workers: row === currentRow ? [worker] : []
      }
    }
    api.command = async ({ command }) => {
      if (command.kind !== 'pause' && command.kind !== 'resume') {
        return {
          status: 'refused',
          reason: 'unsupported-capability',
          detail: 'Only pause and resume are simulated.'
        }
      }
      const paused = command.kind === 'pause'
      currentRow = {
        ...currentRow,
        paused,
        entry: {
          ...currentRow.entry,
          enrollment: { ...currentRow.entry.enrollment, paused },
          status: { ...currentRow.entry.status, state: paused ? 'held' : 'watching' }
        }
      }
      return { status: 'applied', appliedAtMs: observedAt }
    }
    const hydrateHeimdallFleet = async (): Promise<void> => {
      useAppStore.setState({
        heimdallFleet: fleet(),
        heimdallFleetError: null
      })
    }
    return installAutomationFixture(
      {
        heimdallFleet: snapshot,
        heimdallFleetLoading: mode === 'refreshing',
        heimdallFleetError: mode === 'refresh-failure' ? 'The fleet owner did not reply.' : null,
        heimdallSelectedTarget:
          mode.startsWith('detail') || mode === 'unreachable' ? review.target : null,
        hydrateHeimdallFleet,
        fetchAllWorktrees: async () => {}
      },
      api,
      true
    )
  }, [mode, name, offline])
  const ready = useAutomationFixture(install)
  return ready ? <HeimdallPage compact /> : null
}

export const Fleet: Story = {
  render: (_, { globals }) => {
    const { connection, content } = storyEnvironment(globals)
    const name =
      content === 'longNames'
        ? 'Atlas export compatibility across every existing integration #42'
        : content === 'unicode'
          ? 'Atlas export — 互換性 #42'
          : undefined
    return <FleetPreview mode="fleet" name={name} offline={connection === 'offline'} />
  },
  async play({ canvas, userEvent }) {
    const row = await canvas.findByRole('button', { name: /#42/ })
    await expect(row).toHaveAttribute('aria-pressed', 'false')
    row.focus()
    await userEvent.keyboard('{Enter}')
    const detail = within(await canvas.findByRole('article', { name: /#42/ }))
    await expect(detail.getByRole('heading', { name: /#42/ })).toBeVisible()
    await userEvent.click(detail.getByRole('button', { name: 'Back to fleet' }))
    await expect(await canvas.findByRole('button', { name: /#42/ })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
  }
}

export const EmptyFleet: Story = {
  render: () => <FleetPreview mode="empty" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('No watchers in the fleet')).toBeVisible()
  }
}

export const RefreshingFleet: Story = {
  render: () => <FleetPreview mode="refreshing" />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('button', { name: 'Refresh fleet' })).toBeDisabled()
    await expect(canvas.getByText('CSV export objective')).toBeVisible()
  }
}

export const RefreshFailed: Story = {
  render: () => <FleetPreview mode="refresh-failure" />,
  async play({ canvas, userEvent }) {
    const failure = await canvas.findByText(/The fleet owner did not reply/)
    await expect(failure).toBeVisible()
    await expect(canvas.getByText('CSV export objective')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh fleet' }))
    await waitFor(() => expect(failure).not.toBeInTheDocument())
  }
}

export const WatcherDetail: Story = {
  render: () => <FleetPreview mode="detail" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(worker.task)).toBeVisible()
    await expect(canvas.getByText('Act: rerun-check')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Copy debug report' }))
    await expect(await canvas.findByRole('button', { name: 'Debug report copied' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Pause' }))
    await expect(await canvas.findByText(/Applied by the owner/)).toBeVisible()
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Resume' })).toBeEnabled())
  }
}

export const UnreachableOwner: Story = {
  render: () => <FleetPreview mode="unreachable" />,
  async play({ canvas }) {
    const detail = within(await canvas.findByRole('article', { name: /#42/ }))
    await expect(detail.getByText(/owner cannot currently be reached/)).toBeVisible()
    await expect(detail.getByRole('button', { name: 'Pause' })).toBeDisabled()
  }
}

export const LoadingWatcherDetail: Story = {
  render: () => <FleetPreview mode="detail-loading" />,
  async play({ canvas }) {
    const workers = within(await canvas.findByRole('region', { name: 'Live workers' }))
    await expect(await workers.findByText('Loading owner detail…')).toBeVisible()
  }
}

export const WatcherDetailUnavailable: Story = {
  render: () => <FleetPreview mode="detail-failure" />,
  async play({ canvas }) {
    const detail = within(await canvas.findByRole('article', { name: /#42/ }))
    await expect(await detail.findByRole('alert')).toHaveTextContent('Owner history timed out.')
  }
}

function WorkersPreview({
  mode
}: {
  mode: 'question' | 'empty' | 'read-only' | 'busy'
}): React.JSX.Element {
  const [answered, setAnswered] = useState(false)
  const [stopped, setStopped] = useState(false)
  return (
    <HeimdallWorkers
      workers={
        mode === 'empty' || stopped
          ? []
          : [{ ...worker, question: answered ? null : worker.question }]
      }
      disabled={mode === 'read-only'}
      ownerConnectionId={null}
      busyKey={mode === 'busy' ? `stop-worker:${worker.dispatchId}` : null}
      onOpen={() => {}}
      onAnswer={async () => {
        setAnswered(true)
      }}
      onStop={async () => {
        setStopped(true)
      }}
    />
  )
}

export const WorkerQuestion: Story = {
  render: () => <WorkersPreview mode="question" />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Should the CSV include column headers?')).toBeVisible()
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Answer worker question' }),
      'Include headers.'
    )
    await userEvent.tab()
    await expect(canvas.getByRole('button', { name: 'Send answer' })).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.queryByRole('textbox')).not.toBeInTheDocument()
    await expect(canvas.getByText(worker.task)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Stop' }))
    await expect(canvas.getByText('No live workers.')).toBeVisible()
  }
}

export const NoWorkers: Story = {
  render: () => <WorkersPreview mode="empty" />,
  async play({ canvas }) {
    await expect(canvas.getByText('No live workers.')).toBeVisible()
  }
}

export const WorkersReadOnly: Story = {
  render: () => <WorkersPreview mode="read-only" />,
  async play({ canvas }) {
    await expect(canvas.getByRole('textbox', { name: 'Answer worker question' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'Stop' })).toBeDisabled()
  }
}

export const WorkerStopping: Story = {
  render: () => <WorkersPreview mode="busy" />,
  async play({ canvas }) {
    await expect(canvas.getByText(worker.task)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Stop' })).toBeDisabled()
  }
}

function EscalationsPreview({
  readOnly = false,
  busy = false
}: {
  readOnly?: boolean
  busy?: boolean
}): React.JSX.Element {
  const [approved, setApproved] = useState(false)
  return (
    <HeimdallEscalations
      entries={approved ? [] : [escalation]}
      traces={[]}
      readOnly={readOnly}
      busyKey={busy ? `approve:${escalation.escalationId}` : null}
      onApprove={(key, scope) => {
        if (
          key === `approve:${escalation.escalationId}` &&
          scope.contentIdentity === 'atlas-review-head'
        ) {
          setApproved(true)
        }
      }}
    />
  )
}

export const ApprovalEscalation: Story = {
  render: () => <EscalationsPreview />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Required checks passed; merge is gated.')).toBeVisible()
    await userEvent.click(canvas.getByText('Approval scope'))
    await expect(canvas.getByText('atlas-review-head')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /^Approve:/ }))
    await expect(canvas.queryByRole('region', { name: 'Open escalations' })).not.toBeInTheDocument()
  }
}

export const EscalationReadOnly: Story = {
  render: () => <EscalationsPreview readOnly />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: /^Approve:/ })).toBeDisabled()
  }
}

export const EscalationApproving: Story = {
  render: () => <EscalationsPreview busy />,
  async play({ canvas }) {
    await expect(canvas.getByText('Required checks passed; merge is gated.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: /^Approve:/ })).toBeDisabled()
  }
}

const action = { watcherKey: 'local:atlas-review', watcherName: 'Atlas export review #42', attempt }

export const FleetActivity: Story = {
  render: () => (
    <HeimdallFleetActivity
      actions={[action]}
      asOfMs={observedAt}
      loading={false}
      partialFailures={0}
    />
  ),
  async play({ canvas }) {
    await expect(
      canvas.getByText('Export compatibility check rerun after the branch update.')
    ).toBeVisible()
  }
}

export const EmptyActivity: Story = {
  render: () => (
    <HeimdallFleetActivity actions={[]} asOfMs={null} loading={false} partialFailures={0} />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('No autonomous actions recorded yet.')).toBeVisible()
  }
}

export const LoadingActivity: Story = {
  render: () => <HeimdallFleetActivity actions={[]} asOfMs={null} loading partialFailures={0} />,
  async play({ canvas }) {
    await expect(canvas.getByRole('heading', { name: 'Fleet action history' })).toBeVisible()
    await expect(canvas.queryByText('No autonomous actions recorded yet.')).not.toBeInTheDocument()
  }
}

export const PartialActivity: Story = {
  render: () => (
    <HeimdallFleetActivity
      actions={[action]}
      asOfMs={observedAt}
      loading={false}
      partialFailures={2}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('visible records are retained')
    await expect(canvas.getByText('rerun-check')).toBeVisible()
  }
}

function BudgetPreview({
  exhausted = false,
  disabled = false,
  busy = false,
  unlimited = false
}: {
  exhausted?: boolean
  disabled?: boolean
  busy?: boolean
  unlimited?: boolean
}): React.JSX.Element {
  const [policy, setPolicy] = useState<BudgetPolicy>(
    unlimited ? { wallClockActiveMs: null, turns: null } : budget
  )
  return (
    <HeimdallBudgetCard
      policy={policy}
      usage={exhausted ? { ...usage, turns: budget.turns, exhausted: { kind: 'turns' } } : usage}
      disabled={disabled}
      busy={busy}
      applying={false}
      onApply={async (next) => {
        setPolicy(next)
        return true
      }}
    />
  )
}

export const Budget: Story = {
  render: () => <BudgetPreview />,
  async play({ canvas, userEvent }) {
    const edit = () => userEvent.click(canvas.getByRole('button', { name: 'Edit' }))
    await edit()
    const limit = canvas.getByRole('spinbutton', { name: 'Worker turn limit' })
    await expect(limit).toHaveValue(12)
    await userEvent.clear(limit)
    await userEvent.type(limit, '20')
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }))
    await edit()
    const reopened = canvas.getByRole('spinbutton', { name: 'Worker turn limit' })
    await expect(reopened).toHaveValue(12)
    await userEvent.clear(reopened)
    await userEvent.type(reopened, '24')
    await userEvent.click(canvas.getByRole('button', { name: 'Apply budget' }))
    await expect(await canvas.findByText('4 / 24')).toBeVisible()
  }
}

export const BudgetExhausted: Story = {
  render: () => <BudgetPreview exhausted />,
  async play({ canvas }) {
    await expect(canvas.getByText('Exhausted: turns')).toBeVisible()
  }
}

export const UnlimitedBudget: Story = {
  render: () => <BudgetPreview unlimited />,
  async play({ canvas }) {
    await expect(canvas.getByText(/\/ Unlimited/)).toBeVisible()
    await expect(canvas.getByText('4 / ∞')).toBeVisible()
  }
}

export const BudgetBusy: Story = {
  render: () => <BudgetPreview busy />,
  async play({ canvas }) {
    await expect(canvas.getByText('4 / 12')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Edit' })).toBeDisabled()
  }
}

export const BudgetReadOnly: Story = {
  render: () => <BudgetPreview disabled />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Edit' })).toBeDisabled()
  }
}

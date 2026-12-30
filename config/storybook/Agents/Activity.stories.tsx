import { useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { useAppStore } from '@/store'
import { ActivityThreadListPane } from '@/components/activity/activity-thread-list-pane'
import { ActivityThreadHoverCardSummary } from '@/components/activity/activity-thread-hover-card-summary'
import { isClearableActivityThread } from '@/components/activity/activity-clear-completed'
import {
  buildActivityThreadGroups,
  createActivityThreadSearchMatcher
} from '@/components/activity/activity-thread-grouping'
import type {
  ActivityGroupBy,
  AgentPaneThread,
  ThreadReadFilter
} from '@/components/activity/activity-thread-types'
import { activityThreads, seedAgentBridge, seedAgentStore } from './agent-data'

type ActivityProps = {
  initialGroup?: ActivityGroupBy
  initialFilter?: ThreadReadFilter
  empty?: boolean
  details?: boolean
}

function ActivityStory({
  initialGroup = 'status',
  initialFilter = 'all',
  empty = false,
  details = false
}: ActivityProps) {
  const input = useRef<HTMLInputElement>(null)
  const [threads, setThreads] = useState(() => (empty ? [] : activityThreads()))
  const [groupBy, setGroupBy] = useState(initialGroup)
  const [readFilter, setReadFilter] = useState(initialFilter)
  const [query, setQuery] = useState('')
  const [compact, setCompact] = useState(false)
  const [selectedKey, setSelectedKey] = useState<string | null>(() =>
    details ? (threads[1]?.paneKey ?? null) : null
  )
  const cleared = useAppStore((state) => state.activityClearedAtByPaneKey)
  const activeThreads = threads.filter((thread) => !cleared[thread.paneKey])
  const selected = activeThreads.find((thread) => thread.paneKey === selectedKey)
  const matches = createActivityThreadSearchMatcher(query)
  const visible = activeThreads.filter(
    (thread) => (readFilter === 'all' || thread.unread) && matches(thread)
  )
  const mark = (affected: readonly AgentPaneThread[], unread: boolean) => {
    const keys = new Set(affected.map((thread) => thread.paneKey))
    setThreads((current) =>
      current.map((thread) => (keys.has(thread.paneKey) ? { ...thread, unread } : thread))
    )
  }
  const select = (thread: AgentPaneThread) => {
    setSelectedKey(thread.paneKey)
    mark([thread], false)
  }
  return (
    <div className="flex w-full max-w-4xl flex-col gap-4 p-4 sm:flex-row">
      <div className="flex h-[34rem] w-full max-w-md flex-col rounded-lg border border-border bg-worktree-sidebar">
        <ActivityThreadListPane
          activityFilterInputRef={input}
          query={query}
          onQueryChange={setQuery}
          groupBy={groupBy}
          onGroupByChange={setGroupBy}
          readFilter={readFilter}
          onReadFilterChange={setReadFilter}
          compactMode={compact}
          onCompactModeChange={setCompact}
          hasUnreadThreads={activeThreads.some((thread) => thread.unread)}
          onMarkAllThreadsRead={() => mark(activeThreads, false)}
          hasCompletedThreads={activeThreads.some(isClearableActivityThread)}
          onClearCompleted={() =>
            setThreads((current) => current.filter((thread) => !isClearableActivityThread(thread)))
          }
          visibleThreadGroups={buildActivityThreadGroups(visible, groupBy)}
          visibleThreadCount={visible.length}
          selectedPaneKey={selectedKey}
          onSelectThread={select}
          onJumpToWorkspace={select}
          onMarkThreadRead={(thread) => mark([thread], false)}
          onMarkThreadUnread={(thread) => mark([thread], true)}
          onMarkThreadsRead={(items) => mark(items, false)}
          onMarkThreadsUnread={(items) => mark(items, true)}
          canJumpToWorkspace={() => false}
          showJumpAction={false}
        />
      </div>
      {selected && (
        <section
          aria-label="Activity details"
          className="w-full max-w-80 self-start rounded-lg border border-border bg-popover p-3"
        >
          <ActivityThreadHoverCardSummary
            thread={selected}
            settings={null}
            canJumpToWorkspace={false}
          />
        </section>
      )}
    </div>
  )
}

const meta = {
  title: 'Agents/Activity',
  component: ActivityStory,
  beforeEach: () => {
    const restoreStore = seedAgentStore({
      activityClearedAtByPaneKey: {},
      retainedAgentsByPaneKey: {},
      fetchHostedReviewForBranch: async () => null,
      applyActivityClearedAt: (patch) => {
        useAppStore.setState((state) => {
          const next = { ...state.activityClearedAtByPaneKey }
          for (const [key, cutoff] of Object.entries(patch)) {
            if (cutoff === null) {
              delete next[key]
            } else {
              next[key] = cutoff
            }
          }
          return { activityClearedAtByPaneKey: next }
        })
      }
    })
    const restoreBridge = seedAgentBridge({ ui: { writeClipboardText: async () => undefined } })
    return () => {
      restoreBridge()
      restoreStore()
    }
  }
} satisfies Meta<typeof ActivityStory>
export default meta

type Story = StoryObj<typeof meta>

export const GroupedByStatus: Story = {
  play: async ({ canvas, userEvent }) => {
    const group = await canvas.findByRole('group', { name: 'Working activity' })
    await expect(group).toBeVisible()
    await expect(
      await canvas.findByRole('button', { name: 'Repair keyboard focus order' })
    ).toBeVisible()
    const filter = canvas.getByPlaceholderText('Filter...')
    await userEvent.type(filter, 'shortcuts')
    await expect(
      canvas.queryByRole('button', { name: 'Repair keyboard focus order' })
    ).not.toBeInTheDocument()
    await expect(
      await canvas.findByRole('button', { name: 'Document keyboard shortcuts' })
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }))
    await expect(filter).toHaveFocus()
    await expect(
      await canvas.findByRole('button', { name: 'Repair keyboard focus order' })
    ).toBeVisible()
  }
}

export const GroupedByProject: Story = {
  args: { initialGroup: 'project' },
  play: async ({ canvas, userEvent }) => {
    const group = await canvas.findByRole('button', { name: /Atlas/ })
    await expect(group).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(group)
    await expect(group).toHaveAttribute('aria-expanded', 'false')
    await expect(
      canvas.queryByRole('button', { name: 'Repair keyboard focus order' })
    ).not.toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    await expect(
      await canvas.findByRole('button', { name: 'Repair keyboard focus order' })
    ).toBeVisible()
  }
}

export const UnreadOnly: Story = {
  args: { initialFilter: 'unread' },
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole('button', { name: 'Review accessibility checklist' })
    ).toBeVisible()
    await expect(
      canvas.queryByRole('button', { name: 'Document keyboard shortcuts' })
    ).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Mark all read' }))
    await expect(await canvas.findByText('No agent activity matches these filters.')).toBeVisible()
  }
}

export const ThreadDetails: Story = {
  args: { details: true },
  globals: { viewport: { value: 'window', isRotated: false } },
  play: async ({ canvas, userEvent }) => {
    const details = canvas.getByRole('region', { name: 'Activity details' })
    await expect(details).toHaveTextContent('The draft checklist is ready for review.')
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Repair keyboard focus order' })
    )
    await expect(details).toHaveTextContent('Tracing focus when a settings popover closes.')
    await expect(details).toHaveTextContent('feature/keyboard-navigation')
  }
}

export const ClearCompleted: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByRole('button', { name: 'Document keyboard shortcuts' })
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear completed' }))
    await expect(
      canvas.queryByRole('button', { name: 'Document keyboard shortcuts' })
    ).not.toBeInTheDocument()
    await expect(canvas.getByRole('button', { name: 'Clear completed' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'Repair keyboard focus order' })).toBeVisible()
  }
}

export const NoActivity: Story = {
  args: { empty: true },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No agent activity matches these filters.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Mark all read' })).toBeDisabled()
  }
}

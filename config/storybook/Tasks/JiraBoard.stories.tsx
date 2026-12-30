import { useId, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, screen, userEvent, waitFor, within } from 'storybook/test'
import { TaskPageJiraBoardView } from '@/components/task-page-jira-board-view'
import { TaskPageJiraViewControls } from '@/components/task-page-jira-view-controls'
import JiraIssueWorkspace from '@/components/JiraIssueWorkspace'
import { TaskPageJiraIssueList } from '@/components/task-page-jira-issue-list'
import { getJiraStatusTone } from '@/components/task-page-jira-status-tone'
import { jiraListGridStyle } from '@/components/jira-list-columns'
import type { JiraIssue } from '../../../src/shared/jira-types'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  createJiraSession,
  jiraColumns,
  jiraIssueTitle,
  jiraLocalTarget,
  jiraSampleIssues,
  jiraSource,
  jiraStatusOrder,
  jiraTransitionFailure,
  useJiraStoryBridge
} from './jira-data'

type State =
  | 'board'
  | 'sprint'
  | 'empty'
  | 'loading'
  | 'move'
  | 'required'
  | 'retry'
  | 'unavailable'
type Args = { state: State }

function JiraBoardPreview({ state, environment }: Args & { environment: StoryEnvironment }) {
  const scope = useId()
  const [session] = useState(() =>
    createJiraSession(state === 'empty' ? [] : jiraSampleIssues(environment), {
      transition:
        state === 'required' || state === 'retry' || state === 'unavailable' ? state : undefined
    })
  )
  const [issues, setIssues] = useState(session.issues)
  const [selected, setSelected] = useState<JiraIssue | null>(null)
  const [mode, setMode] = useState<'list' | 'board'>('board')
  const [sprint, setSprint] = useState(state === 'sprint')
  const ready = useJiraStoryBridge(session)
  if (!ready) {
    return null
  }
  const displayed = sprint ? issues.filter(({ sprint: name }) => Boolean(name)) : issues
  return (
    <div
      className="@container flex h-[min(80vh,640px)] min-w-0 flex-col gap-2 p-4"
      style={jiraListGridStyle(jiraColumns)}
    >
      <TaskPageJiraViewControls
        mode={mode}
        onModeChange={setMode}
        currentSprint={sprint}
        onCurrentSprintChange={setSprint}
      />
      {mode === 'board' ? (
        <TaskPageJiraBoardView
          issues={displayed}
          statusOrder={jiraStatusOrder}
          selectedIssue={selected}
          sourceContext={jiraSource}
          target={jiraLocalTarget}
          scopeKey={scope}
          columnOrderScopeKey={`storybook-jira-${scope}`}
          showSiteContext
          loading={state === 'loading' || environment.connection === 'reconnecting'}
          onOpenIssue={setSelected}
          onStartWorkspace={setSelected}
          onRefresh={() => setIssues(session.issues())}
        />
      ) : (
        <TaskPageJiraIssueList
          issues={displayed}
          statusOrder={jiraStatusOrder}
          selectedIssue={selected}
          formatUpdatedAt={() => 'Dec 20'}
          getStatusTone={getJiraStatusTone}
          showSiteContext
          onOpenIssue={setSelected}
          onStartWorkspace={setSelected}
          columns={jiraColumns}
        />
      )}
      <JiraIssueWorkspace
        issue={selected}
        onUse={setSelected}
        onClose={() => setSelected(null)}
        sourceContext={jiraSource}
      />
    </div>
  )
}

const meta: Meta<Args> = {
  title: 'Tasks/Jira Board',
  parameters: { layout: 'fullscreen' },
  render: (args, context) => {
    const environment = storyEnvironment(context.globals)
    return (
      <JiraBoardPreview
        key={`${context.id}:${JSON.stringify(environment)}`}
        {...args}
        environment={environment}
      />
    )
  }
}
export default meta
type Story = StoryObj<Args>

async function moveIssue(lane: string, keyboard = false) {
  const move = await screen.findByRole('button', { name: 'Move ATLAS-41' })
  if (keyboard) {
    move.focus()
    await userEvent.keyboard('{Enter}')
  } else {
    await userEvent.click(move)
  }
  await userEvent.click(await screen.findByRole('menuitem', { name: lane }))
}

async function expectIssueInLane(lane: string) {
  const header = await screen.findByRole('button', { name: `Reorder ${lane}` })
  const section = header.closest('section')
  if (!section) {
    throw new Error(`Missing Jira board lane ${lane}`)
  }
  await expect(await within(section).findByRole('heading', { name: jiraIssueTitle })).toBeVisible()
}

export const Board: Story = {
  args: { state: 'board' },
  play: async () => {
    await expectIssueInLane('To Do')
    await expect(await screen.findByRole('button', { name: 'Reorder Done' })).toBeVisible()
  }
}
export const ViewSwitching: Story = {
  args: { state: 'board' },
  play: async () => {
    await userEvent.click(await screen.findByRole('radio', { name: 'List' }))
    await expect(await screen.findByRole('heading', { name: jiraIssueTitle })).toBeVisible()
    await expect(screen.queryByRole('button', { name: 'Reorder To Do' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: 'Board' }))
    await expectIssueInLane('To Do')
  }
}
export const CurrentSprint: Story = {
  args: { state: 'sprint' },
  play: async () => {
    await expect(await screen.findByRole('switch', { name: 'Current sprint' })).toBeChecked()
    await expect(screen.getByRole('heading', { name: 'Show importer progress' })).toBeVisible()
    await expect(screen.queryByRole('heading', { name: jiraIssueTitle })).not.toBeInTheDocument()
  }
}
export const EmptyLanes: Story = {
  args: { state: 'empty' },
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'Reorder In Progress' })).toBeVisible()
    await expect(screen.getAllByText('No issues')).toHaveLength(3)
  }
}
export const Updating: Story = {
  args: { state: 'loading' },
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'Move ATLAS-41' })).toBeDisabled()
  }
}
export const MoveIssue: Story = {
  args: { state: 'move' },
  play: async () => {
    await moveIssue('In Progress', true)
    await expectIssueInLane('In Progress')
  }
}
export const RequiredTransitionComment: Story = {
  args: { state: 'required' },
  play: async () => {
    await moveIssue('Done')
    const dialog = await screen.findByRole('dialog', { name: 'Move ATLAS-41 to Done' })
    await expect(within(dialog).getByRole('button', { name: 'Change status' })).toBeDisabled()
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Comment' }),
      'Verified keyboard focus after refresh.'
    )
    await expect(within(dialog).getByRole('button', { name: 'Change status' })).toBeEnabled()
  }
}
export const TransitionRetry: Story = {
  args: { state: 'retry' },
  play: async () => {
    await moveIssue('In Progress')
    await expect(await screen.findByRole('alert')).toHaveTextContent(jiraTransitionFailure)
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    await expectIssueInLane('In Progress')
  }
}
export const NoAvailableTransition: Story = {
  args: { state: 'unavailable' },
  play: async () => {
    await moveIssue('Done')
    await expect(await screen.findByRole('alert')).toHaveTextContent(
      'No status change to Done is available for ATLAS-41.'
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open in Jira' })).toBeVisible())
  }
}

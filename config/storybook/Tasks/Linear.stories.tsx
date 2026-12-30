import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import type {
  LinearDisplayProperty,
  LinearGroupBy,
  LinearOrderBy,
  LinearViewMode
} from '../../../src/shared/linear/issue-view-resume-state'
import { LinearApiKeyDialog } from '@/components/linear-api-key-dialog'
import LinearIssueAttributeFilterDropdowns from '@/components/linear-issue-attribute-filter-dropdowns'
import { LinearScopeSelector } from '@/components/linear-scope-selector'
import { TaskPageLinearContent } from '@/components/task-page/linear/Content'
import { TaskPageLinearFilters } from '@/components/task-page/linear/Filters'
import { TaskPageLinearIssueList } from '@/components/task-page/linear/IssueList'
import type { LinearIssueListRow } from '@/components/task-page-linear-issue-model'
import {
  getLinearIssueGridTemplate,
  groupLinearIssues
} from '@/components/task-page-linear-jira-list-model'
import {
  getLinearDisplayProperties,
  getLinearGroupOptions,
  getLinearModeOptions,
  getLinearOrderOptions,
  getLinearViewOptions
} from '@/components/task-page-localized-options'
import { LinearCustomViewTable } from '@/components/linear-project-view-surfaces'
import { Button } from '@/components/ui/button'
import { emptyLinearIssueAttributeFilter } from '../../../src/shared/linear/issue-attribute-filter'
import type { LinearIssue } from '../../../src/shared/linear/issue-types'
import type { LinearWorkspaceSelection } from '../../../src/shared/linear/workspace-types'
import {
  attachedWorktree,
  engineering,
  issue,
  linearMetadataMethods,
  linearSource,
  LinearStoryHost,
  otherIssue,
  states,
  teams,
  views,
  workspace,
  workspaces,
  type LinearSurfaceModel
} from './linear-data'
import { buildLinearIssueWorkspaceAttachmentIndex } from '@/lib/linear-issue-workspace-attachment'

const meta = { title: 'Tasks/Linear', parameters: { layout: 'padded' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

const deniedMessage = 'This API key does not grant access to the selected workspace.'
function Account({
  mode
}: {
  mode: 'disconnected' | 'connect' | 'denied' | 'busy' | 'update'
}): React.JSX.Element {
  const [open, setOpen] = useState(mode !== 'disconnected')
  const model = {
    taskSource: 'linear',
    selectedLinearIssue: null,
    linearStatusReady: true,
    linearConnected: false,
    setLinearConnectOpen: setOpen
  }
  return (
    <LinearStoryHost
      createOptions={() => {
        let attempts = 0
        return {
          openUrl: async () => {},
          store: {
            connectLinear: async () => {
              attempts += 1
              if (mode === 'busy') {
                return new Promise<never>(() => {})
              }
              return mode === 'denied' && attempts === 1
                ? { ok: false, error: deniedMessage }
                : { ok: true, viewer: workspace }
            }
          }
        }
      }}
    >
      {/* SAFETY: the disconnected branch only reads the connection flags and calls setLinearConnectOpen. */}
      {mode === 'disconnected' ? (
        <TaskPageLinearContent model={model as LinearSurfaceModel} />
      ) : (
        <Button onClick={() => setOpen(true)}>Linear access</Button>
      )}
      <LinearApiKeyDialog
        open={open}
        onOpenChange={setOpen}
        workspace={mode === 'update' ? workspace : null}
      />
    </LinearStoryHost>
  )
}

export const DisconnectedAccount: Story = {
  render: () => <Account mode="disconnected" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Connect your Linear account')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Add Linear access' })).toBeEnabled()
  }
}

export const ConnectAccount: Story = {
  render: () => <Account mode="connect" />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const input = await page.findByLabelText('Personal API key')
    await expect(page.getByRole('button', { name: 'Connect' })).toBeDisabled()
    await userEvent.type(input, 'fixture-key')
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await userEvent.click(await page.findByRole('button', { name: 'Linear access' }))
    await expect(await page.findByLabelText('Personal API key')).toHaveValue('')
  }
}

export const AccountPermissionDenied: Story = {
  render: () => <Account mode="denied" />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.type(await page.findByLabelText('Personal API key'), 'fixture-key{Enter}')
    await waitFor(() => expect(page.getByText(deniedMessage)).toBeVisible())
  }
}

export const RetryAccountConnection: Story = {
  render: () => <Account mode="denied" />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const input = await page.findByLabelText('Personal API key')
    await userEvent.type(input, 'fixture-key{Enter}')
    await waitFor(() => expect(page.getByText(deniedMessage)).toBeVisible())
    await userEvent.clear(input)
    await userEvent.type(input, 'fixture-replacement{Enter}')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await expect(await page.findByRole('button', { name: 'Linear access' })).toBeEnabled()
  }
}

export const VerifyingAccount: Story = {
  render: () => <Account mode="busy" />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.type(await page.findByLabelText('Personal API key'), 'fixture-key{Enter}')
    await expect(await page.findByRole('button', { name: 'Verifying...' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  }
}

export const UpdateAccountAccess: Story = {
  render: () => <Account mode="update" />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByRole('button', { name: 'Update access' })).toBeDisabled()
  }
}

function Scope(): React.JSX.Element {
  const [selected, setSelected] = useState<LinearWorkspaceSelection>('all')
  const [selectedTeams, setSelectedTeams] = useState<ReadonlySet<string>>(
    () => new Set(teams.map((team) => team.id))
  )
  const [sticky, setSticky] = useState(true)
  const [addAccess, setAddAccess] = useState(false)
  return (
    <LinearStoryHost
      createOptions={() => ({
        openUrl: async () => {},
        store: { connectLinear: async () => ({ ok: true, viewer: workspace }) }
      })}
    >
      <LinearScopeSelector
        workspaces={workspaces}
        selectedWorkspaceId={selected}
        teams={selected === workspaces[1].id ? [] : teams}
        selectedTeamIds={selectedTeams}
        teamSelectionIsStickyAll={sticky}
        onWorkspaceChange={(id) => {
          setSelected(id)
          setSelectedTeams(new Set(teams.map((team) => team.id)))
          setSticky(true)
        }}
        onTeamSelectionChange={(next, persisted) => {
          setSelectedTeams(next)
          setSticky(persisted === null)
        }}
        onAddTeamAccess={() => setAddAccess(true)}
      />
      <LinearApiKeyDialog open={addAccess} onOpenChange={setAddAccess} workspace={workspace} />
    </LinearStoryHost>
  )
}

export const WorkspaceAndTeamScope: Story = {
  render: () => <Scope />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const scope = canvas.getByRole('combobox')
    await expect(scope).toHaveTextContent(/^All workspaces$/)
    await userEvent.click(scope)
    await waitFor(() =>
      expect(page.getByRole('option', { name: 'Engineering ENG Northstar' })).toBeVisible()
    )
    await userEvent.click(page.getByRole('option', { name: 'Northstar' }))
    await expect(scope).toHaveTextContent(/^Northstar \/ All teams$/)
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await userEvent.click(scope)
    await waitFor(() => expect(page.getByRole('dialog')).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await expect(scope).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}

function Filters({ all }: { all: boolean }): React.JSX.Element {
  const [value, setValue] = useState(() => ({
    ...emptyLinearIssueAttributeFilter(),
    priorities: all ? [] : [2]
  }))
  return (
    <LinearStoryHost createOptions={() => ({ methods: linearMetadataMethods() })}>
      <LinearIssueAttributeFilterDropdowns
        value={value}
        onChange={setValue}
        workspaceId={all ? 'all' : workspace.id}
        primaryTeam={engineering}
        selectedTeamIds={[engineering.id]}
        availableTeams={teams}
        teamsSettled
        settings={linearSource}
      />
    </LinearStoryHost>
  )
}

export const AttributeFilters: Story = {
  render: () => <Filters all={false} />,
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('button', { name: 'Remove Priority filter' })
    ).toBeVisible()
  }
}

export const RemoveAttributeFilter: Story = {
  render: () => <Filters all={false} />,
  play: async ({ canvas, userEvent }) => {
    const remove = await canvas.findByRole('button', { name: 'Remove Priority filter' })
    await expect(remove).toBeVisible()
    await userEvent.click(remove)
    await expect(remove).not.toBeInTheDocument()
  }
}

export const FiltersRequireOneWorkspace: Story = {
  render: () => <Filters all />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole('button', { name: 'Filters' }))
    await waitFor(() => expect(page.getByText('Select one workspace')).toBeVisible())
  }
}

type IssueState = 'list' | 'board' | 'loading' | 'empty' | 'failure' | 'moving' | 'linked' | 'view'
function IssueCollection({
  state,
  search = false
}: {
  state: IssueState
  search?: boolean
}): React.JSX.Element {
  const [searchInput, setSearchInput] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [moved, setMoved] = useState(false)
  const [view, setView] = useState<LinearViewMode>(
    state === 'board' || state === 'moving' ? 'board' : 'list'
  )
  const [currentView, setCurrentView] = useState(state === 'view' ? views[0] : null)
  const [group, setGroup] = useState<LinearGroupBy>(state === 'list' ? 'status' : 'none')
  const [order, setOrder] = useState<LinearOrderBy>('priority')
  const [display, setDisplay] = useState(
    () => new Set<LinearDisplayProperty>(['priority', 'state', 'labels'])
  )
  const columns = new Set(display)
  if (group === 'status' || (group === 'none' && view === 'board')) {
    columns.delete('state')
  }
  const issues = (
    state === 'linked' || state === 'view'
      ? [issue]
      : state === 'list' || state === 'board' || state === 'moving'
        ? [moved ? { ...issue, state: states[0] } : issue, otherIssue]
        : []
  ).filter(
    (item) =>
      !query || `${item.identifier} ${item.title}`.toLowerCase().includes(query.toLowerCase())
  )
  const sections = groupLinearIssues(issues, group === 'none' ? 'status' : group, order)
  const listRows = groupLinearIssues(issues, group, order).flatMap<LinearIssueListRow>(
    (section) => {
      const rows = section.issues.map<LinearIssueListRow>((item) => ({
        type: 'issue',
        issue: item
      }))
      if (group !== 'none') {
        rows.unshift({
          type: 'section',
          key: section.key,
          label: section.label,
          count: section.issues.length
        })
      }
      return rows
    }
  )
  const gridStyle: React.CSSProperties & { '--linear-grid-template': string } = {
    '--linear-grid-template': getLinearIssueGridTemplate(columns)
  }
  const model: Partial<LinearSurfaceModel> = {
    linearMode: state === 'linked' ? 'in-quirky' : 'issues',
    linearViewMode: view,
    setLinearViewMode: setView,
    linearGroupBy: group,
    setLinearGroupBy: setGroup,
    linearOrderBy: order,
    setLinearOrderBy: setOrder,
    linearViewOptions: getLinearViewOptions(),
    linearGroupOptions: getLinearGroupOptions(),
    linearOrderOptions: getLinearOrderOptions(),
    linearDisplayPropertyOptions: getLinearDisplayProperties(),
    toggleLinearDisplayProperty: (property: LinearDisplayProperty) =>
      setDisplay((previous) => {
        const next = new Set(previous)
        if (!next.delete(property)) {
          next.add(property)
        }
        return next
      }),
    setTaskResumeState: () => {},
    linearIssues: issues,
    pagedLinearIssues: issues,
    showLinearIssuePagination: false,
    showLinearEmptyFilteredLoadMore: false,
    selectedLinearProject: null,
    selectedLinearCustomView: currentView,
    linearCustomViewIssuesResult: { items: issues },
    setSelectedLinearCustomView: setCurrentView,
    setLinearProjectParentView: () => {},
    linearIssuesHasMore: false,
    linearAttributeFilter: emptyLinearIssueAttributeFilter(),
    activeLinearIssues: issues,
    filteredLinearIssues: issues,
    activeLinearIssueLoading: state === 'loading',
    activeLinearIssueError:
      state === 'failure' ? 'Linear issue search is temporarily unavailable.' : null,
    activeLinearIssueHasCollectionError: false,
    activeLinearIssueContextLabel: currentView?.name ?? null,
    linearSearchActive: query.length > 0,
    linearError: null,
    selectedLinearWorkspaceId: workspace.id,
    linearTaskSourceContext: linearSource,
    selectedLinearIssueId: selected,
    openLinearDetailPage: (item: LinearIssue) => setSelected(item.id),
    linearIssueAttachmentIndex: buildLinearIssueWorkspaceAttachmentIndex([attachedWorktree]),
    effectiveLinearDisplayProperties: columns,
    linearIssueGridStyle: gridStyle,
    linearIssueListRows: listRows,
    linearBoardSections: sections,
    linearBoardDraggingIssueId: dragging,
    setLinearBoardDraggingIssueId: setDragging,
    linearBoardDragOverKey: dropTarget,
    setLinearBoardDragOverKey: setDropTarget,
    setLinearIssueLimit: () => {},
    linearBoardUpdatingIssueIds: new Set(state === 'moving' ? [issue.id] : []),
    linearStatusBoardEnabled: group === 'none' || group === 'status',
    handleLinearBoardCardDragStart: (item: LinearIssue) => setDragging(item.id),
    handleLinearBoardDragOver: (section: { key: string }, event: React.DragEvent) => {
      event.preventDefault()
      setDropTarget(section.key)
    },
    handleLinearBoardDrop: (section, event) => {
      event.preventDefault()
      if (dragging === issue.id && section.label === 'Todo') {
        setMoved(true)
      }
      setDragging(null)
      setDropTarget(null)
      return Promise.resolve()
    },
    handleOpenOrUseLinearItem: (item: LinearIssue) => setSelected(item.id)
  }
  const filterModel: Partial<LinearSurfaceModel> = {
    ...model,
    linearModeOptions: getLinearModeOptions().filter((mode) => mode.id === 'issues'),
    selectLinearMode: () => {},
    availableTeams: [],
    showLinearAttributeFilters: false,
    linearLoading: false,
    linearSearchInput: searchInput,
    setLinearSearchInput: setSearchInput,
    setAppliedLinearSearch: setQuery,
    setTaskResumeState: () => {},
    setLinearRefreshNonce: () => {}
  }
  return (
    <LinearStoryHost createOptions={() => ({ openUrl: async () => {} })}>
      {/* SAFETY: the issues-mode toolbar uses the supplied search fields; the create button is disabled without teams. */}
      {search ? <TaskPageLinearFilters model={filterModel as LinearSurfaceModel} /> : null}
      {/* SAFETY: the issue list and its children consume the supplied toolbar, collection, and board state. Pagination and load-more are disabled. */}
      {state === 'view' && !currentView ? (
        <LinearCustomViewTable
          views={[views[0]]}
          loading={false}
          onSelectView={setCurrentView}
          onOpenView={setCurrentView}
        />
      ) : (
        <TaskPageLinearIssueList model={model as LinearSurfaceModel} />
      )}
    </LinearStoryHost>
  )
}

export const IssueList: Story = {
  render: () => <IssueCollection state="list" />,
  play: async ({ canvas, userEvent }) => {
    const group = await canvas.findByRole('button', { name: /In Progress/ })
    await userEvent.click(group)
    await expect(canvas.queryByText(issue.title)).not.toBeInTheDocument()
    await userEvent.click(group)
    const row = canvas.getByRole('button', { name: new RegExp(issue.title) })
    row.focus()
    await userEvent.keyboard('{Enter}')
    await expect(row).toHaveAttribute('aria-current', 'true')
  }
}

export const SearchIssues: Story = {
  render: () => <IssueCollection state="list" search />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(
      await canvas.findByRole('textbox', { name: 'Search Linear issues' }),
      'shortcuts{Enter}'
    )
    await expect(canvas.getByText(otherIssue.title)).toBeVisible()
    await expect(canvas.queryByText(issue.title)).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }))
    await expect(canvas.getByText(issue.title)).toBeVisible()
  }
}

export const IssueBoard: Story = {
  render: () => <IssueCollection state="board" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('In Progress')).toBeVisible()
    await expect(canvas.getByText(otherIssue.title)).toBeVisible()
  }
}

export const CustomViewIssues: Story = {
  render: () => <IssueCollection state="view" />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText('Accessibility triage')).toBeVisible()
    await expect(canvas.getByText(issue.title)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Back' }))
    await expect(canvas.getByRole('button', { name: /^Accessibility triage / })).toBeVisible()
  }
}

export const IssuesLinkedToWorkspaces: Story = {
  render: () => <IssueCollection state="linked" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(issue.title)).toBeVisible()
    await expect(canvas.queryByText(otherIssue.title)).not.toBeInTheDocument()
  }
}

export const UpdatingBoardCard: Story = {
  render: () => <IssueCollection state="moving" />,
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('button', { name: new RegExp(issue.title) })
    ).toHaveAttribute('aria-disabled', 'true')
  }
}

export const LoadingIssues: Story = {
  render: () => <IssueCollection state="loading" />,
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('.animate-pulse')).toBeVisible()
  }
}

export const NoIssues: Story = {
  render: () => <IssueCollection state="empty" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No Linear issues found')).toBeVisible()
  }
}

export const IssueLoadFailed: Story = {
  render: () => <IssueCollection state="failure" />,
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText('Linear issue search is temporarily unavailable.')
    ).toBeVisible()
  }
}

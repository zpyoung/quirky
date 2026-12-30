import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import {
  LinearCollectionNotice,
  LinearCustomViewTable,
  LinearProjectOverview,
  LinearProjectTable
} from '@/components/linear-project-view-surfaces'
import { TaskPageLinearCustomViewProjects } from '@/components/task-page/linear/CustomViewProjects'
import { TaskPageLinearProjectDialog } from '@/components/task-page/linear/ProjectDialog'
import { Button } from '@/components/ui/button'
import { getScreenSubmitShortcutLabel } from '@/lib/screen-submit-shortcut'
import type {
  LinearCustomViewSummary,
  LinearProjectSummary
} from '../../../src/shared/linear/project-types'
import { storyEnvironment } from '../environment'
import {
  engineering,
  label,
  member,
  project,
  teams,
  views,
  workspace,
  type LinearSurfaceModel
} from './linear-data'

const meta = {
  title: 'Tasks/Linear/Projects and views',
  parameters: { layout: 'padded' }
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>
type CollectionState = 'populated' | 'empty' | 'loading' | 'denied'

const permissionMessage = 'Project access requires an updated API key.'
const projectCatalog = [project]
const expandedCatalog: LinearProjectSummary[] = [
  project,
  ...['Workspace discovery', 'Runtime reliability', 'Release readiness', 'Mobile navigation'].map(
    (name, index) => ({
      ...project,
      id: `project-catalog-${index}`,
      name,
      progress: (index + 1) / 5
    })
  )
]

function Projects({
  state,
  catalog = projectCatalog
}: {
  state: CollectionState
  catalog?: LinearProjectSummary[]
}): React.JSX.Element {
  const [current, setCurrent] = useState<LinearProjectSummary | null>(null)
  const populated = state === 'populated'
  return current ? (
    <LinearProjectOverview
      project={current}
      loading={false}
      onBack={() => setCurrent(null)}
      onOpenProject={() => {}}
      onRefresh={() => setCurrent(project)}
    />
  ) : (
    <>
      <LinearProjectTable
        projects={populated ? catalog : []}
        loading={state === 'loading'}
        hasError={state === 'denied'}
        workspaceSelection="all"
        onSelectProject={setCurrent}
        onOpenProject={setCurrent}
      />
      <LinearCollectionNotice
        count={populated ? catalog.length : 0}
        label="projects"
        errors={
          state === 'denied'
            ? [
                {
                  workspaceId: workspace.id,
                  workspaceName: workspace.organizationName,
                  type: 'auth',
                  message: permissionMessage
                }
              ]
            : []
        }
      />
    </>
  )
}

export const ProjectsList: Story = {
  render: (_, { globals }) => (
    <Projects
      state="populated"
      catalog={storyEnvironment(globals).data === 'overloaded' ? expandedCatalog : projectCatalog}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByRole('button', { name: /^Keyboard navigation / })
    row.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByRole('heading', { name: project.name })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Back to projects' }))
    await expect(canvas.getByText(project.name)).toBeVisible()
  }
}

export const NoProjects: Story = {
  render: () => <Projects state="empty" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText('No Linear projects found')).toBeVisible()
  }
}

export const LoadingProjects: Story = {
  render: () => <Projects state="loading" />,
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('.animate-pulse')).toBeVisible()
  }
}

export const ProjectsPermissionDenied: Story = {
  render: () => <Projects state="denied" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Unable to load Linear projects')).toBeVisible()
    await expect(canvas.getByText(new RegExp(permissionMessage))).toBeVisible()
  }
}

const projectLoadError = 'Unable to read project details right now.'
function Overview({ state }: { state: 'populated' | 'loading' | 'failure' }): React.JSX.Element {
  const [status, setStatus] = useState(state)
  const [back, setBack] = useState(false)
  return back ? (
    <Projects state="populated" />
  ) : (
    <LinearProjectOverview
      project={status === 'populated' ? project : null}
      loading={status === 'loading'}
      error={status === 'failure' ? projectLoadError : null}
      onBack={() => setBack(true)}
      onOpenProject={() => {}}
      onRefresh={() => setStatus('populated')}
    />
  )
}

export const ProjectOverview: Story = {
  render: () => <Overview state="populated" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { name: project.name })).toBeVisible()
    await expect(canvas.getByText('Focus restoration')).toBeVisible()
  }
}

export const LoadingProjectOverview: Story = {
  render: () => <Overview state="loading" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Refresh' })).toBeDisabled()
  }
}

export const ProjectOverviewFailed: Story = {
  render: () => <Overview state="failure" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText(projectLoadError)).toBeVisible()
  }
}

export const RetryProjectOverview: Story = {
  render: () => <Overview state="failure" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh' }))
    await expect(canvas.getByRole('heading', { name: project.name })).toBeVisible()
    await expect(canvas.queryByText(projectLoadError)).not.toBeInTheDocument()
  }
}

function Views({ state }: { state: CollectionState }): React.JSX.Element {
  const [current, setCurrent] = useState<LinearCustomViewSummary | null>(null)
  return (
    <LinearCustomViewTable
      views={state === 'populated' ? views : []}
      loading={state === 'loading'}
      hasError={state === 'denied'}
      selectedViewId={current?.id}
      workspaceSelection="all"
      onSelectView={setCurrent}
      onOpenView={setCurrent}
    />
  )
}

export const CustomViews: Story = {
  render: () => <Views state="populated" />,
  play: async ({ canvas, userEvent }) => {
    const row = canvas.getByRole('button', { name: /^Accessibility triage / })
    await userEvent.click(row)
    await expect(row).toHaveAttribute('aria-current', 'true')
    await expect(canvas.getByText('Design initiatives')).toBeVisible()
  }
}

export const NoCustomViews: Story = {
  render: () => <Views state="empty" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText('No views found')).toBeVisible()
  }
}

export const LoadingCustomViews: Story = {
  render: () => <Views state="loading" />,
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('.animate-pulse')).toBeVisible()
  }
}

export const CustomViewsLoadFailed: Story = {
  render: () => <Views state="denied" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Unable to load views')).toBeVisible()
  }
}

function ViewProjects(): React.JSX.Element {
  const [view, setView] = useState<LinearCustomViewSummary | null>(views[1])
  const [current, setCurrent] = useState<LinearProjectSummary | null>(null)
  const model: Partial<LinearSurfaceModel> = {
    selectedLinearCustomView: view,
    setSelectedLinearCustomView: setView,
    selectedLinearWorkspaceId: workspace.id,
    linearCustomViewProjectsResult: { items: [project] },
    linearCustomViewContentsLoading: false,
    linearCustomViewContentsError: null,
    openLinearProjectContext: setCurrent,
    setTaskResumeState: () => {},
    setLinearProjectParentView: () => {},
    setLinearProjectTab: () => {}
  }
  if (current) {
    return (
      <LinearProjectOverview
        project={current}
        loading={false}
        onBack={() => setCurrent(null)}
        onOpenProject={() => {}}
        onRefresh={() => setCurrent(project)}
      />
    )
  }
  if (!view) {
    return <Views state="populated" />
  }
  // SAFETY: view is present; the project-view surface reads the supplied result and navigation callbacks.
  return <TaskPageLinearCustomViewProjects model={model as LinearSurfaceModel} />
}

export const CustomViewProjects: Story = {
  render: () => <ViewProjects />,
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('Design initiatives')).toBeVisible()
    await expect(canvas.getByText(project.name)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Back to views' }))
    await expect(canvas.getByText('Accessibility triage')).toBeVisible()
  }
}

function CreateProject({ busy }: { busy: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(true)
  const [name, setName] = useState(busy ? 'Keyboard navigation' : '')
  const [description, setDescription] = useState('')
  const [content, setContent] = useState('')
  const [teamId, setTeamId] = useState<string | null>(engineering.id)
  const [leadId, setLeadId] = useState<string | null>(null)
  const [memberIds, setMemberIds] = useState<string[]>([])
  const [labelIds, setLabelIds] = useState<string[]>([])
  const [priority, setPriority] = useState(0)
  const [startDate, setStartDate] = useState('')
  const [targetDate, setTargetDate] = useState('')
  const [created, setCreated] = useState<LinearProjectSummary[]>([])
  const target = teams.find((team) => team.id === teamId) ?? null
  const model = {
    availableTeams: teams,
    submitShortcutLabel: getScreenSubmitShortcutLabel(),
    newLinearProjectOpen: open,
    setNewLinearProjectOpen: setOpen,
    newLinearProjectName: name,
    setNewLinearProjectName: setName,
    newLinearProjectDescription: description,
    setNewLinearProjectDescription: setDescription,
    newLinearProjectContent: content,
    setNewLinearProjectContent: setContent,
    setNewLinearProjectTeamId: setTeamId,
    newLinearProjectLeadId: leadId,
    setNewLinearProjectLeadId: setLeadId,
    newLinearProjectMemberIds: memberIds,
    setNewLinearProjectMemberIds: setMemberIds,
    newLinearProjectLabelIds: labelIds,
    setNewLinearProjectLabelIds: setLabelIds,
    newLinearProjectPriority: priority,
    setNewLinearProjectPriority: setPriority,
    newLinearProjectStartDate: startDate,
    setNewLinearProjectStartDate: setStartDate,
    newLinearProjectTargetDate: targetDate,
    setNewLinearProjectTargetDate: setTargetDate,
    newLinearProjectMembers: { data: [member], loading: false, error: null },
    newLinearProjectLabels: { data: [label], loading: false, error: null },
    newLinearProjectSubmitting: busy,
    newLinearProjectTargetTeam: target,
    handleCreateNewLinearProject: async () => {
      if (!target || busy || !name.trim()) {
        return
      }
      setCreated([
        { id: 'project-created', name: name.trim(), description, content, teams: [target] }
      ])
      setName('')
      setOpen(false)
    }
  }
  return (
    <>
      <Button onClick={() => setOpen(true)}>New project</Button>
      {created.length > 0 ? (
        <LinearProjectTable
          projects={created}
          loading={false}
          onSelectProject={() => {}}
          onOpenProject={() => {}}
        />
      ) : null}
      {/* SAFETY: the project dialog and its form fields only read the provided create-project model. */}
      <TaskPageLinearProjectDialog model={model as LinearSurfaceModel} />
    </>
  )
}

export const NewProject: Story = {
  render: () => <CreateProject busy={false} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByPlaceholderText('Project name')).toHaveFocus()
    await expect(page.getByRole('button', { name: 'Create project' })).toBeDisabled()
  }
}

export const SubmitNewProject: Story = {
  render: () => <CreateProject busy={false} />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.type(
      await page.findByPlaceholderText('Project name'),
      'Workspace accessibility'
    )
    await userEvent.click(page.getByRole('button', { name: 'Create project' }))
    await expect(await canvas.findByText('Workspace accessibility')).toBeVisible()
    await waitFor(() =>
      expect(page.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
    await userEvent.click(await canvas.findByRole('button', { name: 'New project' }))
    await expect(await page.findByPlaceholderText('Project name')).toHaveValue('')
  }
}

export const CreatingProject: Story = {
  render: () => <CreateProject busy />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByRole('button', { name: 'Creating...' })).toBeDisabled()
  }
}

import { useId, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../src/shared/constants'
import ProjectPicker from '@/components/github-project/ProjectPicker'
import ProjectViewList from '@/components/github-project/ProjectViewList'
import ProjectBoard from '@/components/github-project/ProjectBoard'
import ProjectRoadmap from '@/components/github-project/ProjectRoadmap'
import {
  ProjectTableSkeleton,
  ProjectViewErrorState,
  ProjectViewTabStrip
} from '@/components/github-project/ProjectViewStates'
import type {
  ListAccessibleProjectsResult,
  ListProjectViewsResult
} from '../../../src/shared/github/project-result-types'
import type {
  GitHubProjectField,
  GitHubProjectRow,
  GitHubProjectTable,
  GitHubProjectView,
  GitHubProjectViewLayout
} from '../../../src/shared/github/project-types'
import {
  localTarget,
  mountGitHubFixture,
  repoUrl,
  updatedAt,
  useGitHubFixture
} from './github-data'

const meta = { title: 'Tasks/Projects', parameters: { layout: 'fullscreen' } } satisfies Meta
export default meta

type Story = StoryObj<typeof meta>
const titleField: GitHubProjectField = {
  kind: 'field',
  id: 'title',
  name: 'Title',
  dataType: 'TITLE'
}
const statusField: GitHubProjectField = {
  kind: 'single-select',
  id: 'status',
  name: 'Status',
  dataType: 'SINGLE_SELECT',
  options: [
    { id: 'todo', name: 'Todo', color: 'BLUE' },
    { id: 'doing', name: 'In progress', color: 'YELLOW' }
  ]
}
const startField: GitHubProjectField = {
  kind: 'field',
  id: 'start',
  name: 'Start date',
  dataType: 'DATE'
}
const targetField: GitHubProjectField = {
  kind: 'field',
  id: 'target',
  name: 'Target date',
  dataType: 'DATE'
}
const viewOptions: GitHubProjectView[] = [
  {
    id: 'triage',
    number: 1,
    name: 'Triage',
    layout: 'TABLE_LAYOUT',
    filter: '',
    fields: [titleField, statusField],
    groupByFields: [],
    sortByFields: []
  },
  {
    id: 'delivery',
    number: 2,
    name: 'Delivery',
    layout: 'BOARD_LAYOUT',
    filter: '',
    fields: [titleField, statusField],
    groupByFields: [],
    sortByFields: [],
    verticalGroupByFields: [statusField]
  },
  {
    id: 'forecast',
    number: 3,
    name: 'Forecast',
    layout: 'ROADMAP_LAYOUT',
    filter: '',
    fields: [titleField, statusField, startField, targetField],
    groupByFields: [],
    sortByFields: []
  }
]
const project: GitHubProjectTable['project'] = {
  id: 'atlas-release',
  owner: 'northstar',
  ownerType: 'organization',
  number: 12,
  title: 'Atlas release',
  url: 'https://github.com/orgs/northstar/projects/12'
}
const firstTitle = 'Align release notes with docs'
const secondTitle = 'Prepare the migration guide'
const zoomPreference = 'quirky.githubProject.roadmapZoom'

function projectRow(position: number, showDates = true): GitHubProjectRow {
  const number = 71 + position
  const first = position === 0
  const datedFields: GitHubProjectRow['fieldValuesByFieldId'] =
    first && showDates
      ? {
          start: { kind: 'date', fieldId: 'start', date: '2026-12-15' },
          target: { kind: 'date', fieldId: 'target', date: '2027-01-15' }
        }
      : {}
  return {
    id: `atlas-row-${number}`,
    itemType: 'ISSUE',
    updatedAt,
    position,
    content: {
      number,
      title: first ? firstTitle : secondTitle,
      body: null,
      url: `${repoUrl}/issues/${number}`,
      state: 'OPEN',
      stateReason: null,
      isDraft: null,
      repository: 'northstar/atlas',
      assignees: [],
      labels: [],
      parentIssue: null,
      issueType: null
    },
    fieldValuesByFieldId: {
      status: {
        kind: 'single-select',
        fieldId: 'status',
        optionId: first ? 'todo' : 'doing',
        name: first ? 'Todo' : 'In progress',
        color: first ? 'BLUE' : 'YELLOW'
      },
      ...datedFields
    }
  }
}

function ProjectLayouts({
  initialLayout,
  mode = 'normal',
  height = 'h-screen'
}: {
  initialLayout: GitHubProjectViewLayout
  mode?: 'normal' | 'empty' | 'fallback' | 'restricted'
  height?: 'h-screen' | 'flex-1'
}) {
  const mountId = useId()
  const { ready, lifetime } = useGitHubFixture(() => {
    const previousZoom = localStorage.getItem(zoomPreference)
    localStorage.setItem(zoomPreference, 'month')
    return () => {
      if (previousZoom === null) {
        localStorage.removeItem(zoomPreference)
      } else {
        localStorage.setItem(zoomPreference, previousZoom)
      }
    }
  })
  const [viewId, setViewId] = useState(
    () => viewOptions.find(({ layout }) => layout === initialLayout)?.id
  )
  const selectedView = viewOptions.find(({ id }) => id === viewId) ?? viewOptions[0]
  const restricted = projectRow(2)
  const rows: GitHubProjectRow[] =
    mode === 'empty'
      ? []
      : mode === 'restricted'
        ? [
            {
              ...restricted,
              itemType: 'REDACTED',
              content: {
                ...restricted.content,
                number: null,
                title: '',
                url: null,
                repository: null
              }
            }
          ]
        : [projectRow(0, mode !== 'fallback'), projectRow(1)]
  const table: GitHubProjectTable = {
    project: { ...project, id: `${project.id}-${mountId}` },
    rows,
    totalCount: rows.length,
    parentFieldDropped: false,
    selectedView:
      mode === 'fallback'
        ? { ...selectedView, fields: [titleField], verticalGroupByFields: [] }
        : mode === 'empty'
          ? { ...selectedView, filter: 'status:blocked' }
          : selectedView
  }
  const list = <ProjectViewList table={table} sourceTarget={localTarget} />
  return (
    <div className={`flex min-h-0 flex-col bg-background ${height}`}>
      <ProjectViewTabStrip views={viewOptions} activeViewId={selectedView.id} onPick={setViewId} />
      {ready &&
        (selectedView.layout === 'BOARD_LAYOUT' ? (
          <ProjectBoard table={table} fallback={list} />
        ) : selectedView.layout === 'ROADMAP_LAYOUT' ? (
          <ProjectRoadmap table={table} fallback={list} />
        ) : (
          list
        ))}
      {lifetime}
    </div>
  )
}

function PickerExample({ mode }: { mode: 'browse' | 'busy' | 'permission' }) {
  const mountId = useId()
  const host = `${mode}-${mountId.replace(/[^a-z0-9-]/gi, '')}.projects.example.test`
  const [active, setActive] = useState({ ...project, number: 4, title: 'Team planning', host })
  const [layout, setLayout] = useState<GitHubProjectViewLayout | null>(null)
  const { ready, lifetime } = useGitHubFixture(() => {
    const pending = new Promise<ListAccessibleProjectsResult>(() => undefined)
    return mountGitHubFixture(
      {
        'github.project.listAccessible': ():
          | ListAccessibleProjectsResult
          | Promise<ListAccessibleProjectsResult> => {
          if (mode === 'busy') {
            return pending
          }
          if (mode === 'permission') {
            return {
              ok: false,
              error: {
                type: 'scope_missing',
                message: 'This GitHub account needs the project scope.'
              }
            }
          }
          return { ok: true, projects: [{ ...project, host, source: 'org:northstar' }] }
        },
        'github.project.listViews': (): ListProjectViewsResult => ({
          ok: true,
          views: viewOptions
        }),
        'github.project.resolveRef': () => ({
          ok: true,
          owner: project.owner,
          ownerType: project.ownerType,
          host,
          number: project.number,
          title: project.title
        })
      },
      {
        settings: getDefaultSettings('/storybook'),
        updateSettings: async (patch) =>
          useAppStore.setState(({ settings }) => ({
            settings: { ...(settings ?? getDefaultSettings('/storybook')), ...patch }
          }))
      }
    )
  })
  return (
    <div className="flex h-screen flex-col items-stretch gap-2 bg-background p-4">
      {ready && (
        <div className="self-start">
          <ProjectPicker
            activeProject={active}
            sourceTarget={localTarget}
            onSelect={(selection) => {
              setActive({ ...project, number: selection.projectNumber, host })
              setLayout(viewOptions.find(({ id }) => id === selection.viewId)?.layout ?? null)
            }}
          />
        </div>
      )}
      {layout && <ProjectLayouts key={layout} initialLayout={layout} height="flex-1" />}
      {lifetime}
    </div>
  )
}

export const Picker: Story = {
  render: () => <PickerExample mode="browse" />,
  async play({ canvas, canvasElement, userEvent }) {
    const body = within(canvasElement.ownerDocument.body)
    const trigger = await canvas.findByRole('button', { name: 'northstar / Team planning' })
    await userEvent.click(trigger)
    const projectButton = { name: 'Atlas release northstar' }
    await waitFor(() => expect(body.getByRole('button', projectButton)).toBeVisible())
    const search = body.getByPlaceholderText('Search projects')
    await userEvent.type(search, 'unmatched')
    await expect(body.queryByRole('button', projectButton)).not.toBeInTheDocument()
    await userEvent.clear(search)
    await userEvent.keyboard('{Escape}')
    await waitFor(async () => {
      await expect(search).not.toBeInTheDocument()
      await expect(trigger).toHaveFocus()
    })
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(body.getByRole('button', projectButton)).toBeVisible())
    await userEvent.click(body.getByRole('button', projectButton))
    await waitFor(() => expect(body.getByText('Choose a view')).toBeVisible())
    await userEvent.click(await body.findByRole('button', { name: 'Forecast Roadmap' }))
    await waitFor(() => expect(body.queryByText('Choose a view')).not.toBeInTheDocument())
    await expect(
      await canvas.findByRole('button', { name: 'northstar / Atlas release' })
    ).toBeVisible()
    await expect(await canvas.findByRole('group', { name: 'Timeline zoom' })).toBeVisible()
  }
}

export const PickerLoading: Story = {
  render: () => <PickerExample mode="busy" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'northstar / Team planning' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Loading…')).toBeVisible())
  }
}

export const PickerPermission: Story = {
  render: () => <PickerExample mode="permission" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'northstar / Team planning' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(body.getByText('This GitHub account needs the project scope.')).toBeVisible()
    )
  }
}

export const Table: Story = {
  render: () => <ProjectLayouts initialLayout="TABLE_LAYOUT" />,
  async play({ canvas, userEvent }) {
    const titles = new RegExp(`${firstTitle}|${secondTitle}`)
    await expect(await canvas.findByRole('button', { name: new RegExp(firstTitle) })).toBeVisible()
    const sort = canvas.getByRole('button', { name: 'Sort by Status' })
    await userEvent.click(sort)
    await userEvent.click(sort)
    await expect(canvas.getAllByText(titles).map((element) => element.textContent)).toEqual([
      secondTitle,
      firstTitle
    ])
    await userEvent.click(sort)
    await expect(canvas.getAllByText(titles).map((element) => element.textContent)).toEqual([
      firstTitle,
      secondTitle
    ])
    await userEvent.click(canvas.getByRole('button', { name: /Delivery/ }))
    await expect(
      within(canvas.getByRole('list', { name: 'In progress' })).getByText(secondTitle)
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /Triage/ }))
    await expect(canvas.getByRole('button', { name: new RegExp(firstTitle) })).toBeVisible()
  }
}

export const Board: Story = {
  render: () => <ProjectLayouts initialLayout="BOARD_LAYOUT" />,
  async play({ canvas }) {
    await expect(
      within(await canvas.findByRole('list', { name: 'Todo' })).getByRole('button', {
        name: firstTitle
      })
    ).toBeVisible()
    await expect(
      within(canvas.getByRole('list', { name: 'In progress' })).getByRole('button', {
        name: secondTitle
      })
    ).toBeVisible()
  }
}

export const BoardFallback: Story = {
  render: () => <ProjectLayouts initialLayout="BOARD_LAYOUT" mode="fallback" />,
  async play({ canvas }) {
    await expect(await canvas.findByText(/has no single-select or iteration field/)).toBeVisible()
    await expect(canvas.getByText(firstTitle)).toBeVisible()
  }
}

export const Roadmap: Story = {
  render: () => <ProjectLayouts initialLayout="ROADMAP_LAYOUT" />,
  async play({ canvas, userEvent }) {
    await expect(
      await canvas.findByRole('button', { name: new RegExp(`${firstTitle} —`) })
    ).toBeVisible()
    await expect(canvas.getByText('1 without dates')).toBeVisible()
    const zoom = within(canvas.getByRole('group', { name: 'Timeline zoom' }))
    await userEvent.click(zoom.getByRole('button', { name: 'Year' }))
    await expect(zoom.getByRole('button', { name: 'Year' })).toHaveAttribute('aria-pressed', 'true')
  }
}

export const RoadmapFallback: Story = {
  render: () => <ProjectLayouts initialLayout="ROADMAP_LAYOUT" mode="fallback" />,
  async play({ canvas }) {
    await expect(await canvas.findByText(/has no date or iteration field/)).toBeVisible()
    await expect(canvas.getByText(firstTitle)).toBeVisible()
  }
}

export const RestrictedItems: Story = {
  render: () => <ProjectLayouts initialLayout="BOARD_LAYOUT" mode="restricted" />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('listitem', { name: 'Restricted item' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Restricted item' })).not.toBeInTheDocument()
  }
}

export const EmptyView: Story = {
  render: () => <ProjectLayouts initialLayout="TABLE_LAYOUT" mode="empty" />,
  async play({ canvas }) {
    await expect(await canvas.findByText("No items match this view's filter.")).toBeVisible()
  }
}

export const LoadingView: Story = {
  render: () => <ProjectTableSkeleton />,
  async play({ canvas }) {
    await expect(canvas.getByLabelText('Loading project view')).toHaveAttribute('aria-busy', 'true')
  }
}

export const UnavailableView: Story = {
  render: () => (
    <ProjectViewErrorState
      error={{ type: 'network_error', message: 'GitHub could not load this project view.' }}
      onOpenInGitHub={() => undefined}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('GitHub could not load this project view.')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Open in GitHub' })).toBeVisible()
  }
}

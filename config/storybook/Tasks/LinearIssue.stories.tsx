import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import LinearIssueWorkspace from '@/components/LinearIssueWorkspace'
import { LinearIssueWorkspaceSidebar } from '@/components/linear-issue-workspace-sidebar'
import { initLinearIssueEditState } from '@/components/linear-item-drawer-types'
import { TaskPageLinearIssueDialog } from '@/components/task-page/linear/IssueDialog'
import { Button } from '@/components/ui/button'
import { getScreenSubmitShortcutLabel } from '@/lib/screen-submit-shortcut'
import { getWorktreeAttachmentLabel } from '@/lib/worktree-attachment-label'
import type { LinearIssue } from '../../../src/shared/linear/issue-types'
import {
  attachedWorktree,
  comments,
  engineering,
  issue,
  label,
  linearMetadataMethods,
  linearSource,
  LinearStoryHost,
  member,
  project,
  states,
  teams,
  type LinearSurfaceModel
} from './linear-data'

const meta = { title: 'Tasks/Linear/Issue', parameters: { layout: 'padded' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

const commentsError = 'Linear activity could not be loaded.'
type DetailState = 'ready' | 'empty' | 'loading' | 'failed' | 'recover' | 'sheet'
function Detail({ state }: { state: DetailState }): React.JSX.Element {
  const [selected, setSelected] = useState<LinearIssue | null>(issue)
  const [starting, setStarting] = useState(false)
  return (
    <LinearStoryHost
      createOptions={() => {
        let commentCalls = 0
        let commentSequence = 0
        return {
          methods: {
            ...linearMetadataMethods(),
            'linear.getIssue': () => issue,
            'linear.issueComments': () => {
              commentCalls += 1
              if (state === 'failed' || (state === 'recover' && commentCalls === 1)) {
                throw new Error(commentsError)
              }
              if (state === 'loading') {
                return new Promise<never>(() => {})
              }
              return state === 'empty' ? [] : comments
            },
            'linear.addIssueComment': () => ({
              ok: true,
              id: `storybook-comment-${++commentSequence}`
            }),
            'linear.updateIssue': () => ({ ok: true }),
            'linear.listProjects': () => ({ items: [project] })
          },
          openUrl: async () => {},
          ui: {
            setMarkdownEditorFocused: () => {},
            setRichMarkdownContextMenuTarget: () => {},
            writeClipboardText: async () => {}
          },
          store: {
            worktreesByRepo: {},
            folderWorkspaces: [],
            patchLinearIssue: () => {},
            invalidateLinearIssueLists: () => {},
            recordFeatureInteraction: async () => {}
          }
        }
      }}
    >
      <div className="h-[820px]">
        {selected ? (
          <LinearIssueWorkspace
            issue={selected}
            onUse={() => {
              setSelected(null)
              setStarting(true)
            }}
            onClose={() => setSelected(null)}
            onOpenIssue={setSelected}
            variant={state === 'sheet' ? 'sheet' : 'page'}
            sourceContext={linearSource}
          />
        ) : (
          <Button
            onClick={() => {
              setSelected(issue)
              setStarting(false)
            }}
          >
            {starting ? 'Return to issue' : 'Open issue'}
          </Button>
        )}
      </div>
    </LinearStoryHost>
  )
}

export const IssueDetail: Story = {
  render: () => <Detail state="ready" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Preserve the scroll position')).toBeVisible()
    await expect(await canvas.findByText(comments[0].body)).toBeVisible()
    await expect(canvas.getByText('None yet')).toBeVisible()
  }
}

export const EditIssueSheet: Story = {
  render: () => <Detail state="sheet" />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    const sheetName = issue.title
    await waitFor(() =>
      expect(
        within(page.getByRole('dialog', { name: sheetName })).getByText('Properties')
      ).toBeVisible()
    )
    const sheet = within(page.getByRole('dialog', { name: sheetName }))
    await userEvent.click(sheet.getByRole('button', { name: 'In Progress' }))
    const stateMenu = await page.findByRole('dialog', { name: '' })
    const stateOptions = within(stateMenu)
    await waitFor(() => expect(stateOptions.getByRole('button', { name: 'Done' })).toBeVisible())
    await userEvent.click(stateOptions.getByRole('button', { name: 'Done' }))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(stateMenu).not.toBeInTheDocument())
    await waitFor(() => expect(sheet.getByRole('button', { name: 'Done' })).toBeVisible())
  }
}

export const ActivityWithoutComments: Story = {
  render: () => <Detail state="empty" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Activity' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Send comment' })).toBeDisabled()
    await expect(canvas.queryByRole('article')).not.toBeInTheDocument()
  }
}

export const LoadingActivity: Story = {
  render: () => <Detail state="loading" />,
  play: async ({ canvas }) => {
    const activity = await canvas.findByRole('heading', { name: 'Activity' })
    await expect(activity.closest('section')?.querySelector('.animate-spin')).toBeVisible()
  }
}

export const ActivityLoadFailed: Story = {
  render: () => <Detail state="failed" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(commentsError)).toBeVisible()
  }
}

export const RetryActivity: Story = {
  render: () => <Detail state="recover" />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText(comments[0].body)).toBeVisible()
    await expect(canvas.queryByText(commentsError)).not.toBeInTheDocument()
  }
}

export const AddActivityComment: Story = {
  render: () => <Detail state="ready" />,
  play: async ({ canvas, userEvent }) => {
    const textarea = await canvas.findByPlaceholderText('Leave a comment...')
    await userEvent.type(textarea, 'Verified with the keyboard only.')
    await userEvent.click(canvas.getByRole('button', { name: 'Send comment' }))
    await expect(await canvas.findByText('Verified with the keyboard only.')).toBeVisible()
    await expect(textarea).toHaveValue('')
  }
}

const attachedLabel = getWorktreeAttachmentLabel(attachedWorktree)
function LinkedSidebar(): React.JSX.Element {
  const [current, setCurrent] = useState(issue)
  const [edit, setEdit] = useState(() => initLinearIssueEditState(issue))
  const [opened, setOpened] = useState(false)
  return (
    <LinearStoryHost
      createOptions={() => ({
        methods: {
          ...linearMetadataMethods(),
          'linear.updateIssue': () => ({ ok: true }),
          'linear.listProjects': () => ({ items: [project] })
        },
        ui: { writeClipboardText: async () => {} },
        store: {
          patchLinearIssue: () => {},
          invalidateLinearIssueLists: () => {},
          recordFeatureInteraction: async () => {}
        }
      })}
    >
      <div className="max-w-sm">
        {opened ? (
          <Button onClick={() => setOpened(false)}>Back to issue properties</Button>
        ) : (
          <LinearIssueWorkspaceSidebar
            issue={current}
            comments={comments}
            editState={edit}
            attachedWorkspaceLabel={attachedLabel}
            sourceContext={linearSource}
            onOpenAttachedWorkspace={() => setOpened(true)}
            onEditStateChange={(patch) => setEdit((prior) => ({ ...prior, ...patch }))}
            onProjectChanged={(next) => setCurrent((prior) => ({ ...prior, project: next }))}
          />
        )}
      </div>
    </LinearStoryHost>
  )
}

export const LinkedWorkspace: Story = {
  render: () => <LinkedSidebar />,
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('button', { name: 'Open workspace attached to issue' })
    ).toHaveTextContent(attachedLabel)
  }
}

function CreateIssue({ busy }: { busy: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(true)
  const [title, setTitle] = useState(busy ? 'Restore focus after closing the issue drawer' : '')
  const [body, setBody] = useState('')
  const [teamId, setTeamId] = useState<string | null>(engineering.id)
  const [stateId, setStateId] = useState<string | null>(states[0].id)
  const [assigneeId, setAssigneeId] = useState<string | null>(null)
  const [projectId, setProjectId] = useState<string | null>(null)
  const [priority, setPriority] = useState(0)
  const [labelIds, setLabelIds] = useState<string[]>([])
  const [created, setCreated] = useState<LinearIssue | null>(null)
  const team = teams.find((candidate) => candidate.id === teamId) ?? null
  const model = {
    submitShortcutLabel: getScreenSubmitShortcutLabel(),
    availableTeams: teams,
    newLinearIssueOpen: open,
    setNewLinearIssueOpen: setOpen,
    newLinearIssueTitle: title,
    setNewLinearIssueTitle: setTitle,
    newLinearIssueBody: body,
    setNewLinearIssueBody: setBody,
    newLinearIssueTeamId: teamId,
    setNewLinearIssueTeamId: setTeamId,
    newLinearIssueSubmitting: busy,
    newLinearIssueTargetTeam: team,
    newLinearIssueStateId: stateId,
    setNewLinearIssueStateId: setStateId,
    newLinearIssueAssigneeId: assigneeId,
    setNewLinearIssueAssigneeId: setAssigneeId,
    newLinearIssuePriority: priority,
    setNewLinearIssuePriority: setPriority,
    newLinearIssueProjectId: projectId,
    setNewLinearIssueProjectId: setProjectId,
    newLinearIssueLabelIds: labelIds,
    setNewLinearIssueLabelIds: setLabelIds,
    newLinearIssueProjects: [project],
    newLinearIssueProjectsLoading: false,
    newLinearStates: { data: states, loading: false, error: null },
    newLinearMembers: { data: [member], loading: false, error: null },
    newLinearLabels: { data: [label], loading: false, error: null },
    handleCreateNewLinearIssue: async () => {
      if (!team || busy || !title.trim()) {
        return
      }
      setCreated({
        ...issue,
        id: 'issue-created',
        title: title.trim(),
        description: body,
        team,
        priority
      })
      setTitle('')
      setBody('')
      setOpen(false)
    }
  }
  return (
    <>
      <Button onClick={() => setOpen(true)}>New issue</Button>
      {created ? <p role="status">{created.title}</p> : null}
      {/* SAFETY: IssueDialog and IssueAttributes only consume the supplied create-issue draft and callbacks. */}
      <TaskPageLinearIssueDialog model={model as LinearSurfaceModel} />
    </>
  )
}

export const NewIssue: Story = {
  render: () => <CreateIssue busy={false} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByPlaceholderText('Issue title')).toHaveFocus()
    await expect(page.getByRole('button', { name: 'Create issue' })).toBeDisabled()
  }
}

export const SubmitNewIssue: Story = {
  render: () => <CreateIssue busy={false} />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.type(await page.findByPlaceholderText('Issue title'), 'Add a focus indicator')
    await userEvent.click(page.getByRole('button', { name: 'Create issue' }))
    await expect(await canvas.findByRole('status')).toHaveTextContent('Add a focus indicator')
    await userEvent.click(canvas.getByRole('button', { name: /^New issue$/i }))
    await expect(await page.findByPlaceholderText('Issue title')).toHaveValue('')
  }
}

export const CreatingIssue: Story = {
  render: () => <CreateIssue busy />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body)
    await expect(await page.findByRole('button', { name: 'Creating…' })).toBeDisabled()
  }
}

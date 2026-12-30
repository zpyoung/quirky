import { type ComponentProps, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import { CreateHostedReviewComposer } from '@/components/right-sidebar/CreateHostedReviewComposer'
import {
  ClosedReviewActions,
  DraftReviewActions,
  MergedReviewActions
} from '@/components/right-sidebar/HostedReviewStateActions'
import HostedReviewActions from '@/components/right-sidebar/HostedReviewActions'
import {
  installReviewApi,
  installReviewRuntime,
  reviewBranch,
  reviewRepo,
  reviewWorktree
} from './source-data'
import { ReviewApiScope } from './source-states'

const branches = ['main', 'release', reviewBranch]

function installComposerApi() {
  return installReviewApi({
    ui: {
      setMarkdownEditorFocused: fn(),
      setRichMarkdownContextMenuTarget: fn()
    }
  })
}

function Composer(props: ComponentProps<typeof ComposerContent>) {
  return (
    <ReviewApiScope install={installComposerApi}>
      <ComposerContent {...props} />
    </ReviewApiScope>
  )
}

function ComposerContent({
  provider = 'github',
  initialTitle = 'Enforce session timeouts',
  initialBase = 'refs/heads/main',
  initialDraft = false,
  permissionDenied = false,
  busy = false,
  generating = false,
  pushBeforeCreate = false,
  stacked = false,
  createError = null
}: {
  provider?: 'github' | 'gitlab'
  initialTitle?: string
  initialBase?: string
  initialDraft?: boolean
  permissionDenied?: boolean
  busy?: boolean
  generating?: boolean
  pushBeforeCreate?: boolean
  stacked?: boolean
  createError?: string | null
}) {
  const [title, setTitle] = useState(initialTitle)
  const [body, setBody] = useState('Reject expired sessions before restoring the dashboard.')
  const [base, setBase] = useState(initialBase)
  const [draft, setDraft] = useState(initialDraft)
  const [baseQuery, setBaseQuery] = useState('')
  const [baseResults, setBaseResults] = useState(branches)
  const [failure, setFailure] = useState(createError)
  const [isGenerating, setIsGenerating] = useState(generating)
  return (
    <CreateHostedReviewComposer
      provider={provider}
      branch={reviewBranch}
      base={base}
      setBase={setBase}
      repoDefaultBase="refs/heads/main"
      title={title}
      setTitle={setTitle}
      body={body}
      setBody={setBody}
      draft={draft}
      setDraft={setDraft}
      stackedCreationSupported={stacked}
      stackParentReview={stacked ? { number: 41, url: '' } : null}
      baseQuery={baseQuery}
      setBaseQuery={(query) => {
        setBaseQuery(query)
        setBaseResults(branches.filter((ref) => ref.includes(query)))
      }}
      baseResults={baseResults}
      setBaseResults={setBaseResults}
      baseSearchPending={false}
      baseSearchError={null}
      aiGenerationEnabled={generating}
      generating={isGenerating}
      generateDisabled={false}
      generateError={null}
      createError={failure}
      isCreating={busy}
      pushBeforeCreate={pushBeforeCreate}
      primaryAction={{
        disabled: permissionDenied || busy,
        title: permissionDenied ? 'You do not have permission to create a review.' : 'Create review'
      }}
      onGenerate={() => setIsGenerating(true)}
      onCancelGenerate={() => setIsGenerating(false)}
      onPrimaryAction={() => {
        setTitle('')
        setBody('')
        setDraft(false)
        setFailure(null)
      }}
    />
  )
}

const meta = {
  title: 'Review/Create Review',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="w-[28rem] max-w-full rounded-md border bg-background p-3">
        <Story />
      </div>
    )
  ]
} satisfies Meta

export default meta

type Story = StoryObj<typeof meta>

export const GitHubPullRequest: Story = {
  render: () => <Composer />,
  async play({ canvas, userEvent }) {
    const title = await canvas.findByPlaceholderText('Title')
    await expect(title).toHaveValue('Enforce session timeouts')
    const draft = canvas.getByRole('checkbox', { name: 'Create as draft' })
    draft.focus()
    await userEvent.keyboard(' ')
    await expect(draft).toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: 'Create draft PR' }))
    await expect(title).toHaveValue('')
    await expect(draft).not.toBeChecked()
    await expect(canvas.getByRole('button', { name: 'Create PR' })).toBeDisabled()
  }
}

export const GitLabMergeRequest: Story = {
  render: () => <Composer provider="gitlab" initialDraft />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('checkbox', { name: 'Create as draft' })).toBeChecked()
    await expect(canvas.getByRole('button', { name: 'Create draft MR' })).toBeEnabled()
  }
}

export const PushBeforeCreate: Story = {
  render: () => <Composer pushBeforeCreate />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('button', { name: 'Push & Create PR' })).toBeEnabled()
  }
}

export const StackedPullRequest: Story = {
  render: () => <Composer stacked initialBase="refs/heads/release" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('checkbox', { name: /Stack this PR above #41/ }))
    await expect(canvas.getByRole('button', { name: 'Create PR in stack' })).toBeEnabled()
  }
}

export const MissingTitle: Story = {
  render: () => <Composer initialTitle="" />,
  async play({ canvas, userEvent }) {
    const submit = await canvas.findByRole('button', { name: 'Create PR' })
    await expect(submit).toBeDisabled()
    await userEvent.type(canvas.getByPlaceholderText('Title'), 'Describe the change')
    await expect(submit).toBeEnabled()
  }
}

export const ChooseBaseBranch: Story = {
  render: () => <Composer />,
  async play({ canvas, userEvent }) {
    const base = await canvas.findByRole('combobox', { name: 'Pull Request base branch' })
    await userEvent.clear(base)
    await userEvent.type(base, 'rel')
    await expect(canvas.getByRole('option', { name: 'release' })).toBeVisible()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    await expect(base).toHaveValue('release')
    await expect(canvas.queryByRole('listbox')).not.toBeInTheDocument()
  }
}

export const SameHeadAndBase: Story = {
  render: () => <Composer initialBase={`refs/heads/${reviewBranch}`} />,
  async play({ canvas }) {
    const submit = await canvas.findByRole('button', { name: 'Create PR' })
    await expect(submit).toBeDisabled()
    await expect(submit).toHaveAttribute('title', 'Base branch must differ from the head branch.')
  }
}

export const PermissionDenied: Story = {
  render: () => <Composer permissionDenied />,
  async play({ canvas }) {
    const submit = await canvas.findByRole('button', { name: 'Create PR' })
    await expect(submit).toBeDisabled()
    await expect(submit).toHaveAttribute('title', 'You do not have permission to create a review.')
  }
}

export const Submitting: Story = {
  render: () => <Composer busy />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('button', { name: 'Creating...' })).toBeDisabled()
    await expect(canvas.getByPlaceholderText('Title')).toBeDisabled()
  }
}

export const GeneratingDetails: Story = {
  render: () => <Composer generating />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByPlaceholderText('Title')).toBeDisabled()
    await userEvent.click(
      canvas.getByRole('button', { name: 'Stop generating pull request details' })
    )
    await expect(canvas.getByPlaceholderText('Title')).toBeEnabled()
  }
}

export const CreationRejected: Story = {
  render: () => <Composer createError="The remote rejected the branch update." />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('The remote rejected the branch update.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Create PR' }))
    await expect(
      canvas.queryByText('The remote rejected the branch update.')
    ).not.toBeInTheDocument()
  }
}

function ReviewActions({ busy }: { busy: boolean }) {
  const [state, setState] = useState<'draft' | 'closed'>('draft')
  return state === 'draft' ? (
    <DraftReviewActions
      shortLabel="PR"
      reviewLabel="pull request"
      isGitLab={false}
      readying={busy}
      stateUpdating={null}
      actionError={null}
      onMarkReadyForReview={fn()}
      onCloseReview={() => setState('closed')}
    />
  ) : (
    <ClosedReviewActions
      shortLabel="PR"
      stateUpdating={null}
      actionError={null}
      onReopenReview={() => setState('draft')}
    />
  )
}

export const DraftAndClosedActions: Story = {
  render: () => <ReviewActions busy={false} />,
  async play({ canvas, canvasElement, userEvent }) {
    const menuButton = canvas.getByRole('button', { name: 'More pull request actions' })
    menuButton.focus()
    await userEvent.keyboard('{Enter}')
    const document = within(canvasElement.ownerDocument.body)
    const menuItem = { name: 'Close PR' }
    await waitFor(() => expect(document.getByRole('menuitem', menuItem)).toBeVisible())
    const close = document.getByRole('menuitem', menuItem)
    await userEvent.click(close)
    await waitFor(() => expect(close).not.toBeInTheDocument())
    await userEvent.click(await canvas.findByRole('button', { name: 'Reopen PR' }))
    await expect(canvas.getByRole('button', { name: 'Mark ready for review' })).toBeEnabled()
  }
}

export const DraftActionBusy: Story = {
  render: () => <ReviewActions busy />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Marking ready...' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'More pull request actions' })).toBeDisabled()
  }
}

function installReviewActionApi() {
  return installReviewRuntime(async ({ method, params }) => {
    if (
      !params ||
      typeof params !== 'object' ||
      !('repo' in params) ||
      params.repo !== `path:${reviewRepo.path}` ||
      !('prNumber' in params) ||
      params.prNumber !== 42
    ) {
      throw new Error(`Unexpected Storybook review target for ${method}`)
    }
    let result: { ok: true } | { ok: false; error: string }
    if (method === 'github.mergePR') {
      result = { ok: false, error: 'The review head changed. Refresh before merging.' }
    } else if (method === 'github.markPRReadyForReview') {
      result = { ok: true }
    } else {
      throw new Error(`Unexpected Storybook review action: ${method}`)
    }
    return { id: 'storybook-review-action', ok: true, result, _meta: { runtimeId: 'storybook' } }
  })
}

function OpenReview({ conflict = false, draft = false }: { conflict?: boolean; draft?: boolean }) {
  const [state, setState] = useState<'draft' | 'open'>(draft ? 'draft' : 'open')
  return (
    <ReviewApiScope install={installReviewActionApi}>
      <HostedReviewActions
        review={{
          provider: 'github',
          number: 42,
          state,
          status: 'success',
          mergeable: conflict ? 'CONFLICTING' : 'MERGEABLE',
          autoMergeAllowed: false
        }}
        repo={reviewRepo}
        worktree={reviewWorktree}
        onRefreshReview={async () => setState('open')}
      />
    </ReviewApiScope>
  )
}

export const MarkReadyForReview: Story = {
  render: () => <OpenReview draft />,
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Mark ready for review' }))
    await expect(await canvas.findByRole('button', { name: 'Squash and merge' })).toBeEnabled()
  }
}

export const MergeBlockedByConflicts: Story = {
  render: () => <OpenReview conflict />,
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByRole('button', { name: 'Conflicts' })).toBeDisabled()
    await userEvent.click(canvas.getByRole('button', { name: 'More pull request actions' }))
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu')
    await expect(within(menu).getByRole('menuitem', { name: 'Squash and merge' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
  }
}

export const MergeRejected: Story = {
  render: () => <OpenReview />,
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Squash and merge' }))
    await expect(
      await canvas.findByText('The review head changed. Refresh before merging.')
    ).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Squash and merge' })).toBeEnabled()
  }
}

export const MergedReviewCleanupBusy: Story = {
  render: () => <MergedReviewActions isDeletingWorktree onDeleteWorktree={fn()} />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Deleting...' })).toBeDisabled()
  }
}

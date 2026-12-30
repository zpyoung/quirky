import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import { CommitArea } from '@/components/right-sidebar/source-control/commit/commit-area'
import { resolveCommitAreaPrimaryAction } from '@/components/right-sidebar/source-control-primary-action'
import {
  buildGitStatusSourceControlTree,
  flattenSourceControlTree
} from '@/components/right-sidebar/source-control-tree'
import { SourceControlContentStatus } from '@/components/right-sidebar/source-control/listing/content-status'
import { SourceControlUncommittedSections } from '@/components/right-sidebar/source-control/listing/uncommitted-sections'
import { buildSourceControlDisplaySections } from '@/components/right-sidebar/source-control/listing/section-order'
import type { RenderableSubmoduleListItem } from '@/components/right-sidebar/source-control/listing/submodule-expansion'
import { PausedOperationRow } from '@/components/right-sidebar/source-control/panel/paused-operation-row'
import {
  SourceControlDiscardDialog,
  type PendingDiscardConfirmation
} from '@/components/right-sidebar/source-control/commit/discard-dialog'
import { storyEnvironment } from '../environment'
import { conflictEntry, repositoryPath, untrackedFile, workingChanges } from './source-data'
import { FolderRepository } from './source-states'

function toggled(keys: Set<string>, key: string) {
  const next = new Set(keys)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  return next
}

function Changes({
  mode = 'list',
  conflicts = false,
  empty = false,
  initialDiscard = null,
  changedPath
}: {
  mode?: 'list' | 'tree'
  conflicts?: boolean
  empty?: boolean
  initialDiscard?: PendingDiscardConfirmation | null
  changedPath?: string
}) {
  const [entries, setEntries] = useState(() =>
    empty
      ? []
      : [
          ...workingChanges.map((entry) =>
            changedPath && entry.area === 'unstaged' ? { ...entry, path: changedPath } : entry
          ),
          ...(conflicts ? [conflictEntry] : [])
        ]
  )
  const [collapsedSections, setCollapsedSections] = useState(new Set<string>())
  const [collapsedTreeDirs, setCollapsedTreeDirs] = useState(new Set<string>())
  const [selected, setSelected] = useState('')
  const [discard, setDiscard] = useState(initialDiscard)
  const sections = buildSourceControlDisplaySections(
    {
      staged: entries.filter((entry) => entry.area === 'staged'),
      unstaged: entries.filter((entry) => entry.area === 'unstaged'),
      untracked: entries.filter((entry) => entry.area === 'untracked')
    },
    ['staged', 'unstaged']
  )
  const move = async (paths: readonly string[], area: 'staged' | 'unstaged') => {
    setEntries((current) =>
      current.map((entry) =>
        paths.includes(entry.path) && !entry.conflictStatus
          ? {
              ...entry,
              area: area === 'unstaged' && entry.status === 'untracked' ? 'untracked' : area
            }
          : entry
      )
    )
  }
  return (
    <>
      {entries.length === 0 ? <ChangeStatus empty /> : null}
      <SourceControlUncommittedSections
        displaySections={sections}
        unfilteredDisplaySectionsById={new Map(sections.map((section) => [section.id, section]))}
        normalizedFilter=""
        collapsedSections={collapsedSections}
        toggleSection={(id) => setCollapsedSections((keys) => toggled(keys, id))}
        onViewSection={(action) => {
          const entry = action.entries[0]
          if (entry) {
            const row = entries.find((candidate) => candidate.path === entry.path)
            if (row) {
              setSelected(`${row.area}::${row.path}`)
            }
          }
        }}
        isExecutingBulk={false}
        requestDiscardAllInArea={(area, paths = []) => setDiscard({ kind: 'area', area, paths })}
        handleStageAllPaths={(paths) => move(paths, 'staged')}
        handleStageSectionPaths={(_section, paths) => move(paths, 'staged')}
        handleUnstagePaths={(paths) => move(paths, 'unstaged')}
        sourceControlViewMode={mode}
        visibleTreeRowsBySection={Object.fromEntries(
          sections.map((section) => [
            section.id,
            flattenSourceControlTree(
              buildGitStatusSourceControlTree(section.area, section.items),
              collapsedTreeDirs
            )
          ])
        )}
        visibleListRowsBySection={Object.fromEntries(
          sections.map((section) => [
            section.id,
            section.items.map((entry): RenderableSubmoduleListItem => ({ type: 'entry', entry }))
          ])
        )}
        fileListScrollElement={null}
        collapsedTreeDirs={collapsedTreeDirs}
        toggleTreeDir={(key) => setCollapsedTreeDirs((keys) => toggled(keys, key))}
        requestDiscardPaths={(area, paths) => setDiscard({ kind: 'area', area, paths })}
        expandedSubmoduleKeys={new Set()}
        toggleSubmodule={fn()}
        currentWorktreeId="storybook-review"
        worktreePath={repositoryPath}
        selectedKeySet={new Set(selected ? [selected] : [])}
        activeOpenRowKeys={new Set()}
        handleSelect={(_event, key) => setSelected(key)}
        handleContextMenu={setSelected}
        revealInExplorer={fn()}
        activeConnectionId={null}
        handleOpenDiff={(entry) => setSelected(`${entry.area}::${entry.path}`)}
        handleStage={(path) => move([path], 'staged')}
        handleUnstage={(path) => move([path], 'unstaged')}
        requestDiscardEntry={(entry) => setDiscard({ kind: 'entry', entry })}
        diffCommentCountByPath={new Map()}
      />
      <SourceControlDiscardDialog
        pendingDiscard={discard}
        onCancel={() => setDiscard(null)}
        onConfirm={() => {
          if (discard) {
            setEntries((current) =>
              current.filter((entry) =>
                discard.kind === 'entry'
                  ? entry.path !== discard.entry.path || entry.area !== discard.entry.area
                  : !discard.paths.includes(entry.path) ||
                    (discard.area !== entry.area &&
                      !(discard.area === 'unstaged' && entry.area === 'untracked'))
              )
            )
          }
          setDiscard(null)
        }}
      />
    </>
  )
}

function ChangeStatus({
  empty = false,
  failed = false,
  huge = false
}: {
  empty?: boolean
  failed?: boolean
  huge?: boolean
}) {
  const [readFailure, setReadFailure] = useState(failed)
  return (
    <SourceControlContentStatus
      unresolvedConflictCount={0}
      conflictOperation="unknown"
      sourceControlAiActionsVisible={false}
      onResolveWithAi={fn()}
      onReviewConflicts={fn()}
      repositoryHuge={huge ? { limit: 5000 } : null}
      statusReadError={readFailure ? 'fatal: cannot read the worktree index' : undefined}
      worktreeId="storybook-review"
      onRetryStatus={async () => setReadFailure(false)}
      onStageAllChanges={fn(async () => undefined)}
      isExecutingBulk={huge}
      showGenericEmptyState={empty || (failed && !readFailure)}
      uncommittedOnly
      normalizedFilter=""
      branchBaseRef="main"
      filterTooLarge={false}
      hasFilteredUncommittedEntries={false}
      hasFilteredBranchEntries={false}
      filterQuery=""
    />
  )
}

function Commit({
  initialMessage = '',
  busy = false,
  conflict = false,
  rejected = false
}: {
  initialMessage?: string
  busy?: boolean
  conflict?: boolean
  rejected?: boolean
}) {
  const [message, setMessage] = useState(initialMessage)
  const [stagedCount, setStagedCount] = useState(1)
  const [failure, setFailure] = useState(
    rejected ? 'The pre-commit hook rejected this message.' : null
  )
  return (
    <CommitArea
      worktreeId="storybook-review"
      groupId={null}
      commitMessage={message}
      commitError={failure}
      commitFailureRecoveryPrompt={null}
      pushRecovery={null}
      remoteActionError={null}
      isCommitting={busy}
      isFixingCommitFailureWithAI={false}
      isFixingPushFailureWithAI={false}
      sourceControlAiActionsVisible={false}
      aiAgentConfigured={false}
      isGenerating={false}
      generateError={null}
      stagedCount={stagedCount}
      hasPartiallyStagedChanges={false}
      hasUnresolvedConflicts={conflict}
      isRemoteOperationActive={false}
      inFlightRemoteOpKind={null}
      primaryAction={resolveCommitAreaPrimaryAction({
        stagedCount,
        hasUnstagedChanges: false,
        hasStageableChanges: false,
        hasPartiallyStagedChanges: false,
        hasMessage: Boolean(message.trim()),
        hasUnresolvedConflicts: conflict,
        isCommitting: busy,
        isRemoteOperationActive: false,
        upstreamStatus: undefined
      })}
      dropdownItems={[]}
      onCommitMessageChange={setMessage}
      onGenerate={fn()}
      onCancelGenerate={fn()}
      onFixCommitFailureWithAI={() => false}
      onFixPushFailureWithAI={() => false}
      onPrimaryAction={() => {
        setMessage('')
        setStagedCount(0)
        setFailure(null)
      }}
      onDropdownAction={fn()}
    />
  )
}

const meta = {
  title: 'Review/Source Control',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="w-[25rem] max-w-full space-y-2 rounded-md border bg-background py-2">
        <Story />
      </div>
    )
  ]
} satisfies Meta

export default meta

type Story = StoryObj<typeof meta>

export const List: Story = {
  render: () => <Changes />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('session-policy.md')).toBeVisible()
    const sessionRow = () => canvas.getByText('session.ts').closest('[data-source-control-area]')
    const row = sessionRow()
    if (!(row instanceof HTMLElement)) {
      throw new Error('Session change row was not rendered')
    }
    const stage = within(row).getByRole('button', { name: 'Stage' })
    stage.focus()
    await userEvent.keyboard('{Enter}')
    const staged = sessionRow()
    if (!(staged instanceof HTMLElement)) {
      throw new Error('Staged session change row was not rendered')
    }
    await expect(staged).toHaveAttribute('data-source-control-area', 'staged')
    const unstage = within(staged).getByRole('button', { name: 'Unstage' })
    unstage.focus()
    await userEvent.keyboard('{Enter}')
    await expect(sessionRow()).toHaveAttribute('data-source-control-area', 'unstaged')
  }
}

export const Tree: Story = {
  render: () => <Changes mode="tree" />,
  async play({ canvas, userEvent }) {
    const folder = canvas.getByRole('button', { name: 'src' })
    folder.focus()
    await userEvent.keyboard('{Enter}')
    await expect(folder).toHaveAttribute('aria-expanded', 'false')
    await expect(canvas.queryByText('session.ts')).not.toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText('session.ts')).toBeVisible()
  }
}

export const WorkspaceContext: Story = {
  render: (_args, { globals }) => {
    const environment = storyEnvironment(globals)
    if (environment.workspace === 'folder') {
      return (
        <FolderRepository
          empty={environment.data === 'empty'}
          initialFailure={environment.data === 'error'}
        />
      )
    }
    if (environment.data === 'error' || environment.data === 'overloaded') {
      return (
        <ChangeStatus
          failed={environment.data === 'error'}
          huge={environment.data === 'overloaded'}
        />
      )
    }
    const paths = {
      normal: undefined,
      longNames: 'src/resolve-session-expiration-policy-with-organization-defaults.ts',
      longPaths: 'src/services/desktop/authentication/session/restoration/policy/session.ts',
      unicode: 'src/期限/セッション.ts'
    }
    return <Changes empty={environment.data === 'empty'} changedPath={paths[environment.content]} />
  }
}

export const CleanWorkspace: Story = {
  render: () => <Changes empty />,
  async play({ canvas }) {
    await expect(canvas.getByText('No uncommitted changes.')).toBeVisible()
  }
}

export const StatusReadFailed: Story = {
  render: () => <ChangeStatus failed />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('fatal: cannot read the worktree index')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: /Retry/ }))
    await expect(await canvas.findByText('No uncommitted changes.')).toBeVisible()
  }
}

export const TooManyChanges: Story = {
  render: () => <ChangeStatus huge />,
  async play({ canvas }) {
    await expect(canvas.getByText(/Too many changes detected/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Stage All' })).toBeDisabled()
  }
}

export const ConflictingChanges: Story = {
  render: () => (
    <>
      <PausedOperationRow
        operation="merge"
        unresolvedCount={1}
        canContinue={false}
        busy={false}
        onReview={fn()}
        onContinue={fn()}
        onAbort={fn()}
      />
      <Changes conflicts />
    </>
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('1 unresolved')).toBeVisible()
    await expect(canvas.getByText('defaults.ts')).toBeVisible()
    await expect(canvas.getByRole('status', { name: /unresolved conflict/i })).toBeVisible()
    const row = canvas.getByText('defaults.ts').closest('[data-source-control-area]')
    if (!(row instanceof HTMLElement)) {
      throw new Error('Conflict change row was not rendered')
    }
    await expect(within(row).queryByRole('button', { name: 'Stage' })).not.toBeInTheDocument()
  }
}

function Merge({ busy = false }: { busy?: boolean }) {
  const [completed, setCompleted] = useState(false)
  return completed ? (
    <ChangeStatus empty />
  ) : (
    <PausedOperationRow
      operation="merge"
      unresolvedCount={0}
      canContinue
      busy={busy}
      onReview={fn()}
      onContinue={() => setCompleted(true)}
      onAbort={() => setCompleted(true)}
    />
  )
}

export const PausedMerge: Story = {
  render: () => <Merge />,
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Merge paused')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Complete merge' }))
    await expect(canvas.getByText('No uncommitted changes.')).toBeVisible()
  }
}

export const MergeBusy: Story = {
  render: () => <Merge busy />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Complete merge' })).toBeDisabled()
  }
}

export const CommitChanges: Story = {
  render: () => <Commit />,
  async play({ canvas, userEvent }) {
    const message = canvas.getByRole('textbox', { name: 'Commit message' })
    await expect(canvas.getByRole('button', { name: 'Commit' })).toBeDisabled()
    await userEvent.type(message, 'Enforce session expiry')
    const commit = canvas.getByRole('button', { name: 'Commit' })
    commit.focus()
    await userEvent.keyboard('{Enter}')
    await expect(message).toHaveValue('')
    await expect(message).toBeDisabled()
  }
}

export const Committing: Story = {
  render: () => <Commit busy initialMessage="Enforce session expiry" />,
  async play({ canvas }) {
    await expect(canvas.getByRole('textbox', { name: 'Commit message' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'Commit' })).toBeDisabled()
  }
}

export const CommitBlockedByConflict: Story = {
  render: () => <Commit conflict initialMessage="Resolve session expiry" />,
  async play({ canvas }) {
    await expect(canvas.getByRole('textbox', { name: 'Commit message' })).toBeDisabled()
  }
}

export const CommitRejected: Story = {
  render: () => <Commit rejected initialMessage="Enforce session expiry" />,
  async play({ canvas }) {
    await expect(canvas.getByText('Commit blocked')).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Commit message' })).toHaveValue(
      'Enforce session expiry'
    )
  }
}

export const DiscardUntrackedFile: Story = {
  render: () => <Changes initialDiscard={{ kind: 'entry', entry: untrackedFile }} />,
  async play({ canvas, canvasElement, userEvent }) {
    const document = within(canvasElement.ownerDocument.body)
    const dialog = await document.findByRole('dialog', { name: 'Delete "timeouts.ts"?' })
    const confirm = within(dialog).getByRole('button', { name: 'Delete' })
    await waitFor(() => expect(confirm).toHaveFocus())
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(canvas.queryByText('timeouts.ts')).not.toBeInTheDocument()
    await expect(canvas.getByText('session.ts')).toBeVisible()
  }
}

export const DiscardStagedChanges: Story = {
  render: () => (
    <Changes initialDiscard={{ kind: 'area', area: 'staged', paths: ['docs/session-policy.md'] }} />
  ),
  async play({ canvas, canvasElement, userEvent }) {
    const document = within(canvasElement.ownerDocument.body)
    const dialogName = { name: 'Discard all staged changes?' }
    const dialog = await document.findByRole('dialog', dialogName)
    await waitFor(() => expect(document.getByRole('dialog', dialogName)).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await expect(canvas.getByText('session-policy.md')).toBeVisible()
  }
}

export const FolderWorkspace: Story = {
  render: () => <FolderRepository />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('Changes: 3')).toBeVisible()
    const message = canvas.getByRole('textbox', { name: 'Commit message for Signal Desktop' })
    await expect(canvas.getByRole('button', { name: 'Commit' })).toBeDisabled()
    await userEvent.type(message, 'Update session policy{Enter}')
    await expect(await canvas.findByText('Changes: 2')).toBeVisible()
  }
}

export const CleanFolderWorkspace: Story = {
  render: () => <FolderRepository empty />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Changes: 0')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Commit' })).not.toBeInTheDocument()
  }
}

export const FolderWorkspaceLoading: Story = {
  render: () => <FolderRepository busy />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('status')).toHaveTextContent('Loading changes…')
  }
}

export const FolderRepositoryUnreadable: Story = {
  render: () => <FolderRepository initialFailure />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Permission denied reading the repository index.'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh repository' }))
    await expect(await canvas.findByText('Changes: 3')).toBeVisible()
  }
}

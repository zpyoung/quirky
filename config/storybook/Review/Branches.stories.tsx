import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
// Warm the lazy dialog viewers before play, including Monaco's dependency graph.
import '@/components/editor/DiffViewer'
import '@/components/editor/ImageDiffViewer'
import { GitGraphDetails } from '@/components/editor/git-graph/git-graph-details'
import { FolderSourceControlCard } from '@/components/right-sidebar/folder-source-control-card'
import {
  ScmOptionPicker,
  type ScmOption
} from '@/components/right-sidebar/scm-branches/scm-option-picker'
import type { GitScmReply } from '../../../src/shared/git-graph-types'
import {
  baseSha,
  behaviorFile,
  branchBinaryDiff,
  branchImageDiff,
  branchTextDiff,
  folderClient,
  headSha,
  retryCommit
} from './review-data'
import { installReviewRuntime, repositoryPath, reviewBranch } from './source-data'

type BranchScenario =
  | 'normal'
  | 'detached'
  | 'empty'
  | 'loading'
  | 'legacy'
  | 'failed'
  | 'switching'
  | 'list-failed'
type DiffScenario = 'text' | 'binary' | 'image' | 'loading' | 'failed'

const diffFiles = { binary: 'assets/retry-trace.bin', image: 'assets/retry-flow.svg' }
const graphRefs: ScmOption[] = [
  { value: '', label: 'All refs' },
  { value: 'refs/heads/main', label: 'main', group: 'Branches' },
  { value: `refs/heads/${reviewBranch}`, label: reviewBranch, group: 'Branches' },
  { value: 'refs/remotes/origin/release', label: 'origin/release', group: 'Remote branches' },
  { value: 'refs/tags/v2.4', label: 'v2.4', group: 'Tags' }
]

function GraphRefPicker() {
  const [selected, setSelected] = useState('')
  return (
    <ScmOptionPicker
      label={graphRefs.find(({ value }) => value === selected)?.label ?? 'All refs'}
      ariaLabel="Filter Git Graph by ref"
      options={graphRefs}
      onSelect={setSelected}
    />
  )
}

function BranchFixture({
  branches,
  diff,
  commit,
  onReady
}: {
  branches: BranchScenario
  diff: DiffScenario
  commit: boolean
  onReady: (ready: boolean) => void
}) {
  useEffect(() => {
    let current = branches === 'detached' || branches === 'empty' ? null : reviewBranch
    let failOnce = branches === 'failed'
    const local = branches === 'empty' ? [] : [reviewBranch, 'main']
    const remote = branches === 'empty' ? [] : ['origin/release']
    const head = () => ({ ref: current ? `refs/heads/${current}` : null, oid: headSha })
    const filePath = diff === 'image' || diff === 'binary' ? diffFiles[diff] : behaviorFile
    const restore = installReviewRuntime(async ({ method, params }) => {
      const target =
        params && typeof params === 'object' && 'target' in params ? params.target : null
      const command =
        params && typeof params === 'object' && 'command' in params ? params.command : null
      if (
        !target ||
        typeof target !== 'object' ||
        !('folderWorkspaceId' in target) ||
        target.folderWorkspaceId !== 'storybook-branch-folder' ||
        !('repositoryPath' in target) ||
        target.repositoryPath !== repositoryPath ||
        !command ||
        typeof command !== 'object' ||
        !('kind' in command)
      ) {
        throw new Error('Unexpected folder SCM request')
      }
      let result: GitScmReply
      if (
        method === 'git.scm' &&
        commit &&
        command.kind === 'details' &&
        'commit' in command &&
        command.commit === headSha
      ) {
        result = {
          kind: 'details',
          message: retryCommit.message,
          compare: {
            summary: {
              commitOid: headSha,
              parentOid: baseSha,
              compareRef: headSha,
              baseRef: baseSha,
              changedFiles: 1,
              status: 'ready'
            },
            entries: [{ path: filePath, status: 'modified', added: 1, removed: 1 }]
          }
        }
      } else if (method === 'git.scm' && command.kind === 'status') {
        result = {
          kind: 'status',
          status: {
            entries: [{ path: filePath, status: 'modified', area: 'unstaged' }],
            branch: head().ref ?? undefined,
            conflictOperation: 'unknown'
          }
        }
      } else if (method === 'git.scm' && command.kind === 'branches') {
        if (branches === 'loading') {
          return new Promise(() => undefined)
        }
        if (branches === 'list-failed') {
          throw new Error('Permission denied reading branch references.')
        }
        result = {
          kind: 'branches',
          current,
          local: [...local],
          remote,
          head: branches === 'legacy' ? undefined : head()
        }
      } else if (
        method === 'git.scmMutate' &&
        command.kind === 'switch' &&
        'branch' in command &&
        'mode' in command &&
        'expectedHead' in command &&
        typeof command.branch === 'string'
      ) {
        if (branches === 'switching') {
          return new Promise(() => undefined)
        }
        if (failOnce) {
          failOnce = false
          throw new Error('Local changes would be overwritten by switching branches.')
        }
        const expected = command.expectedHead
        const snapshot = head()
        if (
          !expected ||
          typeof expected !== 'object' ||
          !('ref' in expected) ||
          !('oid' in expected) ||
          expected.ref !== snapshot.ref ||
          expected.oid !== snapshot.oid
        ) {
          throw new Error('The listed branch snapshot is no longer current.')
        }
        if (command.mode === 'local' && local.includes(command.branch)) {
          current = command.branch
        } else if (
          command.mode === 'create' ||
          (command.mode === 'remote' && remote.includes(command.branch))
        ) {
          current =
            command.mode === 'remote' ? command.branch.replace(/^origin\//, '') : command.branch
          local.push(current)
        } else {
          throw new Error('Unexpected branch selection')
        }
        result = { kind: 'done' }
      } else if (
        method === 'git.scm' &&
        'filePath' in command &&
        command.filePath === filePath &&
        (commit
          ? command.kind === 'commit-diff' && 'commit' in command && command.commit === headSha
          : command.kind === 'file-diff')
      ) {
        if (diff === 'loading') {
          return new Promise(() => undefined)
        }
        if (diff === 'failed') {
          throw new Error('The repository could not read this file.')
        }
        result = {
          kind: 'file-diff',
          diff:
            diff === 'binary'
              ? branchBinaryDiff
              : diff === 'image'
                ? branchImageDiff
                : branchTextDiff
        }
      } else {
        throw new Error(`Unexpected folder SCM method: ${method}`)
      }
      return { id: 'storybook-branch-folder', ok: true, result, _meta: { runtimeId: 'storybook' } }
    })
    onReady(true)
    return restore
  }, [branches, diff, commit, onReady])
  return null
}

function FolderBranches({
  branches = 'normal',
  diff = 'text',
  commit = false
}: {
  branches?: BranchScenario
  diff?: DiffScenario
  commit?: boolean
}) {
  const [installed, setInstalled] = useState(false)
  return (
    <>
      {installed &&
        (commit ? (
          <GitGraphDetails client={folderClient} commit={retryCommit} onChanged={() => undefined} />
        ) : (
          <FolderSourceControlCard
            client={folderClient}
            label="Signal Desktop"
            path={repositoryPath}
            onGraph={() => undefined}
          />
        ))}
      {/* The fixture's passive cleanup must follow the surface's RPC abort handlers. */}
      <BranchFixture branches={branches} diff={diff} commit={commit} onReady={setInstalled} />
    </>
  )
}

const meta = {
  title: 'Review/Branches',
  component: FolderBranches,
  render: (args, { id }) => (
    <FolderBranches key={JSON.stringify([id, args.branches, args.diff, args.commit])} {...args} />
  ),
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="w-[25rem] max-w-full">
        <Story />
      </div>
    )
  ]
} satisfies Meta<typeof FolderBranches>

export default meta

type Story = StoryObj<typeof meta>
type PlayContext = Parameters<NonNullable<Story['play']>>[0]

function portal({ canvasElement }: PlayContext) {
  return within(canvasElement.ownerDocument.body)
}

async function openPicker(context: PlayContext, label = reviewBranch) {
  await context.userEvent.click(
    await context.canvas.findByRole('button', { name: `Switch branch: ${label}` })
  )
  const popup = portal(context)
  await waitFor(() => expect(popup.getByRole('combobox')).toBeVisible())
  return popup.getByRole('combobox')
}

export const FilterByRef: Story = {
  render: () => <GraphRefPicker />,
  play: async (context) => {
    const trigger = context.canvas.getByRole('button', { name: 'Filter Git Graph by ref' })
    await context.userEvent.click(trigger)
    const popup = portal(context)
    await waitFor(() => expect(popup.getByRole('option', { name: 'v2.4' })).toBeVisible())
    const firstSearch = popup.getByRole('combobox')
    await context.userEvent.click(popup.getByRole('option', { name: 'v2.4' }))
    await expect(trigger).toHaveTextContent('v2.4')
    await waitFor(() => expect(firstSearch).not.toBeInTheDocument())
    await context.userEvent.click(trigger)
    const search = await popup.findByRole('combobox')
    await context.userEvent.type(search, 'unknown-ref')
    await waitFor(() => expect(popup.getByText('No matches.')).toBeVisible())
    await context.userEvent.keyboard('{Escape}')
    await waitFor(() => expect(search).not.toBeInTheDocument())
    await context.userEvent.click(trigger)
    const reopened = await popup.findByRole('combobox')
    await waitFor(() => expect(popup.getByRole('combobox')).toBeVisible())
    await expect(reopened).toHaveValue('')
    await context.userEvent.click(popup.getByRole('option', { name: 'All refs' }))
    await expect(trigger).toHaveTextContent('All refs')
    await waitFor(() => expect(reopened).not.toBeInTheDocument())
  }
}

export const BranchPicker: Story = {
  play: async (context) => {
    await openPicker(context)
    await expect(await portal(context).findByText(`Current branch: ${reviewBranch}`)).toBeVisible()
    await expect(portal(context).getByRole('option', { name: 'main' })).toBeVisible()
    await expect(portal(context).getByRole('option', { name: 'origin/release' })).toBeVisible()
  }
}

export const SwitchLocalBranch: Story = {
  play: async (context) => {
    const search = await openPicker(context)
    await portal(context).findByRole('option', { name: 'main' })
    await context.userEvent.type(search, 'main')
    await expect(
      portal(context).queryByRole('option', { name: 'origin/release' })
    ).not.toBeInTheDocument()
    await context.userEvent.keyboard('{Enter}')
    await expect(
      await context.canvas.findByRole('button', { name: 'Switch branch: main' })
    ).toBeVisible()
    await waitFor(() => expect(search).not.toBeInTheDocument())
    const reopened = await openPicker(context, 'main')
    await expect(reopened).toHaveValue('')
    await expect(await portal(context).findByText('Current branch: main')).toBeVisible()
  }
}

export const TrackRemoteBranch: Story = {
  play: async (context) => {
    await openPicker(context)
    await context.userEvent.click(
      await portal(context).findByRole('option', { name: 'origin/release' })
    )
    await expect(
      await context.canvas.findByRole('button', { name: 'Switch branch: release' })
    ).toBeVisible()
  }
}

export const CreateBranch: Story = {
  play: async (context) => {
    const search = await openPicker(context)
    await portal(context).findByRole('option', { name: 'main' })
    await context.userEvent.type(search, 'fix/reconnect')
    await context.userEvent.click(
      await portal(context).findByRole('option', { name: 'Create branch fix/reconnect' })
    )
    await expect(
      await context.canvas.findByRole('button', { name: 'Switch branch: fix/reconnect' })
    ).toBeVisible()
  }
}

export const DetachedHead: Story = {
  args: { branches: 'detached' },
  play: async (context) => {
    await openPicker(context, 'Detached HEAD')
    await waitFor(() =>
      expect(portal(context).getByText(`Detached HEAD: ${headSha.slice(0, 7)}`)).toBeVisible()
    )
  }
}

export const NoBranches: Story = {
  args: { branches: 'empty' },
  play: async (context) => {
    await openPicker(context, 'Detached HEAD')
    await waitFor(() => expect(portal(context).getByText('No matching branches.')).toBeVisible())
  }
}

export const LoadingBranches: Story = {
  args: { branches: 'loading' },
  play: async (context) => {
    await openPicker(context)
    await waitFor(() => expect(portal(context).getByText('Loading branches…')).toBeVisible())
  }
}

export const CannotListBranches: Story = {
  args: { branches: 'list-failed' },
  play: async (context) => {
    await openPicker(context)
    await expect(await portal(context).findByRole('alert')).toHaveTextContent(
      'Permission denied reading branch references.'
    )
  }
}

export const OlderHost: Story = {
  args: { branches: 'legacy' },
  play: async (context) => {
    await openPicker(context)
    await expect(await portal(context).findByRole('alert')).toHaveTextContent(
      'Update the workspace host to switch branches safely.'
    )
  }
}

export const SwitchingBranch: Story = {
  args: { branches: 'switching' },
  play: async (context) => {
    const search = await openPicker(context)
    await context.userEvent.click(await portal(context).findByRole('option', { name: 'main' }))
    await expect(await portal(context).findByText('Changing branch…')).toBeVisible()
    await expect(search).toBeDisabled()
  }
}

export const SwitchBlocked: Story = {
  args: { branches: 'failed' },
  play: async (context) => {
    await openPicker(context)
    await context.userEvent.click(await portal(context).findByRole('option', { name: 'main' }))
    await expect(await portal(context).findByRole('alert')).toHaveTextContent(
      'Local changes would be overwritten'
    )
  }
}

export const RetrySwitch: Story = {
  args: { branches: 'failed' },
  play: async (context) => {
    await openPicker(context)
    const main = await portal(context).findByRole('option', { name: 'main' })
    await context.userEvent.click(main)
    await portal(context).findByRole('alert')
    await context.userEvent.click(main)
    await expect(
      await context.canvas.findByRole('button', { name: 'Switch branch: main' })
    ).toBeVisible()
  }
}

async function openDiff(context: PlayContext, file = behaviorFile) {
  await context.userEvent.click(
    await context.canvas.findByRole('button', { name: `${file} modified` })
  )
  return portal(context).findByRole('dialog', { name: file })
}

async function checkRetryDiff(context: PlayContext) {
  const dialog = await openDiff(context)
  await waitFor(
    async () => {
      const editor = dialog.querySelector('.monaco-diff-editor')
      await expect(editor).toBeVisible()
      await expect(editor).toHaveTextContent('retryLimit')
      await expect(editor?.querySelector('.gutter.monaco-editor')).toBeInTheDocument()
    },
    { timeout: 5000 }
  )
  await context.userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
}

export const TextDiff: Story = {
  play: checkRetryDiff
}

export const CommitDiff: Story = {
  args: { commit: true },
  play: async (context) => {
    await expect(
      await context.canvas.findByRole('heading', { name: retryCommit.subject })
    ).toBeVisible()
    await checkRetryDiff(context)
  }
}

export const BinaryDiff: Story = {
  args: { diff: 'binary' },
  play: async (context) => {
    const dialog = await openDiff(context, diffFiles.binary)
    await waitFor(() => expect(within(dialog).getByText('Binary file changed.')).toBeVisible())
    await context.userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    const reopened = within(await openDiff(context, diffFiles.binary))
    await waitFor(() => expect(reopened.getByText('Binary file changed.')).toBeVisible())
  }
}

export const ImageDiff: Story = {
  args: { diff: 'image' },
  play: async (context) => {
    const dialog = within(await openDiff(context, diffFiles.image))
    await waitFor(
      async () => {
        await expect(dialog.getByText('Original')).toBeVisible()
        await expect(dialog.getByText('Modified')).toBeVisible()
        await expect(dialog.getAllByText('220 x 140')).toHaveLength(2)
      },
      { timeout: 5000 }
    )
  }
}

export const LoadingDiff: Story = {
  args: { diff: 'loading' },
  play: async (context) => {
    const dialog = await openDiff(context)
    await expect(within(dialog).getByRole('status')).toHaveTextContent('Loading diff…')
  }
}

export const DiffUnavailable: Story = {
  args: { diff: 'failed' },
  play: async (context) => {
    const dialog = await openDiff(context)
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The repository could not read this file.'
    )
  }
}

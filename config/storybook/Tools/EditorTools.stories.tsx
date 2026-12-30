import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState } from 'react'
import { expect } from 'storybook/test'
import { CheckRunDetailsPanel } from '@/components/editor/CheckRunDetailsPanel'
import GitGraphTab from '@/components/editor/git-graph/git-graph-tab'
import type { ScmClient } from '@/runtime/runtime-scm-client'
import type { PRCheckDetail, PRCheckRunDetails } from '../../../src/shared/github/check-types'
import type { GitScmReply } from '../../../src/shared/git-graph-types'
import type { GitHistoryItem, GitHistoryItemRef } from '../../../src/shared/git-history-types'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import { installEditorStoryApi } from './editor-data'

type CheckState = 'passed' | 'failed' | 'loading' | 'empty' | 'unavailable' | 'denied'
type GraphState = 'history' | 'empty' | 'loading' | 'failed' | 'denied'
type Args = { view: 'checks'; state: CheckState } | { view: 'graph'; state: GraphState }

const check: PRCheckDetail = {
  name: 'Release verification',
  status: 'completed',
  conclusion: 'success',
  url: null
}
const passingDetails: PRCheckRunDetails = {
  ...check,
  detailsUrl: null,
  startedAt: '2026-12-29T11:43:00Z',
  completedAt: '2026-12-29T11:45:00Z',
  title: 'Release checks completed',
  summary: 'All 24 smoke checks passed.',
  text: null,
  annotations: [],
  jobs: []
}
const failingDetails: PRCheckRunDetails = {
  ...passingDetails,
  conclusion: 'failure',
  title: 'Smoke checks failed',
  summary: 'The staging health check returned a bad status.',
  annotations: [
    {
      path: 'checks/smoke.ts',
      startLine: 42,
      endLine: 42,
      annotationLevel: 'failure',
      title: 'Unexpected status',
      message: 'Expected a healthy staging response.',
      rawDetails: null
    }
  ],
  jobs: [
    {
      id: 17,
      name: 'Staging smoke suite',
      status: 'completed',
      conclusion: 'failure',
      url: null,
      startedAt: null,
      completedAt: null,
      logTail: 'GET /health returned 503',
      logState: 'available',
      steps: [
        {
          name: 'Probe staging health endpoint',
          status: 'completed',
          conclusion: 'failure',
          startedAt: null,
          completedAt: null
        }
      ]
    }
  ]
}

function Checks({ initialState }: { initialState: CheckState }): React.JSX.Element {
  const [state, setState] = useState(initialState)
  return (
    <CheckRunDetailsPanel
      check={state === 'loading' ? { ...check, status: 'in_progress', conclusion: null } : check}
      details={state === 'passed' ? passingDetails : state === 'failed' ? failingDetails : null}
      loading={state === 'loading'}
      error={
        state === 'unavailable'
          ? 'Checks could not load.'
          : state === 'denied'
            ? 'You do not have permission to read this check run.'
            : null
      }
      openUrl={null}
      worktreeId={null}
      onRefresh={() => setState(initialState === 'denied' ? 'denied' : 'passed')}
    />
  )
}

const head = 'b'.repeat(40)
const parent = 'a'.repeat(40)
const mainRef: GitHistoryItemRef = {
  id: 'refs/heads/main',
  name: 'main',
  revision: head,
  category: 'branches'
}
const commits: GitHistoryItem[] = [
  {
    id: head,
    displayId: head.slice(0, 7),
    parentIds: [parent],
    subject: 'Document rollback procedure',
    message: 'Add rollback steps to the release handbook.',
    author: 'Avery Chen',
    references: [mainRef]
  },
  {
    id: parent,
    displayId: parent.slice(0, 7),
    parentIds: [],
    subject: 'Prepare release workspace',
    message: 'Start the synthetic release history.',
    author: 'Nico Park'
  }
]
const graphClient: ScmClient = {
  owner: { kind: 'local' },
  scope: { worktree: 'worktree:storybook-graph' }
}

function Graph({ state }: { state: GraphState }): React.JSX.Element | null {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let failed = false
    const pending = new Map<string, (response: RuntimeRpcResponse<unknown>) => void>()
    const error = (message: string): RuntimeRpcResponse<unknown> => ({
      id: 'storybook-graph',
      ok: false,
      error: { code: 'fixture_error', message }
    })
    const restore = installEditorStoryApi({
      runtime: {
        async call({ method, params, callId }) {
          if (
            method !== 'git.scm' ||
            !params ||
            typeof params !== 'object' ||
            !('command' in params)
          ) {
            return error('Only fixture Git graph reads are available.')
          }
          const command = params.command
          if (!command || typeof command !== 'object' || !('kind' in command)) {
            return error('A fixture Git graph command is required.')
          }
          let result: GitScmReply
          if (command.kind === 'graph') {
            if (state === 'loading' && callId) {
              const { promise, resolve } = Promise.withResolvers<RuntimeRpcResponse<unknown>>()
              pending.set(callId, resolve)
              return promise
            }
            if (state === 'failed' && !failed) {
              failed = true
              return error('Commit history could not load.')
            }
            if (state === 'denied') {
              return error('You do not have permission to read repository history.')
            }
            result =
              state === 'empty'
                ? { kind: 'graph', page: { items: [], refs: [], nextCursor: null } }
                : {
                    kind: 'graph',
                    page: { items: commits, refs: [mainRef], currentRef: mainRef, nextCursor: null }
                  }
          } else if (command.kind === 'details' && 'commit' in command) {
            const item = commits.find((commit) => commit.id === command.commit)
            if (!item) {
              return error('This commit is not part of the fixture history.')
            }
            result = {
              kind: 'details',
              message: item.message,
              compare: {
                summary: {
                  commitOid: item.id,
                  parentOid: item.parentIds[0] ?? null,
                  compareRef: item.id,
                  baseRef: item.parentIds[0] ?? '',
                  changedFiles: 1,
                  status: 'ready'
                },
                entries: [
                  { path: 'docs/release.md', status: item.id === head ? 'modified' : 'added' }
                ]
              }
            }
          } else if (
            command.kind === 'commit-diff' &&
            'filePath' in command &&
            command.filePath === 'docs/release.md'
          ) {
            result = {
              kind: 'file-diff',
              diff: {
                kind: 'text',
                originalContent: '# Release handbook',
                modifiedContent:
                  '# Release handbook\n\nRestore the previous build if smoke checks fail.',
                originalIsBinary: false,
                modifiedIsBinary: false
              }
            }
          } else {
            return error('Only fixture Git graph reads are available.')
          }
          return {
            id: 'storybook-graph',
            ok: true,
            result,
            _meta: { runtimeId: 'storybook-graph' }
          }
        },
        cancelCall(callId) {
          const resolve = pending.get(callId)
          pending.delete(callId)
          resolve?.(error('The fixture read was cancelled.'))
        }
      }
    })
    setReady(true)
    return restore
  }, [state])
  return ready ? <GitGraphTab client={graphClient} repositoryLabel="Release workspace" /> : null
}

const meta: Meta<Args> = {
  title: 'Tools/Editor Tools',
  render: (args) => (
    <div className="h-[540px] overflow-hidden rounded-md border bg-background">
      {args.view === 'checks' ? (
        <Checks key={args.state} initialState={args.state} />
      ) : (
        <Graph key={args.state} state={args.state} />
      )}
    </div>
  )
}
export default meta
type Story = StoryObj<Args>

export const ChecksCompleted: Story = {
  args: { view: 'checks', state: 'passed' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('All 24 smoke checks passed.')).toBeVisible()
  }
}

export const ChecksFailed: Story = {
  args: { view: 'checks', state: 'failed' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Staging smoke suite')).toBeVisible()
    await expect(canvas.getByText('Expected a healthy staging response.')).toBeVisible()
  }
}

export const ChecksLoading: Story = {
  args: { view: 'checks', state: 'loading' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Loading check details…')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Refresh' })).toBeDisabled()
  }
}

export const ChecksWithoutDetails: Story = {
  args: { view: 'checks', state: 'empty' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('No details are available for this check.')).toBeVisible()
  }
}

export const ChecksRetry: Story = {
  args: { view: 'checks', state: 'unavailable' },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText('Checks could not load.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh' }))
    await expect(await canvas.findByText('All 24 smoke checks passed.')).toBeVisible()
    await expect(canvas.queryByText('Checks could not load.')).not.toBeInTheDocument()
  }
}

export const ChecksAccessDenied: Story = {
  args: { view: 'checks', state: 'denied' },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText('You do not have permission to read this check run.')
    ).toBeVisible()
  }
}

export const GitGraph: Story = {
  args: { view: 'graph', state: 'history' },
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByText('Add rollback steps to the release handbook.')
    ).toBeVisible()
    const commit = canvas.getByRole('button', { name: /Prepare release workspace/ })
    await userEvent.click(commit)
    await expect(commit).toHaveAttribute('aria-pressed', 'true')
    await expect(await canvas.findByText('Start the synthetic release history.')).toBeVisible()
  }
}

export const GitGraphEmpty: Story = {
  args: { view: 'graph', state: 'empty' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No commits in this history.')).toBeVisible()
  }
}

export const GitGraphLoading: Story = {
  args: { view: 'graph', state: 'loading' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('status')).toHaveTextContent('Loading commits…')
  }
}

export const GitGraphRetry: Story = {
  args: { view: 'graph', state: 'failed' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Commit history could not load.'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh', exact: true }))
    await expect(
      await canvas.findByRole('button', { name: /Document rollback procedure/ })
    ).toBeVisible()
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const GitGraphAccessDenied: Story = {
  args: { view: 'graph', state: 'denied' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'You do not have permission to read repository history.'
    )
  }
}

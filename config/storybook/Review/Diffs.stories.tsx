import type { Meta, StoryObj } from '@storybook/react-vite'
import { Suspense, useEffect, useId, useState } from 'react'
import { expect, waitFor } from 'storybook/test'
import { TurnChangesTab } from '@/components/chat/turn-changes-tab/TurnChangesTab'
import type { TurnChangesTabSource } from '@/components/chat/turn-changes-tab/open-turn-changes-tab'
import { dropTurnChangesTab } from '@/components/chat/turn-changes-tab/turn-changes-tab-store'
import CombinedDiffViewer from '@/components/editor/combined-diff/CombinedDiffViewer'
import { ChangesModeView } from '@/components/editor/ChangesModeView'
import DiffViewer from '@/components/editor/DiffViewer'
import {
  disposeUnattachedMonacoModelsByPathPrefixes,
  forgetDiffViewerModelPaths,
  getDiffViewerMonacoModelPathPrefixes
} from '@/components/editor/diff-monaco-model-disposal'
import { monaco } from '@/lib/monaco-setup'
import { diffViewStateCache } from '@/lib/scroll-cache'
import { useAppStore } from '@/store'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  setLocalRuntimeCapabilitiesForTests
} from '@/runtime/local-runtime-capabilities'
import { combinedDiffViewPreferences } from '@/components/editor/combined-diff/remember-view/combined-diff-view-memory'
import { forgetCombinedDiffViewsForWorktrees } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { getDefaultSettings } from '../../../src/shared/constants'
import { AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '../../../src/shared/agent-session-wire'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import {
  TurnRevertTargetSchema,
  type TurnRevertResult
} from '../../../src/shared/turn-changes-review'
import { parseUnifiedPatchHunks } from '../../../src/shared/unified-patch-hunks'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  agentPatch,
  combinedEntries,
  installReviewRuntime,
  modifiedContent,
  originalContent,
  oversizedDiff,
  reviewFile,
  rpcFailure,
  rpcSuccess,
  samplePath,
  stagedContent,
  textDiff,
  workspacePath,
  worktreeId
} from './diff-data'

type Scenario =
  | 'unstaged'
  | 'staged'
  | 'changes'
  | 'unchanged'
  | 'loading'
  | 'combined'
  | 'combined-empty'
  | 'combined-retry'
  | 'agent'
  | 'agent-view-only'
  | 'agent-empty'
  | 'agent-loading'
  | 'agent-retry'
  | 'large'

type Args = { scenario: Scenario; sideBySide: boolean }

function AgentChangesPreview({ scenario }: { scenario: Scenario }): React.JSX.Element | null {
  const canRevert = scenario !== 'agent-view-only'
  const tabId = useId()
  const [ready, setReady] = useState(false)
  const [source] = useState<TurnChangesTabSource>(() => ({
    target: { kind: 'local' },
    sessionId: `review:${tabId}`,
    turnId: 'cache-adjustment'
  }))
  useEffect(() => {
    const previousCapabilities = readLocalRuntimeCapabilitiesOrUnknown()
    setLocalRuntimeCapabilitiesForTests([AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY])
    const epoch = 'storybook-agent-changes'
    const cursor = { epoch, sequence: 1 }
    const page: AgentSessionHistoryPage = {
      sessionId: source.sessionId,
      epoch,
      fence: 1,
      direction: 'tail',
      items: [
        {
          itemId: 'cache-adjustment-review',
          sequence: 1,
          revision: 1,
          observedAt: Date.UTC(2026, 8, 8, 12),
          body: {
            kind: 'turn-changes',
            turnId: source.turnId,
            source: 'git-tree',
            fromTree: '8a3a441e7a8f55caa7db84d302e35ee680e77b61',
            toTree: 'fb071ee950f21db00dfda7552d63405cce74ba1a',
            files:
              scenario === 'agent-empty'
                ? []
                : [{ path: samplePath, status: 'modified', added: 1, removed: 1 }],
            review: {
              commandRan: false,
              otherWriters: [],
              reverted: [],
              ...(canRevert ? {} : { viewOnly: 'snapshot-failed' }),
              ...(scenario === 'agent-empty' ? { unlisted: true } : {})
            }
          }
        }
      ],
      submissions: [],
      removedItemIds: [],
      window: { oldest: cursor, newest: cursor, nextCursor: cursor },
      liveCursor: cursor,
      hasOlder: false,
      hasNewer: false
    }
    const revertible = parseUnifiedPatchHunks(samplePath, agentPatch, { truncated: false })
    const pendingHistory =
      scenario === 'agent-loading'
        ? Promise.withResolvers<RuntimeRpcResponse<unknown>>()
        : undefined
    let rejectPatch = scenario === 'agent-retry'
    const restore = installReviewRuntime({
      async subscribe({ method }, onResponse) {
        const event: AgentSessionSubscribeEvent = {
          type: 'snapshot',
          sessionId: source.sessionId,
          page,
          fence: 1
        }
        let active = true
        queueMicrotask(() => {
          if (active) {
            onResponse(
              method === 'agentSession.subscribe'
                ? rpcSuccess(event)
                : rpcFailure(`Unavailable in this story: ${method}`)
            )
          }
        })
        return {
          unsubscribe: () => {
            active = false
          },
          sendBinary: () => {
            throw new Error(`Binary frames are unavailable in this story: ${method}`)
          }
        }
      },
      async call({ method, params }) {
        if (method === 'agentSession.history') {
          return pendingHistory?.promise ?? rpcSuccess({ ok: true, page })
        }
        if (
          method === 'agentSession.turnDiff' &&
          params &&
          typeof params === 'object' &&
          'path' in params &&
          params.path === samplePath
        ) {
          if (rejectPatch) {
            rejectPatch = false
            return rpcFailure('The turn patch could not be read.')
          }
          return rpcSuccess({ ok: true, patch: agentPatch, truncated: false })
        }
        if (
          method === 'agentSession.turnRevert' &&
          params &&
          typeof params === 'object' &&
          'targets' in params &&
          Array.isArray(params.targets) &&
          params.targets.length === 1
        ) {
          const target = TurnRevertTargetSchema.safeParse(params.targets[0]).data
          if (
            canRevert &&
            target?.kind === 'hunks' &&
            target.path === samplePath &&
            target.hunkIds.every((id) => revertible.some((hunk) => hunk.id === id))
          ) {
            return rpcSuccess({
              ok: true,
              files: [{ path: samplePath, state: 'reverted' }]
            } satisfies TurnRevertResult)
          }
        }
        return rpcFailure(`Unavailable in this story: ${method}`)
      }
    })
    setReady(true)
    return () => {
      restore()
      dropTurnChangesTab(tabId)
      setLocalRuntimeCapabilitiesForTests(previousCapabilities)
      pendingHistory?.resolve(rpcFailure('The review was closed.'))
    }
  }, [canRevert, scenario, source, tabId])
  return ready ? (
    <TurnChangesTab
      tabId={tabId}
      title="Changed during this turn"
      worktreeId={worktreeId}
      source={source}
    />
  ) : null
}

function CombinedPreview({ scenario }: { scenario: Scenario }): React.JSX.Element | null {
  const id = useId()
  const fixtureWorktreeId = `${worktreeId}:${id}`
  const [ready, setReady] = useState(false)
  const [file] = useState(
    () =>
      ({
        ...reviewFile('Combined diff', id),
        filePath: workspacePath,
        worktreeId: fixtureWorktreeId,
        mode: 'diff',
        diffSource: 'combined-uncommitted'
      }) satisfies Parameters<typeof CombinedDiffViewer>[0]['file']
  )
  useEffect(() => {
    const { gitStatusByWorktree, settings, updateSettings } = useAppStore.getState()
    const previous = gitStatusByWorktree[fixtureWorktreeId]
    const preferences = { ...combinedDiffViewPreferences }
    combinedDiffViewPreferences.collapsed = false
    combinedDiffViewPreferences.fileTreeCollapsed = false
    const entries = scenario === 'combined-empty' ? [] : combinedEntries
    let rejectFirst = scenario === 'combined-retry'
    const restore = installReviewRuntime({
      async getStatus() {
        throw new Error('No behavior review host in this story')
      },
      async call({ method, params }) {
        if (
          method !== 'git.diff' ||
          typeof params !== 'object' ||
          !params ||
          !('filePath' in params)
        ) {
          return rpcFailure(`Unavailable in this story: ${method}`)
        }
        if (params.filePath === samplePath) {
          if (rejectFirst) {
            rejectFirst = false
            return rpcFailure('The cache diff could not be read.')
          }
          return rpcSuccess(textDiff(originalContent, modifiedContent))
        }
        if (params.filePath === 'src/retry.conf') {
          return rpcSuccess(textDiff('retries=2\n', 'retries=4\n'))
        }
        return rpcFailure('File not in this review')
      }
    })
    useAppStore.setState({
      gitStatusByWorktree: { ...gitStatusByWorktree, [fixtureWorktreeId]: entries },
      settings: { ...getDefaultSettings(workspacePath), diffDefaultView: 'inline' },
      updateSettings: async (patch) => {
        useAppStore.setState((state) => ({
          settings: state.settings && { ...state.settings, ...patch }
        }))
      }
    })
    setReady(true)
    return () => {
      restore()
      Object.assign(combinedDiffViewPreferences, preferences)
      queueMicrotask(() => {
        forgetCombinedDiffViewsForWorktrees([fixtureWorktreeId])
      })
      useAppStore.setState(({ gitStatusByWorktree }) => {
        const next = { ...gitStatusByWorktree }
        if (previous) {
          next[fixtureWorktreeId] = previous
        } else {
          delete next[fixtureWorktreeId]
        }
        return { gitStatusByWorktree: next, settings, updateSettings }
      })
    }
  }, [fixtureWorktreeId, scenario])
  return ready ? <CombinedDiffViewer file={file} viewStateKey={id} /> : null
}

function SinglePreview({
  scenario,
  sideBySide,
  content
}: Args & { content: StoryEnvironment['content'] }): React.JSX.Element {
  const id = useId()
  const path =
    scenario === 'large'
      ? 'generated/routes.json'
      : content === 'longPaths'
        ? `services/request-routing/configuration/edge-node/defaults/${samplePath}`
        : content === 'longNames'
          ? 'src/default-cache-policy-for-transient-request-routing.conf'
          : content === 'unicode'
            ? 'src/caché-東.conf'
            : samplePath
  const file = reviewFile(path, id)
  const [draft, setDraft] = useState(scenario === 'unchanged' ? originalContent : modifiedContent)
  useEffect(
    () => () => {
      queueMicrotask(() => {
        const prefixes = getDiffViewerMonacoModelPathPrefixes(id)
        disposeUnattachedMonacoModelsByPathPrefixes(monaco, [
          `${prefixes.originalModelPathPrefix}:`,
          `${prefixes.modifiedModelPathPrefix}:`
        ])
        forgetDiffViewerModelPaths(id)
        diffViewStateCache.delete(id)
      })
    },
    [id]
  )
  if (scenario === 'changes' || scenario === 'unchanged' || scenario === 'loading') {
    return (
      <ChangesModeView
        activeFile={file}
        dc={scenario === 'loading' ? undefined : textDiff(originalContent, modifiedContent)}
        modifiedContent={draft}
        activeConflictEntry={null}
        resolvedLanguage={file.language}
        sideBySide={sideBySide}
        viewStateScopeId={id}
        diffViewStateKey={id}
        onContentChange={setDraft}
        onSave={async (content) => {
          setDraft(content)
          return true
        }}
      />
    )
  }
  return (
    <DiffViewer
      modelKey={id}
      originalContent={scenario === 'large' ? '' : originalContent}
      modifiedContent={scenario === 'large' ? '' : scenario === 'staged' ? stagedContent : draft}
      largeDiffRenderLimit={scenario === 'large' ? oversizedDiff : undefined}
      language={file.language}
      filePath={file.filePath}
      relativePath={file.relativePath}
      sideBySide={sideBySide}
      editable={scenario === 'unstaged'}
      onContentChange={scenario === 'unstaged' ? setDraft : undefined}
    />
  )
}

const meta = {
  title: 'Review/Diffs',
  parameters: { layout: 'fullscreen' },
  render: (args, { globals }) => {
    const environment = storyEnvironment(globals)
    const { scenario } = args
    const isCombined =
      scenario === 'combined' || scenario === 'combined-empty' || scenario === 'combined-retry'
    const isAgent = scenario === 'agent' || scenario.startsWith('agent-')
    return (
      <div className="overflow-auto bg-background text-foreground">
        <div
          className={
            args.sideBySide ? 'flex h-[640px] min-w-[960px] flex-col' : 'flex h-[640px] flex-col'
          }
        >
          <Suspense fallback={null}>
            {isCombined ? (
              <CombinedPreview key={scenario} scenario={scenario} />
            ) : isAgent ? (
              <AgentChangesPreview key={scenario} scenario={scenario} />
            ) : (
              <SinglePreview
                key={`${scenario}:${environment.content}`}
                content={environment.content}
                {...args}
              />
            )}
          </Suspense>
        </div>
      </div>
    )
  },
  args: { scenario: 'unstaged', sideBySide: false }
} satisfies Meta<Args>

export default meta
type Story = StoryObj<typeof meta>

// Inline diffs nest deleted lines in view zones beside the live text.
const modifiedLines = '.editor.modified .lines-content > .view-lines'

export const Unstaged: Story = {
  async play({ canvasElement }) {
    await waitFor(() =>
      expect(canvasElement.querySelector(modifiedLines)).toHaveTextContent('ttl=60')
    )
  }
}

export const Staged: Story = {
  args: { scenario: 'staged' },
  async play({ canvasElement }) {
    await waitFor(() =>
      expect(canvasElement.querySelector(modifiedLines)).toHaveTextContent('cache=disk')
    )
  }
}

export const Split: Story = {
  args: { scenario: 'staged', sideBySide: true },
  async play({ canvasElement }) {
    await waitFor(async () => {
      await expect(canvasElement.querySelector('.editor.original .view-lines')).toBeVisible()
      await expect(canvasElement.querySelector('.editor.original .view-lines')).toHaveTextContent(
        'cache=memory'
      )
      await expect(canvasElement.querySelector(modifiedLines)).toHaveTextContent('cache=disk')
    })
  }
}

export const Changes: Story = {
  args: { scenario: 'changes' },
  async play({ canvasElement }) {
    await waitFor(() =>
      expect(canvasElement.querySelector(modifiedLines)).toHaveTextContent('ttl=60')
    )
  }
}

export const ChangesEmpty: Story = {
  args: { scenario: 'unchanged' },
  async play({ canvas }) {
    await expect(await canvas.findByText('No uncommitted changes.')).toBeVisible()
  }
}

export const ChangesLoading: Story = {
  args: { scenario: 'loading' },
  async play({ canvas }) {
    await expect(canvas.getByText('Loading diff...')).toBeVisible()
  }
}

export const Combined: Story = {
  args: { scenario: 'combined' },
  async play({ canvas, canvasElement, userEvent }) {
    await waitFor(() => expect(canvasElement).toHaveTextContent('ttl=60'))
    await waitFor(() => expect(canvasElement).toHaveTextContent('retries=4'))
    await userEvent.click(canvas.getByRole('button', { name: 'Side by Side' }))
    await expect(canvas.getByRole('button', { name: 'Inline' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Inline' }))
    await expect(canvas.getByRole('button', { name: 'Side by Side' })).toBeVisible()
  }
}

export const CombinedEmpty: Story = {
  args: { scenario: 'combined-empty' },
  async play({ canvas }) {
    await expect(await canvas.findByText('No changes to display')).toBeVisible()
  }
}

export const CombinedRetry: Story = {
  args: { scenario: 'combined-retry' },
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('The cache diff could not be read.')).toBeVisible()
    await userEvent.click(await canvas.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(canvasElement).toHaveTextContent('ttl=60'))
  }
}

export const AgentChanges: Story = {
  args: { scenario: 'agent' },
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('ttl=60')).toBeVisible()
    const change = canvas.getByRole('checkbox')
    await userEvent.click(change)
    await expect(change).toBeChecked()
    await userEvent.keyboard(' ')
    await expect(change).not.toBeChecked()
    await userEvent.click(canvas.getByRole('button', { name: /Select all/ }))
    await userEvent.click(await canvas.findByRole('button', { name: 'Revert selected (1)' }))
    await expect(await canvas.findByText(/The change was reverted/)).toBeVisible()
  }
}

export const AgentChangesViewOnly: Story = {
  args: { scenario: 'agent-view-only' },
  async play({ canvas }) {
    await expect(await canvas.findByText('ttl=60')).toBeVisible()
    await expect(canvas.getByText(/View only.*couldn't take a snapshot/)).toBeVisible()
    await expect(canvas.queryByRole('checkbox')).not.toBeInTheDocument()
  }
}

export const AgentChangesLoading: Story = {
  args: { scenario: 'agent-loading' },
  async play({ canvas }) {
    await expect(await canvas.findByText('Loading changes')).toBeVisible()
  }
}

export const AgentChangesEmpty: Story = {
  args: { scenario: 'agent-empty' },
  async play({ canvas }) {
    await expect(await canvas.findByText("No files changed outside Pi's own edits.")).toBeVisible()
  }
}

export const AgentPatchRetry: Story = {
  args: { scenario: 'agent-retry' },
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('Could not load this diff.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('ttl=60')).toBeVisible()
  }
}

export const LargeFile: Story = {
  args: { scenario: 'large' },
  async play({ canvas }) {
    await expect(canvas.getByText('This diff is too large to display safely.')).toBeVisible()
    await expect(canvas.getByText('generated/routes.json')).toBeVisible()
  }
}

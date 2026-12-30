import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useId, useState } from 'react'
import { expect } from 'storybook/test'
import {
  ConflictBanner,
  ConflictPlaceholderView,
  ConflictReviewPanel,
  getNextConflictNavigationIndex
} from '@/components/editor/ConflictComponents'
import { EditorFileLoadErrorView } from '@/components/editor/EditorFileLoadErrorView'
import { CombinedDiffSkippedConflictsEmptyState } from '@/components/editor/combined-diff/review-controls/combined-diff-skipped-conflicts'
import { disposeUnattachedMonacoModelPaths } from '@/components/editor/diff-monaco-model-disposal'
import { toEditorModelUri } from '@/components/editor/editor-model-uri'
import MonacoEditor from '@/components/editor/MonacoEditor'
import { findGitConflictBlocks } from '@/components/editor/monaco-conflict-decorations'
import { monaco } from '@/lib/monaco-setup'
import { editorSelectionCache, editorViewStateCache, scrollTopCache } from '@/lib/scroll-cache'
import type { OpenFile } from '@/store/slices/editor'
import type { GitStatusEntry } from '../../../src/shared/git-status-types'
import { modifiedContent, reviewFile, samplePath, workspacePath } from './diff-data'

type Args = {
  scenario:
    | 'review'
    | 'deleted'
    | 'loading'
    | 'read-failed'
    | 'resolved-locally'
    | 'resolved'
    | 'empty'
    | 'skipped'
}

const deletedPath = 'src/cache-legacy.conf'
const timestamp = Date.UTC(2026, 8, 8, 12)
const entries: GitStatusEntry[] = [
  {
    path: samplePath,
    area: 'unstaged',
    status: 'modified',
    conflictKind: 'both_modified',
    conflictStatus: 'unresolved',
    conflictStatusSource: 'git'
  },
  {
    path: deletedPath,
    area: 'unstaged',
    status: 'deleted',
    conflictKind: 'deleted_by_us',
    conflictStatus: 'unresolved',
    conflictStatusSource: 'git'
  }
]
const conflictText = [
  'cache=memory',
  '<<<<<<< HEAD',
  'ttl=30',
  '=======',
  'ttl=60',
  '>>>>>>> review/cache',
  '',
  '<<<<<<< HEAD',
  'logging=quiet',
  '=======',
  'logging=verbose',
  '>>>>>>> review/cache',
  ''
].join('\n')

function ConflictPreview({ scenario }: Args): React.JSX.Element | null {
  const id = useId()
  const [selectedPath, setSelectedPath] = useState(
    scenario === 'deleted' ? deletedPath : samplePath
  )
  const [contentsLoading, setContentsLoading] = useState(scenario === 'loading')
  const [readFailed, setReadFailed] = useState(scenario === 'read-failed')
  const [dismissed, setDismissed] = useState(false)
  const [reviewingSkipped, setReviewingSkipped] = useState(false)
  const [snapshotTimestamp, setSnapshotTimestamp] = useState(timestamp)
  const [content, setContent] = useState(
    scenario === 'resolved-locally' ? modifiedContent : conflictText
  )
  const [liveEntries, setLiveEntries] = useState(() => {
    if (scenario === 'resolved' || scenario === 'empty') {
      return []
    }
    if (scenario === 'resolved-locally') {
      return entries.map((entry): GitStatusEntry =>
        entry.path === samplePath
          ? { ...entry, conflictStatus: 'resolved_locally', conflictStatusSource: 'session' }
          : entry
      )
    }
    return entries
  })
  const [currentIndex, setCurrentIndex] = useState<number | null>(null)
  const file: OpenFile = {
    ...reviewFile('Conflict review', id),
    filePath: workspacePath,
    mode: 'conflict-review',
    conflictReview: {
      source: 'live-summary',
      snapshotTimestamp,
      entries:
        scenario === 'empty'
          ? []
          : [
              { path: samplePath, conflictKind: 'both_modified' },
              { path: deletedPath, conflictKind: 'deleted_by_us' }
            ]
    }
  }
  const current = liveEntries.find((entry) => entry.path === selectedPath)
  const selected =
    current?.conflictKind && current.conflictStatus && current.conflictStatusSource
      ? ({
          ...reviewFile(current.path, `${id}:${current.path}`),
          conflict: {
            kind: current.status === 'deleted' ? 'conflict-placeholder' : 'conflict-editable',
            conflictKind: current.conflictKind,
            conflictStatus: current.conflictStatus,
            conflictStatusSource: current.conflictStatusSource
          }
        } satisfies OpenFile)
      : null
  useEffect(
    () => () => {
      queueMicrotask(() => {
        const file = reviewFile(samplePath, `${id}:${samplePath}`)
        // Match MonacoEditor's detached lookup: these story files are not open in the app store.
        const uri = toEditorModelUri(file.filePath, JSON.stringify([null, `unresolved:${file.id}`]))
        disposeUnattachedMonacoModelPaths(monaco, [uri])
        editorViewStateCache.delete(JSON.stringify([file.id, uri]))
        editorSelectionCache.delete(file.id)
        scrollTopCache.delete(file.id)
      })
    },
    [id]
  )
  const blocks = findGitConflictBlocks(content)
  const activeBlock = currentIndex === null ? undefined : blocks[currentIndex]
  if (dismissed) {
    return null
  }
  if (scenario === 'skipped' && !reviewingSkipped) {
    return (
      <CombinedDiffSkippedConflictsEmptyState
        commitHeader={null}
        onReviewConflicts={() => setReviewingSkipped(true)}
        skippedConflicts={file.conflictReview?.entries ?? []}
      />
    )
  }
  return (
    <ConflictReviewPanel
      file={file}
      liveEntries={liveEntries}
      onOpenEntry={(entry) => {
        setSelectedPath(entry.path)
        setCurrentIndex(null)
      }}
      selectedFile={selected}
      selectedContent={
        contentsLoading ? null : readFailed ? (
          <EditorFileLoadErrorView
            message="The conflict snapshot could not be read."
            onRetry={() => setReadFailed(false)}
          />
        ) : selected?.conflict.kind === 'conflict-placeholder' ? (
          <ConflictPlaceholderView file={selected} />
        ) : selected ? (
          <>
            <ConflictBanner
              file={selected}
              entry={current ?? null}
              conflictNavigation={
                blocks.length > 0
                  ? {
                      currentIndex,
                      total: blocks.length,
                      onJump: (direction) =>
                        setCurrentIndex((index) =>
                          getNextConflictNavigationIndex({
                            currentIndex: index,
                            direction,
                            total: blocks.length
                          })
                        )
                    }
                  : undefined
              }
            />
            <div className="min-h-0 flex-1">
              <MonacoEditor
                fileId={selected.id}
                filePath={selected.filePath}
                viewStateKey={selected.id}
                relativePath={selected.relativePath}
                content={content}
                language={selected.language}
                onContentChange={setContent}
                onSave={(next) => {
                  if (findGitConflictBlocks(next).length === 0) {
                    setLiveEntries((previous) =>
                      previous.map((entry) =>
                        entry.path === selectedPath
                          ? {
                              ...entry,
                              conflictStatus: 'resolved_locally',
                              conflictStatusSource: 'session'
                            }
                          : entry
                      )
                    )
                  }
                }}
                conflictDecorationsEnabled={selected.conflict.conflictStatus === 'unresolved'}
                revealLine={activeBlock?.startLine}
              />
            </div>
          </>
        ) : scenario === 'empty' ? (
          <div />
        ) : null
      }
      onDismiss={() => setDismissed(true)}
      onRefreshSnapshot={() => {
        setContentsLoading(false)
        setReadFailed(false)
        setSnapshotTimestamp((previous) => previous + 60_000)
      }}
      onReturnToSourceControl={() => setDismissed(true)}
    />
  )
}

const meta = {
  title: 'Review/Conflicts',
  parameters: { layout: 'fullscreen' },
  args: { scenario: 'review' },
  render: ({ scenario }) => (
    <div className="h-[600px] bg-background text-foreground">
      <ConflictPreview key={scenario} scenario={scenario} />
    </div>
  )
} satisfies Meta<Args>

export default meta
type Story = StoryObj<typeof meta>

export const Review: Story = {
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('2 unresolved conflicts')).toBeVisible()
    await expect(canvas.getByText('Unresolved conflict · Both modified')).toBeVisible()
    const next = canvas.getByRole('button', { name: 'Next conflict' })
    await userEvent.click(next)
    await userEvent.click(next)
    await expect(canvas.getByText('2 / 2')).toBeVisible()
    await userEvent.click(await canvas.findByRole('button', { name: /cache-legacy\.conf/ }))
    await expect(
      canvas.getByText('No working-tree file is available to edit for this conflict.')
    ).toBeVisible()
  }
}

export const SkippedByCombinedDiff: Story = {
  args: { scenario: 'skipped' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Conflicted files are reviewed separately')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Review conflicts' }))
    await expect(canvas.getByText('2 unresolved conflicts')).toBeVisible()
  }
}

export const DeletedFile: Story = {
  args: { scenario: 'deleted' },
  async play({ canvas }) {
    await expect(canvas.getByText('Deleted by us')).toBeVisible()
    await expect(canvas.getByText('Decide whether to restore the file')).toBeVisible()
  }
}

export const Loading: Story = {
  args: { scenario: 'loading' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Loading conflict contents...')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh' }))
    await expect(canvas.getByText('Unresolved conflict · Both modified')).toBeVisible()
  }
}

export const ReadFailed: Story = {
  args: { scenario: 'read-failed' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Unable to load file')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(canvas.getByText('Unresolved conflict · Both modified')).toBeVisible()
  }
}

export const ResolvedLocally: Story = {
  args: { scenario: 'resolved-locally' },
  async play({ canvas }) {
    await expect(canvas.getByText('1 unresolved conflict')).toBeVisible()
    await expect(canvas.getByText('Resolved locally conflict · Both modified')).toBeVisible()
  }
}

export const AllResolved: Story = {
  args: { scenario: 'resolved' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('All conflicts resolved')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Dismiss' }))
    await expect(canvas.queryByText('All conflicts resolved')).not.toBeInTheDocument()
  }
}

export const EmptySnapshot: Story = {
  args: { scenario: 'empty' },
  async play({ canvas }) {
    await expect(canvas.getByText('No conflicts in this snapshot.')).toBeVisible()
    await expect(canvas.getByText('0 unresolved conflicts')).toBeVisible()
  }
}

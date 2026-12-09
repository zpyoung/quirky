import { useEffect, useMemo, useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { GitHistoryItem } from '../../../../../../shared/git-history'
import {
  GitHistoryCommitFiles,
  type GitHistoryCommitFilesState
} from '../sync/git-history-commit-files'
import type { SourceControlPanelModel } from './use-panel-model'

export function CommitScopeFiles({
  commit,
  model
}: {
  commit: GitHistoryItem
  model: SourceControlPanelModel
}) {
  const { loadCommitFiles, openCommitFile, openHistoryCommitDiff, normalizedFilter } = model
  const [state, setState] = useState<GitHistoryCommitFilesState>({ status: 'loading' })
  useEffect(() => {
    let active = true
    void loadCommitFiles(commit).then(
      (entries) => {
        if (active) {
          setState({ status: 'ready', entries })
        }
      },
      (error: unknown) => {
        if (active) {
          setState({
            status: 'error',
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }
    )
    return () => {
      active = false
    }
  }, [commit, loadCommitFiles])
  const visible = useMemo<GitHistoryCommitFilesState>(() => {
    if (state.status !== 'ready' || !normalizedFilter) {
      return state
    }
    return {
      status: 'ready',
      entries: state.entries.filter(
        (entry) =>
          entry.path.toLowerCase().includes(normalizedFilter) ||
          entry.oldPath?.toLowerCase().includes(normalizedFilter)
      )
    }
  }, [normalizedFilter, state])
  if (normalizedFilter && visible.status === 'ready' && visible.entries.length === 0) {
    return (
      <p className="px-3 py-2 text-xs text-muted-foreground">
        {translate(
          'auto.components.right.sidebar.source.control.content.status.1b6caf533d',
          'No matching files'
        )}
      </p>
    )
  }
  return (
    <GitHistoryCommitFiles
      state={visible}
      author={commit.author}
      timestamp={commit.timestamp}
      onOpenFile={(entry, event) => openCommitFile(commit, entry, event)}
      onOpenAll={() => void openHistoryCommitDiff(commit)}
    />
  )
}

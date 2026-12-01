import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { detectLanguage } from '@/lib/language-detect'
import { joinPath } from '@/lib/path'
import { revealTerminalPane } from '@/lib/reveal-terminal-pane'
import {
  activateStructuredAgentSessionById,
  findStructuredAgentSessionTab
} from '@/lib/structured-agent-session-tab-activation'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import { useAppStore } from '@/store'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
import type { IssueRecord, IssueSessionRef } from '../../../../shared/issues/issue-types'

const REVEAL_FRAME_COUNT = 2

function worktreeIdsFor(issue: IssueRecord): string[] {
  const ids: string[] = []
  if (issue.filedBy.kind !== 'human' && issue.filedBy.worktreeId) {
    ids.push(issue.filedBy.worktreeId)
  }
  for (const work of issue.linkedWork) {
    if (work.kind === 'worktree') {
      ids.push(work.worktreeId)
    }
  }
  const active = useAppStore.getState().activeWorktreeId
  if (active) {
    ids.push(active)
  }
  return ids
}

/** Opens an issue's code location in the editor of the first workspace that still exists. */
export function openIssueLocation(issue: IssueRecord): boolean {
  const location = issue.location
  if (!location) {
    return false
  }
  const state = useAppStore.getState()
  for (const worktreeId of worktreeIdsFor(issue)) {
    const worktree = state.getKnownWorktreeById(worktreeId)
    if (!worktree) {
      continue
    }
    const filePath = joinPath(worktree.path, location.path)
    activateAndRevealWorkspace(worktreeId)
    state.openFile({
      filePath,
      relativePath: location.path,
      worktreeId,
      language: detectLanguage(location.path),
      mode: 'edit',
      runtimeEnvironmentId: runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
    })
    if (location.line) {
      const line = location.line
      // Why: the editor mounts asynchronously after the tab opens; reveal once it owns layout.
      let frames = REVEAL_FRAME_COUNT
      const reveal = (): void => {
        frames -= 1
        if (frames > 0) {
          requestAnimationFrame(reveal)
          return
        }
        useAppStore.getState().setPendingEditorReveal({ filePath, line, column: 1, matchLength: 0 })
      }
      requestAnimationFrame(reveal)
    }
    return true
  }
  return false
}

function sessionWorktreeId(session: IssueSessionRef, fallback: string | undefined): string | null {
  return session.worktreeId ?? fallback ?? null
}

/** Returns a focus action while the session's terminal pane or chat tab is still open, else null. */
export function findOpenIssueSession(
  session: IssueSessionRef,
  fallbackWorktreeId: string | undefined
): (() => boolean) | null {
  const worktreeId = sessionWorktreeId(session, fallbackWorktreeId)
  if (!worktreeId) {
    return null
  }
  const state = useAppStore.getState()
  const pane = session.paneKey ? parsePaneKey(session.paneKey) : null
  if (pane && state.tabsByWorktree[worktreeId]?.some((tab) => tab.id === pane.tabId)) {
    return () =>
      revealTerminalPane({
        worktreeId,
        tabId: pane.tabId,
        leafId: pane.leafId,
        executionHostId: null
      })
  }
  const sessionId = session.agentSessionId
  if (
    sessionId &&
    findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
      workspaceId: worktreeId,
      sessionId
    })
  ) {
    return () => {
      activateAndRevealWorkspace(worktreeId)
      return activateStructuredAgentSessionById({ worktreeId, sessionId })
    }
  }
  return null
}

import { useEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/monaco-setup'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getRuntimeGitBlame } from '@/runtime/runtime-git-blame-client'
import type { GitBlameResult } from '../../../../../shared/git-blame-types'
import { commitIndexForHeadLine } from '../../../../../shared/git-blame-range'
import { mapBufferLinesToHead, UNCOMMITTED_LINE } from './blame-line-mapping'
import { focusedLineBlame, publishLineBlame, type LineBlame } from './focused-line-blame'
import { blameHoverMarkdown, formatLineBlameSummary } from './git-blame-presentation'
import { resolveGitBlameTarget, type GitBlameTarget } from './git-blame-target'

const INLINE_GAP = '\u00a0'.repeat(5)
const UNCOMMITTED: LineBlame = { kind: 'uncommitted' }

type Baseline = {
  result: Extract<GitBlameResult, { kind: 'ready' }>
  headLines: string[]
  target: GitBlameTarget
}

function sameTarget(a: GitBlameTarget, b: GitBlameTarget): boolean {
  return (
    a.git.worktreeId === b.git.worktreeId &&
    a.git.worktreePath === b.git.worktreePath &&
    a.git.connectionId === b.git.connectionId &&
    a.folderWorkspaceId === b.folderWorkspaceId &&
    a.relativePath === b.relativePath &&
    a.git.target.kind === b.git.target.kind &&
    (a.git.target.kind !== 'environment' ||
      (b.git.target.kind === 'environment' &&
        a.git.target.environmentId === b.git.target.environmentId))
  )
}

export function useMonacoGitBlame(
  ed: editor.IStandaloneCodeEditor | null,
  fileId: string,
  readOnly: boolean,
  inlineEnabled: boolean
): void {
  const statusEnabled = useAppStore(
    (state) => state.statusBarVisible && state.statusBarItems.includes('git-blame')
  )
  const enabled = !readOnly && (inlineEnabled || statusEnabled)
  const baseline = useRef<Baseline | null>(null)

  useEffect(() => {
    if (!ed || !enabled) {
      baseline.current = null
      return
    }
    const ownerId = ed.getId()
    const decorations = ed.createDecorationsCollection()
    let mapping: { model: editor.ITextModel; version: number; lines: Int32Array | null } | null =
      null
    let generation = 0
    let headWorktreeId: string | null = null
    let typing = false
    const isFront = (state: AppState): boolean =>
      state.activeTabType === 'editor' && state.activeFileId === fileId

    const isActive = (claim = false): boolean => {
      if (!isFront(useAppStore.getState())) {
        return false
      }
      const current = focusedLineBlame.getState()
      if (current?.ownerId === ownerId) {
        return true
      }
      if (ed.hasTextFocus() || (claim && current?.fileId !== fileId)) {
        publishLineBlame({ ownerId, fileId, line: null, git: null })
        return true
      }
      return false
    }
    const release = (): void => {
      if (focusedLineBlame.getState()?.ownerId === ownerId) {
        focusedLineBlame.setState(null, true)
      }
    }
    const update = (): void => {
      if (!isActive()) {
        decorations.clear()
        return
      }
      const model = ed.getModel()
      const position = ed.getPosition()
      const loaded = baseline.current
      let line: LineBlame | null = null
      if (model && position && loaded && !typing) {
        const version = model.getAlternativeVersionId()
        if (mapping?.version !== version || mapping.model !== model) {
          mapping = {
            model,
            version,
            lines: mapBufferLinesToHead(loaded.headLines, model.getLinesContent())
          }
        }
        const headLine = mapping.lines?.[position.lineNumber - 1]
        if (headLine === UNCOMMITTED_LINE) {
          line = UNCOMMITTED
        } else if (headLine !== undefined) {
          const commit =
            loaded.result.commits[commitIndexForHeadLine(loaded.result.ranges, headLine)]
          if (commit) {
            line = { kind: 'commit', commit }
          }
        }
      }
      if (line && position && model && inlineEnabled) {
        const column = model.getLineMaxColumn(position.lineNumber)
        decorations.set([
          {
            range: new monaco.Range(position.lineNumber, column, position.lineNumber, column),
            options: {
              showIfCollapsed: true,
              after: {
                content: INLINE_GAP + formatLineBlameSummary(line),
                inlineClassName: 'quirky-git-blame-inline',
                cursorStops: monaco.editor.InjectedTextCursorStops.Left
              },
              hoverMessage: line.kind === 'commit' ? blameHoverMarkdown(line.commit) : undefined
            }
          }
        ])
      } else {
        decorations.clear()
      }
      publishLineBlame({ ownerId, fileId, line, git: loaded?.target.git ?? null })
    }
    const load = (invalidate = false): void => {
      if (!isActive(true)) {
        return
      }
      const request = ++generation
      const state = useAppStore.getState()
      const file = state.openFiles.find((entry) => entry.id === fileId)
      const target = file && resolveGitBlameTarget(state, file)
      headWorktreeId = target ? (target.git.worktreeId ?? null) : null
      const previous = baseline.current
      const reusable = !!target && !!previous && sameTarget(previous.target, target)
      if (!reusable || invalidate) {
        baseline.current = null
        mapping = null
      }
      update()
      if (!target) {
        return
      }
      const known = reusable && !invalidate ? previous?.result.headOid : undefined
      void getRuntimeGitBlame(
        target.git,
        target.relativePath,
        known,
        target.folderWorkspaceId
      ).then((result) => {
        if (request !== generation) {
          return
        }
        if (result.kind === 'ready') {
          baseline.current = { result, headLines: result.headText.split(/\r\n|\r|\n/), target }
          mapping = null
        } else if (result.kind !== 'unchanged') {
          baseline.current = null
          mapping = null
        }
        update()
      })
    }
    const disposables = [
      ed.onDidFocusEditorText(() => {
        typing = false
        load()
      }),
      ed.onDidChangeCursorPosition((event) => {
        if (
          event.reason === monaco.editor.CursorChangeReason.Explicit ||
          event.source === 'mouse'
        ) {
          typing = false
        }
        update()
      }),
      ed.onDidChangeModelContent((event) => {
        if (event.isUndoing || event.isRedoing) {
          typing = false
        } else if (ed.hasTextFocus()) {
          typing = true
        }
        update()
      })
    ]
    const unsubscribeStore = useAppStore.subscribe((state, before) => {
      if (!isFront(state)) {
        if (isFront(before)) {
          decorations.clear()
          release()
        }
        return
      }
      if (!isFront(before)) {
        typing = false
        load()
      } else if (
        headWorktreeId &&
        state.gitStatusHeadByWorktree[headWorktreeId] !==
          before.gitStatusHeadByWorktree[headWorktreeId]
      ) {
        load(true)
      }
    })
    const unsubscribeOwner = focusedLineBlame.subscribe((current, previous) => {
      if (previous?.ownerId === ownerId && current?.ownerId !== ownerId) {
        decorations.clear()
      }
    })
    load()
    return () => {
      generation++
      unsubscribeStore()
      unsubscribeOwner()
      for (const disposable of disposables) {
        disposable.dispose()
      }
      decorations.clear()
      release()
    }
  }, [ed, enabled, fileId, inlineEnabled])
}

import { useCallback, useEffect, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { TurnChangesFile } from '../../../../../shared/agent-session-journal-v1-items'
import type { TurnRevertTarget } from '../../../../../shared/turn-changes-review'
import { Delta } from '../cards/Card'
import type { CitedPassages } from '../cards/cited-patch-lines'
import { useCitedLine } from '../cards/use-cited-line'
import type { TurnChangesTabSource } from './open-turn-changes-tab'
import { TurnChangesHunk, TurnChangesLines } from './TurnChangesHunk'
import {
  isHunkReverted,
  isWholeFileReverted,
  wholeFileTarget,
  type TurnFilePatch
} from './turn-changes-files'
import {
  loadTurnFilePatch,
  toggleTurnHunk,
  useTurnChangesTabStore,
  type TurnChangesTabView
} from './turn-changes-tab-store'
import { useNearViewport } from './use-near-viewport'

const asLines = (kind: 'context' | 'added' | 'removed', lines: readonly string[]) =>
  lines.map((line) => ({ kind, text: line.replace(/\n$/, '') }))

/** What an overlap left: the chosen change before and after this turn, and the file now. */
function OverlapVersions({
  path,
  view,
  current
}: {
  path: string
  view: TurnChangesTabView
  current: string
}): React.JSX.Element {
  const patch = view.patches.get(path)
  const asked = new Set(
    view.outcome?.targets.flatMap((target) =>
      target.kind === 'hunks' && target.path === path ? target.hunkIds : []
    )
  )
  const hunks = patch?.state === 'ready' ? patch.hunks.filter((hunk) => asked.has(hunk.id)) : []
  const label = 'px-3 py-0.5 text-xs text-muted-foreground'
  return (
    <div
      role="group"
      aria-label={translate('components.chat.turnChanges.versionsOf', 'Versions of {{path}}', {
        path
      })}
      className="border-t border-border"
    >
      {hunks.map((hunk) => (
        <div key={hunk.id}>
          <p className={label}>
            {translate('components.chat.turnChanges.beforeTurn', 'Before this turn')}
          </p>
          <TurnChangesLines lines={asLines('removed', hunk.oldLines)} />
          <p className={label}>
            {translate('components.chat.turnChanges.afterTurn', 'After this turn')}
          </p>
          <TurnChangesLines lines={asLines('context', hunk.newLines)} />
        </div>
      ))}
      <p className={label}>
        {translate('components.chat.turnChanges.inFileNow', 'In the file now')}
      </p>
      <TurnChangesLines lines={asLines('added', current.replace(/\n$/, '').split('\n'))} />
    </div>
  )
}

function Note({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{children}</p>
  )
}

function unavailableWords(reason: 'gone' | 'not-git' | 'failed'): string {
  switch (reason) {
    case 'gone':
      return translate('components.chat.cards.diffGone', 'This diff is no longer available.')
    case 'not-git':
      return translate(
        'components.chat.cards.diffNotGit',
        'This workspace has no git history to diff.'
      )
    case 'failed':
      return translate('components.chat.cards.diffFailed', 'Could not load this diff.')
  }
}

function PatchBody({
  path,
  patch,
  hunksSelectable,
  view,
  reverted,
  cited,
  onToggle,
  onRetry
}: {
  path: string
  patch: TurnFilePatch | undefined
  hunksSelectable: boolean
  view: TurnChangesTabView
  reverted: ReadonlySet<string>
  cited: CitedPassages | null
  onToggle: (hunkId: string, on: boolean) => void
  onRetry: () => void
}): React.JSX.Element {
  const settled = patch !== undefined && patch.state !== 'loading'
  const lines = useMemo(
    () =>
      settled ? (patch.state === 'ready' ? patch.hunks.flatMap((hunk) => hunk.lines) : []) : null,
    [patch, settled]
  )
  const target = useCitedLine(cited, lines)
  if (!patch || patch.state === 'loading') {
    // Why the height: rows that have not read their patch must still push later ones off screen.
    return (
      <div className="min-h-24 border-t border-border px-3 py-2 text-xs text-muted-foreground">
        {translate('components.chat.cards.loadingDiff', 'Loading diff')}
      </div>
    )
  }
  if (patch.state === 'unavailable') {
    return (
      <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
        <span>{unavailableWords(patch.reason)}</span>
        {patch.reason === 'failed' && (
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>
            {translate('components.chat.cards.retry', 'Retry')}
          </Button>
        )}
      </div>
    )
  }
  if (patch.binary) {
    return (
      <Note>
        {translate(
          'components.chat.turnChanges.binary',
          "Binary file. There are no line changes to show, so it can't be reverted by change."
        )}
      </Note>
    )
  }
  return (
    <>
      {patch.hunks.map((hunk) => (
        <TurnChangesHunk
          key={hunk.id}
          path={path}
          hunk={hunk}
          selectable={hunksSelectable}
          selected={view.selected.get(path)?.includes(hunk.id) === true}
          reverted={isHunkReverted(path, hunk.id, reverted)}
          cited={cited}
          target={target}
          onToggle={onToggle}
        />
      ))}
      {patch.truncated && patch.hunks.every((hunk) => hunk.complete) && (
        <Note>
          {translate(
            'components.chat.cards.diffTruncated',
            "This diff is cut short at the host's size limit."
          )}
        </Note>
      )}
      {!patch.truncated && patch.hunks.length === 0 && (
        <Note>{translate('components.chat.turnChanges.noLines', 'No line changes to show.')}</Note>
      )}
    </>
  )
}

/** One file of the turn. Its patch is read when the row nears the screen. */
export function TurnChangesFileSection({
  tabId,
  source,
  file,
  view,
  reverted,
  canRevert,
  cited,
  onRevert
}: {
  tabId: string
  source: TurnChangesTabSource
  file: TurnChangesFile
  view: TurnChangesTabView
  reverted: ReadonlySet<string>
  canRevert: boolean
  /** Lines of this file to bring on screen. */
  cited: CitedPassages | null
  onRevert: (targets: TurnRevertTarget[]) => void
}): React.JSX.Element {
  const { path, status } = file
  const load = useCallback(() => {
    void loadTurnFilePatch(tabId, source, path)
  }, [path, source, tabId])
  // A failed read stays on screen until Retry, so coming into view only starts a first read.
  const loadOnce = useCallback(() => {
    if (!useTurnChangesTabStore.getState().views[tabId]?.patches.has(path)) {
      load()
    }
  }, [load, path, tabId])
  const ref = useNearViewport(loadOnce)
  useEffect(() => {
    if (cited) {
      loadOnce()
    }
  }, [cited, loadOnce])
  const toggle = useCallback(
    (hunkId: string, on: boolean) => toggleTurnHunk(tabId, path, hunkId, on),
    [path, tabId]
  )
  const whole = wholeFileTarget(file)
  const wholeReverted = whole !== null && isWholeFileReverted(file, reverted)
  const reply = view.outcome?.reply
  const overlap = reply?.ok
    ? reply.files.find((entry) => entry.path === path && entry.reason === 'overlap')
    : undefined
  const action =
    status === 'added'
      ? translate('components.chat.turnChanges.deleteFile', 'Delete this file')
      : translate('components.chat.turnChanges.restoreFile', 'Restore this file')
  return (
    <section ref={ref} aria-label={path} className="min-w-0">
      <div className="flex min-w-0 items-center gap-2 px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate font-mono text-chat-code" title={path}>
          {file.oldPath ? `${file.oldPath} → ${path}` : path}
        </h2>
        <span className="shrink-0 text-xs text-muted-foreground">
          {status === 'added' && translate('components.chat.turnChanges.newFile', 'new file')}
          {status === 'deleted' &&
            translate('components.chat.turnChanges.deletedFile', 'deleted file')}
          {status === 'renamed' && translate('components.chat.turnChanges.renamedFile', 'renamed')}
        </span>
        <Delta
          {...(file.added !== undefined ? { added: file.added } : {})}
          {...(file.removed !== undefined ? { removed: file.removed } : {})}
        />
        {wholeReverted && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {status === 'added'
              ? translate('components.chat.turnChanges.fileDeleted', 'Deleted')
              : translate('components.chat.turnChanges.fileRestored', 'Restored')}
          </span>
        )}
        {canRevert && whole && !wholeReverted && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={view.running}
            aria-label={`${action}: ${path}`}
            onClick={() => onRevert([whole])}
          >
            {action}
          </Button>
        )}
      </div>
      {status === 'added' && (
        <p className="px-3 pb-2 text-xs text-muted-foreground">
          {translate(
            'components.chat.turnChanges.createdNote',
            'Created during this turn. Select all never includes it.'
          )}
        </p>
      )}
      <PatchBody
        path={path}
        patch={view.patches.get(path)}
        hunksSelectable={canRevert && status === 'modified'}
        view={view}
        reverted={reverted}
        cited={cited}
        onToggle={toggle}
        onRetry={load}
      />
      {overlap?.current !== undefined && (
        <OverlapVersions path={path} view={view} current={overlap.current} />
      )}
    </section>
  )
}

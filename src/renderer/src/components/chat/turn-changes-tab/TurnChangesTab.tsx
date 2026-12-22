import { useCallback, useEffect, useMemo } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { activateStructuredAgentSessionById } from '@/lib/structured-agent-session-tab-activation'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { useAppStore } from '@/store'
import { AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import type { AgentJournalTurnChangesItem } from '../../../../../shared/agent-session-journal-v1-items'
import {
  readTurnChangesReview,
  type TurnRevertTarget
} from '../../../../../shared/turn-changes-review'
import '../chat-view.css'
import type { TurnChangesTabSource } from './open-turn-changes-tab'
import { TurnChangesFileSection } from './TurnChangesFileSection'
import { TurnChangesResult } from './TurnChangesResult'
import {
  revertedProgress,
  selectAllState,
  selectionTargets,
  targetsFitOneRevert
} from './turn-changes-files'
import {
  clearTurnSelection,
  EMPTY_TURN_CHANGES_TAB_VIEW,
  loadTurnFilePatch,
  revertTurnChanges,
  selectAllTurnChanges,
  useTurnChangesTabStore
} from './turn-changes-tab-store'
import {
  allRevertedWords,
  progressWords,
  selectionWords,
  viewOnlyWords,
  writerWords,
  type TurnViewOnly
} from './turn-changes-wording'
import { useTurnChangesItem } from './use-turn-changes-item'

type TurnChangesTabProps = {
  tabId: string
  title: string
  worktreeId: string
  source: TurnChangesTabSource
}

const NO_FILES: AgentJournalTurnChangesItem['files'] = []

function Message({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="flex items-center gap-2 text-sm text-muted-foreground">{children}</div>
}

function BackToChat({
  worktreeId,
  source
}: Pick<TurnChangesTabProps, 'worktreeId' | 'source'>): React.JSX.Element | null {
  const { sessionId, target } = source
  const chatOpen = useAppStore(
    (state) =>
      state.unifiedTabsByWorktree[worktreeId]?.some(
        (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
      ) === true
  )
  if (!chatOpen) {
    return null
  }
  return (
    <div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => activateStructuredAgentSessionById({ worktreeId, sessionId, target })}
      >
        {translate('components.chat.turnChanges.backToChat', 'Back to chat')}
      </Button>
    </div>
  )
}

/** What changed during one turn, with the changes the user picks sent back to the host to revert. */
export function TurnChangesTab({
  tabId,
  title,
  worktreeId,
  source
}: TurnChangesTabProps): React.JSX.Element {
  const { item, fence, retry } = useTurnChangesItem(source)
  const view = useTurnChangesTabStore((state) => state.views[tabId]) ?? EMPTY_TURN_CHANGES_TAB_VIEW
  const capability = useStructuredAgentSessionHostCapabilityState(
    source.target,
    AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY
  )
  const body = item.status === 'ready' ? item.body : null
  const files = body?.files ?? NO_FILES
  const review = body ? readTurnChangesReview(body.review) : undefined
  const reverted = useMemo(
    () => new Set([...(review?.reverted ?? []), ...view.done]),
    [review?.reverted, view.done]
  )
  const viewOnly: TurnViewOnly | undefined = !body
    ? undefined
    : capability === 'unsupported'
      ? 'old-host'
      : !review
        ? 'no-review'
        : review.viewOnly
  const canRevert = body !== null && !viewOnly && capability === 'supported'
  const patchesGone = [...view.patches.values()].some(
    (patch) => patch.state === 'unavailable' && patch.reason === 'gone'
  )
  const somethingReverted = reverted.size > 0

  // Saying how much is reverted takes every patch, not only those scrolled to.
  useEffect(() => {
    if (!somethingReverted) {
      return
    }
    const read = useTurnChangesTabStore.getState().views[tabId]?.patches
    for (const file of files) {
      if (file.status === 'modified' && !read?.has(file.path)) {
        void loadTurnFilePatch(tabId, source, file.path)
      }
    }
  }, [files, somethingReverted, source, tabId])

  const revert = useCallback(
    (targets: TurnRevertTarget[]) => {
      void revertTurnChanges(tabId, source, targets, fence)
    },
    [fence, source, tabId]
  )

  const progress = somethingReverted ? revertedProgress(files, view.patches, reverted) : null
  const allReverted = progress?.everything === true
  const selectAll = selectAllState(files, view.patches, view.selected, reverted)
  const targets = selectionTargets(view.selected, reverted)
  const count = targets.reduce(
    (sum, target) => sum + (target.kind === 'hunks' ? target.hunkIds.length : 0),
    0
  )
  const fits = targetsFitOneRevert(targets)
  const writers = review ? writerWords(review.otherWriters) : null
  const gone = item.status === 'gone' || patchesGone

  const subtitle =
    !body || gone || allReverted
      ? null
      : viewOnly
        ? viewOnlyWords(viewOnly, review?.commandRan === true)
        : progress && progress.reverted > 0
          ? progressWords(progress.reverted, progress.total)
          : canRevert && files.length > 0
            ? selectionWords(count, review?.commandRan === true)
            : null

  const showActions = canRevert && !gone && !allReverted && files.length > 0
  const section = (file: AgentJournalTurnChangesItem['files'][number]) => (
    <TurnChangesFileSection
      key={file.path}
      tabId={tabId}
      source={source}
      file={file}
      view={view}
      reverted={reverted}
      canRevert={canRevert}
      onRevert={revert}
    />
  )
  const changed = files.filter((file) => file.status !== 'added')
  const created = files.filter((file) => file.status === 'added')
  const card = 'overflow-hidden rounded-lg border border-border bg-card text-card-foreground'

  return (
    <div className="h-full min-h-0 overflow-auto bg-background scrollbar-sleek">
      <div className="mx-auto flex max-w-4xl flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1">
            <h1 className="text-sm font-semibold">{title}</h1>
            {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          {showActions && (
            <div className="flex shrink-0 gap-2">
              {selectAll.hasModified && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={view.loadingAll || view.running}
                  onClick={() => {
                    if (selectAll.allSelected) {
                      clearTurnSelection(tabId)
                      return
                    }
                    const modified = files.filter((file) => file.status === 'modified')
                    void selectAllTurnChanges(
                      tabId,
                      source,
                      modified.map((file) => file.path),
                      reverted
                    )
                  }}
                >
                  {view.loadingAll && <Loader2 className="size-3.5 animate-spin" />}
                  {view.loadingAll
                    ? translate('components.chat.turnChanges.loadingAll', 'Loading all changes')
                    : selectAll.allSelected
                      ? translate('components.chat.turnChanges.clearSelection', 'Clear selection')
                      : selectAll.total === null
                        ? translate(
                            'components.chat.turnChanges.selectAllUncounted',
                            'Select all changes'
                          )
                        : selectAll.total === 1
                          ? translate(
                              'components.chat.turnChanges.selectAllOne',
                              'Select all 1 change'
                            )
                          : translate(
                              'components.chat.turnChanges.selectAllMany',
                              'Select all {{count}} changes',
                              { count: selectAll.total }
                            )}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                disabled={count === 0 || view.running || !fits}
                onClick={() => revert(targets)}
              >
                {view.running
                  ? translate('components.chat.turnChanges.reverting', 'Reverting…')
                  : count === 0
                    ? translate('components.chat.turnChanges.revertSelected', 'Revert selected')
                    : translate(
                        'components.chat.turnChanges.revertSelectedCount',
                        'Revert selected ({{count}})',
                        { count }
                      )}
              </Button>
            </div>
          )}
        </div>

        {showActions && !fits && (
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.chat.turnChanges.tooMany',
              'Too many changes to revert at once. Select fewer.'
            )}
          </p>
        )}
        {writers && !gone && (
          <p className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-sm text-status-warning-foreground">
            {writers}
          </p>
        )}

        <div aria-live="polite">
          {view.loadingAll && (
            <p className="sr-only">
              {translate('components.chat.turnChanges.loadingAll', 'Loading all changes')}
            </p>
          )}
          {allReverted && progress ? (
            <p className="text-sm">{allRevertedWords(progress.total)}</p>
          ) : (
            view.outcome && <TurnChangesResult outcome={view.outcome} />
          )}
        </div>

        {item.status === 'loading' && (
          <Message>
            <Loader2 className="size-4 animate-spin" />
            {translate('components.chat.turnChanges.loading', 'Loading changes')}
          </Message>
        )}
        {item.status === 'failed' && (
          <Message>
            {translate('components.chat.turnChanges.loadFailed', "Couldn't load these changes.")}
            <Button type="button" variant="outline" size="xs" onClick={retry}>
              {translate('components.chat.cards.retry', 'Retry')}
            </Button>
          </Message>
        )}
        {gone && (
          <Message>
            {translate(
              'components.chat.turnChanges.gone',
              'These changes are no longer available. Quirky keeps them for a limited time.'
            )}
          </Message>
        )}
        {body && !gone && files.length === 0 && (
          <Message>
            {translate(
              'components.chat.turnChanges.empty',
              "No files changed outside Pi's own edits."
            )}
          </Message>
        )}
        {!gone && !allReverted && (
          <>
            {changed.length > 0 && (
              <div className={`${card} divide-y divide-border`}>{changed.map(section)}</div>
            )}
            {created.map((file) => (
              <div key={file.path} className={card}>
                {section(file)}
              </div>
            ))}
          </>
        )}
        <BackToChat worktreeId={worktreeId} source={source} />
      </div>
    </div>
  )
}

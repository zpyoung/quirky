import { useCallback, useMemo, useState } from 'react'
import { BehaviorReviewPanel } from '@/components/behavior-review/BehaviorReviewPanel'
import type { BehaviorSourceReader } from '@/components/behavior-review/BehaviorSourceExcerpt'
import { useBehaviorReview } from '@/components/behavior-review/use-behavior-review'
import { translate } from '@/i18n/i18n'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapability
} from '@/runtime/structured-agent-session-host-capability'
import {
  readTurnBehavior,
  readTurnSource,
  type ShownTurn
} from '@/runtime/structured-agent-session-turn-behavior-client'
import { AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import type { AgentJournalTurnChangesItem } from '../../../../../shared/agent-session-journal-v1-items'
import type {
  BehaviorChange,
  BehaviorPassage
} from '../../../../../shared/behavior-review/behavior-review'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { TurnChangesReview } from '../../../../../shared/turn-changes-review'
import type { CitedPassages } from './cited-patch-lines'

type OpenFile = (path: string, line?: number) => void

function passagesOf({ before, after }: BehaviorChange): BehaviorPassage[] {
  return [...(after?.passages ?? []), ...(before?.passages ?? [])]
}

function notesFor(
  body: AgentJournalTurnChangesItem,
  review: TurnChangesReview | undefined
): string[] {
  return [
    body.source === 'git-tree'
      ? translate(
          'components.behaviorReview.turn.attribution',
          'This is what changed during the turn. It doesn’t show who made each change.'
        )
      : translate(
          'components.behaviorReview.turn.namedOnly',
          'Only files that edit tools named are included. This doesn’t show who made each change.'
        ),
    ...(review && review.reverted.length > 0
      ? [
          translate(
            'components.behaviorReview.turn.someReverted',
            'Some changes from this turn were reverted.'
          )
        ]
      : [])
  ]
}

/**
 * What one turn's changes do to the code's behavior, above or below the files they are in. Nothing
 * is drawn against an older host or without an analyzer.
 */
export function TurnBehaviorReview({
  target,
  sessionId,
  body,
  review,
  automatic,
  canShowDiffs,
  onShowInDiff,
  onOpenFile,
  isReverted,
  className
}: {
  target: RuntimeClientTarget
  sessionId: string
  body: AgentJournalTurnChangesItem
  review: TurnChangesReview | undefined
  /** Whether to compare without being asked, which costs the host an index of both snapshots. */
  automatic: boolean
  canShowDiffs: boolean
  /** Brings lines on screen in the diff of one of the turn's files, which has no focus to take. */
  onShowInDiff: (cited: CitedPassages) => void
  onOpenFile: OpenFile | undefined
  isReverted: (passages: readonly BehaviorPassage[]) => boolean
  className?: string
}): React.JSX.Element | null {
  const { turnId, source, fromTree, toTree, files } = body
  const supported = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_TURN_BEHAVIOR_RUNTIME_CAPABILITY
  )
  const pair = useMemo(
    () => (source === 'git-tree' && fromTree && toTree ? { fromTree, toTree } : null),
    [fromTree, source, toTree]
  )
  const turn = useMemo<ShownTurn>(
    () => ({ target, sessionId, turnId, pair }),
    [pair, sessionId, target, turnId]
  )
  const asks = supported && files.length > 0 && review?.viewOnly !== 'expired'
  const { state, check } = useBehaviorReview({
    key: asks
      ? JSON.stringify([
          structuredAgentSessionHostKey(target),
          sessionId,
          turnId,
          pair,
          pair ? null : files
        ])
      : null,
    read: useCallback((start) => readTurnBehavior(turn, start), [turn]),
    automatic
  })
  const [shown, setShown] = useState<{
    id: string
    passage: BehaviorPassage
    inDiff: boolean
  } | null>(null)
  const readSource = useCallback<BehaviorSourceReader>(
    (passage) => readTurnSource(turn, passage),
    [turn]
  )
  /** The file whose diff holds a passage; a renamed file's old lines are under its new name. */
  const diffOf = (passage: BehaviorPassage): string | undefined =>
    files.find(
      ({ path, oldPath }) => passage.path === ((passage.side === 'before' && oldPath) || path)
    )?.path
  const showChange = (change: BehaviorChange): void => {
    const passages = passagesOf(change)
    const inDiff = canShowDiffs ? passages.find((passage) => diffOf(passage)) : undefined
    const path = inDiff && diffOf(inDiff)
    const passage = inDiff ?? passages[0]
    if (!passage) {
      return
    }
    if (path) {
      setShown({ id: change.id, passage, inDiff: true })
      onShowInDiff({
        path,
        passages: passages.filter((one) => diffOf(one) === path),
        onMissing: () =>
          setShown((now) => (now?.id === change.id ? { ...now, inDiff: false } : now))
      })
    } else if (pair) {
      setShown({ id: change.id, passage, inDiff: false })
    } else {
      onOpenFile?.(passage.path, passage.line)
    }
  }
  return (
    <>
      <BehaviorReviewPanel
        state={state}
        onCheck={check}
        notes={notesFor(body, review)}
        {...(pair || onOpenFile ? { onShowChange: showChange } : {})}
        {...(onOpenFile ? { onOpenTest: ({ path }) => onOpenFile(path) } : {})}
        isReverted={(change) => isReverted(passagesOf(change).filter((one) => diffOf(one)))}
        shownId={shown?.id ?? null}
        excerpt={shown && !shown.inDiff ? { passage: shown.passage, read: readSource } : null}
        {...(className === undefined ? {} : { className })}
      />
      <p aria-live="polite" className="sr-only">
        {shown &&
          translate('components.behaviorReview.panel.showing', 'Showing {{path}}, line {{line}}', {
            path: shown.passage.path,
            line: shown.passage.line
          })}
      </p>
    </>
  )
}

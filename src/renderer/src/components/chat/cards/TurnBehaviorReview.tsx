import { useCallback, useMemo } from 'react'
import { BehaviorReviewPanel } from '@/components/behavior-review/BehaviorReviewPanel'
import type { BehaviorSourceReader } from '@/components/behavior-review/BehaviorSourceExcerpt'
import { fileHolding, passagesOf } from '@/components/behavior-review/behavior-passages'
import { ShownPassageAnnouncement } from '@/components/behavior-review/ShownPassageAnnouncement'
import { useBehaviorReview } from '@/components/behavior-review/use-behavior-review'
import { useShownBehaviorChange } from '@/components/behavior-review/use-shown-behavior-change'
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
import type { BehaviorPassage } from '../../../../../shared/behavior-review/behavior-review'
import { turnTreesOf } from '../../../../../shared/behavior-review/turn-behavior-answer'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  hasRevertedChanges,
  listsTurnFiles,
  type TurnChangesReview
} from '../../../../../shared/turn-changes-review'
import type { CitedPassages } from './cited-patch-lines'

type OpenFile = (path: string, line?: number) => void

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
    ...(review && hasRevertedChanges(review)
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
  const pair = useMemo(() => turnTreesOf({ source, fromTree, toTree }), [fromTree, source, toTree])
  const turn = useMemo<ShownTurn>(
    () => ({ target, sessionId, turnId, pair }),
    [pair, sessionId, target, turnId]
  )
  const asks = supported && listsTurnFiles({ files, review }) && review?.viewOnly !== 'expired'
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
    read: useCallback((ask) => readTurnBehavior(turn, ask), [turn]),
    automatic
  })
  const { shown, showChange } = useShownBehaviorChange({
    files: canShowDiffs ? files : [],
    onShowInDiff,
    ...(pair || !onOpenFile ? {} : { onOpenFile })
  })
  const readSource = useCallback<BehaviorSourceReader>(
    (passage) => readTurnSource(turn, passage),
    [turn]
  )
  return (
    <>
      <BehaviorReviewPanel
        target={target}
        state={state}
        onCheck={check}
        notes={notesFor(body, review)}
        {...(pair || onOpenFile ? { onShowChange: showChange } : {})}
        {...(onOpenFile ? { onOpenTest: ({ path }) => onOpenFile(path) } : {})}
        isReverted={(change) =>
          isReverted(passagesOf(change).filter((one) => fileHolding(files, one)))
        }
        shownId={shown?.id ?? null}
        excerpt={shown && !shown.inDiff ? { passage: shown.passage, read: readSource } : null}
        {...(className === undefined ? {} : { className })}
      />
      <ShownPassageAnnouncement passage={shown?.passage} />
    </>
  )
}

import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { LOOPS_TRADEOFFS_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import type {
  LoopCheckpointList,
  LoopComparedResult,
  LoopResultComparison
} from '../../../../shared/fork-loops/loop-checkpoint'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import type { LoopHost } from '../loop-host'
import { loopHostApi } from '../loop-host-api'
import { LoopReadSection } from './LoopReadSection'
import { LoopRestoreDialog } from './LoopRestoreDialog'
import { ClearChoiceButton, LoopResultRow, type LoopResultActions } from './LoopResultRow'
import { questionText, resultsTooOldText } from './loop-result-text'

/** The preferred result first, then what else is worth having, then what is out. */
function groupedResults({ results, selection }: LoopResultComparison): {
  open: LoopComparedResult[]
  excluded: LoopComparedResult[]
} {
  const preferred = selection.kind === 'selected' ? selection.checkpoint : null
  const isPreferred = ({ checkpoint }: LoopComparedResult): boolean => checkpoint === preferred
  const isOpen = (result: LoopComparedResult): boolean =>
    result.standing === 'frontier' || (result.standing === 'inconclusive' && result.selectable)
  const others = results.filter((result) => !isPreferred(result))
  return {
    open: [...results.filter(isPreferred), ...others.filter(isOpen)],
    excluded: others.filter((result) => !isOpen(result))
  }
}

function ComparedResults({
  list,
  comparison,
  adaptive,
  actions
}: {
  list: LoopCheckpointList
  comparison: LoopResultComparison
  adaptive: AdaptiveLoopConfig
  actions: LoopResultActions
}): React.JSX.Element {
  if (comparison.results.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {translate('fork.loops.adaptive.results.empty', 'No result has been measured yet.')}
      </p>
    )
  }
  const { selection } = comparison
  const { open, excluded } = groupedResults(comparison)
  const question = questionText(selection)
  const rows = (results: readonly LoopComparedResult[]): React.JSX.Element => (
    <ul className="space-y-2">
      {results.map((result) => (
        <LoopResultRow
          key={result.checkpoint}
          result={result}
          view={list.checkpoints.find(
            ({ reference }) => reference.checkpoint === result.checkpoint
          )}
          comparison={comparison}
          adaptive={adaptive}
          actions={actions}
        />
      ))}
    </ul>
  )
  return (
    <>
      {question === null ? null : (
        <div className="space-y-1 text-xs">
          <p>{question}</p>
          {selection.kind === 'ask' && selection.options.length > 0 ? (
            <p className="text-muted-foreground">
              {translate(
                'fork.loops.adaptive.results.askExpires',
                "Files of results you don't choose are kept for 30 days after the loop ends."
              )}
            </p>
          ) : null}
          {selection.kind === 'ask' && selection.reason === 'choice_no_longer_valid' ? (
            <ClearChoiceButton {...actions} />
          ) : null}
        </div>
      )}
      {open.length === 0 ? null : rows(open)}
      {excluded.length === 0 ? null : (
        <Collapsible>
          <CollapsibleTrigger variant="row" className="py-1 text-xs">
            {translate('fork.loops.adaptive.results.excluded', 'Not in the running')}
            <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1">{rows(excluded)}</CollapsibleContent>
        </Collapsible>
      )}
    </>
  )
}

/** Compares the results of a loop that measures several numbers, and records which one is preferred. */
export function LoopResults({
  loop,
  adaptive,
  host,
  capabilities
}: {
  loop: LoopSnapshot
  adaptive: AdaptiveLoopConfig
  host: LoopHost
  capabilities: readonly string[] | null
}): React.JSX.Element | null {
  const [changes, setChanges] = useState(0)
  const [restoring, setRestoring] = useState<number | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { blocked, target } = host
  const { id, objective, recentIterations, resultQuestion, state } = loop

  if (capabilities === null) {
    return null
  }
  if (!capabilities.includes(LOOPS_TRADEOFFS_RUNTIME_CAPABILITY)) {
    return <p className="text-xs text-muted-foreground">{resultsTooOldText()}</p>
  }

  const choose = async (checkpoint: number | null): Promise<void> => {
    if (!target) {
      return
    }
    setSending(true)
    setError(null)
    try {
      await loopHostApi(target).chooseCheckpoint(id, checkpoint)
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : translate('fork.loops.rail.actionFailed', 'That did not go through. Try again.')
      )
    } finally {
      setSending(false)
      // also after a refusal, which means that the results on screen are old
      setChanges((count) => count + 1)
    }
  }
  const canRestore = state === 'paused' || state === 'completed' || state === 'stopped'
  const actions: LoopResultActions = {
    busy: sending || blocked !== null || target === null,
    restoreBlocked: canRestore
      ? null
      : translate('fork.loops.adaptive.results.pauseFirst', 'Pause the loop first.'),
    onChoose: (checkpoint) => void choose(checkpoint),
    onPreview: setRestoring
  }
  return (
    <>
      <LoopReadSection
        title={translate('fork.loops.adaptive.results.title', 'Results')}
        host={host}
        // an answered question must not close the section it was answered in
        defaultOpen={resultQuestion !== undefined || changes > 0}
        version={[
          id,
          state,
          loop.iterationsCompleted,
          recentIterations.length,
          objective?.revision ?? '',
          objective?.decision?.at ?? '',
          loop.revisions?.config ?? '',
          resultQuestion?.reason ?? '',
          changes
        ].join(':')}
        read={(api) => api.checkpoints(id)}
      >
        {(list) => (
          <>
            {error === null ? null : (
              <p role="alert" className="text-xs break-words text-destructive">
                {error}
              </p>
            )}
            {list.comparison ? (
              <ComparedResults
                list={list}
                comparison={list.comparison}
                adaptive={adaptive}
                actions={actions}
              />
            ) : null}
          </>
        )}
      </LoopReadSection>
      {restoring === null ? null : (
        <LoopRestoreDialog
          loopId={id}
          checkpoint={restoring}
          host={host}
          onRestored={() => setChanges((count) => count + 1)}
          onClose={() => setRestoring(null)}
        />
      )}
    </>
  )
}

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { shownAgentQuestion } from '../../../shared/fork-loops/adaptive-iteration-detail'
import { adaptiveIterationResult } from '../../../shared/fork-loops/adaptive-iteration-result'
import {
  ADAPTIVE_TREND_LIMIT,
  adaptiveLoopView,
  currentDecisionResult,
  hasUnknownGoal
} from '../../../shared/fork-loops/adaptive-loop-view'
import { LOOPS_RECOVERY_RUNTIME_CAPABILITY } from '../../../shared/fork-loops/capability'
import {
  loopActionAvailability,
  type LoopActionId
} from '../../../shared/fork-loops/loop-action-availability'
import type { IterationSummary, LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import { useLoopHostCapabilities } from './adaptive/adaptive-host-support'
import { unknownGoalText } from './adaptive/adaptive-status-labels'
import { AdaptiveGoalPanel } from './adaptive/AdaptiveGoalPanel'
import { loopNamesAgents } from './adaptive/loop-agent-names'
import { LoopDecisionCard, LoopDecisionResult } from './adaptive/LoopDecisionCard'
import { useGoalClock } from './adaptive/use-goal-clock'
import { useLoopHostRead } from './adaptive/use-loop-host-read'
import { LoopEditForm } from './LoopEditForm'
import { LoopHostNotice } from './LoopHostNotice'
import { LoopIterationDetail } from './LoopIterationDetail'
import { LoopQueueEditor } from './LoopQueueEditor'
import { LoopRailActions, LoopResumeAction } from './LoopRailActions'
import type { LoopHost } from './loop-host'
import { runLoopAction, withRevision, type LoopHostApi } from './loop-host-api'
import {
  IterationRow,
  LastCheck,
  LoopMeters,
  loopPill,
  PILL_BASE,
  phaseLabel,
  presetSummary,
  SECTION_HEADING,
  skippedTicksLabel,
  unverifiableHint
} from './loop-rail-parts'
import { usePaneLoop } from './use-pane-loop'

export type LoopRailPlacement = 'side' | 'bottom'

type PanelMode = 'steer' | 'edit' | 'stop' | null

const RAIL_BASE =
  'scrollbar-sleek flex flex-col gap-3 overflow-y-auto bg-background p-3 text-sm text-foreground'
const RAIL_PLACEMENT: Record<LoopRailPlacement, string> = {
  side: 'absolute inset-y-0 right-0 w-80 border-l border-border',
  bottom: 'absolute inset-x-0 bottom-0 h-72 border-t border-border'
}

function LoopRailPanel({
  loop,
  host,
  placement
}: {
  loop: LoopSnapshot
  host: LoopHost
  placement: LoopRailPlacement
}): React.JSX.Element {
  const [mode, setMode] = useState<PanelMode>(null)
  const [steerText, setSteerText] = useState('')
  const [openIteration, setOpenIteration] = useState<Pick<
    IterationSummary,
    'n' | 'attempt'
  > | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (call: (api: LoopHostApi) => Promise<LoopSnapshot>): Promise<boolean> => {
    setSending(true)
    setError(null)
    try {
      await runLoopAction(host.target, call)
      setMode(null)
      return true
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : translate('fork.loops.rail.actionFailed', 'That did not go through. Try again.')
      )
      return false
    } finally {
      setSending(false)
    }
  }

  const sendSteer = async (text: string): Promise<void> => {
    if (await run((api) => api.steer(loop.id, text))) {
      setSteerText('')
    }
  }

  const blocked = host.blocked !== null
  const busy = sending || blocked
  const ended = loop.state === 'completed' || loop.state === 'stopped'
  const canResume = loop.state === 'paused'
  const iterations = loop.recentIterations.toReversed()
  const capabilities = useLoopHostCapabilities(host.target)
  const now = useGoalClock(loop.objective?.decision?.explanation.nextObservationAt)
  const pill = loopPill(loop, now)
  const { adaptive } = loop.config
  const view = adaptiveLoopView(loop, now)
  const revision = loop.objective?.revision
  const { data: iterationDetails } = useLoopHostRead(
    host,
    view && revision !== undefined && iterations.length > 0
      ? `${loop.id}:${revision}:${loop.objective?.decision?.at ?? ''}:${iterations[0].n}.${iterations[0].attempt}`
      : null,
    (api) => api.iterations(loop.id, { limit: ADAPTIVE_TREND_LIMIT })
  )
  const availability = (action: LoopActionId): ReturnType<typeof loopActionAvailability> =>
    loopActionAvailability(action, { loop, capabilities, contact: blocked ? 'lost' : 'live' })
  const skippedTicks = skippedTicksLabel(loop)
  const hint = unverifiableHint(loop)
  const recentIteration =
    openIteration === null
      ? undefined
      : loop.recentIterations.find(
          (iteration) =>
            iteration.n === openIteration.n && iteration.attempt === openIteration.attempt
        )
  // only the attempts of a goal reach further back than the loop's own list
  const detailIteration = view ? openIteration : recentIteration
  const resume = (addIterations?: number): void =>
    void run((api) =>
      api.resume(
        loop.id,
        ...withRevision(
          loop.revisions,
          'action',
          capabilities,
          addIterations === undefined ? undefined : { addIterations }
        )
      )
    )
  const stop = (when: 'after-iteration' | 'now'): void =>
    void run((api) =>
      api.stop(
        loop.id,
        when,
        ...withRevision(
          adaptive && loop.revisions,
          'action',
          capabilities,
          undefined,
          LOOPS_RECOVERY_RUNTIME_CAPABILITY
        )
      )
    )
  const pending = loop.ownerDecisions?.pending
  const last = currentDecisionResult(loop)
  const decision = pending ? (
    <LoopDecisionCard
      key={pending.id}
      decision={pending}
      approve={availability('approve-decision')}
      decline={availability('decline-decision')}
      sending={sending}
      onAnswer={(answer) =>
        void run((api) => api.decide({ loopId: loop.id, decisionId: pending.id, answer }))
      }
    />
  ) : last && canResume ? (
    <LoopDecisionResult decision={last} />
  ) : null

  return (
    <aside
      data-placement={placement}
      aria-label={translate('fork.loops.rail.label', 'Loop')}
      className={cn(RAIL_BASE, RAIL_PLACEMENT[placement])}
    >
      <header className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h2 className="min-w-0 truncate text-sm font-semibold" title={loop.name}>
            {loop.name}
          </h2>
          <span className={cn(PILL_BASE, pill.tone)}>{pill.label}</span>
        </div>
        <p className="truncate text-xs text-muted-foreground">{presetSummary(loop)}</p>
        {skippedTicks ? <p className="text-xs text-muted-foreground">{skippedTicks}</p> : null}
        {hint ? <p className="text-xs text-status-warning-foreground">{hint}</p> : null}
        {loop.currentIteration ? (
          <p className="text-xs text-muted-foreground">{phaseLabel(loop.currentIteration.phase)}</p>
        ) : null}
        {hasUnknownGoal(loop) ? (
          <p className="text-xs text-status-warning-foreground">{unknownGoalText()}</p>
        ) : null}
        <LoopHostNotice host={host} />
      </header>

      {placement === 'bottom' ? decision : null}

      <LoopMeters loop={loop} />

      {adaptive && view ? (
        <AdaptiveGoalPanel
          loop={loop}
          adaptive={adaptive}
          view={view}
          iterations={iterationDetails}
          host={host}
          capabilities={capabilities}
          busy={busy}
          onAccept={(params) => void run((api) => api.acceptUnmeasured(params))}
          onOpenIteration={setOpenIteration}
        />
      ) : null}

      {placement === 'side' ? decision : null}

      {loop.pendingQuestion ? (
        <section className="space-y-2 rounded-md border border-status-warning-border bg-status-warning-background p-2 text-status-warning-foreground">
          <h3 className={SECTION_HEADING}>
            {loop.pendingQuestion.kind === 'decide'
              ? translate('fork.loops.rail.question.decide', 'Decision needed')
              : translate('fork.loops.rail.question.blocked', 'Blocked')}
          </h3>
          <p className="text-xs break-words whitespace-pre-wrap">
            {shownAgentQuestion(loop.config, loop.pendingQuestion.text)}
          </p>
          {canResume ? (
            <LoopResumeAction
              loop={loop}
              busy={busy}
              availability={availability}
              onResume={resume}
            />
          ) : null}
        </section>
      ) : null}

      {adaptive ? <LastCheck loop={loop} capabilities={capabilities} /> : null}

      {ended ? null : (
        <LoopRailActions
          loop={loop}
          busy={busy}
          blocked={blocked}
          availability={availability}
          onResume={resume}
          onPause={() => void run((api) => api.pause(loop.id, 'after-iteration'))}
          onOpen={setMode}
        />
      )}

      {mode === 'stop' ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {translate('fork.loops.rail.stop.prompt', 'Stop the loop')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => stop('after-iteration')}
            >
              {translate('fork.loops.rail.stop.afterIteration', 'After this iteration')}
            </Button>
            <Button variant="destructive" size="sm" disabled={busy} onClick={() => stop('now')}>
              {translate('fork.loops.rail.stop.now', 'Now')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setMode(null)}>
              {translate('fork.loops.rail.action.cancel', 'Cancel')}
            </Button>
          </div>
        </div>
      ) : null}

      {mode === 'steer' ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            const text = steerText.trim()
            if (text) {
              void sendSteer(text)
            }
          }}
        >
          <Textarea
            aria-label={translate('fork.loops.rail.steer.label', 'Steering note')}
            placeholder={translate(
              'fork.loops.rail.steer.placeholder',
              'Guidance for the next iteration'
            )}
            value={steerText}
            onChange={(event) => setSteerText(event.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || steerText.trim() === ''}>
              {translate('fork.loops.rail.steer.send', 'Send')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setMode(null)}>
              {translate('fork.loops.rail.action.cancel', 'Cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      {mode === 'edit' ? (
        <LoopEditForm
          loop={loop}
          target={host.target}
          busy={busy}
          onSave={(patchOver) =>
            void run(async (api) => {
              // another desktop may have edited the loop since this window last heard of it
              const live = await api.get(loop.id)
              return api.edit(
                loop.id,
                patchOver(live),
                ...withRevision(live.revisions, 'config', capabilities)
              )
            })
          }
          onCancel={() => setMode(null)}
        />
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <LoopQueueEditor loop={loop} host={host} />

      {detailIteration ? (
        <LoopIterationDetail
          key={`${detailIteration.n}:${detailIteration.attempt}`}
          loopId={loop.id}
          host={host}
          iteration={detailIteration}
          recent={recentIteration}
          namesAgents={loopNamesAgents(loop, capabilities)}
          adaptive={view ? adaptive : undefined}
          goalRevision={revision}
          onBack={() => setOpenIteration(null)}
        />
      ) : (
        <section className="min-h-0 space-y-1">
          <h3 className={SECTION_HEADING}>
            {translate('fork.loops.rail.iterations.title', 'Iterations')}
          </h3>
          {iterations.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {translate('fork.loops.rail.iterations.empty', 'No iterations finished yet')}
            </p>
          ) : (
            <ul className="space-y-0.5">
              {iterations.map((iteration) => (
                <li key={`${iteration.n}:${iteration.attempt}`}>
                  <IterationRow
                    iteration={iteration}
                    result={
                      adaptive && view
                        ? adaptiveIterationResult(
                            adaptive.objective,
                            iterationDetails?.find(
                              ({ n, attempt }) => n === iteration.n && attempt === iteration.attempt
                            )?.adaptive
                          )
                        : undefined
                    }
                    onOpen={() => setOpenIteration({ n: iteration.n, attempt: iteration.attempt })}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {adaptive ? null : <LastCheck loop={loop} capabilities={capabilities} />}
    </aside>
  )
}

/**
 * Control rail for the loop bound to a terminal pane; renders nothing when the pane has no loop.
 * `placement` is chosen by the caller from the room beside the terminal.
 */
export function LoopRail({
  paneKey,
  placement = 'side'
}: {
  paneKey: string | null
  placement?: LoopRailPlacement
}): React.JSX.Element | null {
  const bound = usePaneLoop(paneKey ? [paneKey] : [])
  return bound ? (
    // keyed so a draft or an error never carries over to another host's loop
    <LoopRailPanel key={bound.key} loop={bound.loop} host={bound.host} placement={placement} />
  ) : null
}

import { useId, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import {
  loopActionAvailability,
  type LoopUnavailableReason
} from '../../../../shared/fork-loops/loop-action-availability'
import type { LoopCheckpointExport } from '../../../../shared/fork-loops/loop-checkpoint-api'
import {
  isRaceOpen,
  isRaceWaiting,
  type LoopRaceView
} from '../../../../shared/fork-loops/loop-race'
import { raceSettingsRefusal } from '../../../../shared/fork-loops/loop-race-eligibility'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { loopActionBlockText, type LoopHost } from '../loop-host'
import { loopHostApi, type LoopHostApi } from '../loop-host-api'
import { unavailableActionText } from './adaptive-status-labels'
import { LoopRaceCard, type LoopRaceActions } from './LoopRaceCard'
import { LoopReadSection } from './LoopReadSection'
import { LoopRestoreDialog } from './LoopRestoreDialog'
import { raceFailureMessage, raceRefusalMessage } from './race-refusal-text'
import { RaceBudgetLine } from './RaceBudgetLine'
import { UnavailableSettingRow } from './UnavailableSettingRow'
import { useRaceUnavailableReason } from './use-race-unavailable-reason'

type Choice = { raceId: string; checkpoint: number; lane: number }

function exportText({ path, missing }: LoopCheckpointExport, isRemote: boolean): string {
  const saved = isRemote
    ? translate(
        'fork.loops.adaptive.races.exportedRemote',
        "Exported on the loop's host: {{path}}",
        {
          path
        }
      )
    : translate('fork.loops.adaptive.races.exported', 'Exported to {{path}}', { path })
  return missing.length === 0
    ? saved
    : `${saved} ${translate(
        'fork.loops.adaptive.races.exportMissing',
        'Not saved with it: {{files}}.',
        { files: missing.join(', ') }
      )}`
}

/** The number of waves that repeats a race in the other order; null when it would tell nothing. */
function otherWaves(race: LoopRaceView, races: readonly LoopRaceView[]): number | null {
  const { approaches, waves } = race.config
  const other = waves === approaches.length ? 1 : approaches.length
  const isRepeated = races.some(
    ({ compareWith, config }) => compareWith === race.id && config.waves === other
  )
  // only a race that compared its results has something to hold another one against
  const isJudged = race.purpose === 'apply' && !isRaceOpen(race) && race.selectionReason !== null
  return isJudged && !isRepeated ? other : null
}

/** Starting a race also resumes a paused loop, so it waits for whatever a resume waits for. */
function resumeBlock(loop: LoopSnapshot): LoopUnavailableReason | null {
  if (loop.state !== 'paused') {
    return null
  }
  const resume = loopActionAvailability('resume', { loop, capabilities: null, contact: 'live' })
  return resume.available ? null : resume.reason
}

/** Why a person can't start a race now; null when only the host could still object. */
function startBlocked(loop: LoopSnapshot): string | null {
  const waitsFor = resumeBlock(loop)
  if (waitsFor !== null) {
    return unavailableActionText(waitsFor)
  }
  const refusal = raceSettingsRefusal(loop.config)
  if (refusal) {
    return raceRefusalMessage(refusal)
  }
  return loop.revisions ? null : loopActionBlockText('host-too-old')
}

function StartRace({
  loop,
  busy,
  onStart
}: {
  loop: LoopSnapshot
  busy: boolean
  onStart: () => void
}): React.JSX.Element {
  const id = useId()
  const blocked = startBlocked(loop)
  return (
    <div className="space-y-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy || blocked !== null}
        aria-describedby={id}
        onClick={onStart}
      >
        {translate('fork.loops.adaptive.races.start', 'Try competing approaches')}
      </Button>
      <div id={id}>
        {blocked === null ? (
          <RaceBudgetLine config={loop.config} />
        ) : (
          <p className="text-xs text-muted-foreground">{blocked}</p>
        )}
      </div>
    </div>
  )
}

/** The races of a loop that may have several agents compete, newest first. */
export function LoopRacePanel({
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
  const [choice, setChoice] = useState<Choice | null>(null)
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState<{ isError: boolean; text: string } | null>(null)
  const { blocked, target } = host
  const unavailable = useRaceUnavailableReason(loop.worktreeId, target, capabilities)
  const title = translate('fork.loops.adaptive.races.title', 'Competing approaches')
  const { config, id: loopId, revisions, state } = loop

  if ((!config.race && !loop.race) || capabilities === null) {
    return null
  }
  if (unavailable !== null) {
    return <UnavailableSettingRow label={title} reason={unavailable} />
  }

  const send = async (act: (api: LoopHostApi) => Promise<string | null>): Promise<void> => {
    if (!target) {
      return
    }
    setSending(true)
    setNotice(null)
    try {
      const text = await act(loopHostApi(target))
      setNotice(text === null ? null : { isError: false, text })
    } catch (error) {
      setNotice({ isError: true, text: raceFailureMessage(error) })
    } finally {
      setSending(false)
      // also after a refusal, which means that the race on screen is old
      setChanges((count) => count + 1)
    }
  }
  const busy = sending || blocked !== null || target === null
  const isEnded = state === 'completed' || state === 'stopped'
  const isOpen = loop.race !== undefined && isRaceOpen(loop.race)

  const actionsFor = (race: LoopRaceView, races: readonly LoopRaceView[]): LoopRaceActions => {
    const waves = otherWaves(race, races)
    return {
      busy,
      applyBlocked:
        state === 'paused' || isEnded
          ? null
          : translate('fork.loops.adaptive.results.pauseFirst', 'Pause the loop first.'),
      onApply:
        race.purpose === 'apply' && isRaceWaiting(race)
          ? ({ lane }, checkpoint) => setChoice({ raceId: race.id, checkpoint, lane })
          : null,
      onExport: isRaceOpen(race)
        ? null
        : (checkpoint) =>
            void send(async (api) =>
              exportText(
                await api.exportCheckpoint(loopId, checkpoint),
                target?.kind === 'environment'
              )
            ),
      onAnswer: (answer) =>
        void send(async (api) => {
          await api.answerRace({ loopId, raceId: race.id, revision: race.revision, answer })
          return null
        }),
      onCompare:
        waves === null || isEnded || isOpen || !revisions || resumeBlock(loop) !== null
          ? null
          : () =>
              void send(async (api) => {
                await api.startRace({
                  loopId,
                  purpose: 'compare',
                  compareWith: race.id,
                  waves,
                  expectedRevision: revisions
                })
                return null
              })
    }
  }

  return (
    <div className="space-y-2">
      <LoopReadSection
        title={title}
        host={host}
        // an answered race must not close the section it was answered in
        defaultOpen={isOpen || changes > 0}
        version={[
          loopId,
          state,
          loop.race?.id ?? '',
          loop.race?.revision ?? '',
          loop.objective?.revision ?? '',
          changes
        ].join(':')}
        read={(api) => api.races(loopId)}
      >
        {(races) => {
          const [latest, ...earlier] = races
          const cardOf = (race: LoopRaceView): React.JSX.Element => (
            <LoopRaceCard
              key={race.id}
              race={race}
              adaptive={adaptive}
              revision={loop.objective?.revision}
              actions={actionsFor(race, races)}
            />
          )
          const chosen = choice && races.find((race) => race.id === choice.raceId)
          return (
            <>
              {latest ? (
                cardOf(latest)
              ) : (
                <p className="text-xs text-muted-foreground">
                  {translate('fork.loops.adaptive.races.none', 'No race yet.')}
                </p>
              )}
              {earlier.length === 0 ? null : (
                <Collapsible>
                  <CollapsibleTrigger variant="row" className="py-1 text-xs">
                    {translate('fork.loops.adaptive.races.earlier', 'Earlier races')}
                    <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="space-y-2 pt-1">
                    {earlier.map(cardOf)}
                  </CollapsibleContent>
                </Collapsible>
              )}
              {choice && chosen ? (
                <LoopRestoreDialog
                  loopId={loopId}
                  checkpoint={choice.checkpoint}
                  host={host}
                  race={{ id: chosen.id, revision: chosen.revision, lane: choice.lane }}
                  onRestored={() => setChanges((count) => count + 1)}
                  onClose={() => setChoice(null)}
                />
              ) : null}
            </>
          )
        }}
      </LoopReadSection>
      {notice === null ? null : (
        <p
          role={notice.isError ? 'alert' : 'status'}
          className={cn(
            'text-xs break-words',
            notice.isError ? 'text-destructive' : 'text-muted-foreground'
          )}
        >
          {notice.text}
        </p>
      )}
      {config.race && !isEnded && !isOpen ? (
        <StartRace
          loop={loop}
          busy={busy}
          onStart={() =>
            void send(async (api) => {
              if (revisions) {
                await api.startRace({ loopId, purpose: 'apply', expectedRevision: revisions })
              }
              return null
            })
          }
        />
      ) : null}
    </div>
  )
}

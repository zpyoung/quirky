import { useEffect, useMemo, useState, type CSSProperties, type JSX } from 'react'
import { ArrowUp, Plus, X } from 'lucide-react'
import {
  DictationPillElapsed,
  DictationPillFinishButton,
  DictationPillStatus,
  DictationPillWords
} from '@/components/dictation/DictationIndicator'
import { DictationGrapes } from '@/components/dictation/DictationGrapes'
import { DictationPillCloseButton } from '@/components/dictation/DictationPillFailure'
import { DictationPillShell } from '@/components/dictation/DictationPillShell'
import { usePrefersReducedMotion } from '@/components/feature-wall/feature-wall-modal-helpers'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useShortcutKeyDetails } from '@/hooks/useShortcutLabel'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { AgentIcon } from '@/lib/agent-catalog'
import { cn } from '@/lib/utils'
import { FeatureTipKeycaps } from './FeatureTipKeycaps'
import {
  createDictationDemoTimeline,
  DICTATION_DEMO_PLAYS,
  DICTATION_DEMO_SLOT_GROW_MS,
  type DictationDemoFrame
} from './voice-dictation-feature-tip-demo'

const CHAT_SCALE: CSSProperties & { '--chat-font-size': string } = { '--chat-font-size': '12px' }
const noop = (): void => {}

/** The app's own listening pill, laid out in flow and driven by the demo clock. */
function DemoDictationPill({ frame }: { frame: DictationDemoFrame }): JSX.Element {
  return (
    <TooltipProvider>
      <DictationPillShell anchor={null} inline testId="feature-tip-dictation-pill">
        <DictationPillCloseButton
          label={translate('auto.components.dictation.DictationIndicator.cancel', 'Cancel')}
          onClick={noop}
        />
        <DictationGrapes level={frame.level} active />
        {frame.heard ? (
          <DictationPillWords committed={frame.heard} tentative="" speechPending={false} />
        ) : (
          <DictationPillStatus
            label={translate(
              'auto.components.dictation.DictationIndicator.listening',
              'Listening…'
            )}
          />
        )}
        <DictationPillElapsed seconds={frame.seconds} />
        <DictationPillFinishButton
          label={translate('auto.components.dictation.DictationIndicator.finish', 'Finish')}
        />
      </DictationPillShell>
    </TooltipProvider>
  )
}

/** A chat tab where the shortcut starts dictation and spoken words land in the composer; plays twice. */
export function VoiceDictationFeatureTipVisual(): JSX.Element {
  const intlLocale = getIntlLocale()
  const reducedMotion = usePrefersReducedMotion()
  const shortcut = useShortcutKeyDetails('voice.dictation')
  const firstPhrase = translate(
    'featureTips.voice.demoFirstPhrase',
    'The checkout button overlaps the footer on small screens.'
  )
  const secondPhrase = translate('featureTips.voice.demoSecondPhrase', 'Can you add a test?')
  const timeline = useMemo(
    () => createDictationDemoTimeline(firstPhrase, secondPhrase, intlLocale),
    [firstPhrase, secondPhrase, intlLocale]
  )
  const [clock, setClock] = useState({ at: 0, play: 1 })
  const finished = clock.play >= DICTATION_DEMO_PLAYS && clock.at >= timeline.endAt
  const frame = timeline.frameAt(reducedMotion ? timeline.endAt : clock.at)

  useEffect(() => {
    if (reducedMotion || finished) {
      return
    }
    const next = timeline.nextBeat(clock.at)
    const timeoutId = window.setTimeout(
      () =>
        setClock(
          next >= timeline.loopAt ? { at: 0, play: clock.play + 1 } : { at: next, play: clock.play }
        ),
      next - clock.at
    )
    return () => window.clearTimeout(timeoutId)
  }, [clock, finished, reducedMotion, timeline])

  return (
    // Inert: the pill's real buttons must not reach the app's dictation controls.
    <div
      className="relative flex h-full min-h-[23rem] flex-col items-center justify-center overflow-hidden px-6 py-7"
      aria-hidden="true"
      inert
    >
      <div className="relative w-full max-w-[22rem]">
        <div
          className="flex h-[22rem] w-full max-w-[22rem] flex-col overflow-hidden rounded-xl border border-border/80 bg-chat-canvas text-left tracking-[0.01em] shadow-xs motion-reduce:**:transition-none"
          aria-hidden="true"
        >
          <div className="flex h-9 shrink-0 items-stretch border-b border-border bg-card">
            <span className="-mb-px flex max-w-[75%] items-center gap-1.5 border-r border-border bg-chat-canvas px-3 text-[11px] whitespace-nowrap text-foreground">
              <span className="shrink-0">
                <AgentIcon agent="claude" size={12} />
              </span>
              <span className="truncate">
                {translate('featureTips.voice.demoTabTitle', 'Checkout footer')}
              </span>
              <X className="ml-1 size-2.5 shrink-0 text-muted-foreground" />
            </span>
          </div>
          <div
            className="native-chat-appearance flex min-h-0 flex-1 flex-col text-sm leading-relaxed text-chat-foreground"
            style={CHAT_SCALE}
          >
            <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-[calc(var(--spacing)*3+5px)]">
              <div className="mb-4 flex flex-col items-end">
                <div className="max-w-[80%] rounded-xl border border-chat-user-border bg-chat-user-surface px-3.5 py-2.5 text-chat-foreground-strong">
                  {translate('featureTips.voice.demoUserPrompt', 'Add payment badges')}
                </div>
              </div>
              <p className="mt-1 mb-2">
                {translate(
                  'featureTips.voice.demoReply',
                  'Added payment badges to the checkout footer.'
                )}
              </p>
            </div>
            <div
              data-on={frame.listening}
              className="h-0 shrink-0 px-4 transition-[height] ease-out data-[on=true]:h-[2.625rem]"
              style={{ transitionDuration: `${DICTATION_DEMO_SLOT_GROW_MS}ms` }}
            >
              {frame.pill ? <DemoDictationPill frame={frame} /> : null}
            </div>
            <div className="shrink-0 px-3 pt-1.5 pb-3">
              <div className="rounded-lg border border-chat-composer-border bg-chat-composer-surface p-1 shadow-xs">
                <div
                  data-testid="dictated-prompt"
                  className="relative min-h-8 overflow-hidden px-2 py-0.5 whitespace-nowrap"
                >
                  {frame.draft ? (
                    <span className="whitespace-normal text-chat-foreground-strong">
                      {frame.draft}
                    </span>
                  ) : (
                    <span className="text-chat-foreground-faint">
                      {translate(
                        'components.native-chat.composer.placeholder',
                        'Ask anything, @ to mention files, / for commands'
                      )}
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-1.5 text-chat-foreground-faint">
                  <span className="flex size-6.5 shrink-0 items-center justify-center">
                    <Plus className="size-3.5" />
                  </span>
                  <span
                    className={cn(
                      'flex size-6.5 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity duration-100',
                      !frame.draft && 'opacity-50'
                    )}
                  >
                    <ArrowUp className="size-3.5" />
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
        {frame.keys === 'hidden' ? null : (
          <FeatureTipKeycaps
            shortcut={shortcut}
            pressed={frame.keys === 'pressed'}
            macGlyphs
            className="absolute top-14 left-1/2 -translate-x-1/2 transition-opacity duration-150 starting:opacity-0"
          />
        )}
      </div>
    </div>
  )
}

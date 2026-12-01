import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import '../panels/panels.css'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import {
  decisionsBeingChanged,
  readBrainstormStep,
  visibleBrainstormStages
} from './brainstorm-projection'
import { brainstormStageLabel } from './brainstorm-stage-labels'

function researchWords(research: 'ran' | 'skipped'): string {
  return research === 'skipped'
    ? translate('components.chat.brainstorm.researchSkipped', 'Research: skipped (no web search)')
    : translate('components.chat.brainstorm.researchRan', 'Research ran')
}

/** The stage rail, the decisions so far with Change on each, and whether research ran. */
export function BrainstormPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  const { state, steps, openStep, actions } = useRequiredBrainstormEnv()
  const [changing, setChanging] = useState<string | null>(null)
  const stages = state ? visibleBrainstormStages(state, steps) : []
  const currentIndex = state ? stages.indexOf(state.stage) : -1
  const beingChanged = decisionsBeingChanged(steps)
  const openDesign = openStep ? readBrainstormStep(openStep.body.step) : null
  const change = (decisionId: string): void => {
    setChanging(decisionId)
    void actions.change(decisionId).finally(() => setChanging(null))
  }
  return (
    <section
      className="native-chat-panel-panel native-chat-brainstorm-panel"
      aria-label={translate('components.chat.brainstorm.panelLabel', 'Brainstorm')}
      data-brainstorm-panel=""
    >
      <header className="native-chat-panel-panel-header">
        <h3 className="native-chat-panel-panel-title">
          {translate('components.chat.brainstorm.panelTitle', 'Brainstorm')}
        </h3>
        <Button
          className="ml-auto"
          size="icon-xs"
          variant="ghost"
          aria-label={translate('components.chat.brainstorm.panelClose', 'Close brainstorm panel')}
          onClick={onClose}
        >
          <X />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 scrollbar-sleek">
        <div className="flex flex-col gap-2">
          <h4 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
            {translate('components.chat.brainstorm.stageHeading', 'Stage')}
          </h4>
          {state ? (
            <ol
              data-brainstorm-rail=""
              aria-label={translate('components.chat.brainstorm.stageHeading', 'Stage')}
              className="m-0 flex list-none flex-col gap-1 p-0"
            >
              {stages.map((stage, index) => {
                const done = state.done || index < currentIndex
                const current = !state.done && index === currentIndex
                return (
                  <li
                    key={stage}
                    data-brainstorm-stage={stage}
                    aria-current={current ? 'step' : undefined}
                    className={cn(
                      'flex items-center gap-2 text-xs text-muted-foreground',
                      done && 'text-foreground',
                      current && 'font-semibold text-primary'
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className="grid size-4 shrink-0 place-items-center rounded-full border border-current text-2xs"
                    >
                      {done ? <Check className="size-2.5" /> : index + 1}
                    </span>
                    <span>
                      {brainstormStageLabel(stage)}
                      {current && stage === 'design' && openDesign?.kind === 'design-section'
                        ? ` · ${translate(
                            'components.chat.brainstorm.designProgress',
                            'Design {{index}} of {{total}}',
                            { index: openDesign.index, total: openDesign.total }
                          )}`
                        : ''}
                      {current && state.paused
                        ? ` · ${translate('components.chat.brainstorm.railPaused', 'paused')}`
                        : ''}
                    </span>
                  </li>
                )
              })}
            </ol>
          ) : (
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.chat.brainstorm.stageNotStarted',
                'Starts when you send the idea.'
              )}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <h4 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
            {translate('components.chat.brainstorm.decisionsHeading', 'Decisions')}
          </h4>
          {state && state.decisions.length > 0 ? (
            <ul data-brainstorm-decisions="" className="m-0 flex list-none flex-col p-0">
              {state.decisions.map((decision) => (
                <li
                  key={decision.id}
                  className="flex items-start justify-between gap-2 border-b border-dashed border-border py-1.5 text-xs"
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <span className="text-muted-foreground">{decision.label}</span>
                    <br />
                    {decision.value}
                    {decision.status === 'confirmed' ? null : (
                      <Badge variant="outline" className="ml-1">
                        {decision.status === 'assumed'
                          ? translate('components.chat.brainstorm.decisionAssumed', 'assumed')
                          : translate('components.chat.brainstorm.decisionOpen', 'open')}
                      </Badge>
                    )}
                  </span>
                  {beingChanged.has(decision.id) ? (
                    <Badge variant="outline">
                      {translate('components.chat.brainstorm.decisionChanging', 'changing')}
                    </Badge>
                  ) : (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={changing === decision.id || state.paused !== undefined}
                      onClick={() => change(decision.id)}
                    >
                      {translate('components.chat.brainstorm.decisionChange', 'Change')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              {translate('components.chat.brainstorm.decisionsNone', 'None yet.')}
            </p>
          )}
        </div>
        {state?.research ? (
          <div>
            <Badge variant="outline" data-brainstorm-research={state.research}>
              {researchWords(state.research)}
            </Badge>
          </div>
        ) : null}
      </div>
    </section>
  )
}

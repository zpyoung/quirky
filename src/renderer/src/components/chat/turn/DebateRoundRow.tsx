import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import type { RenderItemOf } from '../chat-turns'
import { SaveDecisionSheet } from '../consult/SaveDecisionSheet'
import type { DebateControlAction } from '../consult/use-consult'
import { useChatTurnEnv, type ConsultTurnEnv } from './chat-turn-env'

type DebateRoundItem = RenderItemOf<'debate-round'>

function stateWords(state: DebateRoundItem['body']['state']): string | null {
  switch (state) {
    case 'running':
      return null
    case 'wrapping-up':
      return translate('components.chat.consult.debateWrappingUp', 'wrapping up')
    case 'paused':
      return translate('components.chat.consult.debatePaused', 'paused')
    case 'finished':
      return translate('components.chat.consult.debateFinished', 'finished')
    case 'stopped':
      return translate('components.chat.consult.debateStopped', 'stopped')
  }
}

function DebateControls({
  item,
  consult
}: {
  item: DebateRoundItem
  consult: ConsultTurnEnv
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const { state, debateId } = item.body
  const act = (action: DebateControlAction): void => {
    setBusy(true)
    void consult.actions.debateControl(debateId, action).finally(() => setBusy(false))
  }
  return (
    <div className="flex flex-wrap justify-center gap-2" data-debate-controls>
      {state === 'running' ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={busy}
          title={translate(
            'components.chat.consult.wrapUpHint',
            'Finish this turn, then go to the summary and peer check'
          )}
          onClick={() => act('wrap-up')}
        >
          {translate('components.chat.consult.wrapUp', 'Wrap up')}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={busy}
        onClick={() => act('add-round')}
      >
        {translate('components.chat.consult.addRound', '+1 round')}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={busy}
        title={translate(
          'components.chat.consult.stopDebateHint',
          'Cancel the active turn and end the debate with no summary'
        )}
        onClick={() => act('stop')}
      >
        {translate('components.chat.consult.stopDebate', 'Stop')}
      </Button>
    </div>
  )
}

function SaveDecision({
  item,
  consult
}: {
  item: DebateRoundItem
  consult: ConsultTurnEnv
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const { decision, debateId } = item.body
  if (decision.state === 'saved') {
    return (
      <p className="text-center text-xs text-chat-foreground-faint" data-decision-saved>
        {translate('components.chat.consult.decisionSaved', 'Saved as decision {{id}}', {
          id: decision.decisionId ?? ''
        })}
      </p>
    )
  }
  const unavailable = decision.state === 'unavailable'
  return (
    <div className="flex flex-col items-center gap-1">
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={unavailable}
        onClick={() => setOpen(true)}
      >
        {translate('components.chat.consult.saveAsDecision', 'Save as decision')}
      </Button>
      {unavailable ? (
        <p className="text-xs text-chat-foreground-faint">
          {decision.reason ??
            translate(
              'components.chat.consult.decisionUnavailable',
              'This workspace has no Quirky project to file a decision in.'
            )}
        </p>
      ) : null}
      {open ? (
        <SaveDecisionSheet
          open={open}
          onOpenChange={setOpen}
          initial={consult.decisionDraftFor(item.body)}
          onSave={async (draft) => (await consult.actions.saveDecision(debateId, draft)) !== null}
        />
      ) : null}
    </div>
  )
}

/**
 * The marker a debate round starts under: who debates whom, which round of how many, and on the
 * newest round the controls that act on the debate (Wrap up, Stop, +1 round while it runs; Save as
 * decision once it finished).
 */
export function DebateRoundRow({
  item,
  latest
}: {
  item: DebateRoundItem
  latest: boolean
}): React.JSX.Element {
  const { consult, liveAgent } = useChatTurnEnv()
  const { peerName, round, rounds, state, topic } = item.body
  const suffix = stateWords(state)
  const live = state === 'running' || state === 'wrapping-up' || state === 'paused'
  return (
    <div
      role="status"
      data-chat-row="debate-round"
      data-debate-state={state}
      className="flex flex-col gap-1.5"
    >
      <div className="flex items-center gap-2 text-xs text-chat-foreground-faint">
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
        <span className="min-w-0 truncate" title={topic}>
          {translate(
            'components.chat.consult.debateRound',
            'Debate: {{lead}} vs {{peer}} · Round {{round}} of {{rounds}}',
            {
              lead:
                liveAgent === undefined
                  ? translate('components.chat.consult.theLead', 'the lead')
                  : structuredAgentLabel(liveAgent),
              peer: peerName,
              round,
              rounds
            }
          )}
          {suffix === null ? null : ` · ${suffix}`}
        </span>
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
      </div>
      {latest && consult && live ? <DebateControls item={item} consult={consult} /> : null}
      {latest && consult && state === 'finished' ? (
        <SaveDecision item={item} consult={consult} />
      ) : null}
    </div>
  )
}

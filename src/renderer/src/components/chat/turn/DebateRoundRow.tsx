import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { destinationTitle } from '../../../../../shared/consult/consult-debate-export-draft'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import type { RenderItemOf } from '../chat-turns'
import { DebateExportSheet } from '../consult/DebateExportSheet'
import type { DebateControlAction, DebateDestination } from '../consult/use-consult'
import { useChatExecutionHostId } from './use-chat-execution-host-id'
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

function DebateExports({
  item,
  consult
}: {
  item: DebateRoundItem
  consult: ConsultTurnEnv
}): React.JSX.Element {
  const [selected, setSelected] = useState<DebateDestination | null>(null)
  const [destinations, setDestinations] = useState<DebateDestination[]>([])
  const { decision, debateId } = item.body
  const { actions } = consult
  const plugins = usePluginPanelsStore((state) => state.plugins)
  useEffect(() => {
    if (decision.state === 'saved') {
      return
    }
    let generation = 0
    const refresh = () => {
      const current = ++generation
      void actions.destinations().then((entries) => {
        if (current === generation) {
          setDestinations(entries)
        }
      })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation++
      window.removeEventListener('focus', refresh)
    }
  }, [actions, plugins, decision.state, debateId])
  if (decision.state === 'saved') {
    return (
      <p className="text-center text-xs text-chat-foreground-faint" data-decision-saved>
        {translate('components.chat.consult.exportSaved', 'Saved as {{id}}', {
          id: decision.decisionId ?? ''
        })}
      </p>
    )
  }
  return (
    <div className="flex flex-col items-center gap-1">
      {destinations.map((entry) => (
        <Button
          type="button"
          key={entry.pluginKey}
          variant="outline"
          size="xs"
          title={entry.pluginKey}
          onClick={() => setSelected(entry)}
        >
          {destinationTitle(entry, getIntlLocale())}
          {destinations.length > 1 ? ` · ${entry.pluginKey}` : null}
        </Button>
      ))}
      {selected ? (
        <DebateExportSheet
          open
          destination={selected}
          onOpenChange={(open) => {
            if (!open) {
              setSelected(null)
            }
          }}
          initial={consult.exportDraftFor(item.body)}
          onSave={async (draft) => (await actions.exportDebate(debateId, selected, draft)) !== null}
        />
      ) : null}
    </div>
  )
}

export function DebateRoundRow({
  item,
  latest
}: {
  item: DebateRoundItem
  latest: boolean
}): React.JSX.Element {
  const { consult, liveAgent } = useChatTurnEnv()
  const executionHostId = useChatExecutionHostId()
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
                  : structuredAgentLabel(liveAgent, executionHostId),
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
        <DebateExports key={item.body.debateId} item={item} consult={consult} />
      ) : null}
    </div>
  )
}

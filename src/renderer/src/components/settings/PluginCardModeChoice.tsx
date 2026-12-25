import { useId } from 'react'
import { CARD_MODES, type CardMode } from '../../../../shared/harness-bridge/card-mode'
import { translate } from '@/i18n/i18n'
import { SettingsSegmentedControl } from './SettingsFormControls'

function modeLabel(mode: CardMode): string {
  switch (mode) {
    case 'text':
      return translate('auto.components.settings.PluginApproval.cardsText', 'Text only')
    case 'on-request':
      return translate('auto.components.settings.PluginApproval.cardsOnRequest', 'When you ask')
    case 'automatic':
      return translate('auto.components.settings.PluginApproval.cardsAutomatic', 'Automatic')
  }
}

function modeDetail(mode: CardMode): string {
  switch (mode) {
    case 'text':
      return translate(
        'auto.components.settings.PluginApproval.cardsTextDetail',
        'The agent answers in text. Reports already in a chat stay, and you can still answer them.'
      )
    case 'on-request':
      return translate(
        'auto.components.settings.PluginApproval.cardsOnRequestDetail',
        'The agent is told to show a report only when you ask for one.'
      )
    case 'automatic':
      return translate(
        'auto.components.settings.PluginApproval.cardsAutomaticDetail',
        'The agent may also show a report by itself, one at most for each message you send.'
      )
  }
}

/** When an agent that can show reports may do so. */
export function PluginCardModeChoice({
  value,
  onChange
}: {
  value: CardMode
  onChange: (mode: CardMode) => void
}): React.JSX.Element {
  const detailId = useId()
  return (
    <div className="space-y-1.5 pl-6">
      <SettingsSegmentedControl<CardMode>
        ariaLabel={translate(
          'auto.components.settings.PluginApproval.cardsLabel',
          'When to show reports'
        )}
        ariaDescribedBy={detailId}
        size="sm"
        wrap
        value={value}
        onChange={onChange}
        options={CARD_MODES.map((mode) => ({ value: mode, label: modeLabel(mode) }))}
      />
      <p id={detailId} className="text-xs text-muted-foreground">
        {modeDetail(value)}{' '}
        {translate(
          'auto.components.settings.PluginApproval.cardsAtOnce',
          'Open chats follow a change at once.'
        )}
      </p>
    </div>
  )
}

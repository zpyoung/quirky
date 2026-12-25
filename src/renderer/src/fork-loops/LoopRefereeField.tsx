import { translate } from '@/i18n/i18n'
import {
  LOOP_REFEREE_VERSION,
  LoopRefereeModeSchema,
  type LoopRefereeConfig,
  type LoopRefereeMode
} from '../../../shared/fork-loops/loop-referee'
import { SelectField } from './LoopLabeledFields'

export type LoopRefereeChoice = LoopRefereeMode | 'off'

/** Keeps the thresholds the form doesn't show. */
export function refereeFromChoice(
  choice: LoopRefereeChoice,
  current: LoopRefereeConfig | undefined
): LoopRefereeConfig | undefined {
  return choice === 'off' ? undefined : { ...current, version: LOOP_REFEREE_VERSION, mode: choice }
}

export function LoopRefereeField({
  value,
  onChange
}: {
  value: LoopRefereeChoice
  onChange: (value: LoopRefereeChoice) => void
}): React.JSX.Element {
  return (
    <SelectField
      label={translate('fork.loops.referee.label', 'When the approach stops paying off')}
      hint={
        value === 'act'
          ? translate(
              'fork.loops.referee.actHint',
              'It can wait, ask you, go back to a checkpoint it may restore, or start a new session if new iterations inherit whatever fits their progress.'
            )
          : undefined
      }
      value={value}
      options={[
        { value: 'off', label: translate('fork.loops.referee.off', 'Use only the loop’s limits') },
        {
          value: 'advise',
          label: translate('fork.loops.referee.advise', 'Show advice, change nothing')
        },
        { value: 'act', label: translate('fork.loops.referee.act', 'Follow the advice') }
      ]}
      onChange={(next) => {
        const mode = LoopRefereeModeSchema.safeParse(next)
        onChange(mode.success ? mode.data : 'off')
      }}
    />
  )
}

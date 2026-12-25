import {
  AUTOMATION_EDITOR_SECTION_LABEL_CLASS,
  Field
} from '@/components/automations/automation-page-parts'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { translate } from '@/i18n/i18n'

/** Standard repeats a prompt; Adaptive also measures a goal. A blocked host keeps Standard usable. */
export function LoopModeField({
  adaptive,
  blockedReason,
  isRemovingGoal = false,
  onChange
}: {
  adaptive: boolean
  blockedReason: string | null
  isRemovingGoal?: boolean
  onChange: (adaptive: boolean) => void
}): React.JSX.Element {
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={translate('fork.loops.adaptive.mode.label', 'Mode')}
    >
      <div className="rounded-md bg-muted p-0.5">
        <ToggleGroup
          type="single"
          spacing={1}
          size="sm"
          className="grid w-full grid-cols-2"
          aria-label={translate('fork.loops.adaptive.mode.label', 'Mode')}
          value={adaptive ? 'adaptive' : 'standard'}
          onValueChange={(value) => {
            if (value === 'adaptive' || value === 'standard') {
              onChange(value === 'adaptive')
            }
          }}
        >
          <ToggleGroupItem value="standard">
            <span className="text-xs">
              {translate('fork.loops.adaptive.mode.standard', 'Standard')}
            </span>
          </ToggleGroupItem>
          <ToggleGroupItem value="adaptive" disabled={blockedReason !== null && !adaptive}>
            <span className="text-xs">
              {translate('fork.loops.adaptive.mode.adaptive', 'Adaptive')}
            </span>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <p className="text-xs text-muted-foreground">
        {adaptive
          ? translate(
              'fork.loops.adaptive.mode.adaptiveHint',
              'Tracks a goal and measures each iteration against it.'
            )
          : translate(
              'fork.loops.adaptive.mode.standardHint',
              'Repeats your prompt until the done check passes or a limit is reached.'
            )}
      </p>
      {isRemovingGoal ? (
        <p role="status" className="text-xs text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.mode.removesGoal',
            'This removes the goal and its constraints. Iteration, time and cost limits stay.'
          )}
        </p>
      ) : null}
      {blockedReason === null ? null : (
        <p className="text-xs text-muted-foreground">{blockedReason}</p>
      )}
    </Field>
  )
}

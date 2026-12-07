import { Badge } from '@/components/ui/badge'
import { Toggle } from '@/components/ui/toggle'
import { translate } from '@/i18n/i18n'
import type { AvatarCoverableKind } from '../../../../../shared/avatar/avatar-types'
import { avatarItemKindLabel } from './avatar-item-labels'

/**
 * The `coversKinds` to send with `avatar.ruleConfirm`: the chosen kinds when you dropped one, else
 * undefined, so a host that predates coverage only sees the field when you narrowed.
 */
export function narrowedCoverage(
  proposed: readonly AvatarCoverableKind[],
  chosen: readonly AvatarCoverableKind[]
): AvatarCoverableKind[] | undefined {
  const kept = proposed.filter((kind) => chosen.includes(kind))
  return kept.length < proposed.length ? kept : undefined
}

function coversNothingText(): string {
  return translate(
    'components.avatar.coverage.nothing',
    'Can’t settle anything: it covers no kinds of item. Ask the avatar to suggest it again for the items you want it to handle.'
  )
}

/** The item kinds a judgment rule may settle, or why it settles nothing. */
export function AvatarRuleCoverage({
  kinds
}: {
  kinds: readonly AvatarCoverableKind[] | null | undefined
}): React.JSX.Element {
  if (!kinds || kinds.length === 0) {
    return (
      <p data-testid="avatar-rule-covers-nothing" className="text-xs text-muted-foreground">
        {coversNothingText()}
      </p>
    )
  }
  return (
    <div data-testid="avatar-rule-coverage" className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-muted-foreground">
        {translate('components.avatar.coverage.label', 'Can settle:')}
      </span>
      {kinds.map((kind) => (
        <Badge key={kind} variant="outline">
          {avatarItemKindLabel(kind)}
        </Badge>
      ))}
    </div>
  )
}

/**
 * One toggle per kind a proposed judgment rule covers. You can switch kinds off before confirming,
 * never add one, because confirming may only narrow what the avatar proposed.
 */
export function AvatarRuleCoveragePicker({
  proposed,
  chosen,
  disabled = false,
  onChange
}: {
  proposed: readonly AvatarCoverableKind[]
  chosen: readonly AvatarCoverableKind[]
  disabled?: boolean
  onChange: (chosen: AvatarCoverableKind[]) => void
}): React.JSX.Element {
  if (proposed.length === 0) {
    return <AvatarRuleCoverage kinds={proposed} />
  }
  return (
    <div className="flex flex-col gap-1">
      <div
        role="group"
        aria-label={translate('components.avatar.coverage.label', 'Can settle:')}
        data-testid="avatar-rule-coverage-picker"
        className="flex flex-wrap items-center gap-1.5"
      >
        <span className="text-xs text-muted-foreground">
          {translate('components.avatar.coverage.label', 'Can settle:')}
        </span>
        {proposed.map((kind) => (
          <Toggle
            key={kind}
            variant="outline"
            size="xs"
            disabled={disabled}
            pressed={chosen.includes(kind)}
            onPressedChange={(pressed) =>
              onChange(
                proposed.filter((candidate) =>
                  candidate === kind ? pressed : chosen.includes(candidate)
                )
              )
            }
          >
            {avatarItemKindLabel(kind)}
          </Toggle>
        ))}
      </div>
      {chosen.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.avatar.coverage.noneChosen',
            'With nothing chosen, this rule can’t settle anything.'
          )}
        </p>
      ) : null}
    </div>
  )
}

import { useSyncExternalStore } from 'react'
import { Lightbulb } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { AvatarRule, AvatarCoverableKind } from '../../../../../shared/avatar/avatar-types'
import { DecisionActionError } from './AvatarDecisionControls'
import { AvatarRuleCoveragePicker, narrowedCoverage } from './AvatarRuleCoverage'
import { AvatarRuleKindTag, AvatarRuleScopeChip } from './AvatarRuleScopeChip'
import { useAvatarVerb } from './use-avatar-verb'
import { AvatarRuleFieldList } from './AvatarRuleConfirm'
import {
  avatarRuleSuggestionChosenKinds,
  avatarRuleSuggestionDismissals
} from './avatar-rule-suggestion-dismissals'

/**
 * A rule the avatar proposed. Nothing widens until you tap "Make it a rule"; "Not now" only hides
 * it here, and it stays proposed in the Rules view. A judgment rule lists the item kinds it would
 * settle, and switching one off confirms the rule without it.
 */
export function AvatarRuleSuggestion({ rule }: { rule: AvatarRule }): React.JSX.Element | null {
  const verb = useAvatarVerb()
  const hidden = useSyncExternalStore(
    avatarRuleSuggestionDismissals.subscribe,
    () => avatarRuleSuggestionDismissals.read(rule.id) === true
  )
  const proposedKinds = rule.coversKinds ?? []
  const storedKinds = useSyncExternalStore(avatarRuleSuggestionChosenKinds.subscribe, () =>
    avatarRuleSuggestionChosenKinds.read(rule.id)
  )
  const chosenKinds = storedKinds ?? proposedKinds
  const setChosenKinds = (kinds: AvatarCoverableKind[]): void =>
    avatarRuleSuggestionChosenKinds.write(rule.id, kinds)
  if (hidden) {
    return null
  }
  return (
    <section
      data-chat-row="avatar-rule-suggestion"
      className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm"
    >
      <h3 className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
        <Lightbulb aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
        {translate('components.avatar.blocks.rule.suggests', 'Avatar suggests a rule')}
      </h3>
      <p className="font-medium [overflow-wrap:anywhere]">{rule.text}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <AvatarRuleScopeChip rule={rule} />
        <AvatarRuleKindTag kind={rule.kind} />
      </div>
      {rule.kind === 'judgment' ? (
        <AvatarRuleCoveragePicker
          proposed={proposedKinds}
          chosen={chosenKinds}
          disabled={verb.pending}
          onChange={setChosenKinds}
        />
      ) : null}
      <AvatarRuleFieldList rule={rule} />
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="xs"
          disabled={verb.pending}
          onClick={() => {
            const coversKinds =
              rule.kind === 'judgment' ? narrowedCoverage(proposedKinds, chosenKinds) : undefined
            void verb.run('avatar.ruleConfirm', {
              ruleId: rule.id,
              ...(coversKinds === undefined ? {} : { coversKinds })
            })
          }}
        >
          {translate('components.avatar.blocks.rule.makeRule', 'Make it a rule')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={verb.pending}
          onClick={() => avatarRuleSuggestionDismissals.write(rule.id, true)}
        >
          {translate('components.avatar.blocks.rule.notNow', 'Not now')}
        </Button>
      </div>
      <DecisionActionError error={verb.error} />
    </section>
  )
}

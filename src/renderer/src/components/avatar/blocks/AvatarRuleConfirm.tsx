import { BookCheck } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { AvatarRule } from '../../../../../shared/avatar/avatar-types'
import { DecisionActionError } from '../../fork-workstreams/WorkstreamDecisionBatchRow'
import { AvatarRuleCoverage } from './AvatarRuleCoverage'
import { AvatarRuleKindTag, AvatarRuleScopeChip } from './AvatarRuleScopeChip'
import { useAvatarVerb } from './use-avatar-verb'

/**
 * A rule that is now in force, with a scope chip you can narrow in place and, for a judgment
 * rule, the item kinds it settles.
 */
export function AvatarRuleConfirm({ rule }: { rule: AvatarRule }): React.JSX.Element {
  const verb = useAvatarVerb()
  return (
    <div data-chat-row="avatar-rule-confirm" className="flex min-w-0 flex-col gap-1 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <BookCheck aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
        <span className="text-muted-foreground">
          {translate('components.avatar.blocks.rule.saved', 'Rule saved:')}
        </span>
        <b className="font-semibold [overflow-wrap:anywhere]">{rule.text}</b>
        <AvatarRuleScopeChip
          rule={rule}
          disabled={verb.pending}
          onNarrow={(scope) => void verb.run('avatar.ruleConfirm', { ruleId: rule.id, scope })}
        />
        <AvatarRuleKindTag kind={rule.kind} />
      </div>
      {rule.kind === 'judgment' ? <AvatarRuleCoverage kinds={rule.coversKinds} /> : null}
      <DecisionActionError error={verb.error} />
    </div>
  )
}

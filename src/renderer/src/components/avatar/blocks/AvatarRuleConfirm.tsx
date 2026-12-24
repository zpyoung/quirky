import { BookCheck } from 'lucide-react'
import { avatarRuleDelegationLimit } from '../../../../../shared/avatar/avatar-rules'
import { translate } from '@/i18n/i18n'
import type { AvatarRule } from '../../../../../shared/avatar/avatar-types'
import { DecisionActionError } from './AvatarDecisionControls'
import { avatarRuleFields, type AvatarRuleFields } from '../avatar-rule-rows'
import { AvatarRuleCoverage } from './AvatarRuleCoverage'
import { AvatarRuleKindTag, AvatarRuleScopeChip } from './AvatarRuleScopeChip'
import { useAvatarVerb } from './use-avatar-verb'

function conditionLabel({ verb, value }: { verb: string; value: string }): string {
  switch (`${verb}:${value}`) {
    case 'worktree.rm:merged':
      return translate('components.avatar.rules.conditionMergedWorktrees', 'only merged worktrees')
    case 'automation.remove:finished':
      return translate(
        'components.avatar.rules.conditionFinishedAutomations',
        'only finished automations'
      )
    case 'automation.remove:disabled':
      return translate(
        'components.avatar.rules.conditionDisabledAutomations',
        'only disabled automations'
      )
    case 'heimdall.remove:disarmed':
      return translate(
        'components.avatar.rules.conditionDisarmedWatchers',
        'only disarmed watchers'
      )
    case 'heimdall.remove:finished':
      return translate(
        'components.avatar.rules.conditionFinishedWatchers',
        'only finished watchers'
      )
    case 'orchestration.abandon:stopped':
      return translate(
        'components.avatar.rules.conditionStoppedOrchestrations',
        'only stopped orchestrations'
      )
    default:
      return translate('components.avatar.rules.conditionOther', 'only when {{condition}}', {
        condition: value
      })
  }
}

function ruleFieldText(fields: AvatarRuleFields): React.JSX.Element[] {
  const items: React.JSX.Element[] = []
  if (fields.pattern !== null) {
    const { kind, value } = fields.pattern
    items.push(
      <code
        key="pattern"
        data-testid="avatar-rule-pattern"
        className="rounded bg-muted px-1 py-0.5 font-mono text-foreground [overflow-wrap:anywhere]"
      >
        {kind === 'command'
          ? translate('components.avatar.rules.patternCommand', 'approve {{command}}', {
              command: value
            })
          : value}
      </code>
    )
  }
  if (fields.condition !== null) {
    items.push(
      <span key="condition" data-testid="avatar-rule-condition">
        {conditionLabel(fields.condition)}
      </span>
    )
  }
  if (fields.neverRemovesUnmerged) {
    items.push(
      <span key="limit" data-testid="avatar-rule-limit">
        {translate('components.avatar.rules.neverUnmerged', 'Never removes unmerged work')}
      </span>
    )
  }
  if (fields.holdsOnScriptChange) {
    items.push(
      <span key="script" data-testid="avatar-rule-script-hold">
        {translate('components.avatar.rules.holdsOnScriptChange', 'Holds if the script changes')}
      </span>
    )
  }
  return items
}

/** What an action rule matches and limits: its pattern, its condition and its fixed limits. */
export function AvatarRuleFieldList({ rule }: { rule: AvatarRule }): React.JSX.Element | null {
  const fields = avatarRuleFields(rule)
  const delegationLimit = avatarRuleDelegationLimit(rule)
  const recipient =
    rule.action?.verb === 'bot_gmail_send' && rule.action.effect === 'allow'
      ? rule.action.recipient
      : undefined
  if (fields === null && recipient === undefined && delegationLimit === null) {
    return null
  }
  return (
    <div
      data-testid="avatar-rule-fields"
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
    >
      {fields === null ? null : ruleFieldText(fields)}
      {delegationLimit === null ? null : (
        <span data-testid="avatar-rule-delegation-limit">{delegationLimit}</span>
      )}
      {recipient === undefined ? null : (
        <span className="break-all">
          {translate(
            'components.avatar.rules.gmailRecipient',
            'Send Gmail replies without asking only to {{recipient}}',
            { recipient }
          )}
        </span>
      )}
    </div>
  )
}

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
      <AvatarRuleFieldList rule={rule} />
      <DecisionActionError error={verb.error} />
    </div>
  )
}

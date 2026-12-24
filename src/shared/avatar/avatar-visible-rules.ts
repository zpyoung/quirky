import { ruleIsConfirmed } from './avatar-rules'

export type StandingRule = {
  id: string
  text: string
  createdBy: string
  createdAt: string
  removedAt: string | null
}
import type {
  ActionRuleSpec,
  AvatarCoverableKind,
  AvatarRule,
  AvatarRuleKind,
  RuleScope
} from './avatar-types'

const RULE_TEXT_MAX = 500

export const AVATAR_RULE_CONFIRMATION_GUIDANCE =
  'For proposed rules, Quirky on the Mac shows a "Make it a rule" button at the bottom of this chat; on the phone, use "Confirm" in the avatar\'s Rules screen. Point the user to the button on their device; only their own click confirms the rule. Before saying a rule is still proposed, read `avatar.rules`: the user may have confirmed it during your turn.'

/**
 * One rule as the avatar sees it: its own rules and every workstream's standing rules, in one
 * shape. `inForce` is false only for a proposal waiting on your confirmation.
 */
export type AvatarVisibleRule = {
  id: string
  text: string
  kind: AvatarRuleKind
  action: ActionRuleSpec | null
  scope: RuleScope
  coversKinds: AvatarCoverableKind[] | null
  /** `avatar`: the avatar's rules list. `workstream`: a workstream's standing rule its liaison follows. */
  source: 'avatar' | 'workstream'
  state: 'active' | 'proposed'
  inForce: boolean
  /** You made or confirmed it, so it may authorize, not only restrict. */
  confirmed: boolean
}

/** Live workstream standing rules, grouped by workstream. */
export type WorkstreamStandingRules = { workstreamId: string; rules: StandingRule[] }[]

function fromAvatarRule(rule: AvatarRule): AvatarVisibleRule | null {
  if (rule.state === 'removed' || rule.removedAt !== null) {
    return null
  }
  return {
    id: rule.id,
    text: rule.text,
    kind: rule.kind,
    action: rule.action,
    scope: rule.scope,
    coversKinds: rule.coversKinds,
    source: 'avatar',
    state: rule.state,
    inForce: rule.state === 'active',
    confirmed: ruleIsConfirmed(rule)
  }
}

function fromStandingRule(workstreamId: string, rule: StandingRule): AvatarVisibleRule {
  return {
    id: rule.id,
    text: rule.text,
    kind: 'judgment',
    action: null,
    scope: { kind: 'workstream', id: workstreamId },
    coversKinds: null,
    source: 'workstream',
    state: 'active',
    inForce: true,
    confirmed: rule.createdBy === 'user'
  }
}

/** Every live rule the avatar must see: its proposed and active rules, then each workstream's standing rules. */
export function avatarVisibleRules(
  avatarRules: readonly AvatarRule[],
  workstreamRules: WorkstreamStandingRules
): AvatarVisibleRule[] {
  return [
    ...avatarRules.flatMap((rule) => fromAvatarRule(rule) ?? []),
    ...workstreamRules.flatMap(({ workstreamId, rules }) =>
      rules
        .filter((rule) => rule.removedAt === null)
        .map((rule) => fromStandingRule(workstreamId, rule))
    )
  ]
}

function asData(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

function scopeLabel(scope: RuleScope): string {
  return scope.kind === 'global' ? 'global' : `${scope.kind} ${scope.id ?? '?'}`
}

function ruleTag(rule: AvatarVisibleRule): string {
  if (rule.source === 'workstream') {
    return 'workstream standing rule; its liaison follows it; shown to you'
  }
  return rule.kind === 'action' && rule.action !== null
    ? `enforced by Quirky: ${rule.action.effect} ${rule.action.verb}`
    : 'shown to you'
}

function ruleLine(rule: AvatarVisibleRule): string {
  return `- ${rule.id} [${scopeLabel(rule.scope)}; ${ruleTag(rule)}] ${asData(rule.text.slice(0, RULE_TEXT_MAX))}`
}

function section(title: string, lines: string[]): string[] {
  return [title, ...(lines.length > 0 ? lines : ['- none']), '']
}

/**
 * The Rules section of a seed or rules update: the rules in force, then any proposals, listed
 * apart and labelled so the avatar never treats one as authority.
 */
export function avatarRulesSection(rules: readonly AvatarVisibleRule[]): string[] {
  const proposed = rules.filter((rule) => !rule.inForce)
  const lines = section('Rules:', rules.filter((rule) => rule.inForce).map(ruleLine))
  if (proposed.length > 0) {
    lines.push(
      'Proposed rules (NOT in force: they guide and authorize nothing until the user confirms them):',
      AVATAR_RULE_CONFIRMATION_GUIDANCE,
      ...proposed.map(ruleLine),
      ''
    )
  }
  return lines
}

/**
 * Quirky's note that the rules changed since the avatar last saw them. It replaces the earlier
 * list whole, so a removed rule simply disappears.
 */
export function formatRulesUpdate(rules: readonly AvatarVisibleRule[]): string {
  return [
    'Quirky: your rules changed. This list replaces every rules list you were given before:',
    '',
    ...avatarRulesSection(rules)
  ]
    .join('\n')
    .trimEnd()
}

import {
  LIFTABLE,
  LIFTABLE_HEIMDALL_COMMAND_KINDS,
  REMOVAL_CONDITIONS,
  type AvatarRuleCondition
} from './avatar-floor-lifting'
import {
  AVATAR_UNSETTLEABLE_KINDS,
  type ActionRulePattern,
  type ActionRuleSpec,
  type AvatarCoverableKind,
  type AvatarRule,
  type AvatarRuleAuthor,
  type AvatarRuleState,
  type AvatarTurnOrigin,
  type InboxItem,
  type RuleScope
} from './avatar-types'
import { parseWorkspaceKey } from '../workspace-scope'
import { getRepoIdFromWorktreeId } from '../worktree/id'

/** Where a call or item sits, for matching rule scopes. Unknown parts are null. */
export type AvatarRuleContext = {
  workstreamId: string | null
  /** An Avatar-owner registration covering a paired workspace, for refusals only. */
  refusingWorkstreamId?: string
  recipient?: string
  repoId: string | null
  projectId: string | null
  /** The bot whose session makes the call; absent for the avatar, so bot rules never bind it. */
  botId?: string | null
}

const SCOPE_SPECIFICITY: Record<RuleScope['kind'], number> = {
  bot: 4,
  workstream: 3,
  repo: 2,
  project: 1,
  global: 0
}

/** Higher is narrower: bot, then workstream, then repo, then project, then global. */
export function scopeSpecificity(scope: RuleScope): number {
  return SCOPE_SPECIFICITY[scope.kind]
}

function scopeMatches(scope: RuleScope, context: AvatarRuleContext): boolean {
  switch (scope.kind) {
    case 'global':
      return true
    case 'project':
      return scope.id !== null && scope.id === context.projectId
    case 'repo':
      return scope.id !== null && scope.id === context.repoId
    case 'workstream':
      return scope.id !== null && scope.id === context.workstreamId
    case 'bot':
      return scope.id !== null && scope.id === (context.botId ?? null)
  }
}

/** True when the rule is active and its scope covers the context. */
export function ruleApplies(rule: AvatarRule, context: AvatarRuleContext): boolean {
  return rule.state === 'active' && rule.removedAt === null && scopeMatches(rule.scope, context)
}

/** Only a rule you made or confirmed may authorize anything. */
export function ruleIsConfirmed(rule: AvatarRule): boolean {
  return rule.confirmedAt !== null || rule.createdBy === 'user'
}

/** A rule that only takes authority away: enforced at once, but never authorizes anything. */
export function ruleIsNarrowing(rule: Pick<AvatarRule, 'kind' | 'action'>): boolean {
  return (
    rule.kind === 'action' &&
    rule.action !== null &&
    (rule.action.effect === 'refuse' || rule.action.effect === 'addIrreversible')
  )
}

/** An avatar rule as a workstream's liaison sees it: what it may cite and read, nothing more. */
export type LiaisonAvatarRule = Pick<AvatarRule, 'id' | 'text' | 'scope'>

/** The avatar's live rules, with the rule context of the workstream they are read for. */
export type WorkstreamAvatarRules = {
  rules: readonly AvatarRule[]
  context: AvatarRuleContext
}

/**
 * The avatar rules a workstream's liaison may rely on: confirmed, active, authorizing rather than
 * narrowing, and scoped to the workstream, its repo or project, or global.
 */
export function rulesGuidingLiaison(source: WorkstreamAvatarRules): AvatarRule[] {
  return source.rules.filter(
    (rule) => ruleIsConfirmed(rule) && !ruleIsNarrowing(rule) && ruleApplies(rule, source.context)
  )
}

/** Unqualified scoped IDs cannot be used to export private rules to a different profile. */
export function guidesPairedLiaison(rule: AvatarRule): boolean {
  return (
    rule.scope.kind === 'global' &&
    rule.kind === 'judgment' &&
    rule.state === 'active' &&
    rule.removedAt === null &&
    ruleIsConfirmed(rule) &&
    rule.coversKinds?.includes('workstream-decision') === true
  )
}

/** The one repo every worktree member sits in, or null when they span several or there are none. */
export function workstreamRepoId(members: readonly { workspaceKey: string }[]): string | null {
  const repos = new Set(
    members.flatMap((member) => {
      const scope = parseWorkspaceKey(member.workspaceKey)
      return scope?.type === 'worktree' ? [getRepoIdFromWorktreeId(scope.worktreeId)] : []
    })
  )
  return repos.size === 1 ? [...repos][0] : null
}

/**
 * The state and confirmation a new rule starts with. Yours is active and confirmed; the avatar's
 * is active only when it narrows, and otherwise waits as `proposed` for `avatar.ruleConfirm`.
 * That includes `allowFloor`, which grants authority.
 */
export function newAvatarRuleState(
  rule: Pick<AvatarRule, 'kind' | 'action'>,
  createdBy: AvatarRuleAuthor,
  now: number
): { state: AvatarRuleState; confirmedAt: number | null } {
  if (createdBy === 'user') {
    return { state: 'active', confirmedAt: now }
  }
  return { state: ruleIsNarrowing(rule) ? 'active' : 'proposed', confirmedAt: null }
}

/**
 * The allow or refuse rule that decides a verb here: the most specific applicable one, with
 * refuse beating allow at equal scope. An allow rule counts only once confirmed. Null when none.
 * An `allowFloor` rule is neither, and is read by `floorLiftingRule`.
 */
export function effectiveActionRule(
  rules: readonly AvatarRule[],
  verb: string,
  context: AvatarRuleContext
): AvatarRule | null {
  let best: AvatarRule | null = null
  const refusalContext =
    context.refusingWorkstreamId === undefined
      ? context
      : { ...context, workstreamId: context.refusingWorkstreamId }
  for (const rule of rules) {
    const action = rule.kind === 'action' ? rule.action : null
    if (
      action === null ||
      action.verb !== verb ||
      !ruleApplies(rule, action.effect === 'refuse' ? refusalContext : context) ||
      (action.recipient !== undefined && action.recipient !== context.recipient)
    ) {
      continue
    }
    if (action.effect === 'addIrreversible' || action.effect === 'allowFloor') {
      continue
    }
    if (action.effect === 'allow' && !ruleIsConfirmed(rule)) {
      continue
    }
    if (best === null || outranks(rule, best)) {
      best = rule
    }
  }
  return best
}

function outranks(candidate: AvatarRule, current: AvatarRule): boolean {
  const candidateRank = scopeSpecificity(candidate.scope)
  const currentRank = scopeSpecificity(current.scope)
  if (candidateRank !== currentRank) {
    return candidateRank > currentRank
  }
  return candidate.action?.effect === 'refuse' && current.action?.effect !== 'refuse'
}

/** What the gate learned about one call, for judging whether an `allowFloor` rule covers it. */
export type FloorLiftingFacts = {
  /** The `heimdall:command` kind; read when `heimdallCommandKind` is absent. */
  commandKind?: string
  /** Matches an approval request against a rule's pattern, including its script digest. */
  pattern?: {
    matches: (
      pattern: Required<Pick<ActionRulePattern, 'kind' | 'value'>> &
        Pick<ActionRulePattern, 'scriptDigest'>
    ) => boolean
  }
  /** Whether the removal condition holds on freshly read state. Absent or unknown fails closed. */
  conditionHolds?: (condition: AvatarRuleCondition) => boolean
  heimdallCommandKind?: string
}

function liftRequirementsMet(rule: AvatarRule, verb: string, facts: FloorLiftingFacts): boolean {
  const action = rule.action
  if (action === null) {
    return false
  }
  const { pattern, condition } = action
  if (verb === 'approval.respond') {
    if (pattern === undefined || condition !== undefined || facts.pattern === undefined) {
      return false
    }
    return facts.pattern.matches({
      kind: pattern.kind,
      value: pattern.value,
      scriptDigest: pattern.scriptDigest
    })
  }
  if (pattern !== undefined) {
    return false
  }
  if (verb === 'heimdall:command') {
    const kind = facts.heimdallCommandKind ?? facts.commandKind
    return (
      condition === undefined &&
      LIFTABLE_HEIMDALL_COMMAND_KINDS.some((liftable) => liftable === kind)
    )
  }
  if (condition === undefined) {
    return true
  }
  return (
    (REMOVAL_CONDITIONS[verb] ?? []).includes(condition) &&
    facts.conditionHolds?.(condition) === true
  )
}

/**
 * The confirmed, active `allowFloor` rule that lets the avatar skip the floor reasons in
 * `LIFTABLE[verb]` for this call, or null. The most specific rule whose pattern and condition the
 * `facts` satisfy wins, and a refuse rule for the verb at the same or a narrower scope beats it.
 * The gate reads the facts; this only decides.
 */
export function floorLiftingRule(
  rules: readonly AvatarRule[],
  verb: string,
  context: AvatarRuleContext,
  facts: FloorLiftingFacts
): AvatarRule | null {
  if (!Object.hasOwn(LIFTABLE, verb)) {
    return null
  }
  let best: AvatarRule | null = null
  let refusedAt = -1
  for (const rule of rules) {
    const action = rule.kind === 'action' ? rule.action : null
    if (action === null || action.verb !== verb || !ruleApplies(rule, context)) {
      continue
    }
    if (action.effect === 'refuse') {
      refusedAt = Math.max(refusedAt, scopeSpecificity(rule.scope))
      continue
    }
    if (
      action.effect === 'allowFloor' &&
      ruleIsConfirmed(rule) &&
      liftRequirementsMet(rule, verb, facts) &&
      (best === null || scopeSpecificity(rule.scope) > scopeSpecificity(best.scope))
    ) {
      best = rule
    }
  }
  return best !== null && refusedAt >= scopeSpecificity(best.scope) ? null : best
}

/** The gate's rule verdict for a verb, before the floor. `hostedReview.merge` needs an allow. */
export function actionRuleVerdict(
  rules: readonly AvatarRule[],
  verb: string,
  context: AvatarRuleContext
):
  | { kind: 'pass'; ruleId: string | null }
  | { kind: 'refused'; ruleId: string }
  | { kind: 'merge-not-allowed' } {
  const rule = effectiveActionRule(rules, verb, context)
  if (rule?.action?.effect === 'refuse') {
    return { kind: 'refused', ruleId: rule.id }
  }
  if (verb === 'hostedReview.merge' && rule?.action?.effect !== 'allow') {
    return { kind: 'merge-not-allowed' }
  }
  return { kind: 'pass', ruleId: rule?.id ?? null }
}

/** True when an applicable `addIrreversible` rule names the verb, so the call holds for you. */
export function ruleAddsIrreversible(
  rules: readonly AvatarRule[],
  verb: string,
  context: AvatarRuleContext
): boolean {
  return rules.some(
    (rule) =>
      rule.kind === 'action' &&
      rule.action?.verb === verb &&
      rule.action.effect === 'addIrreversible' &&
      ruleApplies(rule, context)
  )
}

/**
 * The rule context an inbox item records. Items record no project, and many no repo; the main
 * process reads both from the item's host when a repo or project rule needs them.
 */
export function inboxItemRuleContext(item: Pick<InboxItem, 'source'>): AvatarRuleContext {
  return {
    workstreamId: item.source.workstreamId ?? null,
    repoId: item.source.repoId ?? null,
    projectId: null
  }
}

/** True when matching the scope against an item needs the repo or project its host knows. */
export function scopeNeedsItemHost(scope: RuleScope): boolean {
  return scope.kind === 'repo' || scope.kind === 'project'
}

function isUnsettleableKind(kind: AvatarCoverableKind): boolean {
  return AVATAR_UNSETTLEABLE_KINDS.some((unsettleable) => unsettleable === kind)
}

/** The verbs that settle each kind, per the Settle table. A kind with none is settled only by a judgment rule. */
const SETTLE_VERBS_BY_KIND: Partial<Record<AvatarCoverableKind, readonly string[]>> = {
  'loop-cap': ['loops:resume', 'loops:edit'],
  'loop-needs-you': ['loops:resume'],
  'loop-paused': ['loops:resume'],
  'heimdall-escalation': ['heimdall:command'],
  ask: ['ask.answer']
}

/**
 * True when the rule is about this item: an action rule names the kind's settle verb, and a
 * judgment rule lists the kind among the kinds it covers.
 */
export function ruleCoversItem(
  rule: Pick<AvatarRule, 'kind' | 'action' | 'coversKinds'>,
  kind: AvatarCoverableKind
): boolean {
  if (rule.kind === 'action') {
    const verb = rule.action?.verb
    return verb !== undefined && (SETTLE_VERBS_BY_KIND[kind] ?? []).includes(verb)
  }
  return rule.coversKinds?.includes(kind) ?? false
}

/** The kinds a judgment rule proposed from these items may cover: theirs, minus the kinds that are yours. */
export function settleableKinds<K extends AvatarCoverableKind>(kinds: readonly K[]): K[] {
  return [...new Set(kinds)].filter((kind) => !isUnsettleableKind(kind) && kind !== 'reopened')
}

/**
 * Why `avatar_settle` may not settle this item under this rule, or null when it may. The rule
 * must be confirmed, active, authorizing (judgment or allow), in scope and about the item's kind;
 * the item must be open, off the floor, and of a kind the avatar may settle.
 */
export function settleRefusal(
  rule: AvatarRule,
  item: InboxItem,
  context: AvatarRuleContext = inboxItemRuleContext(item)
): string | null {
  if (item.state !== 'held' && item.state !== 'batched') {
    return 'item-not-open'
  }
  if (isUnsettleableKind(item.kind)) {
    return 'kind-is-yours'
  }
  if (item.floor !== null) {
    return 'item-on-floor'
  }
  if (!ruleIsConfirmed(rule)) {
    return 'rule-unconfirmed'
  }
  if (rule.kind === 'action' && rule.action?.effect !== 'allow') {
    return 'rule-does-not-authorize'
  }
  if (!ruleApplies(rule, context)) {
    return 'rule-out-of-scope'
  }
  if (!ruleCoversItem(rule, item.kind)) {
    return 'rule-does-not-cover'
  }
  return null
}

/**
 * Why a rule may not answer a question of this kind, or null when it may. The same checks as
 * `settleRefusal` for a question that is no inbox item: confirmed, authorizing, in scope, covering.
 */
export function questionAnswerRefusal(
  rule: AvatarRule,
  kind: AvatarCoverableKind,
  context: AvatarRuleContext
): string | null {
  if (!ruleIsConfirmed(rule)) {
    return 'rule-unconfirmed'
  }
  if (rule.kind === 'action' && rule.action?.effect !== 'allow') {
    return 'rule-does-not-authorize'
  }
  if (!ruleApplies(rule, context)) {
    return 'rule-out-of-scope'
  }
  return ruleCoversItem(rule, kind) ? null : 'rule-does-not-cover'
}

/**
 * The limits of an `allowFloor` rule in words, appended to its text so a client that doesn't
 * render the pattern and condition still reads them.
 */
export function ruleLimitSuffix(
  action: Pick<ActionRuleSpec, 'verb' | 'pattern' | 'condition'>
): string {
  const parts: string[] = []
  if (action.pattern !== undefined) {
    parts.push(`Only for ${action.pattern.kind} \`${action.pattern.value}\`.`)
  }
  if (action.condition !== undefined) {
    parts.push(`Only when ${action.condition}.`)
  }
  if (action.verb === 'worktree.rm') {
    parts.push('Never removes unmerged work.')
  }
  return parts.length === 0 ? '' : ` ${parts.join(' ')}`
}

/** Names what prompted a proposal, appended to its text so the card shows it; empty when nothing did. */
export function ruleProposalSuffix(readAgent: string | undefined): string {
  return readAgent === undefined ? '' : ` Proposed after reading ${readAgent}.`
}

/** Omit unchanged coverage so a host from before coverage support still accepts confirmation. */
export function narrowedCoverage(
  proposed: readonly AvatarCoverableKind[],
  chosen: readonly AvatarCoverableKind[]
): AvatarCoverableKind[] | undefined {
  const kept = proposed.filter((kind) => chosen.includes(kind))
  return kept.length < proposed.length ? kept : undefined
}

/** True when `avatar_settle` may settle the item under the rule. */
export function settleAllowed(
  rule: AvatarRule,
  item: InboxItem,
  context?: AvatarRuleContext
): boolean {
  return settleRefusal(rule, item, context) === null
}

/**
 * What `avatar_rule_remove` does with a rule. Never during an inbox turn; on your turn it holds
 * for you before removing an active narrowing action rule, and removes anything else.
 */
export function ruleRemovalOutcome(
  rule: AvatarRule,
  origin: AvatarTurnOrigin
): 'refuse' | 'hold' | 'remove' {
  if (origin === 'inbox') {
    return 'refuse'
  }
  if (rule.state === 'active' && ruleIsNarrowing(rule)) {
    return 'hold'
  }
  return 'remove'
}

import {
  REMOVAL_CONDITIONS,
  type AvatarRuleCondition
} from '../../shared/avatar/avatar-floor-lifting'
import { scopeSpecificity } from '../../shared/avatar/avatar-rules'
import type { ActionRulePattern, AvatarRule, RuleScope } from '../../shared/avatar/avatar-types'
import { parseApprovedCommand, patternScriptDigest } from './avatar-command-pattern'

/** True when a confirmed pattern asks for the same or less than the proposed one. */
function patternNarrows(current: ActionRulePattern | undefined, next: ActionRulePattern): boolean {
  if (current === undefined || current.kind !== next.kind) {
    return false
  }
  if (current.kind === 'tool') {
    return current.value === next.value
  }
  const wanted = parseApprovedCommand(current.value)
  const proposed = parseApprovedCommand(next.value)
  return (
    'argv' in wanted &&
    'argv' in proposed &&
    wanted.argv.every((token, index) => proposed.argv[index] === token)
  )
}

/**
 * True when `next` covers the same ground as `current` or less. A bot scope sits beside the
 * workspace scopes rather than inside them, so a rule moves into or out of one only unchanged; an
 * older client that reads a bot rule as some other scope can't rewrite it.
 */
export function scopeNarrowsOrEquals(current: RuleScope, next: RuleScope): boolean {
  if (next.kind === current.kind) {
    return next.id === current.id
  }
  if (next.kind === 'bot' || current.kind === 'bot') {
    return false
  }
  return scopeSpecificity(next) > scopeSpecificity(current)
}

function withScriptDigest(
  pattern: ActionRulePattern,
  scope: RuleScope,
  repoPathOf: ((repoId: string) => string | null) | undefined
): ActionRulePattern {
  const { scriptDigest: _digest, scriptSource: _source, ...plain } = pattern
  const repoPath =
    scope.kind === 'repo' && scope.id !== null ? (repoPathOf?.(scope.id) ?? null) : null
  const script = repoPath === null ? null : patternScriptDigest(repoPath, plain)
  return script === null
    ? plain
    : { ...plain, scriptDigest: script.digest, scriptSource: script.source }
}

/**
 * The action a confirmed rule keeps, given what you narrowed. Refuses any pattern or condition
 * that asks for more than the avatar proposed; a kept pattern is re-pinned to the repo's script.
 */
export function confirmedRuleAction(
  current: AvatarRule,
  params: { scope?: RuleScope; pattern?: ActionRulePattern; condition?: AvatarRuleCondition },
  repoPathOf: ((repoId: string) => string | null) | undefined
): { ok: true; action: AvatarRule['action'] | undefined } | { ok: false; message: string } {
  const { action } = current
  if (action === null) {
    return { ok: true, action: undefined }
  }
  const pattern = params.pattern === undefined ? action.pattern : params.pattern
  if (params.pattern !== undefined && !patternNarrows(action.pattern, params.pattern)) {
    return { ok: false, message: "Confirming may only narrow the rule's pattern." }
  }
  const condition = params.condition ?? action.condition
  if (
    params.condition !== undefined &&
    (action.condition !== undefined
      ? action.condition !== params.condition
      : !(REMOVAL_CONDITIONS[action.verb] ?? []).includes(params.condition))
  ) {
    return { ok: false, message: "Confirming may only narrow the rule's condition." }
  }
  if (pattern === undefined && condition === undefined) {
    return { ok: true, action: undefined }
  }
  const scope = params.scope ?? current.scope
  return {
    ok: true,
    action: {
      ...action,
      ...(pattern === undefined ? {} : { pattern: withScriptDigest(pattern, scope, repoPathOf) }),
      ...(condition === undefined ? {} : { condition })
    }
  }
}

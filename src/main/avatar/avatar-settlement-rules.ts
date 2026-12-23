import {
  scopeNeedsItemHost,
  settleRefusal,
  type AvatarRuleContext
} from '../../shared/avatar/avatar-rules'
import type { AvatarRule, InboxItem } from '../../shared/avatar/avatar-types'
import type { AvatarRpcPort } from './avatar-rpc-port'
import { resolveInboxItemRuleContext } from './avatar-target-resolution'
import type { AvatarTerminalQuestionPort } from './avatar-terminal-questions'

/** Checks a settlement against its confirmed rule and the scope known by the owning host. */
export async function avatarSettlementRuleRefusal(
  rpc: AvatarRpcPort,
  rule: AvatarRule,
  item: InboxItem,
  terminalQuestions?: AvatarTerminalQuestionPort
): Promise<string | null> {
  if (item.kind === 'permission') {
    if (!terminalQuestions?.read(item)) {
      return 'terminal-question-unavailable'
    }
    if (rule.kind !== 'judgment') {
      return 'rule-does-not-cover'
    }
    const open =
      item.state === 'direct' ||
      item.state === 'held' ||
      item.state === 'batched' ||
      item.state === 'delivered-direct'
    item = { ...item, kind: 'ask', state: open ? 'held' : item.state }
  }
  const refusal = settleRefusal(rule, item)
  if (refusal !== 'rule-out-of-scope' || !scopeNeedsItemHost(rule.scope)) {
    return refusal
  }
  let context: AvatarRuleContext
  try {
    context = await resolveInboxItemRuleContext(rpc, item)
  } catch {
    return 'rule-scope-unresolved'
  }
  return settleRefusal(rule, item, context)
}

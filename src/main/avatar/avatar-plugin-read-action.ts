import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import type { RpcPlan } from './avatar-gate-rpc-plan'

/** The owning plugin host enforces read declarations, generation and project grants. */
export function isReadOnlyPluginAction(call: PreparedAvatarCall): boolean {
  if (call.method !== 'plugins.runAction') {
    return false
  }
  const parsed = PluginRunActionParams.safeParse(call.params)
  return parsed.success && parsed.data.readOnly === true
}

/** A plugin read neither needs write consent nor resolves a waiting item. */
export function pluginReadPlan(call: PreparedAvatarCall, summary: string): RpcPlan {
  return {
    call,
    resolved: null,
    reasons: [],
    liftedRuleId: null,
    liftedReasons: [],
    actionRuleId: null,
    releaseItem: null,
    card: { summary, commands: [], worktreeId: null },
    approval: null
  }
}

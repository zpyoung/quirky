import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import type { RpcPlan } from './avatar-gate-rpc-plan'
import type { AvatarRpcPort } from './avatar-rpc-port'
import type { CallFrame } from './avatar-gate-services'

const actionCatalog = PluginRunActionParams.omit({ input: true }).passthrough().array()

/** The owning plugin host enforces read declarations, generation and project grants. */
export function isReadOnlyPluginAction(call: PreparedAvatarCall): boolean {
  if (call.method !== 'plugins.runAction') {
    return false
  }
  const parsed = PluginRunActionParams.safeParse(call.params)
  return parsed.success && parsed.data.readOnly === true
}

/** Uses the owning host's reviewed read declarations when the caller leaves out the read marker. */
export async function declaredPluginReadCall(
  rpc: AvatarRpcPort,
  frame: Pick<CallFrame, 'hostId' | 'bot'>,
  call: PreparedAvatarCall
): Promise<PreparedAvatarCall | null> {
  if (frame.bot !== undefined || call.method !== 'plugins.runAction') {
    return null
  }
  const parsed = PluginRunActionParams.safeParse(call.params)
  if (!parsed.success) {
    return null
  }
  if (parsed.data.readOnly === true) {
    return call
  }
  try {
    const catalog = actionCatalog.parse(await rpc.call(frame.hostId, 'plugins.listActions', {}))
    const { pluginKey, projectKey, version, name } = parsed.data
    if (
      catalog.some(
        (action) =>
          action.pluginKey === pluginKey &&
          action.projectKey === projectKey &&
          action.version === version &&
          action.name === name &&
          action.readOnly === true
      )
    ) {
      return { ...call, params: { ...parsed.data, readOnly: true } }
    }
  } catch {
    // unavailable or older hosts cannot establish a read declaration
  }
  return null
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

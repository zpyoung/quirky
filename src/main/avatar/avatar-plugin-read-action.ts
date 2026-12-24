import { z } from 'zod'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import type { RpcPlan } from './avatar-gate-rpc-plan'
import type { AvatarRpcPort } from './avatar-rpc-port'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { avatarPluginProject } from './avatar-plugin-create-action'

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
    const { pluginKey, generation, projectKey, version, name } = parsed.data
    // a read at another generation goes on to the write check, which refuses it with the current one
    if (
      catalog.some(
        (action) =>
          action.pluginKey === pluginKey &&
          action.generation === generation &&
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

const STATUS_ONLY_KEYS = new Set(['id', 'status', 'ifRevision'])
const SHOWN_ISSUE = z.looseObject({
  ok: z.literal(true),
  value: z.looseObject({ issue: z.looseObject({ id: z.string(), status: z.string() }) })
})

/**
 * Turns a status-only issue update into a read of that issue when it already has that status, so
 * closing an issue someone else closed asks nothing and fails nothing.
 */
async function alreadySetIssueStatusRead(
  rpc: AvatarRpcPort,
  frame: Pick<CallFrame, 'hostId' | 'bot'>,
  call: PreparedAvatarCall
): Promise<PreparedAvatarCall | null> {
  if (frame.bot !== undefined || call.method !== 'plugins.runAction') {
    return null
  }
  const parsed = PluginRunActionParams.safeParse(call.params)
  if (!parsed.success || parsed.data.readOnly === true) {
    return null
  }
  const { pluginKey, projectKey, name, input } = parsed.data
  const { id, status } = input
  if (
    typeof id !== 'string' ||
    typeof status !== 'string' ||
    typeof input.ifRevision !== 'number' ||
    Object.keys(input).some((key) => !STATUS_ONLY_KEYS.has(key))
  ) {
    return null
  }
  try {
    const catalog = actionCatalog.parse(await rpc.call(frame.hostId, 'plugins.listActions', {}))
    const inProject = catalog.filter(
      (action) => action.pluginKey === pluginKey && action.projectKey === projectKey
    )
    const update = inProject.find((action) => action.name === name)
    const show = inProject.find((action) => action.name === 'show' && action.readOnly === true)
    if (update === undefined || typeof update.statusSummary !== 'string' || show === undefined) {
      return null
    }
    const read = {
      pluginKey,
      generation: show.generation,
      projectKey,
      version: show.version,
      name: show.name,
      readOnly: true,
      input: { id }
    }
    const shown = SHOWN_ISSUE.safeParse(await rpc.call(frame.hostId, 'plugins.runAction', read))
    return shown.success &&
      shown.data.value.issue.id === id &&
      shown.data.value.issue.status === status
      ? { ...call, params: read }
      : null
  } catch {
    return null
  }
}

/** Plans the read that replaces a status update the issue already has, or null. */
export async function planAlreadySetIssueStatus(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall
): Promise<RpcPlan | null> {
  const read = await alreadySetIssueStatusRead(svc.deps.rpc, frame, call)
  return read === null ? null : planPluginRead(svc, frame, read)
}

/** Plugin reads retain action refusals, including when the host cannot resolve their project. */
export async function planPluginRead(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall
): Promise<RpcPlan | null> {
  const read = await declaredPluginReadCall(svc.deps.rpc, frame, call)
  if (read === null) {
    return null
  }
  const params = PluginRunActionParams.parse(read.params)
  const rules = svc.deps.stores.rules.listActive()
  const needsScope = rules.some(
    (rule) =>
      rule.kind === 'action' &&
      rule.action?.verb === frame.verb.name &&
      (rule.action.effect === 'allow' || rule.action.effect === 'refuse') &&
      rule.scope.kind !== 'global' &&
      rule.scope.kind !== 'bot'
  )
  const identity = needsScope ? await avatarPluginProject(svc, frame, params.projectKey) : null
  if (
    needsScope &&
    identity === null &&
    rules.some(
      (rule) =>
        rule.kind === 'action' &&
        rule.action?.verb === frame.verb.name &&
        rule.action.effect === 'refuse' &&
        rule.scope.kind !== 'bot'
    )
  ) {
    throw svc.refuse(
      frame,
      'avatar_rule_refused',
      'Cannot establish that this plugin read is outside a refuse rule.'
    )
  }
  svc.applyActionRules(
    frame,
    identity?.context ?? {
      workstreamId: null,
      repoId: null,
      projectId: null
    }
  )
  return pluginReadPlan(read, svc.summarize(frame))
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

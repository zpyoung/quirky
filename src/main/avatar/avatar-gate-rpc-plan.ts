import { z } from 'zod'
import { pinOutsiderMerge, prepareRequestedMerge } from './avatar-gate-merge'
import { inboxItemTargetKeys } from '../../shared/avatar/avatar-hold-keys'
import { LIFTABLE } from '../../shared/avatar/avatar-floor-lifting'
import {
  actionRuleVerdict,
  floorLiftingRule,
  ruleAddsIrreversible,
  type AvatarRuleContext,
  type FloorLiftingFacts
} from '../../shared/avatar/avatar-rules'
import {
  AVATAR_SETTLE_ROUTED_KINDS,
  avatarTargetKey,
  type AvatarRule,
  type InboxItem,
  type InboxItemState,
  type TurnScope
} from '../../shared/avatar/avatar-types'
import type { AvatarRpcVerb, PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import { chatWorktree } from './avatar-agent-location'
import { requireAgentCapability } from './avatar-agent-message'
import { requireAskBeforeCommandsHost } from './avatar-launch-permission-host'
import { approvalFacts, approvedActionHolds, requestInputDigest } from './avatar-approval-judgment'
import {
  readHeimdallApproval,
  readPendingRequests,
  type PendingRequest
} from './avatar-chat-requests'
import { matchesPattern, patternScriptDigest } from './avatar-command-pattern'
import type { AvatarFloorReason } from './avatar-floor-hold'
import { AvatarGateError } from './avatar-gate-contract'
import { needsVerifiedHold, verifiedDisplay } from './avatar-gate-verified'
import { undelegatedRuleLimit } from './avatar-rule-limit'
import type { AvatarGateServices, AvatarHoldCard, CallFrame } from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { readRemovalConditions, type RemovalConditionFacts } from './avatar-removal-conditions'
import {
  folderHasActiveAgent,
  readAvatarTargetState,
  resolveAvatarTarget,
  type ResolvedAvatarTarget
} from './avatar-target-resolution'
import { targetInTurnScope } from './avatar-turn-scope'
import { wakeCoversTarget, wakeScopeCoversTarget } from './avatar-user-request'
import { planAlreadySetIssueStatus, planPluginRead } from './avatar-plugin-read-action'
import { planPluginCreation } from './avatar-plugin-create-action'
import { readAvatarWorktreeLocalFiles } from './avatar-worktree-local-files'
import { avatarWorktreeLocalFilesDisplay } from '../../shared/avatar/avatar-worktree-removal'

export const OPEN_ITEM_STATES: readonly InboxItemState[] = [
  'held',
  'batched',
  'direct',
  'delivered-direct'
]

/** Verbs whose target is an agent, so a paired host must serve the avatar's agent methods. */
const REMOTE_AGENT_VERBS: ReadonlySet<string> = new Set(['agent.interrupt', 'approval.respond'])

// judged by what they do rather than by where they point: an approval by the request it approves,
// a settings change by always holding
const AUTHORITY_JUDGED_BY_REASON: ReadonlySet<string> = new Set([
  'approval.respond',
  'settings.set'
])

const CHAT_APPROVAL = z.looseObject({
  kind: z.literal('chat'),
  sessionId: z.string(),
  requestId: z.string(),
  decision: z.enum(['approve', 'deny'])
})
const HEIMDALL_APPROVAL = z.looseObject({
  kind: z.literal('heimdall'),
  target: z.looseObject({ watcherId: z.string() }),
  decision: z.enum(['approve', 'deny'])
})
const COMMAND_KIND = z.looseObject({ command: z.looseObject({ kind: z.string() }) })

/** The request an `approval.respond` call would answer, as the host read it just now. */
export type ReadApproval =
  | { kind: 'chat'; sessionId: string; request: PendingRequest; inputDigest: string }
  | {
      kind: 'heimdall'
      watcherId: string
      inputDigest: string
      /** The plan read for this call; dispatch approves exactly this, fenced by the owner read with it. */
      open: NonNullable<Awaited<ReturnType<typeof readHeimdallApproval>>>
    }

export type RpcPlan = {
  call: PreparedAvatarCall
  resolved: ResolvedAvatarTarget | null
  /** What still holds after any rule lifted what it may. */
  reasons: AvatarFloorReason[]
  /** The `allowFloor` rule that lifted reasons for this call, or null. */
  liftedRuleId: string | null
  /** The reasons that rule lifted. */
  liftedReasons: AvatarFloorReason[]
  /** The allow rule that applies to the verb here, or null. */
  actionRuleId: string | null
  releaseItem: InboxItem | null
  card: AvatarHoldCard
  approval: ReadApproval | null
}

function settleRouted(item: InboxItem): boolean {
  return AVATAR_SETTLE_ROUTED_KINDS.some((kind) => kind === item.kind)
}

/**
 * An open item on the target routes an inbox turn's mutation through `avatar_settle`; on your
 * turn, a call on a target your message names goes ahead and releases the item afterwards.
 */
function openItemCheck(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall,
  resolved: ResolvedAvatarTarget | null,
  scope: TurnScope | null
): InboxItem | null {
  if (resolved === null) {
    return null
  }
  const key = avatarTargetKey(resolved.target)
  const item = svc.deps.stores.inbox
    .listByState(OPEN_ITEM_STATES)
    .find((candidate) => settleRouted(candidate) && inboxItemTargetKeys(candidate).includes(key))
  if (item === undefined) {
    return null
  }
  if ((frame.turn?.origin ?? 'inbox') === 'inbox') {
    if (call.stopsWork) {
      return null
    }
    throw svc.refuse(
      frame,
      'avatar_use_settle',
      'This target has an open item; settle it instead.',
      {
        itemId: item.id
      }
    )
  }
  return scope !== null && targetInTurnScope(scope, resolved) ? item : null
}

async function readApproval(
  svc: AvatarGateServices,
  frame: CallFrame,
  call: PreparedAvatarCall
): Promise<ReadApproval | null> {
  const { rpc } = svc.deps
  const chat = CHAT_APPROVAL.safeParse(call.params)
  if (chat.success) {
    let requests: PendingRequest[]
    try {
      requests = await readPendingRequests(rpc, frame.hostId, chat.data.sessionId)
    } catch {
      throw svc.refuse(frame, 'avatar_state_changed', "Couldn't read what that chat is asking.", {
        sessionId: chat.data.sessionId
      })
    }
    const request = requests.find(
      (candidate) => candidate.itemId === chat.data.requestId && candidate.body.kind === 'approval'
    )
    if (request === undefined) {
      throw svc.refuse(frame, 'avatar_state_changed', 'That request is no longer waiting.', {
        sessionId: chat.data.sessionId,
        requestId: chat.data.requestId
      })
    }
    return {
      kind: 'chat',
      sessionId: chat.data.sessionId,
      request,
      inputDigest: requestInputDigest(request)
    }
  }
  const heimdall = HEIMDALL_APPROVAL.safeParse(call.params)
  if (!heimdall.success) {
    return null
  }
  const { watcherId } = heimdall.data.target
  let open: Awaited<ReturnType<typeof readHeimdallApproval>>
  try {
    open = await readHeimdallApproval(rpc, frame.hostId, watcherId)
  } catch {
    open = null
  }
  if (open === null) {
    throw svc.refuse(frame, 'avatar_state_changed', 'That watcher has no plan waiting.', {
      watcherId
    })
  }
  return { kind: 'heimdall', watcherId, inputDigest: JSON.stringify(open.scope), open }
}

async function resolveApprovalTarget(
  svc: AvatarGateServices,
  frame: CallFrame,
  approval: ReadApproval | null
): Promise<{ resolved: ResolvedAvatarTarget | null; worktreePath: string | null }> {
  if (approval?.kind !== 'chat') {
    return { resolved: null, worktreePath: null }
  }
  const location = await chatWorktree(svc.deps.rpc, frame.hostId, approval.sessionId)
  if (location === null) {
    return { resolved: null, worktreePath: null }
  }
  try {
    const resolved = await resolveAvatarTarget(svc.deps.rpc, {
      kind: 'worktree',
      id: location.worktreeId,
      hostId: frame.hostId,
      repoId: null
    })
    return { resolved, worktreePath: location.path }
  } catch {
    return { resolved: null, worktreePath: location.path }
  }
}

function liftingFacts(input: {
  verbName: string
  call: PreparedAvatarCall
  approval: ReadApproval | null
  worktreePath: string | null
  conditions: RemovalConditionFacts
}): FloorLiftingFacts {
  const kind = COMMAND_KIND.safeParse(input.call.params)
  const facts: FloorLiftingFacts = {
    ...(kind.success ? { heimdallCommandKind: kind.data.command.kind } : {}),
    conditionHolds: (condition) => input.conditions[condition] === true
  }
  if (input.verbName === 'approval.respond' && input.approval?.kind === 'chat') {
    const requestFacts = approvalFacts(input.approval.request)
    const { worktreePath } = input
    return {
      ...facts,
      pattern: {
        matches: (pattern) => {
          if (!matchesPattern(pattern, requestFacts, { worktreePath })) {
            return false
          }
          if (pattern.kind !== 'command') {
            return true
          }
          if (worktreePath === null) {
            return false
          }
          const current = patternScriptDigest(worktreePath, pattern)?.digest ?? null
          return (pattern.scriptDigest ?? null) === current
        }
      }
    }
  }
  return facts
}

/**
 * Plans one RPC verb call without side effects beyond reads and, off a dry run, refusal log rows:
 * prepares and resolves it, applies action rules, computes every floor reason, and lets a matching
 * `allowFloor` rule lift the reasons its verb lists. Throws `AvatarGateError` for a refusal.
 */
export async function planRpcCall(
  svc: AvatarGateServices,
  frame: CallFrame,
  verb: AvatarRpcVerb,
  rawArgs: unknown
): Promise<RpcPlan> {
  const { deps } = svc
  const prepared = verb.prepare(rawArgs, frame.hostId)
  if (!prepared.ok) {
    throw svc.refuse(frame, 'invalid_args', prepared.error.message)
  }
  let { call } = prepared
  frame.target = call.target
  if (call.refusal !== null) {
    throw svc.refuse(frame, 'avatar_verb_refused', call.refusal)
  }
  const read = await planPluginRead(svc, frame, call)
  if (read !== null) {
    return read
  }
  if (REMOTE_AGENT_VERBS.has(verb.name) && frame.hostId !== AVATAR_LOCAL_HOST_ID) {
    await requireAgentCapability(deps.rpc, frame.hostId).catch((error: unknown) => {
      throw error instanceof AvatarGateError
        ? svc.refuse(frame, error.code, error.message, error.detail)
        : error
    })
  }
  await requireAskBeforeCommandsHost(svc, frame, call.method, call.params)
  const approval = verb.name === 'approval.respond' ? await readApproval(svc, frame, call) : null
  const approvalTarget = await resolveApprovalTarget(svc, frame, approval)
  const resolved =
    approval !== null
      ? approvalTarget.resolved
      : call.target === null
        ? null
        : await svc.resolveTarget(frame, call.target)
  if (resolved !== null) {
    frame.target = resolved.target
  }
  const creation = await planPluginCreation(svc, frame, call)
  const alreadySet = creation === null ? null : await planAlreadySetIssueStatus(svc, frame, call)
  if (alreadySet !== null) {
    return alreadySet
  }
  const baseContext: AvatarRuleContext = creation?.context ??
    resolved?.context ?? { workstreamId: null, repoId: null, projectId: null }
  const context: AvatarRuleContext =
    frame.bot === undefined ? baseContext : { ...baseContext, botId: frame.bot.botId }
  const verdict = actionRuleVerdict(deps.stores.rules.listActive(), verb.name, context)
  const merge = await prepareRequestedMerge(svc, frame, call, resolved, verdict)
  call = merge.call
  const actionRuleId = svc.applyActionRules(frame, context, merge.requestedByUser)
  const wakeCovered = await wakeCoversTarget(frame.turn, deps.rpc, resolved, verb.name)
  const delegated =
    frame.bot === undefined &&
    actionRuleId !== null &&
    (frame.turn?.origin === 'user' || (call.method !== 'plugins.runAction' && wakeCovered))
  const scope = await svc.turnScope(frame.turn)
  const targetInScope =
    frame.turn?.origin === 'inbox'
      ? await wakeScopeCoversTarget(frame.turn, deps.rpc, resolved)
      : resolved !== null && scope !== null && targetInTurnScope(scope, resolved)
  const releaseItem =
    frame.bot === undefined ? openItemCheck(svc, frame, call, resolved, scope) : null
  const targetState =
    resolved === null ? {} : await readAvatarTargetState(deps.rpc, verb.name, call.params, resolved)
  const rules = deps.stores.rules.listActive()
  const reviewLocalFiles = verb.name === 'worktree.rm' && !frame.reviewedWorktreeBatch
  const removalFiles =
    reviewLocalFiles && resolved?.worktreeId
      ? await readAvatarWorktreeLocalFiles(deps.rpc, frame.hostId, resolved.worktreeId)
      : null
  const folderRemoval = removalFiles === 'folder-workspace'

  const reasons: AvatarFloorReason[] = []
  const methodDestructive =
    verb.name !== 'approval.respond' &&
    deps.isDestructive(prepared.call.method, prepared.call.params)
  if (methodDestructive || call.destructive) {
    reasons.push('destructive')
  }
  const ruleAddedIrreversible = ruleAddsIrreversible(rules, verb.name, context)
  if ((!folderRemoval && call.irreversible(targetState)) || ruleAddedIrreversible) {
    reasons.push('irreversible')
  }
  if (call.shellCommands.length > 0) {
    reasons.push('runs-command')
  }
  if (call.scopeChange(targetState)) {
    reasons.push('scope-change')
  }
  if (
    verb.authority === 'scoped' &&
    !AUTHORITY_JUDGED_BY_REASON.has(verb.name) &&
    (frame.bot === undefined
      ? !call.stopsWork &&
        !delegated &&
        creation?.inScope !== true &&
        (call.method === 'plugins.runAction' || !targetInScope)
      : !botMayAct(svc, frame.bot.botId, call, resolved))
  ) {
    reasons.push(svc.agentReadsFor(frame).length > 0 ? 'unsolicited' : 'out-of-scope')
  }
  if (call.uncapped) {
    reasons.push('uncapped-loop')
  }
  if (frame.bot?.origin === 'outsider') {
    reasons.push('outsider')
  }
  const inboxStartsWork =
    frame.bot === undefined && call.startsWork && (frame.turn?.origin ?? 'inbox') === 'inbox'
  if (inboxStartsWork && !delegated) {
    reasons.push('inbox-starts-work')
  }
  if (
    verb.name === 'agent.launch' &&
    (await folderHasActiveAgent(deps.rpc, frame.hostId, resolved))
  ) {
    reasons.push('busy-folder')
  }
  if (verb.name === 'settings.set') {
    reasons.push('settings')
  }
  if (approval !== null && approvalHolds(call, approval)) {
    reasons.push('approved-action')
  }

  const lift = await liftReasons({
    svc,
    verbName: verb.name,
    call,
    context,
    resolved,
    approval,
    worktreePath: approvalTarget.worktreePath,
    targetState,
    rules,
    ruleAddedIrreversible,
    hostId: frame.hostId,
    reasons
  })

  if (
    reviewLocalFiles &&
    removalFiles !== 'folder-workspace' &&
    (removalFiles === null || !removalFiles.complete || removalFiles.count > 0) &&
    !reasons.includes('irreversible')
  ) {
    reasons.push('irreversible')
  }

  let exactAction: string[] | undefined
  if (frame.bot?.origin === 'outsider' || call.method === 'plugins.runAction') {
    if (call.method === 'hostedReview.merge') {
      const pinned = await pinOutsiderMerge(svc, frame, call)
      call = pinned.call
      exactAction = pinned.details
    } else {
      exactAction = creation?.actionDetails ?? [call.method, JSON.stringify(call.params, null, 2)]
    }
  }
  const card: AvatarHoldCard = {
    summary: creation?.summary ?? svc.summarize(frame),
    commands: call.shellCommands.map((command) => ({
      command,
      repo: resolved?.context.repoId ?? null
    })),
    prompts: inboxStartsWork || frame.bot?.origin === 'outsider' ? call.prompts : [],
    ...(exactAction === undefined ? {} : { actionDetails: exactAction }),
    worktreeId: resolved?.worktreeId ?? null,
    ...(delegated || frame.bot ? {} : undelegatedRuleLimit(rules, actionRuleId, reasons))
  }
  if (reasons.length > 0 && needsVerifiedHold(verb.name, call)) {
    card.verified = {
      display: [
        ...(await verifiedDisplay(svc, frame, verb.name, call, resolved, targetState, approval)),
        ...(reviewLocalFiles
          ? removalFiles === 'folder-workspace'
            ? ['This is a folder workspace. Removing it does not delete files on disk.']
            : avatarWorktreeLocalFilesDisplay(removalFiles)
          : [])
      ]
    }
  }
  return {
    call,
    resolved,
    reasons,
    liftedRuleId: lift?.ruleId ?? null,
    liftedReasons: lift?.reasons ?? [],
    actionRuleId,
    releaseItem,
    card,
    approval
  }
}

/**
 * A bot acts without holding on work it starts against a known target, and on targets it created
 * itself, stops included. Anything else it touches, such as your chats and loops or another bot's,
 * is outside its scope and holds for you.
 */
function botMayAct(
  svc: AvatarGateServices,
  botId: string,
  call: PreparedAvatarCall,
  resolved: ResolvedAvatarTarget | null
): boolean {
  if (resolved === null) {
    return false
  }
  return call.startsWork || (svc.deps.bots?.ownsTarget(botId, resolved.target) ?? false)
}

function approvalHolds(call: PreparedAvatarCall, approval: ReadApproval): boolean {
  const decision = z.looseObject({ decision: z.string() }).safeParse(call.params)
  if (!decision.success || decision.data.decision !== 'approve') {
    return false
  }
  return (
    approval.kind === 'heimdall' ||
    approvedActionHolds(approval.request, approvalFacts(approval.request))
  )
}

async function liftReasons(input: {
  svc: AvatarGateServices
  verbName: string
  call: PreparedAvatarCall
  context: AvatarRuleContext
  resolved: ResolvedAvatarTarget | null
  approval: ReadApproval | null
  worktreePath: string | null
  targetState: { unmergedCommitCount?: number | null }
  rules: readonly AvatarRule[]
  ruleAddedIrreversible: boolean
  hostId: string
  reasons: AvatarFloorReason[]
}): Promise<{ ruleId: string; reasons: AvatarFloorReason[] } | null> {
  const { svc, verbName, reasons } = input
  const liftable: readonly string[] = LIFTABLE[verbName] ?? []
  if (!reasons.some((reason) => liftable.includes(reason))) {
    return null
  }
  const wantsCondition = input.rules.some(
    (rule) => rule.action?.verb === verbName && rule.action.condition !== undefined
  )
  const conditions: RemovalConditionFacts = wantsCondition
    ? await readRemovalConditions(svc.deps.rpc, input.hostId, verbName, input.call.params, {
        id: input.resolved?.target.id ?? '',
        worktreeId: input.resolved?.worktreeId ?? null
      })
    : {}
  const rule = floorLiftingRule(
    input.rules,
    verbName,
    input.context,
    liftingFacts({
      verbName,
      call: input.call,
      approval: input.approval,
      worktreePath: input.worktreePath,
      conditions
    })
  )
  if (rule === null) {
    return null
  }
  const mergedOnly = input.targetState.unmergedCommitCount === 0
  // irreversible lifts only when the unmerged count is known to be zero
  const lifts = (reason: AvatarFloorReason): boolean =>
    liftable.includes(reason) &&
    (reason !== 'irreversible' || (mergedOnly && !input.ruleAddedIrreversible))
  const lifted = reasons.filter(lifts)
  reasons.splice(0, reasons.length, ...reasons.filter((reason) => !lifts(reason)))
  return lifted.length === 0 ? null : { ruleId: rule.id, reasons: lifted }
}

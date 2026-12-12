import {
  CallerHintSchema,
  type AttributedCaller,
  type CallerHint
} from '../../../shared/public-rpc/caller-hint'
import { classifyMethod } from '../../../shared/public-rpc/method-classification'
import type {
  ApprovalCategory,
  DestructiveSpec
} from '../../../shared/public-rpc/public-method-spec'
import { publicSpecForMethod } from '../../../shared/public-rpc/public-methods'
import type { PublicSettingKey } from '../../../shared/rpc-contract/client-settings-params'
import type { OrchestrationSessionCaller } from '../orchestration/orchestration-caller-identity'
import { isGatedSession } from '../../avatar/avatar-session-identity'
import { getWorkstreamWorkerHooks } from '../orchestration/workstream-worker-hooks'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import type { RpcContext, RpcMethod, RpcRequest, RpcStreamingMethod } from './core'
import { isStreamingMethod } from './core'
import {
  rpcContextFromTransport,
  type RpcDispatchStreamingOptions
} from './dispatcher-stream-options'
import {
  getDestructivePreviewer,
  resolveApprovalCategoryForCall,
  resolveDestructiveForCall
} from './destructive-previewers'
import { recordField, resolveTargetWorktreeId } from './public-call-resolvers'
import { PublicRpcError } from './public-rpc-error'
import type { RpcCallerScope } from './rpc-caller-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import {
  isBoundaryMutation,
  boundaryApprovalRejoinKey,
  isOutsideWorkstream,
  orchestratorPaneKey,
  resolveBoundaryTarget,
  workstreamBoundaryFor,
  workstreamBoundaryReason,
  type WorkstreamBoundary
} from './workstream-boundary-gate'

const BOUNDARY_FALLBACK_CATEGORY: ApprovalCategory = 'file-overwrite-delete'

const MAX_HINT_FIELD_CHARS = 200
const SESSION_ID_LABEL_CHARS = 8

type PublicContractInput<M extends RpcMethod | RpcStreamingMethod> = {
  runtime: QuirkyRuntimeService
  method: M
  request: RpcRequest
  params: unknown
  callerScope: RpcCallerScope
  options: RpcDispatchStreamingOptions | undefined
  orchestrationCaller: OrchestrationSessionCaller | undefined
}

function clip(value: string): string {
  return value.slice(0, MAX_HINT_FIELD_CHARS)
}

/** A malformed hint reads as no hint, since it only ever labels the caller. */
export function readCallerHint(raw: unknown): CallerHint {
  const parsed = CallerHintSchema.safeParse(raw)
  return parsed.success ? parsed.data : {}
}

/** Admission refuses a hint naming the avatar; this keeps any other path from labeling a call as it. */
function withoutAvatarSession(hint: CallerHint): CallerHint {
  if (hint.agentSessionId === undefined || !isGatedSession(hint.agentSessionId)) {
    return hint
  }
  const { agentSessionId: _avatarSessionId, ...unattributed } = hint
  return unattributed
}

function attributedFromHint(claimed: CallerHint): AttributedCaller {
  const hint = withoutAvatarSession(claimed)
  const worktreeId = hint.worktreeId ? { worktreeId: clip(hint.worktreeId) } : {}
  const agentSessionId = hint.agentSessionId ? { agentSessionId: clip(hint.agentSessionId) } : {}
  if (hint.role === 'brain') {
    return { kind: 'brain', label: 'Brain', ...agentSessionId, ...worktreeId }
  }
  if (hint.agentSessionId) {
    const shortId = clip(hint.agentSessionId).slice(0, SESSION_ID_LABEL_CHARS)
    return { kind: 'agent-session', label: `Agent ${shortId}`, ...agentSessionId, ...worktreeId }
  }
  if (hint.terminalHandle) {
    return { kind: 'terminal', label: `Terminal ${clip(hint.terminalHandle)}`, ...worktreeId }
  }
  return { kind: 'script', label: 'Script', ...worktreeId }
}

/** A verified workstream orchestrator is named by its session record, never by what it claims. */
function attributedFromVerifiedSession(caller: OrchestrationSessionCaller): AttributedCaller {
  return {
    kind: 'agent-session',
    label: `Agent ${caller.sessionId.slice(0, SESSION_ID_LABEL_CHARS)}`,
    agentSessionId: caller.sessionId,
    worktreeId: caller.workspaceId
  }
}

/**
 * Names who a public call is attributed to. The transport scope decides the kind for phones and
 * paired desktops; an owner-scope call is named by its verified session when it has one, and
 * otherwise by the self-declared hint, which labels the caller without granting it anything.
 */
export function resolvePublicCaller(
  scope: RpcCallerScope,
  pairedDeviceId: string | undefined,
  hint: CallerHint,
  verifiedSession?: OrchestrationSessionCaller
): AttributedCaller {
  const deviceId = pairedDeviceId ? { deviceId: pairedDeviceId } : {}
  switch (scope.kind) {
    case 'mobile':
      return { kind: 'mobile', label: 'Phone', ...deviceId }
    case 'runtime-paired':
      return { kind: 'remote', label: 'Remote desktop', ...deviceId }
    case 'owner':
      return verifiedSession
        ? attributedFromVerifiedSession(verifiedSession)
        : attributedFromHint(hint)
  }
}

export function destructiveSpecFor(method: string, params: unknown): DestructiveSpec | undefined {
  const resolved = resolveDestructiveForCall(method, params)
  if (resolved) {
    return resolved
  }
  const classification = classifyMethod(method)
  if (classification?.kind === 'public') {
    return classification.spec.destructive
  }
  return classification?.kind === 'unstable' || classification?.kind === 'legacy-cli'
    ? classification.destructive
    : undefined
}

export function approvalCategoryFor(
  method: string,
  params: unknown,
  destructive: DestructiveSpec | undefined
): ApprovalCategory | undefined {
  return (
    resolveApprovalCategoryForCall(method, params) ??
    publicSpecForMethod(method)?.approvalCategory ??
    destructive?.category
  )
}

function usesApprovalContract(request: RpcRequest): boolean {
  return request.publicContract === 1 || request.method === 'orchestration.approvalAnswer'
}

/** Whether an opted-in call is destructive and unconfirmed, so it returns its preview and asks nothing. */
function returnsPreview(request: RpcRequest): boolean {
  return (
    usesApprovalContract(request) &&
    request.confirm !== true &&
    destructiveSpecFor(request.method, request.params) !== undefined
  )
}

/** A call a workstream orchestrator's claimed session makes may be forced to ask, opted in or not. */
function mayNeedBoundaryApproval(request: RpcRequest): boolean {
  const claimed: unknown = request.orchestrationCompatibilityEvidence?.agentSessionId
  return (
    typeof claimed === 'string' &&
    getWorkstreamWorkerHooks().workstreamForOrchestratorSession(claimed) !== null &&
    isBoundaryMutation(request.method, request.params) &&
    !returnsPreview(request)
  )
}

/**
 * Whether a request can park on a user approval, so the transport knows to keep the connection
 * alive and hand the gate its disconnect signal: an opted-in call whose category asks, or a
 * workstream orchestrator's mutation that the boundary may force to ask. A destructive call only
 * reaches the approval once confirmed; before that it returns its preview immediately.
 */
export function mayAwaitApproval(request: RpcRequest): boolean {
  if (mayNeedBoundaryApproval(request)) {
    return true
  }
  if (!usesApprovalContract(request)) {
    return false
  }
  const destructive = destructiveSpecFor(request.method, request.params)
  if (destructive && request.confirm !== true) {
    return false
  }
  return approvalCategoryFor(request.method, request.params, destructive) !== undefined
}

async function previewEffects(method: string, params: unknown, ctx: RpcContext): Promise<string[]> {
  const previewer = getDestructivePreviewer(method)
  return previewer ? previewer(params, ctx) : [`${method} is destructive`]
}

const TAB_ID_PARAM_METHODS: ReadonlySet<string> = new Set([
  'session.tabs.activate',
  'session.tabs.close',
  'session.tabs.setTabProps',
  'session.tabs.move'
])
const TAB_ID_RESULT_METHODS: ReadonlySet<string> = new Set([
  'ui.runAction',
  'session.tabs.createTerminal'
])

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** The tab a call touched: named by the params for tab mutations, by the result for creations. */
function touchedTabIdOf(method: string, params: unknown, result: unknown): string | undefined {
  if (TAB_ID_PARAM_METHODS.has(method)) {
    return nonEmptyString(recordField(params, 'tabId'))
  }
  if (TAB_ID_RESULT_METHODS.has(method)) {
    return (
      nonEmptyString(recordField(result, 'tabId')) ??
      nonEmptyString(recordField(recordField(result, 'tab'), 'id'))
    )
  }
  return undefined
}

/** A host's domain refusal comes back as a successful reply carrying `ok: false`, and changed nothing. */
function isRefusal(result: unknown): boolean {
  return recordField(result, 'ok') === false
}

function bindPublicCall(
  method: RpcMethod | RpcStreamingMethod,
  publicCaller: AttributedCaller,
  onSettled: ((result: unknown, changedSettings?: readonly PublicSettingKey[]) => void) | null,
  approvedAgentSendWorktree?: string,
  captureSettingsChange = false
): RpcMethod | RpcStreamingMethod {
  const settle = (result: unknown, changedSettings?: readonly PublicSettingKey[]): void => {
    try {
      onSettled?.(result, changedSettings)
    } catch (error) {
      console.error('[public-contract] recording the call failed', error)
    }
  }
  if (isStreamingMethod(method)) {
    return {
      ...method,
      handler: async (params, ctx, emit) => {
        await method.handler(params, { ...ctx, publicCaller }, emit)
        settle(undefined)
      }
    }
  }
  return {
    ...method,
    handler: async (params, ctx) => {
      let recorded = false
      const recordChangedSettings: RpcContext['recordChangedSettings'] = captureSettingsChange
        ? (keys) => {
            // Apply order matters when an earlier settings request still awaits hook reconciliation.
            recorded = true
            settle(undefined, keys)
          }
        : undefined
      const result = await method.handler(params, {
        ...ctx,
        publicCaller,
        approvedAgentSendWorktree,
        recordChangedSettings
      })
      if (!recorded) {
        settle(result)
      }
      return result
    }
  }
}

/**
 * The server half of the public CLI/API contract. A request that opts in with `publicContract`
 * gets a destructive-call preview, then the user's approval when its category asks for one; a
 * call to a public mutating method is also attributed and recorded once it succeeds. Anything
 * else returns null untouched, so legacy clients keep exactly their current behavior, except a
 * verified workstream orchestrator, whose mutations are checked against its workstream boundary
 * whether or not they opt in.
 *
 * Resolves to the method to dispatch (bound to the resolved caller) or rejects with
 * PublicRpcError.
 */
export function gatePublicContract<M extends RpcMethod | RpcStreamingMethod>(
  input: PublicContractInput<M>
): Promise<M> | null {
  const { request } = input
  const optedIn = usesApprovalContract(request)
  const recordsMutation = publicSpecForMethod(request.method)?.effect === 'mutate'
  const boundary = workstreamBoundaryFor(input.orchestrationCaller, request.method, input.params)
  if (!optedIn && !recordsMutation && !boundary) {
    return null
  }
  return admitPublicCall(input, optedIn, boundary)
}

async function admitPublicCall<M extends RpcMethod | RpcStreamingMethod>(
  {
    runtime,
    method,
    request,
    params,
    callerScope,
    options,
    orchestrationCaller
  }: PublicContractInput<M>,
  optedIn: boolean,
  boundary: WorkstreamBoundary | null
): Promise<M> {
  const hint = readCallerHint(request.caller)
  const verifiedOrchestrator =
    orchestrationCaller &&
    getWorkstreamWorkerHooks().workstreamForOrchestratorSession(orchestrationCaller.sessionId)
      ? orchestrationCaller
      : undefined
  const publicCaller = resolvePublicCaller(
    callerScope,
    options?.pairedDeviceId,
    hint,
    verifiedOrchestrator
  )
  const spec = publicSpecForMethod(request.method)
  const destructive = optedIn ? destructiveSpecFor(request.method, params) : undefined
  const confirmed = request.confirm === true
  const context = (): RpcContext => ({
    ...rpcContextFromTransport(runtime, request, options, orchestrationCaller),
    publicCaller
  })

  if (destructive && !confirmed) {
    const effects = await previewEffects(request.method, params, context())
    throw new PublicRpcError(
      'needs_confirmation',
      'preview',
      [{ command: 're-run with --yes', why: 'confirms the effects listed' }],
      { effects },
      `${request.method} is destructive; review the effects, then re-run with --yes`
    )
  }

  const summary = spec?.summary ?? request.method
  const category = optedIn ? approvalCategoryFor(request.method, params, destructive) : undefined
  const recordsActivity = spec?.effect === 'mutate' || (destructive !== undefined && confirmed)
  // resolved before the call runs, because a delete leaves nothing to resolve afterwards
  const boundaryTarget = boundary
    ? await resolveBoundaryTarget(runtime, request.method, params)
    : undefined
  const approvedAgentSendWorktree =
    request.method === 'agent.send' ? boundaryTarget?.worktreeId : undefined
  // a target on another host has no local workspace to show
  const resolvedTarget = boundary
    ? boundaryTarget?.hostId === LOCAL_EXECUTION_HOST_ID
      ? boundaryTarget.worktreeId
      : undefined
    : recordsActivity || category
      ? await resolveTargetWorktreeId(runtime, params)
      : undefined
  const worktreeId =
    recordsActivity || category || boundary
      ? (resolvedTarget ?? publicCaller.worktreeId)
      : undefined
  const forced =
    boundary !== null && boundaryTarget !== undefined
      ? isOutsideWorkstream(boundary, boundaryTarget, request.method)
      : false
  const askCategory = forced
    ? (approvalCategoryFor(request.method, params, destructiveSpecFor(request.method, params)) ??
      BOUNDARY_FALLBACK_CATEGORY)
    : category
  if (askCategory && (forced || runtime.approvalGate.policyFor(askCategory) === 'ask')) {
    const previewed = forced ? destructiveSpecFor(request.method, params) : destructive
    const effects = previewed ? await previewEffects(request.method, params, context()) : []
    const terminalHandle = hint.terminalHandle
    const handlePaneKey = terminalHandle ? runtime.getTerminalPaneKey(terminalHandle) : null
    await runtime.approvalGate.require(askCategory, publicCaller, summary, effects, {
      worktreeId: worktreeId ?? null,
      paneKey:
        boundary && orchestrationCaller ? orchestratorPaneKey(orchestrationCaller) : handlePaneKey,
      signal: options?.signal,
      ...(forced && boundary ? { reason: workstreamBoundaryReason(boundary) } : {}),
      ...(forced && boundary && orchestrationCaller
        ? {
            rejoinKey: boundaryApprovalRejoinKey(orchestrationCaller, request.method, params),
            onLateAnswer: (approved: boolean) =>
              getWorkstreamWorkerHooks().onLateApproval?.(boundary.workstreamId, {
                summary,
                approved
              })
          }
        : {})
    })
  }

  const onSettled = recordsActivity
    ? (result: unknown, changedSettings?: readonly PublicSettingKey[]): void => {
        const refused = isRefusal(result)
        const tabId = refused ? undefined : touchedTabIdOf(request.method, params, result)
        runtime.activityTrail.record({
          caller: publicCaller,
          method: request.method,
          summary: refused ? `${summary} (refused)` : summary,
          ...(worktreeId ? { workspaceId: worktreeId } : {}),
          ...(tabId ? { tabId } : {}),
          ...(!refused && changedSettings ? { changedSettings } : {}),
          ...(refused ? { outcome: 'refused' as const } : {}),
          at: Date.now()
        })
      }
    : null
  if (!optedIn && !onSettled && approvedAgentSendWorktree === undefined) {
    return method
  }
  // SAFETY: bindPublicCall keeps the unary or streaming shape of the method it is given.
  return bindPublicCall(
    method,
    publicCaller,
    onSettled,
    approvedAgentSendWorktree,
    recordsActivity && request.method === 'settings.update' && callerScope.kind === 'owner'
  ) as M
}

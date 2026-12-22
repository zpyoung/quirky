import type { StructuredLaunchSurfaceAddress } from './structured-agent-session-launch-record'
import type { StructuredAgentSessionResumeSource } from '../../../shared/structured-agent-session-create'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { parseExecutionHostId, type ExecutionHostId } from '../../../shared/execution-host'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { StructuredAgentSessionOwnerUnresolvedError } from '@/lib/launch-structured-agent-session'
import {
  buildAgentLaunchRouteInput,
  type AgentLaunchRouteArgs,
  type AgentLaunchRouteStore
} from '@/lib/agent-launch-route-input'
import {
  resolveAgentLaunchRoute,
  structuredAgentLaunchSupported,
  type AgentLaunchRoute
} from '@/lib/agent-launch-routing'
import type { NativeChatLaunchPromptDelivery } from '@/lib/native-chat-launch-prompt-delivery'
import {
  beginStructuredAgentLaunchSettlement,
  type StructuredAgentLaunchHandle,
  type StructuredAgentLaunchHooks,
  type StructuredAgentLaunchSettlement
} from '@/lib/structured-agent-launch-settlement'
import type { StructuredAgentLaunchOptions } from '@/lib/structured-agent-session-launch'
import type { AgentLaunchRequestId } from '@/lib/agent-launch-request-id'

export type AgentSessionLaunchRequest = AgentLaunchRouteArgs & {
  /** The user action this launch serves, minted where that action is handled. */
  requestId: AgentLaunchRequestId
  selectedExecutionHostId?: ExecutionHostId
  resumeFrom?: StructuredAgentSessionResumeSource
  onPromptDelivered?: () => void
  /** The caller keeps the prompt's text if it does not go out (notes), so no composer gets it. */
  promptKeptByCaller?: true
  /** A chat that holds its create until the first send. */
  draft?: true
}

/**
 * A route decided once plus exactly what its structured launch delivers. The quick-create request
 * carries the data fields in renderer memory, so a launch that happens after the workspace exists
 * (or a retry within the same session) re-enters here without re-resolving.
 */
export type AgentSessionLaunchVerdict = {
  route: AgentLaunchRoute
  requestedSurface?: 'chat' | 'terminal'
  draft?: true
  /** The user action this launch serves; a re-entry with this verdict is that same action. */
  requestId: AgentLaunchRequestId
  agent: StructuredAgentId
  worktreeId?: string
  /** The host the structured route was decided for; the chat is created there. */
  executionHostId?: ExecutionHostId
  prompt?: string
  promptDelivery?: NativeChatLaunchPromptDelivery
  resumeFrom?: StructuredAgentSessionResumeSource
  onPromptDelivered?: () => void
  promptKeptByCaller?: true
}

export type AgentSessionStructuredFeasibilityRequest = AgentLaunchRouteArgs & {
  /** Feasibility no longer turns on settings; callers still passing them are being retired. */
  settings?: unknown
}

export type AgentSessionLaunchTarget = {
  surfaceAddress?: StructuredLaunchSurfaceAddress
  /** Overrides the verdict's workspace when it was created after planning. */
  worktreeId?: string
  /** The host that admitted the chat, when one was asked first; it is the host the chat is made on. */
  executionHostId?: ExecutionHostId
  /** The saved selection that host said create will seed. */
  seedOptions?: Readonly<Record<string, string>>
}

export type AgentSessionLaunchPlan = Readonly<AgentSessionLaunchVerdict> & {
  /** Begins the launch and exposes its durable identity before host acquisition settles. */
  begin(
    hooks: StructuredAgentLaunchHooks,
    target?: AgentSessionLaunchTarget
  ): StructuredAgentLaunchHandle | null
  /** Runs the structured settle loop for this plan. Null when the route is not structured. */
  launch(
    hooks: StructuredAgentLaunchHooks,
    target?: AgentSessionLaunchTarget
  ): Promise<StructuredAgentLaunchSettlement | null>
}

function structuredLaunchOptions(verdict: AgentSessionLaunchVerdict): StructuredAgentLaunchOptions {
  return {
    requestId: verdict.requestId,
    ...(verdict.prompt !== undefined ? { prompt: verdict.prompt } : {}),
    ...(verdict.promptDelivery ? { promptDelivery: verdict.promptDelivery } : {}),
    ...(verdict.resumeFrom ? { resumeFrom: verdict.resumeFrom } : {}),
    ...(verdict.onPromptDelivered ? { onPromptDelivered: verdict.onPromptDelivered } : {}),
    ...(verdict.promptKeptByCaller ? { promptKeptByCaller: true as const } : {}),
    ...(verdict.executionHostId ? { executionHostId: verdict.executionHostId } : {}),
    ...(verdict.draft ? { draft: true as const } : {})
  }
}

function beginStructuredPlanLaunch(
  verdict: AgentSessionLaunchVerdict,
  hooks: StructuredAgentLaunchHooks,
  target?: AgentSessionLaunchTarget
): StructuredAgentLaunchHandle | null {
  // The route already admitted the agent: its host registered it as structured.
  if (verdict.route !== 'structured-native-chat') {
    return null
  }
  const worktreeId = target?.worktreeId ?? verdict.worktreeId
  if (!worktreeId) {
    throw new Error('A structured agent launch needs the workspace it targets.')
  }
  const executionHostId = target?.executionHostId ?? verdict.executionHostId
  try {
    return beginStructuredAgentLaunchSettlement(
      worktreeId,
      verdict.agent,
      {
        ...structuredLaunchOptions(verdict),
        ...(target?.surfaceAddress ? { surfaceAddress: target.surfaceAddress } : {}),
        ...(executionHostId ? { executionHostId } : {}),
        ...(target?.seedOptions ? { hostSeedOptions: target.seedOptions } : {})
      },
      hooks
    )
  } catch (error) {
    if (!(error instanceof StructuredAgentSessionOwnerUnresolvedError)) {
      throw error
    }
    console.warn('[native-chat] structured launch refused', error)
    toast.error(
      translate(
        'auto.store.slices.workspace.cleanup.hostUnresolved',
        'Quirky cannot tell which host owns this workspace. Refresh projects and review it again.'
      )
    )
    return null
  }
}

/** Re-enter with a verdict decided earlier; the route is data here and is never re-resolved. */
export function adoptAgentSessionLaunchVerdict(
  verdict: AgentSessionLaunchVerdict
): AgentSessionLaunchPlan {
  return {
    ...verdict,
    begin: (hooks, target) => beginStructuredPlanLaunch(verdict, hooks, target),
    launch: async (hooks, target) =>
      beginStructuredPlanLaunch(verdict, hooks, target)?.settlement ?? null
  }
}

/**
 * Can this pair open a structured session at all? A feasibility QUERY for enable/disable UI, not a
 * launch decision: it resolves no route and builds no plan, so a list may ask it per row.
 */
export function structuredAgentSessionLaunchFeasible(
  store: AgentLaunchRouteStore,
  request: AgentSessionStructuredFeasibilityRequest
): boolean {
  return structuredAgentLaunchSupported(buildAgentLaunchRouteInput(store, request))
}

/** The route a launch would take, for a caller that only branches on it and launches nothing. */
export function resolveAgentSessionLaunchRoute(
  store: AgentLaunchRouteStore,
  request: AgentLaunchRouteArgs
): AgentLaunchRoute {
  return resolveAgentLaunchRoute(buildAgentLaunchRouteInput(store, request))
}

/** The one place a launch route is decided. Delivery mode is fixed here too, so the settle loop
 *  later receives exactly the prompt and mode the route was decided on. */
export function planAgentSessionLaunch(
  store: AgentLaunchRouteStore,
  request: AgentSessionLaunchRequest
): AgentSessionLaunchPlan {
  const input = buildAgentLaunchRouteInput(store, request)
  const route = resolveAgentLaunchRoute(input)
  const executionHostId =
    route === 'structured-native-chat'
      ? (request.selectedExecutionHostId ?? parseExecutionHostId(input.executionHostId)?.id)
      : undefined
  return adoptAgentSessionLaunchVerdict({
    route,
    ...(request.requestedSurface ? { requestedSurface: request.requestedSurface } : {}),
    requestId: request.requestId,
    agent: request.agent,
    ...(executionHostId ? { executionHostId } : {}),
    ...(request.workspace.worktreeId ? { worktreeId: request.workspace.worktreeId } : {}),
    ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
    ...(request.promptDelivery ? { promptDelivery: request.promptDelivery } : {}),
    ...(request.resumeFrom ? { resumeFrom: request.resumeFrom } : {}),
    ...(request.onPromptDelivered ? { onPromptDelivered: request.onPromptDelivered } : {}),
    ...(request.promptKeptByCaller ? { promptKeptByCaller: true as const } : {}),
    ...(request.draft ? { draft: true as const } : {})
  })
}

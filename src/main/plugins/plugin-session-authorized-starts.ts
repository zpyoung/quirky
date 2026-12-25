import type { z } from 'zod'
import {
  sessionContinueChatResult,
  type SessionContinueChatParams,
  type SessionContinueChatResult
} from '../../shared/plugins/session-continuation'
import type { SessionLaunchParams } from '../../shared/plugins/session-operations'
import type { LoopWorkCause, NestedRun } from '../fork-loops/loop-nested-work'
import type { NestedAddress } from '../fork-loops/loop-nested-work-store'
import type { LoopWorkPort } from './plugin-loop-work'
import type { PluginChildTasks } from './plugin-child-task-owner'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
import type { RequestScope } from './plugin-requests'
import { projectWorkspaces, requireSessionGrant } from './plugin-session-project-scope'
import { sessionWorkspace } from './plugin-session-workspaces'
import type { ContinueRefusal, SessionsPort } from './plugin-sessions'

export type StartScope = {
  plugin: ValidDiscoveredPlugin
  catalog: (() => Promise<ProjectIdentities>) | undefined
  port: SessionsPort
  leases: PluginExecutionLeaseRegistry
  check: () => void
  authorizeSessionLaunch?: RequestScope['authorizeSessionLaunch']
  grants?: ProjectGrantsSource
  childTasks?: Pick<PluginChildTasks, 'launchProblem' | 'continueProblem'>
  /** Charges the loop that the start belongs to; `host` is null where no loops run. */
  loopWork?: { host: ReturnType<LoopWorkPort>; cause: LoopWorkCause | undefined }
}

/** Checks the grant again; answers the project the workspace belongs to. */
async function authorizeStart(
  params: SessionLaunchParams,
  { plugin, catalog, check, authorizeSessionLaunch, grants }: StartScope
): Promise<SessionLaunchParams> {
  check()
  const ordinary = await projectWorkspaces(plugin, params.projectKey, catalog, check, grants)
  if (sessionWorkspace(plugin.pluginKey, params.workspaceId, ordinary)) {
    return params
  }
  if (!authorizeSessionLaunch) {
    throw new Error('scope_denied')
  }
  const resolved = await authorizeSessionLaunch(params)
  const granted = await projectWorkspaces(plugin, resolved.projectKey, catalog, check, grants)
  if (
    resolved.workspaceId !== params.workspaceId ||
    !sessionWorkspace(plugin.pluginKey, resolved.workspaceId, granted)
  ) {
    throw new Error('scope_denied')
  }
  return resolved
}

type StartResult = { status: 'started'; sessionId: string } | { status: 'refused' }

/** How one method starts agents: what it answers, and what is left of a start that lost access. */
type StartKind<Result> = {
  result: z.ZodType<Result>
  /** Refuses an operation that already started a session with different settings. */
  reusedCode: string
  /** Without a lease, `sessions.launch` answers its first session whatever the repeat asks for. */
  comparesEveryRepeat: boolean
  isRememberedOnceStopped: boolean
}

type Started<Result> = { result: Result; isRepeat?: boolean }

/** Every way a plugin starts an agent. A receipt of the operation reads `pending` until it settles. */
export function startAuthorizedSession<Result extends StartResult>(
  params: SessionLaunchParams,
  kind: StartKind<Result>,
  scope: StartScope,
  start: (resolved: SessionLaunchParams) => Promise<Started<Result>>
): Promise<Result> {
  const { receipts } = scope.port
  const { projectKey, operationId } = params
  const launch = () => startInScope(params, kind, scope, start)
  return receipts
    ? receipts.track({ pluginKey: scope.plugin.pluginKey, projectKey, operationId }, launch)
    : launch()
}

/** The grant, lease and child checks, before and after. Stops an agent it started if access was lost meanwhile. */
async function startInScope<Result extends StartResult>(
  params: SessionLaunchParams,
  { result, reusedCode, comparesEveryRepeat, isRememberedOnceStopped }: StartKind<Result>,
  scope: StartScope,
  start: (resolved: SessionLaunchParams) => Promise<Started<Result>>
): Promise<Result> {
  const { plugin, port, leases, check, childTasks } = scope
  const refuse = (code: string, reason: string) => result.parse({ status: 'refused', code, reason })
  const resolved = await authorizeStart(params, scope)
  const childProblem = await childTasks?.launchProblem(params)
  if (childProblem) {
    return refuse('scope_denied', childProblem)
  }
  const loops = scope.loopWork?.host ?? null
  const refusesOtherSettings = Boolean(params.leaseId) || comparesEveryRepeat
  const recorded =
    refusesOtherSettings || loops
      ? await port.recordedLaunch?.(plugin.pluginKey, resolved, params.projectKey)
      : undefined
  check()
  if (refusesOtherSettings && recorded === 'mismatch') {
    return refuse(reusedCode, 'This operation already started a session with different settings.')
  }
  const { leaseId } = params
  const leaseProblem = () => {
    const lease = leaseId
      ? leases.authorizeWorkerStart(
          plugin.pluginKey,
          plugin.generation ?? '',
          params.projectKey,
          leaseId,
          params.workspaceId,
          recorded === 'session'
        )
      : null
    return lease?.ok === false ? refuse(lease.code, lease.reason) : null
  }
  const unleased = leaseProblem()
  if (unleased) {
    return unleased
  }
  // a repeated request finds the agent it already paid for
  const admission =
    recorded === undefined || recorded === 'none'
      ? await loops?.begin({
          origin: {
            kind: 'plugin',
            pluginKey: plugin.pluginKey,
            projectKey: params.projectKey,
            operationId: params.operationId,
            leaseId: params.leaseId ?? null
          },
          agent: params.agent,
          model: params.model ?? null,
          cause: scope.loopWork?.cause
        })
      : undefined
  if (admission?.status === 'refused') {
    return refuse('scope_denied', admission.reason)
  }
  const paid = admission?.status === 'paid' ? admission.run : null
  // the lease can end while the loop's other agents are looked at
  const lost = paid && leaseProblem()
  if (lost) {
    paid.notStarted()
    return lost
  }
  const { started, parsed } = await start(resolved)
    .then((answer) => ({ started: answer, parsed: result.parse(answer.result) }))
    .catch((error: unknown) => {
      paid?.lost()
      throw error
    })
  if (parsed.status === 'refused') {
    paid?.notStarted()
  }
  try {
    if (paid && parsed.status === 'started' && !(await paid.started())) {
      throw new Error('The loop that asked for this agent was stopped.')
    }
    const confirmed = await authorizeStart(params, scope)
    if (
      confirmed.projectKey !== resolved.projectKey ||
      confirmed.hostId !== resolved.hostId ||
      (await childTasks?.launchProblem(params))
    ) {
      throw new Error('scope_denied')
    }
  } catch (error) {
    if (parsed.status === 'started' && !started.isRepeat) {
      const stop = await port.stop(plugin.pluginKey, {
        projectKey: params.projectKey,
        sessionId: parsed.sessionId,
        operationId: params.operationId
      })
      if (stop.status === 'stopped') {
        // First, so the launch never reads as one that didn't happen.
        await port.receipts?.recordStop({
          pluginKey: plugin.pluginKey,
          projectKey: params.projectKey,
          operationId: params.operationId
        })
      }
      if (!isRememberedOnceStopped) {
        await port.forgetLaunch?.(plugin.pluginKey, params.operationId, params.projectKey)
      }
    }
    throw error
  }
  if (parsed.status === 'started' && params.leaseId) {
    leases.trackWorkerSession(plugin.pluginKey, params.leaseId, parsed.sessionId)
  }
  return parsed
}

function chatAddress(sessionId: string, workspaceId: string): NestedAddress {
  return {
    surface: 'chat',
    sessionId,
    handle: sessionId,
    paneKey: null,
    workspaceId,
    startedAt: new Date().toISOString()
  }
}

/** One more message in a chat, under the grant, lease and child checks its start had. */
export async function continueAuthorizedChat(
  params: SessionContinueChatParams,
  scope: StartScope
): Promise<SessionContinueChatResult> {
  const { plugin, port, leases, check, grants, childTasks } = scope
  const { projectKey, sessionId, operationId, leaseId } = params
  requireSessionGrant(plugin, projectKey, check, grants)
  const admission: { launched: SessionLaunchParams | null; paid: NestedRun | null } = {
    launched: null,
    paid: null
  }
  const admit = async (launched: SessionLaunchParams): Promise<ContinueRefusal | null> => {
    await authorizeStart(launched, scope)
    const childProblem = await childTasks?.continueProblem(launched)
    if (childProblem) {
      return { status: 'refused', code: 'not_ready', reason: childProblem }
    }
    const leaseProblem = (): ContinueRefusal | null => {
      const lease = leaseId
        ? leases.authorizeWorkerStart(
            plugin.pluginKey,
            plugin.generation ?? '',
            projectKey,
            leaseId,
            launched.workspaceId,
            leases.isWorkerSession(plugin.pluginKey, leaseId, sessionId)
          )
        : null
      return lease?.ok === false
        ? { status: 'refused', code: 'lease_denied', reason: lease.reason }
        : null
    }
    const unleased = leaseProblem()
    if (unleased) {
      return unleased
    }
    const charge = await scope.loopWork?.host?.begin({
      origin: {
        kind: 'plugin',
        pluginKey: plugin.pluginKey,
        projectKey,
        operationId,
        leaseId: leaseId ?? null
      },
      agent: launched.agent,
      model: launched.model ?? null,
      cause: scope.loopWork.cause,
      continues: chatAddress(sessionId, launched.workspaceId)
    })
    if (charge?.status === 'refused') {
      return { status: 'refused', code: 'not_ready', reason: charge.reason }
    }
    admission.paid = charge?.status === 'paid' ? charge.run : null
    const lost = admission.paid && leaseProblem()
    if (lost) {
      return lost
    }
    admission.launched = launched
    return null
  }
  const result = await port
    .continueChat(plugin.pluginKey, params, admit)
    .then((answer) => sessionContinueChatResult.parse(answer))
    .catch((error: unknown) => {
      admission.paid?.lost()
      throw error
    })
  if (result.status === 'refused') {
    admission.paid?.notStarted()
  }
  const { launched } = admission
  // Without an admission an earlier call sent it, and only its answer was asked for.
  if (result.status === 'refused' || !launched) {
    requireSessionGrant(plugin, projectKey, check, grants)
    return result
  }
  try {
    if (
      admission.paid &&
      !(await admission.paid.started(chatAddress(sessionId, launched.workspaceId)))
    ) {
      throw new Error('The loop that asked for this agent was stopped.')
    }
    await authorizeStart(launched, scope)
    if (await childTasks?.continueProblem(launched)) {
      throw new Error('scope_denied')
    }
  } catch (error) {
    await port.stop(plugin.pluginKey, { projectKey, sessionId, operationId })
    throw error
  }
  if (leaseId) {
    leases.untrackWorkerSession(sessionId)
    leases.trackWorkerSession(plugin.pluginKey, leaseId, sessionId)
  }
  return result
}

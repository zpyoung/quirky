import { z } from 'zod'
import type { ChildTaskEvent, DelegatedWork } from '../../packages/plugin-sdk/child-tasks'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  executionLeaseAcquireParams,
  executionLeaseReleaseParams,
  executionLeaseUpdateParams
} from '../../shared/plugins/execution-leases'
import {
  sessionChildOutcome,
  sessionChildRecordParams,
  sessionChildrenView,
  sessionChildRoot,
  type SessionChildEvent,
  type SessionChildOutcome,
  type SessionChildRecordResult,
  type SessionChildrenReadResult
} from '../../shared/plugins/session-children'
import type { SessionLaunchParams } from '../../shared/plugins/session-operations'
import type {
  ChildAttemptRecord,
  ChildTaskRoot,
  ChildWorkspaceHolder
} from './plugin-child-task-store'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  hasLeaseGrant,
  type ExecutionLeaseMethod,
  type PluginExecutionLeaseRegistry
} from './plugin-execution-leases'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
import { rawWorkspaceId, sessionWorkspace } from './plugin-session-workspaces'
import { hasSessionGrant, projectWorkspaces } from './plugin-session-project-scope'

export type ChildSessionEvidence =
  /** No launch was ever saved for this operation. */
  | { status: 'none' }
  | { status: 'starting' }
  /** A launch was sent and nobody knows what came of it. */
  | { status: 'unknown' }
  | {
      status: 'launched'
      sessionId: string
      workspaceId: string
      state: 'working' | 'waiting' | 'idle' | 'unverifiable' | 'exited'
      delegated: DelegatedWork[]
    }

/** Looks at and stops the sessions behind child attempts, by the operation that launched them. */
export type ChildSessionsPort = {
  observe(
    pluginKey: string,
    projectKey: string,
    operationIds: string[]
  ): Promise<ChildSessionEvidence[]>
  /** True only when the session is proven to have stopped, which an agent asleep in its pane hasn't. */
  stop(pluginKey: string, projectKey: string, operationId: string): Promise<boolean>
}

export type ChildTaskPorts = {
  /** Runs one store method for the calling plugin. */
  call: (method: string, input: unknown) => Promise<unknown>
  sessions: ChildSessionsPort | undefined
  leases: PluginExecutionLeaseRegistry
  catalog?: () => Promise<ProjectIdentities>
  grants?: ProjectGrantsSource
  check: () => void
}

const attemptRow = z.object({
  childId: z.string(),
  attempt: z.number(),
  opId: z.string(),
  state: z.string(),
  proof: z.string().nullable(),
  sessionId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  leaseId: z.string().nullable(),
  cancelRequested: z.boolean()
}) satisfies z.ZodType<ChildAttemptRecord>
const saved = z.object({
  outcomes: z.array(sessionChildOutcome),
  children: sessionChildrenView.nullable(),
  attempts: z.array(attemptRow)
})
type Saved = z.infer<typeof saved>
const holders = z.array(
  z.object({
    owner: z.string(),
    projectKey: z.string(),
    rootId: z.string(),
    pluginKey: z.string(),
    leaseId: z.string().nullable(),
    workspaceId: z.string()
  })
) satisfies z.ZodType<ChildWorkspaceHolder[]>

function evidenceEvents(
  { childId, attempt, sessionId, workspaceId, cancelRequested }: ChildAttemptRecord,
  seen: ChildSessionEvidence,
  at: number
): ChildTaskEvent[] {
  const on = { childId, attempt, at }
  if (seen.status !== 'launched') {
    // Work this host never launched is the plugin's own to report on.
    const isLost = seen.status === 'unknown' || (seen.status === 'none' && sessionId !== null)
    return isLost ? [{ type: 'observe', ...on, state: 'unverifiable' }] : []
  }
  const isElsewhere =
    workspaceId === null || rawWorkspaceId(workspaceId) !== rawWorkspaceId(seen.workspaceId)
  if (seen.state === 'exited') {
    return [
      { type: 'bind', ...on, sessionId: seen.sessionId },
      {
        type: 'end',
        ...on,
        proof: 'exited',
        ...(cancelRequested
          ? { outcome: 'cancelled', basis: 'stop-acknowledged' }
          : { outcome: 'unknown' })
      }
    ]
  }
  return [
    { type: 'bind', ...on, sessionId: seen.sessionId },
    {
      type: 'observe',
      ...on,
      state: isElsewhere ? 'unverifiable' : seen.state,
      // A session nobody can see has not said that its own work ended.
      ...(seen.state === 'unverifiable' ? {} : { delegated: seen.delegated })
    }
  ]
}

export function usesChildTasks({ manifest }: ValidDiscoveredPlugin): boolean {
  return manifest.requires?.['sessions.children'] === 1
}

/** Joins the saved children of a plugin's runs with what this host can see of their sessions. */
export class PluginChildTasks {
  constructor(
    private readonly plugin: ValidDiscoveredPlugin,
    private readonly ports: ChildTaskPorts
  ) {}

  private async fold(root: ChildTaskRoot, events: ChildTaskEvent[]): Promise<Saved> {
    return saved.parse(await this.ports.call('children.fold', { ...root, events }))
  }

  private async reconcile(root: ChildTaskRoot, pluginKey = this.plugin.pluginKey): Promise<Saved> {
    const current = await this.fold(root, [])
    const open = current.attempts.filter(({ proof }) => proof !== 'exited')
    if (!this.ports.sessions || open.length === 0) {
      return current
    }
    const seen = await this.ports.sessions.observe(
      pluginKey,
      root.projectKey,
      open.map(({ opId }) => opId)
    )
    for (const each of seen) {
      if (each.status === 'launched' && each.state === 'exited') {
        this.ports.leases.untrackWorkerSession(each.sessionId)
      }
    }
    const at = Date.now()
    const events = open.flatMap((attempt, index) => evidenceEvents(attempt, seen[index], at))
    return events.length > 0 ? this.fold(root, events) : current
  }

  private requireContract(projectKey: string) {
    if (!usesChildTasks(this.plugin) || !this.ports.sessions) {
      throw new Error('unsupported_contract')
    }
    if (!hasSessionGrant(this.plugin, projectKey, this.ports.grants)) {
      throw new Error('scope_denied')
    }
    return this.ports.sessions
  }

  async read(input: unknown): Promise<SessionChildrenReadResult> {
    const root = sessionChildRoot.parse(input)
    this.requireContract(root.projectKey)
    const { children } = await this.reconcile(root)
    this.ports.check()
    return { children }
  }

  async record(input: unknown): Promise<SessionChildRecordResult> {
    const { event, ...root } = sessionChildRecordParams.parse(input)
    const sessions = this.requireContract(root.projectKey)
    const current = await this.fold(root, [])
    const refused = await this.hostProblem(event, root, current, sessions)
    this.ports.check()
    if (refused) {
      return { outcome: refused, children: current.children }
    }
    const folded = await this.fold(root, [await this.stamped(event, root)])
    const [outcome] = folded.outcomes
    if (event.type === 'cancel' && outcome.ok) {
      await this.stopRequested(root, await this.reconcile(root), sessions)
    }
    const { children } = outcome.ok ? await this.reconcile(root) : folded
    this.ports.check()
    return { outcome, children }
  }

  private async stamped(event: SessionChildEvent, root: ChildTaskRoot): Promise<ChildTaskEvent> {
    const at = Date.now()
    const { projectKey, rootId } = root
    if (event.type === 'open') {
      return { ...event, projectKey, rootId, hostId: LOCAL_EXECUTION_HOST_ID }
    }
    if (event.type === 'close') {
      return event
    }
    if (event.type !== 'attach') {
      return { ...event, at }
    }
    const { child } = event
    return {
      ...event,
      child: {
        ...child,
        projectKey: child.projectKey ?? projectKey,
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceId: child.workspaceId && (await this.workspaceKey(projectKey, child.workspaceId))
      },
      at
    }
  }

  /** One spelling per workspace, so two children can't hold the same one under two names. */
  private async workspaceKey(projectKey: string, workspaceId: string): Promise<string> {
    const { catalog, check, grants } = this.ports
    const scope = await projectWorkspaces(this.plugin, projectKey, catalog, check, grants)
    const workspace = sessionWorkspace(this.plugin.pluginKey, workspaceId, scope)
    if (!workspace) {
      throw new Error('scope_denied')
    }
    return workspace.kind === 'plugin-folder' ? workspaceId : `${workspace.kind}:${workspace.id}`
  }

  /** Refusals only the host can make. Work that is already saved is never refused for its lease. */
  private async hostProblem(
    event: SessionChildEvent,
    { projectKey }: ChildTaskRoot,
    { attempts }: Saved,
    sessions: ChildSessionsPort
  ): Promise<Extract<SessionChildOutcome, { ok: false }> | null> {
    if (event.type === 'attach') {
      if (attempts.some(({ opId }) => opId === event.opId)) {
        return null
      }
      const { child } = event
      return this.leaseProblem(projectKey, child) ?? this.unleasedWriterProblem(projectKey, child)
    }
    if (event.type !== 'dispatch' && event.type !== 'end') {
      return null
    }
    const attempt = attempts.find(
      (each) => each.childId === event.childId && each.attempt === event.attempt
    )
    if (!attempt) {
      return null
    }
    if (event.type === 'dispatch') {
      return attempt.state === 'reserved' ? this.leaseProblem(projectKey, attempt) : null
    }
    if (!event.proof) {
      return null
    }
    const [seen] = await sessions.observe(this.plugin.pluginKey, projectKey, [attempt.opId])
    if (seen.status === 'none' && attempt.sessionId === null) {
      return null
    }
    return {
      ok: false,
      reason: event.proof === 'not-sent' ? 'already-dispatched' : 'proof-denied'
    }
  }

  /** A writer outside the lease on its workspace would block that lease's next renewal. */
  private async unleasedWriterProblem(
    projectKey: string,
    { leaseId, workspaceId, writes }: Extract<SessionChildEvent, { type: 'attach' }>['child']
  ): Promise<Extract<SessionChildOutcome, { ok: false }> | null> {
    if (leaseId !== null || workspaceId === null || !writes) {
      return null
    }
    const workspace = await this.workspaceKey(projectKey, workspaceId)
    return this.ports.leases.holdsWorkspace(workspace)
      ? { ok: false, reason: 'workspace-busy' }
      : null
  }

  private leaseProblem(
    projectKey: string,
    { leaseId, workspaceId }: Pick<ChildAttemptRecord, 'leaseId' | 'workspaceId'>
  ): Extract<SessionChildOutcome, { ok: false }> | null {
    if (leaseId === null) {
      return null
    }
    const { pluginKey, generation = '' } = this.plugin
    const { leases } = this.ports
    const allowed = leases
      .status(pluginKey, { projectKey, leaseId })
      .lease?.allowedWorkspaceIds.find(
        (id) => workspaceId !== null && rawWorkspaceId(id) === rawWorkspaceId(workspaceId)
      )
    if (!allowed) {
      return { ok: false, reason: 'lease-denied' }
    }
    const start = leases.authorizeWorkerStart(pluginKey, generation, projectKey, leaseId, allowed)
    if (start.ok) {
      return null
    }
    return {
      ok: false,
      reason: start.code === 'worker_cap_reached' ? 'worker-cap-reached' : 'lease-denied'
    }
  }

  /** Children before their parents. One that won't stop doesn't spare the others. */
  private async stopRequested(
    root: ChildTaskRoot,
    { children, attempts }: Saved,
    sessions: ChildSessionsPort
  ) {
    for (const { childId, attempt } of children?.pendingStops ?? []) {
      const target = attempts.find((each) => each.childId === childId && each.attempt === attempt)
      const stopped =
        target &&
        (await sessions
          .stop(this.plugin.pluginKey, root.projectKey, target.opId)
          .catch(() => false))
      if (!stopped) {
        continue
      }
      if (target.sessionId) {
        this.ports.leases.untrackWorkerSession(target.sessionId)
      }
      await this.fold(root, [
        {
          type: 'end',
          childId,
          attempt,
          outcome: 'cancelled',
          basis: 'stop-acknowledged',
          proof: 'exited',
          at: Date.now()
        }
      ])
    }
  }

  private async attemptOf({
    projectKey,
    operationId
  }: Pick<SessionLaunchParams, 'projectKey' | 'operationId'>) {
    return attemptRow
      .nullable()
      .parse(await this.ports.call('children.attempt', { projectKey, operationId }))
  }

  /** Why the chat of this launch takes no more work: its workspace may be another writer's now. */
  async continueProblem(
    launch: Pick<SessionLaunchParams, 'projectKey' | 'operationId'>
  ): Promise<string | null> {
    if (!usesChildTasks(this.plugin)) {
      return null
    }
    const attempt = await this.attemptOf(launch)
    return attempt && (attempt.proof !== null || attempt.cancelRequested)
      ? 'This child attempt has ended.'
      : null
  }

  /** Why this launch may not start, for a plugin that keeps children. */
  async launchProblem(params: SessionLaunchParams): Promise<string | null> {
    if (!usesChildTasks(this.plugin)) {
      return null
    }
    const attempt = await this.attemptOf(params)
    if (!attempt || (attempt.sessionId !== null && !attempt.cancelRequested)) {
      return null
    }
    if (attempt.state === 'reserved' || attempt.proof !== null || attempt.cancelRequested) {
      return 'This child attempt was not dispatched, or it has ended.'
    }
    const isSameWork =
      attempt.workspaceId !== null &&
      rawWorkspaceId(attempt.workspaceId) === rawWorkspaceId(params.workspaceId) &&
      attempt.leaseId === (params.leaseId ?? null)
    return isSameWork ? null : 'This child attempt reserved another workspace or lease.'
  }

  /** Looks again before refusing, so work that has ended never holds a workspace. */
  private async holdersOf(
    workspaceIds: string[],
    isBlocking: (holder: ChildWorkspaceHolder) => boolean
  ): Promise<ChildWorkspaceHolder[]> {
    const read = async () =>
      holders.parse(await this.ports.call('children.holders', { workspaceIds })).filter(isBlocking)
    const found = await read()
    for (const { owner, projectKey, rootId, pluginKey } of found) {
      await this.reconcile({ owner, projectKey, rootId }, pluginKey)
    }
    return found.length > 0 ? read() : found
  }

  /** The answer for a lease change that would hand over a workspace a child may still write to. */
  async leaseRefusal(method: ExecutionLeaseMethod, input: unknown): Promise<unknown> {
    if (method === 'executionLeases.status') {
      return null
    }
    const isAcquire = method === 'executionLeases.acquire'
    const isRelease = method === 'executionLeases.release'
    const params = isRelease
      ? { ...executionLeaseReleaseParams.parse(input), allowedWorkspaceIds: [] }
      : (isAcquire ? executionLeaseAcquireParams : executionLeaseUpdateParams).parse(input)
    const { projectKey, leaseId, allowedWorkspaceIds } = params
    const { pluginKey } = this.plugin
    if (!hasLeaseGrant(this.plugin, projectKey)) {
      return null
    }
    const given = new Set(allowedWorkspaceIds.map(rawWorkspaceId))
    const held = this.ports.leases.status(pluginKey, { projectKey, leaseId }).lease
    const [blocking] = await this.holdersOf(
      [...allowedWorkspaceIds, ...(held?.allowedWorkspaceIds ?? [])],
      (holder) => {
        const isOwn =
          holder.pluginKey === pluginKey &&
          holder.projectKey === projectKey &&
          holder.leaseId === leaseId
        return isOwn !== given.has(holder.workspaceId)
      }
    )
    if (!blocking) {
      return null
    }
    return isRelease
      ? { released: false }
      : {
          status: 'refused',
          code: 'workspace_claimed',
          reason: `Workspace ${blocking.workspaceId} still has a child that is not proven to have stopped.`
        }
  }
}

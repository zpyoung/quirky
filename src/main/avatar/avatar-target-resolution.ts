import { z } from 'zod'
import {
  inboxItemRuleContext,
  scopeNeedsItemHost,
  workstreamRepoId,
  type AvatarRuleContext
} from '../../shared/avatar/avatar-rules'
import type { AvatarTargetState } from '../../shared/avatar/avatar-verb-definition'
import type { AvatarRule, AvatarTarget, InboxItem } from '../../shared/avatar/avatar-types'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import { isWorkspaceKey, worktreeWorkspaceKey } from '../../shared/workspace-scope'
import { AVATAR_LOCAL_HOST_ID, isLocalAvatarHost, type AvatarRpcPort } from './avatar-rpc-port'
import { avatarLifecycleState } from './avatar-target-lifecycle'

/** A mutation's target as its owner host reported it: canonical id, repo and rule scope. */
export type ResolvedAvatarTarget = {
  target: AvatarTarget
  context: AvatarRuleContext
  worktreeId: string | null
  pairingRevision?: number
  lifecycleGeneration?: string
}

const WORKTREE_SHOW = z.looseObject({
  worktree: z.looseObject({
    id: z.string(),
    repoId: z.string(),
    hostId: z.string().optional(),
    projectId: z.string().nullish()
  })
})
const WORKSTREAM_GET = z.looseObject({
  workstream: z.looseObject({
    id: z.string(),
    ownerHostId: z.string().optional(),
    archivedAt: z.string().nullish(),
    runId: z.string().optional(),
    home: z.looseObject({ workspaceKey: z.string(), hostId: z.string().optional() }).optional(),
    members: z
      .array(z.looseObject({ workspaceKey: z.string(), hostId: z.string().optional() }))
      .optional()
  })
})
const WORKSTREAM_LIST = z.looseObject({
  workstreams: z.array(z.looseObject({ id: z.string() }))
})
const LOOP_GET = z.looseObject({ id: z.string(), worktreeId: z.string() })
const HEIMDALL_DETAIL = z.looseObject({
  watcher: z.looseObject({
    entry: z.looseObject({
      enrollment: z.looseObject({
        watcherId: z.string(),
        repoId: z.string(),
        worktreeId: z.string().nullable()
      })
    })
  })
})
const AUTOMATION_SHOW = z.looseObject({
  automation: z.looseObject({
    id: z.string(),
    projectId: z.string().nullish(),
    workspaceId: z.string().nullish(),
    runContext: z.looseObject({ repoId: z.string(), projectId: z.string().optional() }).nullish()
  })
})
const REPO_LIST = z.looseObject({
  repos: z.array(z.looseObject({ id: z.string(), displayName: z.string() }))
})
const PROJECT_LIST = z.looseObject({
  projects: z.array(z.looseObject({ id: z.string(), sourceRepoIds: z.array(z.string()) }))
})
const GIT_STATUS = z.looseObject({
  upstreamStatus: z.looseObject({ hasUpstream: z.boolean(), ahead: z.number() }).optional()
})
const HEIMDALL_FLEET = z.looseObject({
  entries: z.array(
    z.looseObject({
      entry: z.looseObject({
        enrollment: z.looseObject({ kind: z.string(), worktreeId: z.string().nullable() })
      })
    })
  )
})

/** Thrown when the owner host can't be reached or its answer doesn't name the target. */
export class AvatarTargetUnresolvedError extends Error {
  constructor(
    readonly target: AvatarTarget,
    readonly cause: unknown
  ) {
    super(`Couldn't read ${target.kind} ${target.id} on ${target.hostId}`)
    this.name = 'AvatarTargetUnresolvedError'
  }
}

function parsed<T>(schema: z.ZodType<T>, value: unknown, target: AvatarTarget): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new AvatarTargetUnresolvedError(target, result.error)
  }
  return result.data
}

async function read(
  rpc: AvatarRpcPort,
  target: AvatarTarget,
  method: string,
  params: unknown
): Promise<unknown> {
  try {
    return await rpc.call(target.hostId, method, params)
  } catch (error) {
    throw new AvatarTargetUnresolvedError(target, error)
  }
}

function resolved(
  target: AvatarTarget,
  id: string,
  repoId: string | null,
  extra: {
    workstreamId?: string | null
    refusingWorkstreamId?: string
    projectId?: string | null
    worktreeId?: string | null
    lifecycleGeneration?: string
  } = {}
): ResolvedAvatarTarget {
  return {
    target: { ...target, id, repoId },
    context: {
      workstreamId: extra.workstreamId ?? null,
      ...(extra.refusingWorkstreamId === undefined
        ? {}
        : { refusingWorkstreamId: extra.refusingWorkstreamId }),
      repoId,
      projectId: extra.projectId ?? null
    },
    worktreeId: extra.worktreeId ?? null,
    lifecycleGeneration: extra.lifecycleGeneration
  }
}

async function readWorkspace(rpc: AvatarRpcPort, target: AvatarTarget, worktreeId: string) {
  const { worktree } = parsed(
    WORKTREE_SHOW,
    await read(rpc, target, 'worktree.show', { worktree: worktreeId }),
    target
  )
  if (
    !isLocalAvatarHost(target.hostId) &&
    worktree.hostId !== undefined &&
    !isLocalAvatarHost(worktree.hostId)
  ) {
    throw new AvatarTargetUnresolvedError(target, new Error('Workspace belongs to another host'))
  }
  return worktree
}

function projectHolding(projectList: unknown, repoId: string): string | null {
  const { projects } = PROJECT_LIST.parse(projectList)
  return projects.find((project) => project.sourceRepoIds.includes(repoId))?.id ?? null
}

async function repoProject(
  rpc: AvatarRpcPort,
  target: AvatarTarget,
  repoId: string
): Promise<string | null> {
  const projectList = await read(rpc, target, 'project.list', {})
  try {
    return projectHolding(projectList, repoId)
  } catch (error) {
    throw new AvatarTargetUnresolvedError(target, error)
  }
}

/**
 * An inbox item's rule context with the repo and project read from its host, since items record
 * a worktree and sometimes a repo but never a project. Throws when a read it needs fails.
 */
export async function resolveInboxItemRuleContext(
  rpc: AvatarRpcPort,
  item: Pick<InboxItem, 'hostId' | 'source'>
): Promise<AvatarRuleContext> {
  const recorded = inboxItemRuleContext(item)
  let { repoId } = recorded
  let projectId: string | null = null
  if (repoId === null && item.source.worktreeId) {
    const { worktree } = WORKTREE_SHOW.parse(
      await rpc.call(item.hostId, 'worktree.show', { worktree: item.source.worktreeId })
    )
    repoId = worktree.repoId
    projectId = worktree.projectId ?? null
  }
  if (projectId === null && repoId !== null) {
    projectId = projectHolding(await rpc.call(item.hostId, 'project.list', {}), repoId)
  }
  return { ...recorded, repoId, projectId }
}

/**
 * The rule context the gate checks `avatar_settle` rules against: read from the item's host only
 * when an active repo or project rule on `avatar_settle` needs it. Throws when that read fails.
 */
export async function inboxItemRuleContextFor(
  rpc: AvatarRpcPort,
  item: Pick<InboxItem, 'hostId' | 'source'>,
  activeRules: readonly AvatarRule[]
): Promise<AvatarRuleContext> {
  const needsHost = activeRules.some(
    (rule) => rule.action?.verb === 'avatar_settle' && scopeNeedsItemHost(rule.scope)
  )
  return needsHost ? resolveInboxItemRuleContext(rpc, item) : inboxItemRuleContext(item)
}

type WorkstreamRecord = z.infer<typeof WORKSTREAM_GET>['workstream']

function holdsLocalWorkspace(workstream: WorkstreamRecord, key: string): boolean {
  return (
    (workstream.home?.workspaceKey === key &&
      isLocalAvatarHost(workstream.home.hostId ?? AVATAR_LOCAL_HOST_ID)) ||
    (workstream.members ?? []).some(
      (member) =>
        member.workspaceKey === key && isLocalAvatarHost(member.hostId ?? AVATAR_LOCAL_HOST_ID)
    )
  )
}

async function readWorkstream(
  rpc: AvatarRpcPort,
  target: AvatarTarget,
  workstreamId: string
): Promise<WorkstreamRecord> {
  const { workstream } = parsed(
    WORKSTREAM_GET,
    await read(rpc, target, 'workstream.get', { id: workstreamId }),
    target
  )
  if (workstream.id !== workstreamId) {
    throw new AvatarTargetUnresolvedError(target, new Error('Workstream identity changed'))
  }
  return workstream
}

type WorkspaceRuleScope = { workstreamId?: string; refusingWorkstreamId?: string }

async function workspaceWorkstream(
  rpc: AvatarRpcPort,
  target: AvatarTarget,
  workspaceId: string | null,
  replacedPairing: boolean
): Promise<WorkspaceRuleScope> {
  if (workspaceId === null) {
    return {}
  }
  const key = isWorkspaceKey(workspaceId) ? workspaceId : worktreeWorkspaceKey(workspaceId)
  const memberships = async (
    owner: AvatarTarget,
    crossHost: boolean
  ): Promise<string | undefined> => {
    const { workstreams } = parsed(
      WORKSTREAM_LIST,
      await read(rpc, owner, 'workstream.list', {}),
      owner
    )
    const records = await Promise.all(workstreams.map(({ id }) => readWorkstream(rpc, owner, id)))
    let scope: string | undefined
    for (const record of records) {
      if (
        record.archivedAt ||
        (record.ownerHostId !== undefined && !isLocalAvatarHost(record.ownerHostId))
      ) {
        continue
      }
      const matches = crossHost
        ? record.members?.some(
            (member) => member.hostId === target.hostId && member.workspaceKey === key
          )
        : holdsLocalWorkspace(record, key)
      if (!matches) {
        continue
      }
      // Workstream members do not carry a pairing revision. A reused environment ID isn't proof.
      if (
        crossHost &&
        (replacedPairing || record.ownerHostId === undefined || record.archivedAt === undefined)
      ) {
        throw new AvatarTargetUnresolvedError(target, new Error('Unverified paired membership'))
      }
      if (scope !== undefined) {
        throw new AvatarTargetUnresolvedError(
          target,
          new Error('Conflicting workstream membership')
        )
      }
      scope = record.id
    }
    return scope
  }
  if (isLocalAvatarHost(target.hostId)) {
    return { workstreamId: await memberships(target, false) }
  }
  const [workstreamId, refusingWorkstreamId] = await Promise.all([
    memberships(target, false),
    memberships({ ...target, hostId: AVATAR_LOCAL_HOST_ID }, true)
  ])
  if (workstreamId !== undefined && refusingWorkstreamId !== undefined) {
    throw new AvatarTargetUnresolvedError(target, new Error('Conflicting workstream membership'))
  }
  return { workstreamId, refusingWorkstreamId }
}

/**
 * Reads a mutation's target on its owner host with the target kind's read, so rule scope and
 * irreversibility use the host's own answer. Throws `AvatarTargetUnresolvedError` when the host
 * can't be reached or the answer doesn't name the target; the gate never skips a check for that.
 */
export async function resolveAvatarTarget(
  rpc: AvatarRpcPort,
  target: AvatarTarget
): Promise<ResolvedAvatarTarget> {
  if (
    isLocalAvatarHost(target.hostId) ||
    (target.kind !== 'worktree' &&
      target.kind !== 'loop' &&
      target.kind !== 'watcher' &&
      target.kind !== 'workstream')
  ) {
    return resolveTargetOnHost(rpc, target, false)
  }
  const pairing = rpc.pairedWorkspaceHost?.(target.hostId)
  if (!pairing) {
    throw new AvatarTargetUnresolvedError(target, new Error('No active pairing'))
  }
  const found = await resolveTargetOnHost(
    {
      ...rpc,
      call: (hostId, method, params) =>
        hostId === target.hostId
          ? rpc.call(hostId, method, params, pairing.revision)
          : rpc.call(hostId, method, params)
    },
    target,
    pairing.replaced
  )
  if (rpc.pairedWorkspaceHost?.(target.hostId)?.revision !== pairing.revision) {
    throw new AvatarTargetUnresolvedError(target, new Error('Pairing changed while reading scope'))
  }
  return { ...found, pairingRevision: pairing.revision }
}

async function resolveTargetOnHost(
  rpc: AvatarRpcPort,
  target: AvatarTarget,
  replacedPairing: boolean
): Promise<ResolvedAvatarTarget> {
  switch (target.kind) {
    case 'worktree': {
      const worktree = await readWorkspace(rpc, target, target.id)
      return resolved(target, worktree.id, worktree.repoId, {
        projectId: worktree.projectId ?? null,
        ...(await workspaceWorkstream(rpc, target, worktree.id, replacedPairing)),
        worktreeId: worktree.id
      })
    }
    case 'workstream': {
      const workstream = await readWorkstream(rpc, target, target.id)
      const repoId = workstreamRepoId(workstream.members ?? [])
      return resolved(target, workstream.id, repoId, {
        workstreamId: workstream.id,
        projectId: repoId === null ? null : await repoProject(rpc, target, repoId),
        lifecycleGeneration: isLocalAvatarHost(workstream.ownerHostId ?? '')
          ? workstream.runId
          : undefined
      })
    }
    case 'loop': {
      const loop = parsed(
        LOOP_GET,
        await read(rpc, target, 'loops:get', { loopId: target.id }),
        target
      )
      const worktree = await readWorkspace(rpc, target, loop.worktreeId)
      if (
        !isLocalAvatarHost(target.hostId) &&
        (loop.id !== target.id || worktree.id !== loop.worktreeId)
      ) {
        throw new AvatarTargetUnresolvedError(target, new Error('Loop workspace identity changed'))
      }
      return resolved(target, loop.id, worktree.repoId, {
        projectId: worktree.projectId ?? null,
        ...(await workspaceWorkstream(rpc, target, loop.worktreeId, replacedPairing)),
        worktreeId: loop.worktreeId,
        lifecycleGeneration: loop.id
      })
    }
    case 'watcher': {
      const detail = await read(rpc, target, 'heimdall:detail', localWatcherTarget(target.id))
      const { enrollment } = parsed(HEIMDALL_DETAIL, detail, target).watcher.entry
      if (!isLocalAvatarHost(target.hostId) && enrollment.watcherId !== target.id) {
        throw new AvatarTargetUnresolvedError(target, new Error('Watcher identity changed'))
      }
      return resolved(target, enrollment.watcherId, enrollment.repoId, {
        ...(await workspaceWorkstream(rpc, target, enrollment.worktreeId, replacedPairing)),
        worktreeId: enrollment.worktreeId,
        lifecycleGeneration: avatarLifecycleState('watcher', detail)?.generation
      })
    }
    case 'automation': {
      const { automation } = parsed(
        AUTOMATION_SHOW,
        await read(rpc, target, 'automation.show', { id: target.id }),
        target
      )
      // `projectId` on an automation is its legacy repo id; the project lives in `runContext`
      const repoId = automation.runContext?.repoId ?? automation.projectId ?? null
      const projectId =
        automation.runContext?.projectId ??
        (repoId === null ? null : await repoProject(rpc, target, repoId))
      return resolved(target, automation.id, repoId, {
        projectId,
        worktreeId: automation.workspaceId ?? null
      })
    }
    case 'repo': {
      const { repos } = parsed(REPO_LIST, await read(rpc, target, 'repo.list', {}), target)
      const repo =
        repos.find((candidate) => candidate.id === target.id) ??
        repos.find((candidate) => candidate.displayName === target.id)
      if (repo === undefined) {
        throw new AvatarTargetUnresolvedError(target, null)
      }
      return resolved(target, repo.id, repo.id, {
        projectId: await repoProject(rpc, target, repo.id)
      })
    }
  }
}

async function optionalRead(
  rpc: AvatarRpcPort,
  hostId: string,
  method: string,
  params: unknown
): Promise<unknown> {
  try {
    return await rpc.call(hostId, method, params)
  } catch {
    return undefined
  }
}

/**
 * The target facts `irreversible` and `scopeChange` need, read from the owner host. A fact it
 * can't establish is left out, and every check that needs it then fails closed.
 */
export async function readAvatarTargetState(
  rpc: AvatarRpcPort,
  verb: string,
  params: unknown,
  resolvedTarget: ResolvedAvatarTarget
): Promise<AvatarTargetState> {
  const { hostId } = resolvedTarget.target
  if (verb === 'worktree.rm' && resolvedTarget.worktreeId !== null) {
    const status = GIT_STATUS.safeParse(
      await optionalRead(rpc, hostId, 'git.status', { worktree: resolvedTarget.worktreeId })
    )
    const upstream = status.success ? status.data.upstreamStatus : undefined
    return upstream?.hasUpstream === true ? { unmergedCommitCount: upstream.ahead } : {}
  }
  if (verb === 'heimdall:enroll' && isObjectiveEnroll(params)) {
    const fleet = HEIMDALL_FLEET.safeParse(await optionalRead(rpc, hostId, 'heimdall:fleet', {}))
    if (!fleet.success || resolvedTarget.worktreeId === null) {
      return {}
    }
    return {
      replacesExistingObjective: fleet.data.entries.some(
        ({ entry }) =>
          entry.enrollment.kind === 'objective' &&
          entry.enrollment.worktreeId === resolvedTarget.worktreeId
      )
    }
  }
  return {}
}

const OBJECTIVE_ENROLL = z.looseObject({ input: z.looseObject({ kind: z.literal('objective') }) })

function isObjectiveEnroll(params: unknown): boolean {
  return OBJECTIVE_ENROLL.safeParse(params).success
}

const WORKTREE_PS = z.looseObject({
  worktrees: z.array(
    z.looseObject({
      worktreeId: z.string(),
      workspaceKind: z.string().optional(),
      agents: z.array(z.looseObject({ state: z.string() })).optional()
    })
  )
})

/**
 * True when `agent.launch` would land in a folder workspace that already has an active agent, or
 * when that can't be read, so the launch holds for you.
 */
export async function folderHasActiveAgent(
  rpc: AvatarRpcPort,
  hostId: string,
  resolved: ResolvedAvatarTarget | null
): Promise<boolean> {
  if (resolved?.worktreeId == null) {
    return true
  }
  let parsed: ReturnType<typeof WORKTREE_PS.safeParse>
  try {
    parsed = WORKTREE_PS.safeParse(await rpc.call(hostId, 'worktree.ps', {}))
  } catch {
    return true
  }
  if (!parsed.success) {
    return true
  }
  const row = parsed.data.worktrees.find(
    (candidate) => candidate.worktreeId === resolved.worktreeId
  )
  return (
    row?.workspaceKind === 'folder-workspace' &&
    (row.agents ?? []).some((agent) => agent.state !== 'done')
  )
}

const STARTED_ID_PATHS: Record<string, { kind: AvatarTarget['kind']; schema: z.ZodType<string> }> =
  {
    'worktree.create': {
      kind: 'worktree',
      schema: z
        .looseObject({ worktree: z.looseObject({ id: z.string() }) })
        .transform((r) => r.worktree.id)
    },
    'workstream.create': {
      kind: 'workstream',
      schema: z
        .looseObject({ workstream: z.looseObject({ id: z.string() }) })
        .transform((r) => r.workstream.id)
    },
    'loops:create': {
      kind: 'loop',
      schema: z.looseObject({ id: z.string() }).transform((r) => r.id)
    },
    'heimdall:enroll': {
      kind: 'watcher',
      schema: z
        .looseObject({
          entry: z.looseObject({ enrollment: z.looseObject({ watcherId: z.string() }) })
        })
        .transform((r) => r.entry.enrollment.watcherId)
    },
    'automation.create': {
      kind: 'automation',
      schema: z
        .looseObject({ automation: z.looseObject({ id: z.string() }) })
        .transform((r) => r.automation.id)
    }
  }

/** The new target a start-work verb's result names, or null to fall back to the call's target. */
export function startedTarget(verb: string, result: unknown, hostId: string): AvatarTarget | null {
  const path = STARTED_ID_PATHS[verb]
  const parsed = path?.schema.safeParse(result)
  return path !== undefined && parsed?.success === true
    ? { kind: path.kind, id: parsed.data, hostId, repoId: null }
    : null
}

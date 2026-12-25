import type { Context, ReviewIdentity } from '@quirky/plugin-sdk'
import { isFirstAskInFlight } from './workstream-decision-dispatch'
import { isCoordinatorStarting } from './coordinator-launch'
import { memberProjectKey, workspaceIdentity } from './member-project'
import { withinSyncDeadline } from './workstream-sync-deadline'
import type { WorkstreamRecord, WorkstreamSessionRecord } from './workstream-types'

export type MemberProgress = {
  memberKey: string
  workspace: 'git' | 'folder' | 'missing' | 'unavailable'
  branch: string | null
  review:
    | { state: 'open' | 'draft' | 'closed' | 'merged'; identity: ReviewIdentity }
    | { state: 'none' | 'unavailable' | 'not-applicable' | 'not-granted' }
}

export type SessionProgress = {
  sessionId: string
  state: 'active' | 'idle' | 'waiting' | 'ended' | 'missing' | 'unavailable' | 'not-granted'
  waitingReason: string | null
} & Partial<Pick<WorkstreamSessionRecord, 'memberKey' | 'role' | 'agent' | 'model'>>

export type WorkstreamProgress = {
  checkedAt: number
  agentsIdle: boolean
  members: MemberProgress[]
  sessions: SessionProgress[]
  currentStep:
    | 'agents-working'
    | 'review-open'
    | 'agents-waiting'
    | 'decision-waiting'
    | 'coordinator-starting'
    | null
  completion: { basis: 'tasks-done' | 'reviews-merged'; fingerprint: string } | null
}

type ProgressPorts = {
  invocation?: Context['invocation']
  projects?: Pick<Context['projects'], 'catalog'>
  workspaces?: Pick<Context['workspaces'], 'inspect'>
  sessions?: Pick<Context['sessions'], 'inspect'> & Partial<Pick<Context['sessions'], 'list'>>
  repositoryReviews?: Context['repositoryReviews']
}

export async function readInBatches<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  for (let index = 0; index < items.length; index += 4) {
    results.push(...(await Promise.all(items.slice(index, index + 4).map(read))))
  }
  return results
}

/**
 * Reads live progress without changing workstream state; unreachable hosts remain unknown.
 * While the coordinator is starting, agents in the home workspace are not reported as workers.
 */
export async function readWorkstreamProgress(
  context: ProgressPorts,
  ws: WorkstreamRecord,
  deadline?: number
): Promise<WorkstreamProgress> {
  const homeSessionsPending = isCoordinatorStarting(ws.id) || Boolean(ws.orchestratorRestart)
  const read = <T>(fn: () => Promise<T>) => withinSyncDeadline(deadline, fn)
  const catalog = await read(async () => context.projects?.catalog()).catch(() => null)
  const readProjects = context.invocation?.readProjectKeys
  const permitted = readProjects
    ? new Set([...readProjects, ...(context.invocation?.projectKeys ?? [])])
    : null
  const projectKeys = new Map<string, string | null>(
    ws.members.map((member) => {
      const projectKey = memberProjectKey(catalog, ws.projectKey, member)
      return [
        member.memberKey,
        projectKey && (!permitted || permitted.has(projectKey)) ? projectKey : null
      ]
    })
  )
  type Directory = Awaited<ReturnType<Context['sessions']['list']>>
  const directories = new Map<string, Promise<Directory | null>>()
  const directoryFor = (projectKey: string): Promise<Directory | null> => {
    let directory = directories.get(projectKey)
    if (!directory) {
      directory = read(async () => (await context.sessions?.list?.({ projectKey })) ?? null).catch(
        () => null
      )
      directories.set(projectKey, directory)
    }
    return directory
  }
  const settledMembers = new Set<string>()
  const reviewHeads = new Map<string, string>()
  const members = await readInBatches(ws.members, async (member): Promise<MemberProgress> => {
    const unavailable: MemberProgress = {
      memberKey: member.memberKey,
      workspace: 'unavailable',
      branch: null,
      review: { state: 'unavailable' }
    }
    // workspaces@1 inspects local paths even when hostId names a remote
    const workspaces = context.workspaces
    if (!workspaces || member.hostId !== 'local') {
      return unavailable
    }
    const projectKey = projectKeys.get(member.memberKey)
    if (!projectKey) {
      return { ...unavailable, review: { state: 'not-granted' } }
    }
    try {
      const workspace = await read(() =>
        workspaces.inspect({
          projectKey,
          workspaceId: member.workspaceId,
          hostId: member.hostId
        })
      )
      if (!workspace.reachable) {
        return unavailable
      }
      if (!workspace.exists || workspace.kind === 'missing') {
        return { ...unavailable, workspace: 'missing' }
      }
      if (workspace.kind === 'folder') {
        settledMembers.add(member.memberKey)
        return { ...unavailable, workspace: 'folder', review: { state: 'not-applicable' } }
      }
      const progress: MemberProgress = {
        ...unavailable,
        workspace: 'git',
        branch: workspace.branch
      }
      if (!member.repoId || !workspace.branch) {
        return progress
      }
      try {
        const repoId = member.repoId
        const branch = workspace.branch
        const review = await read(async () =>
          context.repositoryReviews?.inspect({
            projectKey,
            repoId,
            kind: 'review',
            branch,
            headCommit: workspace.headOid
          })
        )
        if (review && 'identity' in review) {
          progress.review = { state: review.state, identity: review.identity }
          if (
            review.state === 'merged' &&
            workspace.headOid &&
            review.headSha === workspace.headOid &&
            workspace.dirty === false &&
            (workspace.unpushedCommits === 0 || workspace.unpushedCommits === null)
          ) {
            settledMembers.add(member.memberKey)
            reviewHeads.set(member.memberKey, workspace.headOid)
          }
        } else if (review?.state === 'none') {
          progress.review = { state: 'none' }
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'scope_denied') {
          progress.review = { state: 'not-granted' }
        }
      }
      return progress
    } catch (error) {
      const listed = member.isFolder
        ? catalog?.folders.some((folder) => folder.id === workspaceIdentity(member.workspaceId))
        : catalog?.worktrees.some(
            (tree) => workspaceIdentity(tree.id) === workspaceIdentity(member.workspaceId)
          )
      return error instanceof Error && error.message === 'scope_denied'
        ? {
            ...unavailable,
            workspace: listed || catalog === null ? 'unavailable' : 'missing',
            review: { state: 'not-granted' }
          }
        : unavailable
    }
  })
  const sessions = await readInBatches(ws.sessions, async (session): Promise<SessionProgress> => {
    if (session.stoppedAt) {
      return { sessionId: session.sessionId, state: 'ended', waitingReason: null }
    }
    const unavailable: SessionProgress = {
      sessionId: session.sessionId,
      state: 'unavailable',
      waitingReason: null
    }
    const sessionPorts = context.sessions
    if (!sessionPorts || session.hostId !== 'local') {
      return unavailable
    }
    const member = ws.members.find((item) => item.memberKey === session.memberKey)
    const projectKey = member ? projectKeys.get(member.memberKey) : ws.projectKey
    if (!projectKey) {
      return { ...unavailable, state: 'not-granted' }
    }
    try {
      const live = await read(() =>
        sessionPorts.inspect({ projectKey, sessionId: session.sessionId })
      )
      if (live.found) {
        return {
          sessionId: session.sessionId,
          state: live.state,
          waitingReason: live.waitingReason
        }
      }
      // sessions.inspect only recognizes plugin launches; CLI workers live in the project directory.
      if (sessionPorts.list) {
        const page = await directoryFor(projectKey)
        if (!page) {
          return unavailable
        }
        const external = page.sessions.find((item) => item.sessionId === session.sessionId)
        if (
          external &&
          member &&
          workspaceIdentity(external.workspaceId) === workspaceIdentity(member.workspaceId)
        ) {
          return {
            sessionId: session.sessionId,
            state: external.state,
            waitingReason:
              external.state === 'waiting' ? (external.unavailable ?? 'Waiting for input.') : null
          }
        }
      }
      return { sessionId: session.sessionId, state: 'missing', waitingReason: null }
    } catch {
      return unavailable
    }
  })
  // a worker may start after attachment, so live reads must not depend on another registration.
  const checkedDirectories = new Set<string>()
  const discovered = await readInBatches(ws.members, async (member): Promise<SessionProgress[]> => {
    const projectKey = projectKeys.get(member.memberKey)
    if (!projectKey || member.hostId !== 'local' || ws.status !== 'active') {
      return []
    }
    // the coordinator's session is saved only after its launch returns, so it would read as a worker.
    if (homeSessionsPending && member.kind === 'home') {
      return []
    }
    const directory = await directoryFor(projectKey)
    // a full directory may omit workers beyond the host's 200-session limit.
    if (
      directory &&
      directory.sessions.length < 200 &&
      directory.sessions
        .filter(
          (item) => workspaceIdentity(item.workspaceId) === workspaceIdentity(member.workspaceId)
        )
        .every((item) => item.state === 'idle' && !item.unavailable)
    ) {
      checkedDirectories.add(member.memberKey)
    }
    return (directory?.sessions ?? [])
      .filter(
        (item) =>
          workspaceIdentity(item.workspaceId) === workspaceIdentity(member.workspaceId) &&
          !ws.sessions.some((recorded) => recorded.sessionId === item.sessionId)
      )
      .map((item): SessionProgress => ({
        sessionId: item.sessionId,
        memberKey: member.memberKey,
        role: 'worker',
        agent: item.agent ?? 'unknown',
        state: item.state,
        waitingReason: item.state === 'waiting' ? (item.unavailable ?? 'Waiting for input.') : null
      }))
  })
  sessions.push(...discovered.flat())
  const currentStep = ws.decisions.some((decision) => decision.state !== 'settled')
    ? 'decision-waiting'
    : sessions.some((session) => session.state === 'waiting')
      ? 'agents-waiting'
      : sessions.some((session) => session.state === 'active')
        ? 'agents-working'
        : members.some((member) => member.review.state === 'open')
          ? 'review-open'
          : homeSessionsPending
            ? 'coordinator-starting'
            : null
  const agentsIdle =
    ws.members.length > 0 &&
    ws.members.every((member) => checkedDirectories.has(member.memberKey)) &&
    sessions.every(
      (session) =>
        session.state === 'idle' || session.state === 'ended' || session.state === 'missing'
    )
  const tasksDone = ws.todos.length > 0 && ws.todos.every((todo) => todo.state === 'done')
  const reviewsDone =
    members.some((member) => member.review.state === 'merged') &&
    ws.members.every((member) => member.kind === 'home' || !member.isFolder)
  const complete =
    ws.status === 'active' &&
    !ws.restricted &&
    ws.members.length > 0 &&
    ws.members.every(
      (member) => settledMembers.has(member.memberKey) && checkedDirectories.has(member.memberKey)
    ) &&
    ws.todos.every((todo) => todo.state === 'done') &&
    !ws.decisions.some(
      (decision) => decision.state !== 'settled' && !isFirstAskInFlight(decision.id)
    ) &&
    agentsIdle &&
    (tasksDone || reviewsDone)
  const completion: WorkstreamProgress['completion'] = complete
    ? {
        basis: tasksDone ? 'tasks-done' : 'reviews-merged',
        fingerprint: JSON.stringify({
          members: ws.members.map((member) => [
            member.memberKey,
            member.workspaceId,
            member.hostId,
            reviewHeads.get(member.memberKey) ?? null
          ]),
          todos: ws.todos.map((todo) => [todo.id, todo.updatedAt])
        })
      }
    : null
  return { checkedAt: Date.now(), agentsIdle, members, sessions, currentStep, completion }
}

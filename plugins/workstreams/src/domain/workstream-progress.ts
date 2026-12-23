import type { Context, ReviewIdentity } from '@quirky/plugin-sdk'
import type { WorkstreamRecord } from './workstream-types'

export type MemberProgress = {
  memberKey: string
  workspace: 'git' | 'folder' | 'missing' | 'unavailable'
  branch: string | null
  review:
    | { state: 'open' | 'draft' | 'closed' | 'merged'; identity: ReviewIdentity }
    | { state: 'none' | 'unavailable' | 'not-applicable' }
}

export type SessionProgress = {
  sessionId: string
  state: 'active' | 'idle' | 'waiting' | 'ended' | 'missing' | 'unavailable'
  waitingReason: string | null
}

export type WorkstreamProgress = {
  checkedAt: number
  members: MemberProgress[]
  sessions: SessionProgress[]
}

type ProgressPorts = {
  workspaces?: Pick<Context['workspaces'], 'inspect'>
  sessions?: Pick<Context['sessions'], 'inspect'> & Partial<Pick<Context['sessions'], 'list'>>
  repositoryReviews?: Context['repositoryReviews']
}

async function readInBatches<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let index = 0; index < items.length; index += 4) {
    results.push(...(await Promise.all(items.slice(index, index + 4).map(read))))
  }
  return results
}

/** Reads live progress without changing workstream state; unreachable hosts remain unknown. */
export async function readWorkstreamProgress(
  context: ProgressPorts,
  ws: WorkstreamRecord
): Promise<WorkstreamProgress> {
  const members = await readInBatches(ws.members, async (member): Promise<MemberProgress> => {
    const unavailable: MemberProgress = {
      memberKey: member.memberKey,
      workspace: 'unavailable',
      branch: null,
      review: { state: 'unavailable' }
    }
    // workspaces@1 inspects local paths even when hostId names a remote
    if (!context.workspaces || member.hostId !== 'local') {
      return unavailable
    }
    try {
      const workspace = await context.workspaces.inspect({
        projectKey: ws.projectKey,
        workspaceId: member.workspaceId,
        hostId: member.hostId
      })
      if (!workspace.reachable) {
        return unavailable
      }
      if (!workspace.exists || workspace.kind === 'missing') {
        return { ...unavailable, workspace: 'missing' }
      }
      if (workspace.kind === 'folder') {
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
        const review = await context.repositoryReviews?.inspect({
          projectKey: ws.projectKey,
          repoId: member.repoId,
          kind: 'review',
          branch: workspace.branch,
          headCommit: workspace.headOid
        })
        if (review && 'identity' in review) {
          progress.review = { state: review.state, identity: review.identity }
        } else if (review?.state === 'none') {
          progress.review = { state: 'none' }
        }
      } catch {
        // keep the workspace facts when review access is unavailable
      }
      return progress
    } catch {
      return unavailable
    }
  })
  let directory: Promise<Awaited<ReturnType<Context['sessions']['list']>> | null> | undefined
  const sessions = await readInBatches(ws.sessions, async (session): Promise<SessionProgress> => {
    if (session.stoppedAt) {
      return { sessionId: session.sessionId, state: 'ended', waitingReason: null }
    }
    const unavailable: SessionProgress = {
      sessionId: session.sessionId,
      state: 'unavailable',
      waitingReason: null
    }
    if (!context.sessions) {
      return unavailable
    }
    try {
      const live = await context.sessions.inspect({
        projectKey: ws.projectKey,
        sessionId: session.sessionId
      })
      if (live.found) {
        return {
          sessionId: session.sessionId,
          state: live.state,
          waitingReason: live.waitingReason
        }
      }
      // sessions.inspect only recognizes plugin launches; CLI workers live in the project directory.
      if (context.sessions.list) {
        directory ??= context.sessions.list({ projectKey: ws.projectKey }).catch(() => null)
        const page = await directory
        if (!page) {
          return unavailable
        }
        const member = ws.members.find((m) => m.memberKey === session.memberKey)
        const external = page.sessions.find((s) => s.sessionId === session.sessionId)
        if (
          external &&
          member &&
          external.workspaceId.replace(/^(worktree|folder):/, '') ===
            member.workspaceId.replace(/^(worktree|folder):/, '')
        ) {
          if (session.hostId !== 'local') {
            return unavailable
          }
          return {
            sessionId: session.sessionId,
            state: external.state,
            waitingReason:
              external.state === 'waiting' ? (external.unavailable ?? 'Waiting for input.') : null
          }
        }
      }
      return session.hostId !== 'local'
        ? unavailable
        : { sessionId: session.sessionId, state: 'missing', waitingReason: null }
    } catch {
      return unavailable
    }
  })
  return { checkedAt: Date.now(), members, sessions }
}

import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamRecord } from './workstream-types'

/** Whether a home workspace that can be read holds no agent but the ones `isKnown` accepts. */
export async function hasOnlyKnownAgents(
  { sessions, workspaces }: Pick<Context, 'sessions' | 'workspaces'>,
  ws: Pick<WorkstreamRecord, 'projectKey' | 'ownerHostId'>,
  homeWorkspaceId: string,
  isKnown: (sessionId: string) => boolean
): Promise<boolean> {
  const home = await workspaces.inspect({
    projectKey: ws.projectKey,
    workspaceId: homeWorkspaceId,
    hostId: ws.ownerHostId
  })
  const directory = await sessions.list({ projectKey: ws.projectKey })
  const here = directory.sessions.filter((session) => session.workspaceId === homeWorkspaceId)
  return (
    home.exists &&
    home.reachable &&
    home.activeSessions <= here.length &&
    here.every((session) => isKnown(session.sessionId))
  )
}

import type { Context } from '@quirky/plugin-sdk'
import { memberProjectKey, workspaceIdentity } from './member-project'
import type { RequestedCheckout, WorkstreamRecord } from './workstream-types'

/** The most sessions the host lists, so a full list may be missing some. */
const SESSION_LIST_MAX = 200

/**
 * Names a checkout where an agent this workstream doesn't know is open, because deleting the
 * checkout would stop it. Null when there is none.
 */
export async function openChatProblem(
  context: Pick<Context, 'projects' | 'sessions'>,
  ws: WorkstreamRecord,
  checkouts: RequestedCheckout[]
): Promise<string | null> {
  if (checkouts.length === 0) {
    return null
  }
  const known = new Set(ws.sessions.map((session) => session.sessionId))
  const catalog = await context.projects.catalog()
  for (const { memberKey, workspaceId, label } of checkouts) {
    const member = ws.members.find((entry) => entry.memberKey === memberKey)
    const projectKey = member && memberProjectKey(catalog, ws.projectKey, member)
    if (!projectKey) {
      return `Quirky can't tell which project "${label}" belongs to.`
    }
    const { sessions } = await context.sessions.list({ projectKey })
    const open = sessions.some(
      (session) =>
        workspaceIdentity(session.workspaceId) === workspaceIdentity(workspaceId) &&
        !known.has(session.sessionId)
    )
    if (open) {
      return `"${label}" has an open agent that isn't part of this workstream.`
    }
    if (sessions.length >= SESSION_LIST_MAX) {
      return `Too many agents are open to tell whether one is using "${label}".`
    }
  }
  return null
}

import type { Context } from '@quirky/plugin-sdk'
import { forPairedDevice } from '@quirky/plugin-sdk/paired-text'
import { memberProjectKey } from './domain/member-project'
import type { WorkstreamProgress } from './domain/workstream-progress'
import type { WorkstreamRecord } from './domain/workstream-types'

type Shown = { workstream: WorkstreamRecord | null; progress?: WorkstreamProgress | null }

type WorkstreamAnswers = {
  records: (workstreams: WorkstreamRecord[]) => unknown
  /** For every answer that holds one workstream, or a refusal that holds none. */
  answer: (result: Partial<Shown> & Record<string, unknown>) => unknown
}

/** Prepares what a panel reads. A paired device gets no host paths and no other project's members. */
export async function workstreamAnswers(context: Context): Promise<WorkstreamAnswers> {
  const caller = context.invocation
  if (caller?.kind !== 'paired-device') {
    return { records: (workstreams) => workstreams, answer: (result) => result }
  }
  const catalog = await context.projects.catalog()
  const readable = new Set([...caller.projectKeys, ...(caller.readProjectKeys ?? [])])

  // A member key can hold a workspace path, so each member is named by its place in the list.
  const memberNames = (ws: WorkstreamRecord): Map<string | null, string> =>
    new Map(
      ws.members.flatMap((member, index): [string, string][] => {
        const owner = memberProjectKey(catalog, ws.projectKey, member)
        return owner && readable.has(owner) ? [[member.memberKey, `member:${index}`]] : []
      })
    )

  function record(ws: WorkstreamRecord): WorkstreamRecord {
    const names = memberNames(ws)
    const tracker = ws.tracker && readable.has(ws.tracker.projectKey) ? ws.tracker : null
    const hiddenIssue = ws.tracker && !tracker ? `Linked issue ${ws.tracker.id}` : null
    return {
      ...ws,
      homePath: null,
      homeWorkspaceId: null,
      createdResources: [],
      tracker,
      members: ws.members.flatMap((member) => {
        const memberKey = names.get(member.memberKey)
        return memberKey ? [{ ...member, memberKey, workspaceId: '', repoId: null }] : []
      }),
      sessions: ws.sessions.flatMap((session) => {
        const memberKey = names.get(session.memberKey) ?? null
        return memberKey || session.memberKey === null ? [{ ...session, memberKey }] : []
      }),
      activity: ws.activity
        .filter(({ summary }) => summary !== hiddenIssue)
        .map((entry) => ({
          ...entry,
          payload: entry.payload?.completion ? { completion: true } : null
        }))
    }
  }

  function progressOf(ws: WorkstreamRecord, progress: WorkstreamProgress): WorkstreamProgress {
    const names = memberNames(ws)
    const recorded = new Map(ws.sessions.map((session) => [session.sessionId, session.memberKey]))
    return {
      ...progress,
      members: progress.members.flatMap((member) => {
        const memberKey = names.get(member.memberKey)
        return memberKey ? [{ ...member, memberKey }] : []
      }),
      sessions: progress.sessions.flatMap(({ memberKey: discoveredIn, ...session }) => {
        const key = discoveredIn ?? recorded.get(session.sessionId) ?? null
        const memberKey = names.get(key)
        return key === null || memberKey
          ? [{ ...session, ...(discoveredIn ? { memberKey } : {}) }]
          : []
      }),
      completion: progress.completion && { ...progress.completion, fingerprint: '' }
    }
  }

  return {
    records: (workstreams) => forPairedDevice(workstreams.map(record)),
    answer: ({ workstream, progress, ...rest }) =>
      forPairedDevice({
        ...rest,
        ...(workstream === undefined ? {} : { workstream: workstream && record(workstream) }),
        ...(progress === undefined
          ? {}
          : { progress: workstream && progress ? progressOf(workstream, progress) : null })
      })
  }
}

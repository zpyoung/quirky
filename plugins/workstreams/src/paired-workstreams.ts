import type { Context } from '@quirky/plugin-sdk'
import { forPairedDevice } from '@quirky/plugin-sdk/paired-text'
import { memberProjectKey } from './domain/member-project'
import type { WorkstreamProgress } from './domain/workstream-progress'
import type { CloseCommitResourceResult } from './domain/workstream-close'
import { closeRequestState, type CloseRequestState } from './domain/workstream-close-request'
import type {
  ClosePreviewRecord,
  WorkstreamDecision,
  WorkstreamRecord
} from './domain/workstream-types'

type Shown = { workstream: WorkstreamRecord | null; progress?: WorkstreamProgress | null }

type CloseResult =
  | ClosePreviewRecord
  | { workstream: WorkstreamRecord; resources: CloseCommitResourceResult[] }

type WorkstreamAnswers = {
  records: (workstreams: WorkstreamRecord[]) => unknown
  /** For every answer that holds one workstream, or a refusal that holds none. */
  answer: (result: Partial<Shown> & Record<string, unknown>) => unknown
  /** For one workstream with its progress inside, as the tools give it. */
  merged: (workstream: WorkstreamRecord, progress?: WorkstreamProgress) => unknown
  /** For a close preview or its outcome. `before` is the workstream as it was when asked. */
  closing: (before: WorkstreamRecord, result: CloseResult) => unknown
  /** The recorded keys of the members a caller names by the keys it was given. */
  memberKeys: (workstream: WorkstreamRecord, given: string[]) => string[]
  /** Where a request to close the workstream stands. */
  closeState: (filed: {
    workstream: WorkstreamRecord
    decision: WorkstreamDecision
  }) => CloseRequestState | null
}

/** Prepares what a panel or a tool reads. A paired device gets no host paths and no other project's members. */
export async function workstreamAnswers(context: Context): Promise<WorkstreamAnswers> {
  const caller = context.invocation
  if (caller?.kind !== 'paired-device') {
    return {
      records: (workstreams) => workstreams,
      answer: (result) => result,
      merged: (workstream, progress) => (progress ? { ...workstream, progress } : workstream),
      closing: (_before, result) => result,
      memberKeys: (_workstream, given) => given,
      closeState: ({ decision }) => closeRequestState(decision)
    }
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

  /** A checkout in a project this device can't read stays unnamed, wherever the request names it. */
  function decisionView(decision: WorkstreamDecision, names: ReadonlyMap<string | null, string>) {
    const { closeRequest, ...rest } = decision
    const state = closeRequestState(decision)
    if (!closeRequest || !state) {
      return decision
    }
    // a deleted checkout has no place in the list anymore, so its project can't be checked again
    const checkouts = closeRequest.checkouts.flatMap((checkout) => {
      const memberKey = names.get(checkout.memberKey)
      return memberKey ? [{ ...checkout, memberKey, workspaceId: '' }] : []
    })
    const allShown = checkouts.length === closeRequest.checkouts.length
    return {
      ...rest,
      question: allShown ? rest.question : rest.question.split('\n', 1)[0],
      closeRequest: {
        status: state.status,
        reason:
          allShown || state.status === 'declined' || !state.reason
            ? state.reason
            : "The details name a checkout that was deleted or that this device can't read.",
        checkouts
      }
    }
  }

  function record(ws: WorkstreamRecord, names = memberNames(ws)) {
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
      decisions: ws.decisions.map((decision) => decisionView(decision, names)),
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

  function named<Item extends { memberKey: string }>(before: WorkstreamRecord, items: Item[]) {
    const names = memberNames(before)
    return items.flatMap((item) => {
      const memberKey = names.get(item.memberKey)
      return memberKey ? [{ ...item, memberKey, workspaceId: '' }] : []
    })
  }

  return {
    records: (workstreams) => forPairedDevice(workstreams.map((ws) => record(ws))),
    answer: ({ workstream, progress, ...rest }) =>
      forPairedDevice({
        ...rest,
        ...(workstream === undefined ? {} : { workstream: workstream && record(workstream) }),
        ...(progress === undefined
          ? {}
          : { progress: workstream && progress ? progressOf(workstream, progress) : null })
      }),
    merged: (workstream, progress) =>
      forPairedDevice({
        ...record(workstream),
        ...(progress ? { progress: progressOf(workstream, progress) } : {})
      }),
    closing: (before, result) =>
      forPairedDevice(
        'members' in result
          ? { ...result, members: named(before, result.members), memberDigest: '' }
          : {
              ...result,
              workstream: record(result.workstream, memberNames(before)),
              resources: named(before, result.resources)
            }
      ),
    closeState: ({ workstream, decision }) => {
      const view = decisionView(decision, memberNames(workstream)).closeRequest
      return view && 'status' in view ? { status: view.status, reason: view.reason } : null
    },
    memberKeys: (workstream, given) => {
      const names = [...memberNames(workstream)]
      return names.flatMap(([key, name]) => (key && given.includes(name) ? [key] : []))
    }
  }
}

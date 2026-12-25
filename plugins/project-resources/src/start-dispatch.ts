import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import { WORKSTREAMS } from './association'
import { ReferenceRefusal } from './reference-refusal'
import {
  operationOfStart,
  startReasonSchema,
  type StartPayload,
  type StartReason
} from './start-draft'
import type { StartRow } from './store/start-store'

const MAX_REQUEST_BYTES = 65_536
const CREATE = { pluginKey: WORKSTREAMS, name: 'work.createFromResources', version: 1 }
const LOOK_UP = { pluginKey: WORKSTREAMS, name: 'operations.get', version: 2 }
export const WORKSTREAM_ROUTES = [CREATE, LOOK_UP]

/** What the part of the app that owns the work says about it. */
export type StartAnswer =
  | { state: 'missing' | 'pending' | 'unknown' | 'draft' | 'stopped' }
  | { state: 'refused'; reason: StartReason }
  | {
      state: 'started'
      reference: string
      /** The Workstream's own name. */
      name: string | null
      worker: 'pending' | 'started' | 'not_started' | 'unknown'
      prompt: StartRow['prompt']
    }

const outcomeSchema = z.discriminatedUnion('state', [
  z.object({ state: z.enum(['missing', 'pending', 'unknown', 'refused']) }),
  z.object({
    state: z.literal('committed'),
    workstreamId: z.string().min(1).max(128),
    name: z.string().min(1).max(256),
    launch: z.discriminatedUnion('state', [
      z.object({ state: z.literal('confirmed'), promptDelivered: z.boolean() }),
      z.object({ state: z.enum(['refused', 'pending', 'unknown']) })
    ])
  })
])

function workstreamAnswer(result: unknown): StartAnswer {
  const outcome = outcomeSchema.parse(result)
  if (outcome.state === 'refused') {
    return { state: 'refused', reason: 'refused' }
  }
  if (outcome.state !== 'committed') {
    return { state: outcome.state }
  }
  const { launch } = outcome
  const started = { state: 'started', reference: outcome.workstreamId, name: outcome.name } as const
  if (launch.state === 'confirmed') {
    return { ...started, worker: 'started', prompt: launch.promptDelivered ? null : 'missed' }
  }
  return {
    ...started,
    worker: launch.state === 'refused' ? 'not_started' : launch.state,
    prompt: null
  }
}

type Started = Pick<StartRow, 'id' | 'digest' | 'subject' | 'expiresAt' | 'target'>
type Asked = { projectKey: string; start: Pick<Started, 'digest' | 'target'> }

function needed<T>(value: T | null): T {
  if (value === null) {
    throw new ReferenceRefusal('start_changed')
  }
  return value
}

function requestsFor(start: Omit<Started, 'target'>, payload: StartPayload) {
  const { projectKey, title, prompt, workspace, agent, surface, permissionMode } = payload
  const operationId = operationOfStart(start.digest)
  return {
    agent: () => ({
      operationId,
      projectKey,
      workspaceId: needed(workspace).id,
      agent: needed(agent),
      title,
      prompt,
      reviewed: { surface: needed(surface), permissionMode: needed(permissionMode) }
    }),
    loop: () => ({
      operationId,
      projectKey,
      workspaceId: needed(workspace).id,
      name: title,
      prompt
    }),
    workstream: () => ({
      operationId,
      title,
      prompt,
      coordinator: { agent: needed(agent), permissionMode: needed(permissionMode) },
      workerLimit: needed(payload.workerLimit),
      source: {
        namespace: 'quirky.project-resources',
        startId: start.id,
        digest: start.digest,
        resources: payload.resources.map(({ id }) => id)
      },
      approval: { subject: start.subject, digest: start.digest, expiresAt: start.expiresAt }
    })
  }
}

/** Refuses what couldn't be sent whole, before anyone reviews it. */
export function requireSendable(start: Omit<Started, 'target'>, payload: StartPayload): void {
  const requests = requestsFor(start, payload)
  const request =
    payload.target === 'loop' || payload.target === 'workstream'
      ? requests[payload.target]()
      : requests.agent()
  if (Buffer.byteLength(JSON.stringify(request)) > MAX_REQUEST_BYTES) {
    throw new ReferenceRefusal('start_too_large')
  }
}

/** Asks what became of a request, and never starts anything. */
export async function lookUpStart(
  { sessions, requests }: ResourceContext,
  { projectKey, start }: Asked
): Promise<StartAnswer> {
  const operationId = operationOfStart(start.digest)
  try {
    if (start.target === 'loop') {
      return loopAnswer(await sessions.loopStart({ operationId, projectKey }))
    }
    if (start.target === 'workstream') {
      const sent = await requests.send({ ...LOOK_UP, projectKey, input: { operationId } })
      return sent.available ? workstreamAnswer(sent.result) : { state: 'unknown' }
    }
    const receipt = await sessions.receipt({ operationId, projectKey })
    return receipt.state === 'started'
      ? {
          state: 'started',
          reference: receipt.sessionId,
          name: null,
          worker: 'started',
          prompt: receipt.prompt
        }
      : receipt
  } catch {
    return { state: 'unknown' }
  }
}

function loopAnswer(
  answer: Awaited<ReturnType<ResourceContext['sessions']['loopStart']>>
): StartAnswer {
  return answer.state === 'started'
    ? {
        state: 'started',
        reference: answer.loopId,
        name: null,
        worker: 'started',
        prompt: null
      }
    : answer
}

/** `missing` means that nobody started it, and that nobody can any more. */
export async function withdrawLoop(
  { sessions }: ResourceContext,
  { projectKey, start }: Asked
): Promise<StartAnswer> {
  const operationId = operationOfStart(start.digest)
  try {
    return loopAnswer(await sessions.loopStart({ operationId, projectKey, withdraw: true }))
  } catch {
    return { state: 'unknown' }
  }
}

const reasonOf = (code: string): StartReason =>
  startReasonSchema.safeParse(code).data ?? 'launch_failed'

/** Asks once. A lost answer is `unknown`, because the work may have started. */
export async function sendStart(
  context: ResourceContext,
  start: Started,
  payload: StartPayload
): Promise<StartAnswer> {
  const { projectKey, target } = payload
  const requests = requestsFor(start, payload)
  const lookUp = () => lookUpStart(context, { projectKey, start })
  /** A refusal only counts when the owner has nothing of it. */
  const refused = async (reason: StartReason): Promise<StartAnswer> => {
    const found = await lookUp()
    return found.state === 'missing' ? { state: 'refused', reason } : found
  }
  try {
    if (target === 'loop') {
      const { result } = await context.sessions.draftLoop(requests.loop())
      return result === 'opened' ? { state: 'draft' } : await refused('window_unavailable')
    }
    if (target === 'workstream') {
      const sent = await context.requests.send({
        ...CREATE,
        projectKey,
        input: requests.workstream()
      })
      return sent.available
        ? workstreamAnswer(sent.result)
        : { state: 'refused', reason: sent.reason }
    }
    const reply = await context.sessions.launch(requests.agent())
    if (reply.status === 'refused') {
      return await refused(reasonOf(reply.code))
    }
    const found = await lookUp()
    return found.state === 'started' || found.state === 'stopped'
      ? found
      : {
          state: 'started',
          reference: reply.sessionId,
          name: null,
          worker: 'started',
          prompt: reply.promptDelivered === false ? 'missed' : 'unconfirmed'
        }
  } catch {
    return { state: 'unknown' }
  }
}

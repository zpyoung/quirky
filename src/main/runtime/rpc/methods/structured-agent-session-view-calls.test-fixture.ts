// Calls `agentSession.view.*` as `quirky view` does, against whatever host is installed.

import { vi } from 'vitest'
import type { AgentJournalVisualItem } from '../../../../shared/agent-session-journal-v1-items'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/structured-agent-session-mutation'
import { ViewReplyResultSchema } from '../../../../shared/view-spec/view-interaction-record'
import type {
  ViewReply,
  ViewReplyResult
} from '../../../../shared/view-spec/view-interaction-types'
import { AgentSessionViewError } from '../../../native-chat/agent-session-wire/agent-session-view-error'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { eraseRpcMethods, type RpcContext } from '../core'
import { STRUCTURED_AGENT_SESSION_VIEW_METHODS } from './structured-agent-session-view'

export const PASSIVE_VIEW_SPEC = {
  title: 'Plan',
  root: { type: 'markdown', props: { text: 'hello' } }
}

let operations = 0

export function viewOperationId(): string {
  operations += 1
  return `${HOST_TEST_NOW}-${operations.toString(16).padStart(32, 'e')}`
}

/** A request from the agent of `sessionId`, or one that names no session when it is null. */
export function viewCallContext(sessionId: string | null = HOST_TEST_SESSION): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view methods read only orchestrationCaller, clientKind and runtime.ensureStructuredAgentSessionHost.
  return {
    runtime: { ensureStructuredAgentSessionHost: vi.fn(async () => undefined) },
    ...(sessionId ? { orchestrationCaller: { sessionId } } : {})
  } as unknown as RpcContext
}

/** Runs one method as the wire would: params cross as JSON and are parsed by the method's schema. */
export async function callViewMethod(
  name: string,
  params: unknown,
  ctx: RpcContext = viewCallContext()
): Promise<unknown> {
  const method = eraseRpcMethods(STRUCTURED_AGENT_SESSION_VIEW_METHODS).find(
    (each) => each.name === name
  )
  if (!method?.params) {
    throw new Error(`no method ${name}`)
  }
  return method.handler(method.params.parse(JSON.parse(JSON.stringify(params))), ctx)
}

export function writeView(
  verb: 'open' | 'update' | 'patch' | 'close',
  fields: Record<string, unknown>,
  options: { operationId?: string; sessionId?: string; ctx?: RpcContext } = {}
): Promise<unknown> {
  const method = `agentSession.view.${verb}`
  const sessionId = options.sessionId ?? HOST_TEST_SESSION
  return callViewMethod(
    method,
    {
      envelope: {
        sessionId,
        clientOperationId: options.operationId ?? viewOperationId(),
        expectedRuntimeFence: 1,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
      },
      ...fields
    },
    options.ctx ?? viewCallContext(sessionId)
  )
}

type OwnerContext = Pick<RpcContext, 'caller' | 'clientKind' | 'clientCapabilities'>

export const DESKTOP_OWNER: OwnerContext = { caller: { kind: 'desktop' } }
export const PHONE_OWNER: OwnerContext = {
  caller: { kind: 'paired-device', deviceId: 'phone-1' },
  clientKind: 'mobile',
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}

const REPLY_METHOD = 'agentSession.view.reply'

/** What a client sends for `fields`, for a test that crosses a transport of its own. */
export function viewReplyParams(
  fields: ViewReply,
  { operationId = viewOperationId(), sessionId = HOST_TEST_SESSION } = {}
) {
  return {
    envelope: {
      sessionId,
      clientOperationId: operationId,
      expectedRuntimeFence: 1,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: REPLY_METHOD,
        sessionId,
        fields: { ...fields }
      })
    },
    ...fields
  }
}

/** Answers a view as its owner does, from a client of the chat rather than from `quirky view`. */
export async function replyToView(
  fields: ViewReply,
  options: { operationId?: string; sessionId?: string; as?: OwnerContext; ctx?: RpcContext } = {}
): Promise<ViewReplyResult> {
  const answered = await callViewMethod(
    REPLY_METHOD,
    viewReplyParams(fields, options),
    options.ctx ?? { ...viewCallContext(null), ...(options.as ?? DESKTOP_OWNER) }
  )
  return ViewReplyResultSchema.parse(answered)
}

export function readView(viewId: string, sessionId = HOST_TEST_SESSION): Promise<unknown> {
  return callViewMethod('agentSession.view.get', { sessionId, viewId }, viewCallContext(sessionId))
}

export async function openView(
  spec: unknown,
  fields: Record<string, unknown> = {},
  operationId?: string
): Promise<string> {
  const opened = await writeView('open', { spec, ...fields }, operationId ? { operationId } : {})
  if (typeof opened !== 'object' || opened === null || !('viewId' in opened)) {
    throw new Error('open answered without a view id')
  }
  return String(opened.viewId)
}

export async function viewFailure(promise: Promise<unknown>): Promise<AgentSessionViewError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof AgentSessionViewError)) {
    throw new Error(`expected an AgentSessionViewError, got ${String(error)}`)
  }
  return error
}

/** Every visual row of the chat, folded: one per view however often it was revised. */
export async function journaledViews(
  host: StructuredAgentSessionHost,
  sessionId = HOST_TEST_SESSION
): Promise<AgentJournalVisualItem[]> {
  const { items } = await host.journalSnapshot(sessionId)
  return items.flatMap((item) => (item.body.kind === 'visual' ? [item.body] : []))
}

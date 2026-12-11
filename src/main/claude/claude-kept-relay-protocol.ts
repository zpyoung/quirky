import { randomUUID } from 'node:crypto'
import type { CanUseTool, OnUserDialog, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { isRecord } from '../../shared/agent-status-child-work-value-guards'
import {
  ClaudeControlRequestError,
  runClaudeControl,
  type ClaudeControlOptions,
  type ClaudeControlSurface
} from './claude-agent-sdk-control-requests'
import { createClaudeUserMessageQueue } from './claude-agent-sdk-user-message-queue'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from './claude-stream-json-connection'

type Frame = Record<string, unknown>
type ControlOutcome = { reply: Frame } | { fault: Error }
type InboundHandlers = Pick<ClaudeStreamJsonConnectionHandlers, 'canUseTool' | 'onUserDialog'>

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function flag(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function errorFrom(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

function readControlOutcome(subtype: string, outcome: ControlOutcome): unknown {
  // A transport failure is not a CLI refusal: callers must not infer that the action never ran.
  if ('fault' in outcome) {
    throw outcome.fault
  }
  if (outcome.reply.subtype === 'success') {
    return outcome.reply.response
  }
  throw new ClaudeControlRequestError(subtype, text(outcome.reply.error) ?? 'invalid control reply')
}

function permissionOptions(
  request: Frame,
  requestId: string,
  toolUseID: string,
  signal: AbortSignal
): Parameters<CanUseTool>[2] {
  const rule = isRecord(request.matched_ask_rule) ? request.matched_ask_rule : undefined
  const mcp = isRecord(request.mcp_server) ? request.mcp_server : undefined
  const folder = isRecord(request.computer_folder) ? request.computer_folder : undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mirrors the SDK's wire field mapping, including metadata not declared by the SDK.
  return {
    signal,
    requestId,
    toolUseID,
    suggestions: Array.isArray(request.permission_suggestions)
      ? request.permission_suggestions
      : undefined,
    blockedPath: text(request.blocked_path),
    decisionReason: text(request.decision_reason),
    decisionReasonType: text(request.decision_reason_type),
    decisionReasonCode: text(request.decision_reason_code),
    title: text(request.title),
    displayName: text(request.display_name),
    description: text(request.description),
    agentID: text(request.agent_id),
    plugin: text(request.plugin),
    serverPolicyAskOnly: flag(request.server_policy_ask_only),
    defaultToNo: flag(request.default_to_no),
    suppressAlwaysAllowRule: flag(request.suppress_always_allow_rule),
    requiresUserInteraction: flag(request.requires_user_interaction),
    serverPrompt: text(request.server_prompt),
    mcpServer:
      mcp && typeof mcp.name === 'string' && typeof mcp.source === 'string'
        ? { name: mcp.name, source: mcp.source }
        : undefined,
    computerFolder:
      folder && typeof folder.path === 'string' && typeof folder.computer_name === 'string'
        ? { path: folder.path, computer_name: folder.computer_name }
        : undefined,
    matchedAskRule:
      rule && typeof rule.source === 'string' && typeof rule.tool_name === 'string'
        ? { source: rule.source, toolName: rule.tool_name, ruleContent: text(rule.rule_content) }
        : undefined
  } as Parameters<CanUseTool>[2]
}

async function answerInbound(
  handlers: InboundHandlers,
  request: unknown,
  requestId: string,
  signal: AbortSignal
): Promise<object | null> {
  if (!isRecord(request)) {
    throw new Error('invalid Claude control request')
  }
  switch (request.subtype) {
    case 'can_use_tool': {
      const { tool_name: name, tool_use_id: toolUseID, input } = request
      if (
        !handlers.canUseTool ||
        typeof name !== 'string' ||
        !name ||
        typeof toolUseID !== 'string' ||
        !toolUseID ||
        !isRecord(input)
      ) {
        throw new Error('cannot handle Claude tool permission request')
      }
      const answer = await handlers.canUseTool(
        name,
        input,
        permissionOptions(request, requestId, toolUseID, signal)
      )
      return answer === null ? null : { ...answer, toolUseID }
    }
    case 'request_user_dialog': {
      const dialogKind = text(request.dialog_kind)
      if (!handlers.onUserDialog || !dialogKind) {
        throw new Error('cannot handle Claude user dialog request')
      }
      return handlers.onUserDialog(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI's dialog kind and its kind-specific payload, passed through as in the SDK.
        {
          dialogKind,
          payload: request.payload,
          toolUseID: text(request.tool_use_id)
        } as Parameters<OnUserDialog>[0],
        { signal, requestId }
      )
    }
    case 'elicitation':
      return { action: 'decline' }
    default:
      throw new Error(
        `unsupported Claude control request: ${text(request.subtype) ?? 'missing subtype'}`
      )
  }
}

function strings(value: unknown[]): string[] {
  return value.filter((entry): entry is string => typeof entry === 'string')
}

/** Stream-json endpoint for an already initialized Claude child. The caller owns relay replay and lifecycle. */
export function createClaudeKeptRelayProtocol({
  handlers,
  write
}: {
  handlers: ClaudeStreamJsonConnectionHandlers
  write: (ndjson: string) => Promise<void>
}): {
  control: ClaudeControlSurface
  send: ClaudeStreamJsonConnection['send']
  accept: (message: Frame, kind: 'data' | 'pending' | 'initialize') => void
  end: (error: Error) => void
} {
  const inbox = createClaudeUserMessageQueue(handlers.canHandOverUserMessage)
  const initialization = Promise.withResolvers<ControlOutcome>()
  const outbound = new Map<string, (outcome: ControlOutcome) => void>()
  // Keep settled and cancelled ids as tombstones: held and replayed copies can arrive after settlement.
  const inbound = new Map<string, AbortController | null>()
  let terminalError: Error | undefined

  function end(error: Error): void {
    if (terminalError) {
      return
    }
    terminalError = error
    const outcome = { fault: error }
    inbox.fail(error)
    initialization.resolve(outcome)
    for (const settle of outbound.values()) {
      settle(outcome)
    }
    outbound.clear()
    for (const controller of inbound.values()) {
      controller?.abort(error)
    }
    inbound.clear()
  }

  async function writeLine(line: string): Promise<void> {
    try {
      await write(line)
    } catch (error) {
      end(errorFrom(error))
    }
  }

  void (async () => {
    for await (const message of inbox.messages) {
      if (terminalError) {
        break
      }
      await writeLine(`${JSON.stringify(message)}\n`)
    }
  })().catch((error: unknown) => end(errorFrom(error)))

  async function request(
    subtype: string,
    fields: Frame,
    options?: ClaudeControlOptions
  ): Promise<unknown> {
    const id = randomUUID()
    const outcome = await runClaudeControl<ControlOutcome>(
      subtype,
      () => {
        if (terminalError) {
          return Promise.resolve({ fault: terminalError })
        }
        const line = `${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype, ...fields } })}\n`
        const waiter = Promise.withResolvers<ControlOutcome>()
        outbound.set(id, waiter.resolve)
        void writeLine(line)
        return waiter.promise
      },
      options?.timeoutMs
    ).finally(() => {
      outbound.delete(id)
    })
    return readControlOutcome(subtype, outcome)
  }

  async function readInitialization(
    subtype: string,
    timeoutMs: number | null | undefined
  ): Promise<unknown> {
    const outcome = await runClaudeControl(subtype, () => initialization.promise, timeoutMs)
    return readControlOutcome(subtype, outcome)
  }

  const control: ClaudeControlSurface = {
    async interrupt(options) {
      const reply = await request(
        'interrupt',
        options?.cancelQueued ? { cancel_queued: true } : {},
        options
      )
      if (!isRecord(reply) || !Array.isArray(reply.still_queued)) {
        return undefined
      }
      return {
        still_queued: strings(reply.still_queued),
        ...(Array.isArray(reply.cancelled) ? { cancelled: strings(reply.cancelled) } : {})
      }
    },
    async cancelAsyncMessage(uuid, options) {
      const reply = await request('cancel_async_message', { message_uuid: uuid }, options)
      return isRecord(reply) && reply.cancelled === true
    },
    async setModel(model, options) {
      await request('set_model', { model }, options)
    },
    async setPermissionMode(mode, options) {
      await request('set_permission_mode', { mode }, options)
    },
    async applyFlagSettings(settings, options) {
      await request('apply_flag_settings', { settings }, options)
    },
    async stopTask(taskId, options) {
      await request('stop_task', { task_id: taskId }, options)
    },
    async supportedModels(options) {
      const result = await readInitialization('list_models', options?.timeoutMs)
      return isRecord(result) && Array.isArray(result.models) ? result.models : []
    },
    initializationResult: () => readInitialization('initialize', null),
    getSettings: (options) => request('get_settings', {}, options),
    getContextUsage: (options) => request('get_context_usage', {}, options)
  }

  async function respond(id: string, request: unknown, controller: AbortController): Promise<void> {
    const { signal } = controller
    let line: string | undefined
    try {
      const response = await answerInbound(handlers, request, id, signal)
      if (!signal.aborted && response !== null) {
        line = `${JSON.stringify({
          type: 'control_response',
          response: { subtype: 'success', request_id: id, response }
        })}\n`
      }
    } catch (error) {
      if (!signal.aborted) {
        line = `${JSON.stringify({
          type: 'control_response',
          response: { subtype: 'error', request_id: id, error: errorFrom(error).message }
        })}\n`
      }
    }
    if (!signal.aborted) {
      inbound.set(id, null)
      if (line !== undefined) {
        await writeLine(line)
      }
    }
  }

  return {
    control,
    send(message, beforeDispatch) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch owns the SDK user envelope, which is written without modifying it.
      return inbox.push(message as unknown as SDKUserMessage, beforeDispatch)
    },
    accept(message, kind) {
      if (terminalError) {
        return
      }
      const { type } = message
      if (kind === 'initialize') {
        const reply =
          type === 'control_response' && isRecord(message.response) ? message.response : undefined
        const valid =
          reply &&
          typeof reply.request_id === 'string' &&
          (reply.subtype !== 'success' || isRecord(reply.response))
        initialization.resolve({
          reply: valid ? reply : { error: 'invalid cached initialize reply' }
        })
        return
      }
      if (kind === 'pending' && type !== 'control_request') {
        return
      }
      switch (type) {
        case 'control_request': {
          const id = text(message.request_id)
          if (id && !inbound.has(id)) {
            const controller = new AbortController()
            inbound.set(id, controller)
            void respond(id, message.request, controller)
          }
          return
        }
        case 'control_cancel_request': {
          const id = text(message.request_id)
          if (id) {
            const controller = inbound.get(id)
            inbound.set(id, null)
            controller?.abort()
          }
          return
        }
        case 'control_response': {
          const reply = message.response
          if (isRecord(reply) && typeof reply.request_id === 'string') {
            const settle = outbound.get(reply.request_id)
            outbound.delete(reply.request_id)
            settle?.({ reply })
          }
          break
        }
        case 'keep_alive':
          return
        case 'transcript_mirror':
          throw new Error('Claude relay cannot handle transcript mirrors')
        default:
          handlers.onMessage?.(message)
      }
    },
    end
  }
}

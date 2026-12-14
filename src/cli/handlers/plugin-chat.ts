import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { CHAT_WORKFLOW_CAPABILITY } from '../../shared/plugins/chat-workflow'
import { readInjectedAgentSessionId } from '../../shared/agent-session-caller-env'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../shared/structured-agent-session-mutation'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'

const NOT_IN_CHAT = 'quirky plugin chat runs inside a Quirky chat'
const HOST_TOO_OLD = "This Quirky host doesn't support quirky plugin chat yet."
const SCRATCH_DIR_ENV = 'QUIRKY_CHAT_SCRATCH_DIR'

function requireChatSessionId(): string {
  const sessionId = readInjectedAgentSessionId()
  if (!sessionId) {
    throw new RuntimeClientError('invalid_environment', NOT_IN_CHAT)
  }
  return sessionId
}

function isInside(root: string, path: string): boolean {
  const from = relative(root, path)
  return from !== '' && from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from)
}

/**
 * The absolute path named by `--<flag>`, which must lie in this chat's scratch folder. A symlink
 * that leads out of the folder is refused too, since the host would copy what it points at.
 */
async function scratchFile(ctx: HandlerContext, flag: string): Promise<string> {
  const value = getRequiredStringFlag(ctx.flags, flag)
  const scratch = process.env[SCRATCH_DIR_ENV]?.trim()
  if (!scratch) {
    throw new RuntimeClientError(
      'invalid_environment',
      `${SCRATCH_DIR_ENV} is not set; this chat has no scratch folder.`
    )
  }
  const root = resolve(scratch)
  const roots = [root, await realpath(root).catch(() => root)]
  const path = resolve(ctx.cwd, value)
  const refusal = new RuntimeClientError(
    'invalid_argument',
    `--${flag} must be a file inside ${SCRATCH_DIR_ENV} (${root}); got ${value}`
  )
  if (!roots.some((each) => isInside(each, path))) {
    throw refusal
  }
  const real = await realpath(path).catch(() => null)
  if (real !== null && !roots.some((each) => isInside(each, real))) {
    throw refusal
  }
  return path
}

async function requireHostSupport(ctx: HandlerContext): Promise<void> {
  const status = await ctx.client.call<{ capabilities?: string[] }>('status.get')
  if (!status.result.capabilities?.includes(CHAT_WORKFLOW_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', HOST_TOO_OLD)
  }
}

function mutationEnvelope(sessionId: string, method: string, fields: Record<string, unknown>) {
  return {
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    // the host admits workflow tools by caller session, not by fence, so no real fence is read
    expectedRuntimeFence: 1,
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
  }
}

async function mutate<TResult>(
  ctx: HandlerContext,
  method: string,
  sessionId: string,
  fields: Record<string, unknown>
) {
  await requireHostSupport(ctx)
  try {
    return await ctx.client.call<TResult>(method, {
      envelope: mutationEnvelope(sessionId, method, fields),
      ...fields
    })
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError('incompatible_runtime', HOST_TOO_OLD)
    }
    throw error
  }
}

export const pluginChat: CommandHandler = async (ctx) => {
  const sessionId = requireChatSessionId()
  const tool = getRequiredStringFlag(ctx.flags, 'tool')
  const file = getOptionalStringFlag(ctx.flags, 'file') ? await scratchFile(ctx, 'file') : undefined
  const response = await mutate(ctx, 'agentSession.workflow.tool', sessionId, { tool, file })
  printResult(response, ctx.json, () => JSON.stringify(response.result))
}

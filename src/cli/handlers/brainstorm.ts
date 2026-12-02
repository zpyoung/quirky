import { randomUUID } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { AGENT_SESSION_BRAINSTORM_CAPABILITY } from '../../shared/agent-session-brainstorm/brainstorm-capability'
import {
  BRAINSTORM_STAGES,
  validateBrainstormStep
} from '../../shared/agent-session-brainstorm/brainstorm-steps'
import { readInjectedAgentSessionId } from '../../shared/agent-session-caller-env'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../shared/structured-agent-session-mutation'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'

const NOT_IN_CHAT = 'quirky brainstorm runs inside a Quirky chat'
const HOST_TOO_OLD = "This Quirky host doesn't support quirky brainstorm yet."
const SCRATCH_DIR_ENV = 'QUIRKY_CHAT_SCRATCH_DIR'
const RESEARCH_VALUES = ['ran', 'skipped'] as const
const RESOLUTIONS = ['addressed', 'not-addressed'] as const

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

function stepRefusal(error: string, field: string): RuntimeClientError {
  return new RuntimeClientError('invalid_step', JSON.stringify({ error, field }), { error, field })
}

async function readCheckedStep(path: string): Promise<void> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw stepRefusal(`cannot read ${path}: ${reason}`, '')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw stepRefusal(`the step file is not valid JSON: ${reason}`, '')
  }
  const checked = validateBrainstormStep(raw)
  if (!checked.ok) {
    throw stepRefusal(checked.error, checked.field)
  }
}

function enumFlag<T extends string>(
  ctx: HandlerContext,
  flag: string,
  allowed: readonly T[]
): T | undefined {
  const value = getOptionalStringFlag(ctx.flags, flag)
  if (value === undefined) {
    return undefined
  }
  const known = allowed.find((each) => each === value)
  if (!known) {
    throw new RuntimeClientError('invalid_argument', `--${flag} must be ${allowed.join(', ')}`)
  }
  return known
}

function booleanFlag(ctx: HandlerContext, flag: string): boolean | undefined {
  const value = ctx.flags.get(flag)
  if (value === undefined) {
    return undefined
  }
  if (value === true || value === 'true') {
    return true
  }
  if (value === 'false') {
    return false
  }
  throw new RuntimeClientError('invalid_argument', `--${flag} takes no value`)
}

function readVersion(ctx: HandlerContext): number {
  const raw = getRequiredStringFlag(ctx.flags, 'version')
  const version = Number(raw)
  if (!Number.isInteger(version) || version < 1) {
    throw new RuntimeClientError('invalid_argument', '--version must be a whole number from 1')
  }
  return version
}

async function requireHostSupport(ctx: HandlerContext): Promise<void> {
  const status = await ctx.client.call<{ capabilities?: string[] }>('status.get')
  if (!status.result.capabilities?.includes(AGENT_SESSION_BRAINSTORM_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', HOST_TOO_OLD)
  }
}

function mutationEnvelope(sessionId: string, method: string, fields: Record<string, unknown>) {
  return {
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    // the host admits brainstorm writes by caller session, not by fence, so no real fence is read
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

function asJson(result: unknown): string {
  return JSON.stringify(result)
}

export const BRAINSTORM_HANDLERS: Record<string, CommandHandler> = {
  'brainstorm step': async (ctx) => {
    const sessionId = requireChatSessionId()
    const file = await scratchFile(ctx, 'file')
    await readCheckedStep(file)
    const response = await mutate<{ stepId: string }>(
      ctx,
      'agentSession.brainstorm.step',
      sessionId,
      { file }
    )
    printResult(response, ctx.json, asJson)
  },
  'brainstorm status': async (ctx) => {
    const sessionId = requireChatSessionId()
    const text = getOptionalStringFlag(ctx.flags, 'text')
    const stage = enumFlag(ctx, 'stage', BRAINSTORM_STAGES)
    const progress = getOptionalStringFlag(ctx.flags, 'progress')
    const interruptible = booleanFlag(ctx, 'interruptible')
    const clear = booleanFlag(ctx, 'clear')
    const research = enumFlag(ctx, 'research', RESEARCH_VALUES)
    const fields = {
      ...(text === undefined ? {} : { text }),
      ...(stage === undefined ? {} : { stage }),
      ...(progress === undefined ? {} : { progress }),
      ...(interruptible === undefined ? {} : { interruptible }),
      ...(clear === undefined ? {} : { clear }),
      ...(research === undefined ? {} : { research })
    }
    if (Object.keys(fields).length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Give at least one of --text, --stage, --progress, --interruptible, --clear or --research.'
      )
    }
    const response = await mutate<{ ok: true }>(
      ctx,
      'agentSession.brainstorm.status',
      sessionId,
      fields
    )
    printResult(response, ctx.json, asJson)
  },
  'brainstorm decide': async (ctx) => {
    const sessionId = requireChatSessionId()
    const file = await scratchFile(ctx, 'file')
    const response = await mutate<{ count: number }>(
      ctx,
      'agentSession.brainstorm.decide',
      sessionId,
      { file }
    )
    printResult(response, ctx.json, asJson)
  },
  'brainstorm reply': async (ctx) => {
    const sessionId = requireChatSessionId()
    const threadId = getRequiredStringFlag(ctx.flags, 'thread')
    const text = getRequiredStringFlag(ctx.flags, 'text')
    const resolution = enumFlag(ctx, 'resolve', RESOLUTIONS)
    const response = await mutate<{ ok: true }>(ctx, 'agentSession.brainstorm.reply', sessionId, {
      threadId,
      text,
      ...(resolution ? { resolve: resolution } : {})
    })
    printResult(response, ctx.json, asJson)
  },
  'brainstorm mock': async (ctx) => {
    const sessionId = requireChatSessionId()
    const file = await scratchFile(ctx, 'file')
    const screensFile = await scratchFile(ctx, 'screens')
    const changedFile = ctx.flags.has('changed') ? await scratchFile(ctx, 'changed') : undefined
    const version = readVersion(ctx)
    const response = await mutate<{ version: number }>(
      ctx,
      'agentSession.brainstorm.mock',
      sessionId,
      { file, version, screensFile, ...(changedFile ? { changedFile } : {}) }
    )
    printResult(response, ctx.json, asJson)
  },
  'brainstorm spec': async (ctx) => {
    const sessionId = requireChatSessionId()
    const file = await scratchFile(ctx, 'file')
    const response = await mutate<{ path: string }>(
      ctx,
      'agentSession.brainstorm.spec',
      sessionId,
      {
        file
      }
    )
    printResult(response, ctx.json, asJson)
  }
}

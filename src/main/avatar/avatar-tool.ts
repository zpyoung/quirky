import {
  createSdkMcpServer,
  tool,
  type McpSdkServerConfigWithInstance
} from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { AVATAR_VERBS } from '../../shared/avatar/avatar-verbs'
import type { AvatarVerb } from '../../shared/avatar/avatar-verb-definition'
import { BOT_VERBS } from '../../shared/bots/bot-verbs'
import { AvatarGateError, type AvatarGate } from './avatar-gate'

export const AVATAR_TOOL_SERVER_NAME = 'quirky'
export const AVATAR_TOOL_NAME = 'quirky'

type AvatarToolOutput =
  | { ok: true; result: unknown; checkId?: string }
  | { ok: false; error: { code: string; message: string } }

type ToolCatalog = {
  input: {
    verb: z.ZodType<string>
    args: z.ZodType
    host: z.ZodOptional<z.ZodString>
  }
  description: string
}

/**
 * The tool's input and description for one role's catalog. `core` verbs are listed with their
 * args; with `findable`, the rest are found with `verbs.find`.
 */
function toolCatalog(verbs: readonly AvatarVerb[], options: { findable: boolean }): ToolCatalog {
  const core = options.findable ? verbs.filter((verb) => verb.tier === 'core') : verbs
  const [firstVerb, ...otherVerbs] = verbs
  const [firstCore, ...otherCore] = core
  if (firstVerb === undefined || firstCore === undefined) {
    throw new Error('A tool catalog needs at least one verb.')
  }
  const lines = core.map((verb) => `- ${verb.name}: ${verb.summary}`)
  return {
    // the Claude API refuses a top-level anyOf, so the union of the core verbs' args sits under `args`;
    // the catch-all lets a verb found with `verbs.find` through, and the gate's `prepare` validates it
    input: {
      verb: z.enum([firstVerb.name, ...otherVerbs.map((verb) => verb.name)]),
      args: z.union([
        firstCore.args.describe(`args for ${firstCore.name}`),
        ...otherCore.map((verb) => verb.args.describe(`args for ${verb.name}`)),
        // a loose object, because the agent SDK can't convert a `z.record` inside a union
        z.looseObject({}).describe('args for any other verb, as `verbs.find` lists them')
      ]),
      host: z.string().min(1).optional().describe('A paired host id. Omit it to act on this host.')
    },
    description: options.findable
      ? [
          'Run one Quirky verb. These verbs are the core set; each takes the args listed for it under `args`.',
          ...lines,
          'More verbs exist (issues, workstreams, orchestration, housekeeping, reads). Call `verbs.find` with what you need to get their names and args, then call them here.'
        ].join('\n')
      : [
          'Run one Quirky verb. Each takes the args listed for it under `args`; no other verb exists for you.',
          ...lines
        ].join('\n')
  }
}

const AVATAR_CATALOG = toolCatalog(AVATAR_VERBS, { findable: true })
const VERB_NAMES = AVATAR_VERBS.map((verb) => verb.name)

function toolText(output: AvatarToolOutput): {
  content: [{ type: 'text'; text: string }]
  isError?: boolean
} {
  return {
    content: [{ type: 'text', text: JSON.stringify(output) }],
    ...(output.ok ? {} : { isError: true })
  }
}

/**
 * The avatar's only tool: an in-process MCP server with one tool, `quirky`, bound to one avatar
 * session. Each call goes to `gate.invoke` with that session, so nothing outside main can act as
 * the avatar.
 */
export function createAvatarToolServer(
  sessionId: string,
  gate: Pick<AvatarGate, 'invoke'>
): McpSdkServerConfigWithInstance {
  return createGatedToolServer(sessionId, gate, AVATAR_CATALOG)
}

let botCatalog: ToolCatalog | null = null

/** A bot session's only tool: the same `quirky` tool over the bot catalog, bound to that session. */
export function createBotToolServer(
  sessionId: string,
  gate: Pick<AvatarGate, 'invoke'>
): McpSdkServerConfigWithInstance {
  botCatalog ??= toolCatalog(BOT_VERBS, { findable: false })
  return createGatedToolServer(sessionId, gate, botCatalog)
}

function createGatedToolServer(
  sessionId: string,
  gate: Pick<AvatarGate, 'invoke'>,
  catalog: ToolCatalog
): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: AVATAR_TOOL_SERVER_NAME,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(AVATAR_TOOL_NAME, catalog.description, catalog.input, async (input, extra) => {
        try {
          const signal =
            typeof extra === 'object' &&
            extra !== null &&
            'signal' in extra &&
            extra.signal instanceof AbortSignal
              ? extra.signal
              : undefined
          const call = {
            verb: input.verb,
            args: input.args,
            ...(input.host === undefined ? {} : { host: input.host })
          }
          const outcome =
            signal === undefined
              ? await gate.invoke(sessionId, call)
              : await gate.invoke(sessionId, call, signal)
          return toolText({
            ok: true,
            result: outcome.result,
            ...(outcome.checkId === undefined ? {} : { checkId: outcome.checkId })
          })
        } catch (error) {
          return toolText({ ok: false, error: avatarToolError(error) })
        }
      })
    ]
  })
}

function avatarToolError(error: unknown): { code: string; message: string } {
  if (error instanceof AvatarGateError) {
    return { code: error.code, message: error.message }
  }
  return {
    code: 'avatar_call_failed',
    message: error instanceof Error ? error.message : String(error)
  }
}

/** The catalog's verb names, as the tool lists them. */
export function avatarToolVerbNames(): readonly string[] {
  return VERB_NAMES
}

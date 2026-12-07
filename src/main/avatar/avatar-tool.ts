import {
  createSdkMcpServer,
  tool,
  type McpSdkServerConfigWithInstance
} from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { AVATAR_VERBS } from '../../shared/avatar/avatar-verbs'
import { AvatarGateError, type AvatarGate } from './avatar-gate'

export const AVATAR_TOOL_SERVER_NAME = 'quirky'
export const AVATAR_TOOL_NAME = 'quirky'

type AvatarToolOutput =
  | { ok: true; result: unknown; checkId?: string }
  | { ok: false; error: { code: string; message: string } }

const [FIRST_VERB, ...OTHER_VERBS] = AVATAR_VERBS
const VERB_NAMES = AVATAR_VERBS.map((verb) => verb.name)

// the Claude API refuses a top-level anyOf, so the union of each verb's args sits under `args`
const AVATAR_TOOL_INPUT = {
  verb: z.enum([FIRST_VERB.name, ...OTHER_VERBS.map((verb) => verb.name)]),
  args: z.union([
    FIRST_VERB.args.describe(`args for ${FIRST_VERB.name}`),
    ...OTHER_VERBS.map((verb) => verb.args.describe(`args for ${verb.name}`))
  ]),
  host: z.string().min(1).optional().describe('A paired host id. Omit it to act on this host.')
}

function describeCatalog(): string {
  const lines = AVATAR_VERBS.map((verb) => `- ${verb.name}: ${verb.summary}`)
  return [
    'Run one Quirky verb. Only these verbs exist; each takes the args listed for it under `args`.',
    ...lines
  ].join('\n')
}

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
  return createSdkMcpServer({
    name: AVATAR_TOOL_SERVER_NAME,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(AVATAR_TOOL_NAME, describeCatalog(), AVATAR_TOOL_INPUT, async (input) => {
        try {
          const outcome = await gate.invoke(sessionId, {
            verb: input.verb,
            args: input.args,
            ...(input.host === undefined ? {} : { host: input.host })
          })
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

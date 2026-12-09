import { z } from 'zod'
import {
  AGENT_CLI_UPDATE_AGENTS,
  AGENT_CLI_UPDATE_INSTRUCTIONS,
  type AgentCliUpdateCheckResult,
  type AgentCliUpdateRunResult
} from '../agent-cli-update'
import { isValidAppVersion } from '../app-version'

const agent = z.enum(AGENT_CLI_UPDATE_AGENTS)
const version = z.string().max(128).refine(isValidAppVersion)
const update = z.object({
  agent,
  installedVersion: version,
  latestVersion: version,
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('update') }),
    z.object({
      kind: z.literal('command'),
      command: z
        .string()
        .max(256)
        .regex(/^brew upgrade(?: --cask)? [a-z0-9][a-z0-9@+_.-]*$/)
    }),
    z.object({
      kind: z.literal('instructions'),
      url: z.enum(Object.values(AGENT_CLI_UPDATE_INSTRUCTIONS))
    })
  ])
})

export const AgentCliUpdateCheckResultSchema = z.object({
  // Ignore unsupported or malformed rows without losing legitimate offers from the same host.
  updates: z
    .array(z.unknown())
    .max(64)
    .transform((rows) =>
      rows.flatMap((row) => {
        const parsed = update.safeParse(row)
        return parsed.success ? [parsed.data] : []
      })
    ),
  updating: agent.nullable()
}) satisfies z.ZodType<AgentCliUpdateCheckResult>

export const AgentCliUpdateRunResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), verification: z.literal('version_changed').optional() }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['busy', 'not_available', 'timed_out', 'unverified', 'failed']),
    output: z
      .string()
      .max(64 * 1024)
      .optional()
  })
]) satisfies z.ZodType<AgentCliUpdateRunResult>

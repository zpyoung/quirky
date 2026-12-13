import { z } from 'zod'

/** Prefix characters a wildcard env pattern must spell out before its `*`. */
export const PLUGIN_SERVICE_ENV_PREFIX_MIN = 3

const SERVICE_PATH_RE = /^\/(?!\/)\S*$/
const EXACT_ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/
const PREFIX_ENV_PATTERN_RE = /^[A-Z_][A-Z0-9_]{2,}\*$/

const servicePathSchema = z.string().regex(SERVICE_PATH_RE, 'must start with a single "/"')

const serviceEnvPatternSchema = z
  .string()
  .refine(
    (value) => EXACT_ENV_NAME_RE.test(value) || PREFIX_ENV_PATTERN_RE.test(value),
    `must be an env var name or a prefix of at least ${PLUGIN_SERVICE_ENV_PREFIX_MIN} characters followed by "*"`
  )

/** A supervised local process a plugin declares; env patterns name the only
 *  login-shell variables it may read. */
export const serviceContributionSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'must be a lowercase service id'),
  command: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => !value.includes('\0'), 'must not contain NUL'),
  args: z.array(z.string().max(4096)).max(64).default([]),
  prepareSafe: z.boolean().optional(),
  port: z.union([z.number().int().min(1024).max(65535), z.literal('auto')]).optional(),
  start: z.enum(['startup', 'panelOpen']).default('startup'),
  health: z.object({ path: servicePathSchema }).optional(),
  events: z.object({ path: servicePathSchema }).optional(),
  env: z.array(serviceEnvPatternSchema).max(64).default([])
})

export type PluginServiceContribution = z.infer<typeof serviceContributionSchema>

/** Names in `env` selected by the patterns, sorted and unique. A trailing `*`
 *  matches by prefix; anything else matches exactly. */
export function matchServiceEnvNames(
  patterns: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): string[] {
  const matched = new Set<string>()
  for (const name of Object.keys(env)) {
    if (env[name] === undefined) {
      continue
    }
    for (const pattern of patterns) {
      const hit = pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern
      if (hit) {
        matched.add(name)
        break
      }
    }
  }
  return [...matched].sort()
}

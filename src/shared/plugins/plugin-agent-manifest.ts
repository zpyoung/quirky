import { z } from 'zod'
import { PLUGIN_AGENT_HARNESS_ID_PATTERN } from './plugin-agent-id'
import { pluginRelativePathSchema } from './plugin-manifest-fields'
import { isSafePluginRelativePath } from './plugin-path-safety'

export const PLUGIN_AGENT_HARNESS_LIMIT = 4
export const PLUGIN_CHAT_VIEW_LIMIT = 1
export const PLUGIN_AGENT_ICON_MAX_BYTES = 32 * 1024
export const PLUGIN_AGENT_DRIVERS = ['pi-rpc', 'acp', 'pi-durable'] as const
export type PluginAgentDriver = (typeof PLUGIN_AGENT_DRIVERS)[number]

const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029]/u
const isOneLine = (value: string) => !CONTROL_CHARACTER.test(value)

const localId = z
  .string()
  .regex(PLUGIN_AGENT_HARNESS_ID_PATTERN, 'must be a lowercase id of at most 27 characters')
const title = z.string().min(1).max(40).refine(isOneLine, 'must not contain control characters')

/** The install command as shown and copied; Quirky never runs it. */
export const pluginAgentInstallSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(isOneLine, 'must be one line')

function contentFile(...extensions: string[]) {
  return pluginRelativePathSchema
    .transform((path) => path.replaceAll('\\', '/'))
    .refine(
      (path) => extensions.some((ext) => path.endsWith(ext)) && !path.startsWith('.git/'),
      `must name a ${extensions.join(' or ')} file in the plugin content`
    )
}

function isHarnessCommand(command: string): boolean {
  // a backslash is part of a file name to the launch and a separator to the plugin's path readers.
  if (!isOneLine(command) || command.includes('\\')) {
    return false
  }
  return command.startsWith('./')
    ? isSafePluginRelativePath(command.slice(2))
    : !command.includes('/') && command !== '.' && command !== '..'
}

export const PLUGIN_AGENT_EXTENSION_MAX_BYTES = 1024 * 1024

/** Code Pi loads into the agent, approved apart from the agent and off until a module is on. */
const pluginAgentExtensionSchema = z.strictObject({
  entry: contentFile('.mjs'),
  modules: z
    .array(localId)
    .min(1)
    .max(16)
    .refine((ids) => new Set(ids).size === ids.length, 'must name each module once')
})

const argList = z.array(z.string().max(1024)).max(32)

// A closed grammar, as the engines gate has: space-separated comparators on full versions.
const COMPARATOR = String.raw`(?:>=|<=|>|<|=)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`
const versionRange = z
  .string()
  .max(256)
  .regex(
    new RegExp(`^${COMPARATOR}(?: +${COMPARATOR})*$`),
    'must be space-separated x.y.z comparators, such as ">=1.5.0 <2.0.0"'
  )

// Mirrors buildPiRpcLaunch, so an argument it refuses fails here rather than at every launch.
const PI_RPC_CONFLICTING_FLAGS = new Set([
  '--mode',
  '--print',
  '-p',
  '--no-session',
  '--session',
  '-r',
  '--resume',
  '-c',
  '--continue',
  '--fork'
])

function piRpcArgumentError(args: readonly string[]): string | null {
  let provider = false
  let model = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    const flag = arg.split('=')[0]!
    if (flag === '--provider' || flag === '--model' || flag === '-m') {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++index]
      if (!value || value.startsWith('-')) {
        return `${flag} requires a value`
      }
      provider ||= flag === '--provider'
      model ||= flag !== '--provider'
    } else if (PI_RPC_CONFLICTING_FLAGS.has(flag)) {
      return `${flag} conflicts with the structured chat launch`
    }
  }
  return provider && !model ? '--provider requires --model' : null
}

export const pluginAgentHarnessSchema = z
  .strictObject({
    id: localId,
    title,
    icon: contentFile('.svg', '.png').optional(),
    driver: z.enum(PLUGIN_AGENT_DRIVERS),
    command: z
      .string()
      .min(1)
      .max(1024)
      .refine(isHarnessCommand, 'must be a program name or a "./" path inside the plugin'),
    args: argList,
    version: z.strictObject({
      args: argList.default(['--version']),
      /** Literal text the version follows in the program's output. */
      label: z.string().min(1).max(40),
      supported: versionRange
    }),
    install: pluginAgentInstallSchema.optional(),
    extension: pluginAgentExtensionSchema.optional()
  })
  .superRefine((harness, ctx) => {
    const error = harness.driver === 'pi-rpc' ? piRpcArgumentError(harness.args) : null
    if (error) {
      ctx.addIssue({ code: 'custom', path: ['args'], message: error })
    }
    if (harness.extension && harness.driver !== 'pi-rpc') {
      ctx.addIssue({
        code: 'custom',
        path: ['extension'],
        message: 'only a pi-rpc agent can load an extension'
      })
    }
    // The host runs this program on its own runtime, so it has to be a file the approval hashed.
    if (harness.driver === 'pi-durable' && !harness.command.startsWith('./')) {
      ctx.addIssue({
        code: 'custom',
        path: ['command'],
        message: 'must be a "./" path inside the plugin for the pi-durable driver'
      })
    }
  })

const pluginChatViewContributionSchema = z.strictObject({
  id: localId,
  title,
  entry: contentFile('.mjs'),
  style: contentFile('.css').optional(),
  defaultFor: z.array(localId).max(PLUGIN_AGENT_HARNESS_LIMIT)
})

export type PluginAgentHarness = z.infer<typeof pluginAgentHarnessSchema>
export type PluginAgentExtension = z.infer<typeof pluginAgentExtensionSchema>
export type PluginChatViewContribution = z.infer<typeof pluginChatViewContributionSchema>

/** The two manifest families, spread into `contributes`. */
export const pluginAgentContributions = {
  agentHarnesses: z
    .array(pluginAgentHarnessSchema)
    .min(1)
    .max(PLUGIN_AGENT_HARNESS_LIMIT)
    .optional(),
  chatViews: z.array(pluginChatViewContributionSchema).min(1).max(PLUGIN_CHAT_VIEW_LIMIT).optional()
}

/** What a manifest requires beside `agentHarness` to use the `pi-durable` driver. */
export const DURABLE_AGENT_CONTRACT = 'agentHarness.durable'

const FAMILIES = [
  { contract: 'agentHarness', capability: 'agentHarness:run', contribution: 'agentHarnesses' },
  { contract: 'chatView', capability: 'chatView:appCode', contribution: 'chatViews' }
] as const

type PluginAgentManifestParts = {
  requires?: Record<string, number>
  contributes: { agentHarnesses?: PluginAgentHarness[]; chatViews?: PluginChatViewContribution[] }
}

export function isPluginAgentCapability(kind: string): boolean {
  return FAMILIES.some((family) => family.capability === kind)
}

/** Whether a manifest declares either family or asks for its capability; both need pluginApi 2. */
export function usesPluginAgentFamilies(
  manifest: PluginAgentManifestParts & { capabilities: readonly { kind: string }[] }
): boolean {
  return (
    FAMILIES.some((family) => manifest.contributes[family.contribution]) ||
    manifest.capabilities.some(({ kind }) => isPluginAgentCapability(kind))
  )
}

/** Rejects a family declared without its contribution, contract or capability, duplicate agent ids
 *  and a view defaulting to an agent the plugin doesn't declare. Contract majors are checked by the
 *  caller. */
export function validatePluginAgentDeclarations(
  manifest: PluginAgentManifestParts,
  has: (kind: string) => boolean,
  reject: (message: string) => void
): void {
  for (const { contract, capability, contribution } of FAMILIES) {
    const missing = [
      manifest.contributes[contribution] ? null : `contributes.${contribution}`,
      manifest.requires?.[contract] === undefined ? `requires.${contract}` : null,
      has(capability) ? null : `capability ${capability}`
    ].filter((part) => part !== null)
    if (missing.length > 0 && missing.length < 3) {
      reject(`${contract} declaration is missing ${missing.join(', ')}`)
    }
  }
  const { agentHarnesses = [], chatViews = [] } = manifest.contributes
  const isDurable = agentHarnesses.some(({ driver }) => driver === 'pi-durable')
  if (isDurable !== (manifest.requires?.[DURABLE_AGENT_CONTRACT] !== undefined)) {
    reject(`the pi-durable driver and requires.${DURABLE_AGENT_CONTRACT} must be declared together`)
  }
  const agentIds = new Set(agentHarnesses.map((harness) => harness.id))
  if (agentIds.size !== agentHarnesses.length) {
    reject('Duplicate agent harness id')
  }
  for (const { defaultFor } of chatViews) {
    if (
      new Set(defaultFor).size !== defaultFor.length ||
      defaultFor.some((id) => !agentIds.has(id))
    ) {
      reject('chatViews.defaultFor must name agents this plugin declares, once each')
    }
  }
}

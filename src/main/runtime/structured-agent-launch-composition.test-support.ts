// Each agent's composed launch resolver over test doubles, built the way its registration builds
// it, so resolver tests exercise the shared launch path rather than a copy of it.

import type { AgentSessionJournalIdentity } from '../../shared/agent-session-journal-types'
import type { AgentChatPermissionMode } from '../../shared/agent-chat-permission-mode'
import type { AcpLaunchSpec } from '../acp/acp-launch-specs'
import { acpStructuredAgentDefinition } from '../acp/acp-structured-agent-definitions'
import {
  acpStructuredLaunchPart,
  type AcpStructuredLaunchPartDeps
} from '../acp/acp-structured-launch-resolution'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/claude-structured-agent-definition'
import type { ClaudeEnvDeps } from '../claude/claude-structured-child-env'
import {
  claudeStructuredLaunchPart,
  type ClaudeStructuredLaunchPartDeps
} from '../claude/claude-structured-launch-resolution'
import { CODEX_STRUCTURED_AGENT } from '../codex/codex-structured-agent-definition'
import {
  codexStructuredLaunchPart,
  type CodexStructuredLaunchPartDeps
} from '../codex/codex-structured-launch-resolution'
import type { PrepareNativeChatVisuals } from '../native-chat/native-chat-visuals-delivery'
import type {
  NativeChatSkillEngine,
  SharedSkill,
  SharedSkillBundle,
  SharedSkillChannel,
  SharedSkillLaunch,
  SharedSkillViewEntry
} from '../../shared/native-chat-shared-skills'
import type { PrepareSharedSkills } from '../native-chat/shared-skills/shared-skill-launch'
import type { StructuredAgentCommandSettings } from '../native-chat/structured-agent-command-resolution'
import { PI_RPC_AGENT } from '../pi/rpc-agent-definition'
import { piRpcLaunchPart, type PiRpcLaunchPartDeps } from '../pi/rpc-launch-resolution'
import type { StructuredAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead,
  type StructuredAgentLaunchPartResolver,
  type StructuredAgentLaunchSources
} from './structured-agent-launch-composition'

export const TEST_SPAWN_TOKEN = 'test-spawn-token'

export const TEST_SHARED_SKILL_BUNDLE: SharedSkillBundle = {
  root: '/state/native-chat-skill-bundles/chat',
  skillRoot: '/state/native-chat-skill-bundles/chat/roots',
  claudeAddDir: '/state/native-chat-skill-bundles/chat/claude',
  claudePluginDirs: ['/state/native-chat-skill-bundles/chat/claude-plugins/quirk'],
  pluginDir: '/state/native-chat-skill-bundles/chat/plugin'
}

export const TEST_QUIRKY_BUNDLE_LINKS = {
  skillRoot: '/state/native-chat-skill-bundles/chat/quirky-roots',
  pluginDir: '/state/native-chat-skill-bundles/chat/quirky-plugin'
}

/** A prepared shared-skill launch for `engine` on `channel`: one skill delivered through
 *  `TEST_SHARED_SKILL_BUNDLE`, or none, and no bundle, with `delivered: false`. `quirkyFiltered`
 *  marks a launch where some Quirky skill is switched off: `built` carries the links to the ones
 *  still shared in the bundle, `unbuilt` has no bundle to carry them. */
export function sharedSkillLaunchFixture(input: {
  engine: NativeChatSkillEngine
  channel: SharedSkillChannel
  delivered?: boolean
  quirkyFiltered?: 'built' | 'unbuilt'
}): SharedSkillLaunch {
  const delivered = input.delivered ?? true
  const skill: SharedSkill = {
    key: 'pdf-key',
    displayName: 'pdf',
    frontmatterName: 'pdf',
    description: 'Work with PDFs',
    source: { kind: 'personal', label: 'Personal' },
    directoryPath: '/home/user/.agents/skills/pdf',
    skillFilePath: '/home/user/.agents/skills/pdf/SKILL.md',
    copies: ['/home/user/.agents/skills/pdf/SKILL.md'],
    contentHash: 'hash',
    shared: true
  }
  const entries: SharedSkillViewEntry[] = delivered
    ? [{ skill, state: 'delivered', engineName: 'pdf', linkName: 'pdf' }]
    : []
  const bundle =
    delivered || input.quirkyFiltered === 'built'
      ? {
          ...TEST_SHARED_SKILL_BUNDLE,
          ...(input.quirkyFiltered === 'built' ? { quirky: TEST_QUIRKY_BUNDLE_LINKS } : {})
        }
      : null
  return {
    view: { engine: input.engine, channel: input.channel, entries },
    bundle,
    ...(input.quirkyFiltered ? { quirkyFiltered: true } : {}),
    snapshot: {
      builtAt: 1,
      entries: entries.map((entry) => ({
        key: entry.skill.key,
        contentHash: entry.skill.contentHash,
        state: entry.state
      }))
    },
    deliveryRefused: false
  }
}

export type LaunchTestSources = Pick<StructuredAgentLaunchSources, 'store'> & {
  resolveWorkspacePath?: (workspaceId: string) => Promise<string>
  /** The base env; none is an empty one. */
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveLaunchEnv?: (agent: string) => Record<string, string>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  prepareVisuals?: PrepareNativeChatVisuals
  prepareSharedSkills?: PrepareSharedSkills
  markSharedSkillDeliveryRefused?: (sessionId: string) => void
  refreshAfterMissingProgram?: (askedAt: number) => Promise<void>
  resolveDirectoryEnvironment?: StructuredAgentLaunchSources['resolveDirectoryEnvironment']
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

function launchSources(deps: LaunchTestSources): StructuredAgentLaunchSources {
  const resolveEnvironment = deps.resolveEnvironment
  const resolveBaseEnvironment = async () => definedEnv((await resolveEnvironment?.()) ?? {})
  return {
    store: deps.store,
    resolveWorkspacePath: deps.resolveWorkspacePath ?? (async (id) => `/repos/${id}`),
    resolveBaseEnvironment,
    resolveAgentEnvironment: async (agent) => ({
      ...(await resolveBaseEnvironment()),
      ...deps.resolveLaunchEnv?.(agent)
    }),
    ...(deps.resolveLaunchEnv ? { resolveAgentLaunchEnv: deps.resolveLaunchEnv } : {}),
    ...(deps.resolveCommandSettings ? { resolveCommandSettings: deps.resolveCommandSettings } : {}),
    ...(deps.prepareVisuals ? { prepareVisuals: deps.prepareVisuals } : {}),
    ...(deps.prepareSharedSkills ? { prepareSharedSkills: deps.prepareSharedSkills } : {}),
    ...(deps.markSharedSkillDeliveryRefused
      ? { markSharedSkillDeliveryRefused: deps.markSharedSkillDeliveryRefused }
      : {}),
    ...(deps.refreshAfterMissingProgram
      ? { refreshAfterMissingProgram: deps.refreshAfterMissingProgram }
      : {}),
    ...(deps.resolveDirectoryEnvironment
      ? { resolveDirectoryEnvironment: deps.resolveDirectoryEnvironment }
      : {})
  }
}

/** Sealed with a spawn token, as an adapter's start calls it; with none, the unsealed read. */
function withTestSpawnToken<L>(
  definition: StructuredAgentDefinition,
  sources: StructuredAgentLaunchSources,
  part: StructuredAgentLaunchPartResolver<L>,
  defaultToken: string | null
) {
  const resolve = composeStructuredLaunch(definition, sources, part)
  const read = composeStructuredLaunchRead(definition, sources, part)
  return (input: {
    identity: AgentSessionJournalIdentity
    spawnToken?: string | null
    permissionMode?: AgentChatPermissionMode
  }) => {
    const spawnToken = input.spawnToken === undefined ? defaultToken : input.spawnToken
    return spawnToken === null
      ? read(input.identity)
      : resolve({
          identity: input.identity,
          spawnToken,
          ...(input.permissionMode ? { permissionMode: input.permissionMode } : {})
        })
  }
}

/** Unsealed unless a token is passed: the env an agent part produced, before the seal. */
export function createCodexStructuredLaunchResolver(
  deps: LaunchTestSources & CodexStructuredLaunchPartDeps
) {
  return withTestSpawnToken(
    CODEX_STRUCTURED_AGENT,
    launchSources(deps),
    codexStructuredLaunchPart(deps),
    null
  )
}

/** Unsealed unless a token is passed: the env an agent part produced, before the seal. */
export function createAcpStructuredLaunchResolver(
  spec: AcpLaunchSpec,
  deps: LaunchTestSources &
    Omit<AcpStructuredLaunchPartDeps, 'dataDirectory'> &
    Partial<Pick<AcpStructuredLaunchPartDeps, 'dataDirectory'>>
) {
  return withTestSpawnToken(
    acpStructuredAgentDefinition(spec),
    launchSources(deps),
    acpStructuredLaunchPart(spec, { dataDirectory: '/quirky-data', ...deps }),
    null
  )
}

/** Unsealed unless a token is passed: the env an agent part produced, before the seal. */
export function createPiRpcLaunchResolver(deps: LaunchTestSources & PiRpcLaunchPartDeps) {
  const resolve = withTestSpawnToken(PI_RPC_AGENT, launchSources(deps), piRpcLaunchPart(deps), null)
  return (identity: AgentSessionJournalIdentity, spawnToken: string | null = null) =>
    resolve({ identity, spawnToken })
}

/** Sealed with `TEST_SPAWN_TOKEN` unless the test passes another: Claude's launch env has always
 *  carried the session's identity. `resolveEnv` is Claude's overlay; `resolveInheritedEnv`, its
 *  base, defaults to this process's env as a launch without one inherits it. */
export function createClaudeStructuredLaunchResolver(
  deps: Omit<LaunchTestSources, 'resolveEnvironment' | 'resolveLaunchEnv'> &
    Pick<ClaudeEnvDeps, 'resolveInheritedEnv'> & {
      resolveEnv?: () => Record<string, string> | undefined
    } & Omit<ClaudeStructuredLaunchPartDeps, 'dataDirectory'> &
    Partial<Pick<ClaudeStructuredLaunchPartDeps, 'dataDirectory'>>
) {
  const { resolveEnv, resolveInheritedEnv } = deps
  return withTestSpawnToken(
    CLAUDE_STRUCTURED_AGENT,
    launchSources({
      ...deps,
      resolveEnvironment: resolveInheritedEnv ?? (async () => process.env),
      ...(resolveEnv ? { resolveLaunchEnv: () => resolveEnv() ?? {} } : {})
    }),
    claudeStructuredLaunchPart({ dataDirectory: '/quirky-data', ...deps }),
    TEST_SPAWN_TOKEN
  )
}

import {
  isIsolatedAgentSession,
  isRestrictedAgentSession,
  restrictedDisposablePath
} from '../../shared/agent-session-launch-bounds'
import { activeProviderContext } from '../../shared/agent-session-provider-context'
import { getClaudeProfileRouter } from '../claude-accounts/claude-profile-installed-router'
import { requireLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../shared/cross-platform-path'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type {
  Options as ClaudeAgentSdkOptions,
  PermissionMode
} from '@anthropic-ai/claude-agent-sdk'
import type { AgentChatPermissionMode } from '../../shared/agent-chat-permission-mode'
import {
  agentSessionProviderHandleKey,
  agentSessionProviderHandleRoot
} from '../../shared/agent-session-provider-handle'
import { claudeProviderHandleLeafUuid } from '../../shared/agent-session-provider-handle-encoding'
import type { ClaudeStructuredAuthPolicy } from '../claude-accounts/claude-structured-auth-policy'
import {
  CLAUDE_SESSION_STATE_EVENTS_ENV,
  claudeChildEnv,
  claudeProbeEnv,
  resolveClaudeChildEnvSources,
  type ClaudeChildEnvSources,
  type ClaudeEnvDeps
} from './claude-structured-child-env'
import { claudeStructuredLaunchArgs } from './claude-structured-launch-args'
import {
  CLAUDE_CLI_FLAG_RECHECK_BUDGET_MS,
  CLAUDE_PROMPT_SUGGESTIONS,
  type ClaudeCliFlagSupport
} from './claude-cli-flag-support'
import { resolveClaudeLaunchFlags } from './claude-structured-launch-flags'
import { withNativeChatVisualsEnv } from '../native-chat/native-chat-visuals-delivery'
import {
  claudeLaunchResumesTranscript,
  resolveClaudeStructuredLaunchHome
} from './claude-structured-launch-home'
import type {
  StructuredAgentLaunchBasis,
  StructuredAgentLaunchPartResolver
} from '../runtime/structured-agent-launch-composition'
import type { SharedSkillLaunch } from '../../shared/native-chat-shared-skills'
import { quirkySkillDelivery } from '../native-chat/shared-skills/shared-skill-quirky-delivery'
import { claudeSessionIdForQuirkySession } from './claude-structured-session-id'
import {
  pendingAgentSessionRewindFork,
  type AgentSessionRewindFork
} from '../../shared/agent-session-rewind'
import { resolveAvatarToolProfile } from '../avatar/avatar-launch-binding'
import { readOnlyLaunchBasis, readOnlyHoldOf } from '../native-chat/read-only-session-gate'
import {
  CLAUDE_ISOLATION,
  claudeIsolatedLaunch,
  claudeIsolationRefused,
  isolatedLaunchBasis
} from './claude-isolated-launch'
import {
  CLAUDE_READ_ONLY_TOOLS,
  type ClaudeReadOnlyCallRefusal
} from './claude-isolated-tool-access'
import { claudeMcpServers, readDeliveredMcpServers } from '../mcp-servers/mcp-launch-servers'

export { claudeSessionIdForQuirkySession, CLAUDE_SESSION_STATE_EVENTS_ENV }

export const CLAUDE_DEFAULT_SETTING_SOURCES = ['user', 'project', 'local'] as const

export type ClaudeStructuredSdkOptions = Pick<
  ClaudeAgentSdkOptions,
  | 'includePartialMessages'
  | 'systemPrompt'
  | 'settingSources'
  | 'supportedDialogKinds'
  | 'extraArgs'
  | 'additionalDirectories'
  | 'plugins'
  | 'model'
  | 'effort'
  | 'permissionMode'
  | 'allowDangerouslySkipPermissions'
  | 'settings'
  | 'sessionId'
  | 'resume'
  | 'resumeSessionAt'
  | 'forkSession'
  | 'tools'
  | 'mcpServers'
  | 'strictMcpConfig'
  | 'promptSuggestions'
  | 'maxBudgetUsd'
  | 'disallowedTools'
  | 'hooks'
>

/**
 * The options translation of the flags this transport used to build by hand.
 *
 * `-p`, `--input-format`, `--output-format` and `--verbose` are implied by
 * `query()`; `--permission-prompt-tool stdio` is emitted because a `canUseTool`
 * callback is supplied. `--replay-user-messages` has no option — the SDK never
 * emits it — and Quirky's send acknowledgement depends on the replay.
 */
export const CLAUDE_STRUCTURED_BASE_OPTIONS: ClaudeStructuredSdkOptions = {
  includePartialMessages: true,
  // Keep the SDK on Claude Code's own system-prompt contract.
  systemPrompt: { type: 'preset', preset: 'claude_code' },
  settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],
  supportedDialogKinds: [],
  extraArgs: { 'replay-user-messages': null }
}

const CLAUDE_PERMISSION_MODES = {
  // Explicit, so a `defaultMode` in the user's Claude settings never runs other than the button says.
  ask: 'default',
  'accept-edits': 'acceptEdits',
  auto: 'auto'
} as const satisfies Record<Exclude<AgentChatPermissionMode, 'full-access'>, PermissionMode>

/** Full access is the owned CLI flag: the SDK's typed bypass emits a flag older binaries reject. */
/**
 * A consult peer or a read-only chat reads and searches, and nothing else: no shell, edits, MCP
 * servers, plugins or settings of the owner or the project. Applied last over the launch options, so
 * no configured argument re-adds one.
 */
function claudeReadOnlyOptions(): Pick<
  ClaudeStructuredSdkOptions,
  'tools' | 'settingSources' | 'strictMcpConfig' | 'mcpServers'
> {
  return {
    tools: [...CLAUDE_READ_ONLY_TOOLS],
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {}
  }
}

export function claudeStructuredPermissionOptions(
  mode: AgentChatPermissionMode
): Pick<ClaudeStructuredSdkOptions, 'permissionMode' | 'extraArgs'> {
  return mode === 'full-access'
    ? { extraArgs: { 'dangerously-skip-permissions': null } }
    : { permissionMode: CLAUDE_PERMISSION_MODES[mode] }
}

export type ClaudeStructuredLaunch = {
  /** Always Quirky's resolved user CLI: the SDK's bundled binaries are excluded from the install. */
  pathToClaudeCodeExecutable: string
  account?: ClaudeStructuredInvocation['account']
  options: ClaudeStructuredSdkOptions
  cwd: string
  /** The child's sealed environment, and the inherited keys it must not keep. */
  env?: Record<string, string>
  envToDelete?: readonly string[]
  /** The child gets `env` alone, nothing of Quirky's own. */
  inheritsNoEnv?: true
  /** Set for a chat that only reads: judges a call its permission callback is asked about. */
  readOnlyCallRefusal?: ClaudeReadOnlyCallRefusal
  claudeConfigDir: string
  providerSessionId: string
  /** The previous head leaf, carried into the publication link; never a resume argument. */
  resumeLeafUuid: string | null
  /** Launch mode: `--resume` of a transcript Claude wrote, rather than starting the id fresh. */
  resumesTranscript: boolean
  /** Lineage: the record's chain already heads this provider session, so the child continues it
   *  even when no transcript exists to `--resume`. Never derived from the launch mode. */
  continuesChain: boolean
  /** The head a rewind's fork leaves behind: this launch starts the session that replaces it. */
  forkedFromKey?: string
  /** The provider conversation began outside this chat, as a resumed or copied one does. */
  startedFromEarlierConversation?: true
  supportsPromptSuggestions?: () => Promise<boolean>
}

export type ClaudeStructuredLaunchPartDeps = {
  resolveLaunchArgs: () => Promise<string[]> | string[]
  resolveCommand?: ClaudeEnvDeps['resolveCommand']
  /** Required, so every caller states which login a failed sign-in names rather than inherit a
   *  guess. Build it with claudeStructuredAuthPolicyForSettings. */
  resolveAuthPolicy: () => Promise<ClaudeStructuredAuthPolicy> | ClaudeStructuredAuthPolicy
  /** The host's chat attachment store: files a client attached live there, outside the workspace,
   *  and the agent reads them without asking. */
  attachmentDirectory?: string
  /** Which version-gated flags this CLI takes. Absent ⇒ none is ever passed. */
  cliFlags?: Pick<ClaudeCliFlagSupport, 'supports'>
  /** This app's own data, which an isolated chat's shell may not read. */
  dataDirectory: string
  /** Whether Claude wrote a transcript for this id; defaults to the transcript resolver. */
  hasTranscript?: (input: {
    providerSessionId: string
    claudeConfigDir: string
  }) => Promise<boolean>
}

export type ClaudeStructuredInvocation = {
  command: string
  env: Record<string, string>
  account: 'managed' | 'system'
}

/**
 * The one place a structured Claude child's binary and environment are
 * resolved. The session launch and the session-less catalog probe both build
 * on it, so a probe can never list under a different binary or env than the
 * session it stands in for. Env VALUES stay out of the catalog fingerprint:
 * drift there heals on the next refresh.
 */
export async function resolveClaudeStructuredInvocation(
  deps: ClaudeEnvDeps & Pick<ClaudeStructuredLaunchPartDeps, 'resolveAuthPolicy'>,
  decorateEnv: (env: Record<string, string>) => Record<string, string> = (env) => env,
  /** Already resolved by a caller that needed them earlier; read again otherwise. */
  resolvedSources?: ClaudeChildEnvSources,
  options?: Parameters<typeof claudeChildEnv>[2]
): Promise<ClaudeStructuredInvocation> {
  const sources = resolvedSources ?? (await resolveClaudeChildEnvSources(deps))
  const auth = await deps.resolveAuthPolicy()
  // Why never strip: a shell proxy's key must travel with its ANTHROPIC_BASE_URL, on every account.
  return {
    command: sources.command,
    env: claudeChildEnv(sources, decorateEnv, options),
    account: auth.account
  }
}

/** Claude's part of a launch: its resume decision, flags, permission posture, account home and
 *  auth, with the account-switch recheck last. */
export function claudeStructuredLaunchPart(
  deps: ClaudeStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch> {
  return async (launchBasis, identity) => {
    const isIsolated = isIsolatedAgentSession(launchBasis.record)
    const isRestricted = isRestrictedAgentSession(launchBasis.record)
    const disposablePath = restrictedDisposablePath(launchBasis.record)
    const basis = readOnlyLaunchBasis(isIsolated ? isolatedLaunchBasis(launchBasis) : launchBasis)
    const { record } = basis
    const hold = readOnlyHoldOf(record)
    const accountHome = requireLegacyAgentSessionAccountHome(record.accountHome)
    const router = getClaudeProfileRouter()
    // A Claude record's chain holds only Claude handles; the launch admission refuses anything else.
    const active = activeProviderContext(record)
    const head = active.head?.handle ?? null
    if (
      head &&
      (!identity.providerHandle ||
        agentSessionProviderHandleRoot(identity.providerHandle) !==
          agentSessionProviderHandleRoot(head))
    ) {
      throw new Error('claude durable resume identity changed before spawn')
    }
    const fork = pendingAgentSessionRewindFork(record.rewind, head?.nativeId)
    const providerSessionId = fork
      ? fork.sessionId
      : head
        ? head.nativeId
        : claudeSessionIdForQuirkySession(
            identity.sessionId,
            active.pendingClear ? record.providerContextBoundary?.operationId : undefined
          )
    const continuesChain = head?.nativeId === providerSessionId
    const avatar = resolveAvatarToolProfile(record)
    const cwd = await basis.launchDirectory()
    const envDeps: ClaudeEnvDeps & Pick<ClaudeStructuredLaunchPartDeps, 'resolveAuthPolicy'> = {
      ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
      resolveEnv: () => basis.launchEnv(),
      resolveInheritedEnv: basis.baseEnvironment,
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: () => cwd,
      resolveAuthPolicy: deps.resolveAuthPolicy
    }
    const sources = await resolveClaudeChildEnvSources(envDeps)
    // Asked as soon as the spawn's cwd and PATH are known, so it overlaps what is left to resolve.
    const probeLaunch = { command: sources.command, cwd, env: claudeProbeEnv(sources) }
    const launchFlags = resolveClaudeLaunchFlags(
      {
        ...(deps.cliFlags ? { cliFlags: deps.cliFlags } : {}),
        ...(avatar ? {} : { prepareVisuals: basis.visuals })
      },
      record.sessionId,
      probeLaunch
    )
    const { cliFlags } = deps
    if (isIsolated && !(await cliFlags?.supports(CLAUDE_ISOLATION, probeLaunch))) {
      throw claudeIsolationRefused(
        `Quirky can isolate only Claude Code ${CLAUDE_ISOLATION.firstVersion} or later.`
      )
    }
    const configured = avatar
      ? { extraArgs: {}, additionalDirectories: [] }
      : hold || isIsolated
        ? claudeStructuredLaunchArgs([])
        : claudeStructuredLaunchArgs(await deps.resolveLaunchArgs())
    const { thinkingDisplayArgs, visuals, supportsPluginDir } = await launchFlags
    const permission = claudeStructuredPermissionOptions(
      avatar ? 'ask' : (basis.permissionMode ?? 'ask')
    )
    // A start that failed before its first turn wrote no transcript, and `--resume` of an absent
    // one exits; launch that id fresh instead. With a transcript, `--session-id` would collide.
    const leafUuid = head && continuesChain ? claudeProviderHandleLeafUuid(head) : null
    const resumes = async (claudeConfigDir: string): Promise<boolean> =>
      (head !== null || active.pendingClear) &&
      (await claudeLaunchResumesTranscript({
        router,
        leafUuid,
        providerSessionId,
        claudeConfigDir,
        hasTranscript: deps.hasTranscript
      }))
    // Why: without a router the home is fixed, so check it before the recheck that must stay last.
    const resumedWithoutRouter = router ? undefined : await resumes(accountHome.path)
    // Last: it rechecks the account switch, which may have begun during any await above.
    const { command, env, account } = await resolveClaudeStructuredInvocation(
      envDeps,
      (base) =>
        withNativeChatVisualsEnv(
          {
            ...base,
            // The turn translator relies on Claude's authoritative idle frame when no result arrives.
            [CLAUDE_SESSION_STATE_EVENTS_ENV]: '1'
          },
          visuals?.visuals ?? null
        ),
      sources,
      { runtimeOnPath: false }
    )
    const selected = basis.selectedAccountHome?.path
    const launchHome =
      selected && record.lease.ownerProcess?.relay
        ? selected
        : await resolveClaudeStructuredLaunchHome(router, env, accountHome.path)
    if (
      selected &&
      normalizeRuntimePathForComparison(selected) !== normalizeRuntimePathForComparison(launchHome)
    ) {
      throw new AgentSessionPreSpawnError(new Error('The host account selection changed.'), {
        reason: 'accountSwitchInProgress'
      })
    }
    const resumesTranscript = resumedWithoutRouter ?? (await resumes(launchHome))
    if (fork?.throughEntryId && !resumesTranscript) {
      // The fork reads its source, so a source only another account holds is refused as a resume is.
      await claudeLaunchResumesTranscript({
        router,
        leafUuid: fork.throughEntryId,
        providerSessionId: fork.sourceSessionId,
        claudeConfigDir: launchHome,
        hasTranscript: deps.hasTranscript
      })
    }
    const shared = avatar
      ? null
      : await resolveClaudeSharedSkills(basis, supportsPluginDir, launchHome)
    const additionalDirectories = [
      ...configured.additionalDirectories,
      ...(deps.attachmentDirectory && !avatar && !isIsolated ? [deps.attachmentDirectory] : []),
      ...(visuals ? [visuals.visuals.folder] : []),
      ...(shared?.bundle ? [shared.bundle.claudeAddDir] : [])
    ]
    const quirkyPluginDir = visuals?.pluginDir
      ? (quirkySkillDelivery(visuals.visuals.skill, shared)?.pluginDir ?? null)
      : null
    const pluginDirs = [
      ...(quirkyPluginDir ? [quirkyPluginDir] : []),
      ...(shared?.bundle?.claudePluginDirs ?? [])
    ]
    const hostServers =
      hold || avatar || isIsolated
        ? []
        : await readDeliveredMcpServers({
            agent: 'claude',
            worktreeId: record.location.workspaceId,
            env: { ...env, CLAUDE_CONFIG_DIR: launchHome }
          })
    const isolated = isIsolated
      ? await claudeIsolatedLaunch({
          sessionId: record.sessionId,
          workspace: cwd,
          env,
          claudeConfigDir: launchHome,
          providerSessionId,
          dataDirectory: deps.dataDirectory,
          isReadOnly: hold === 'read-only-chat',
          isRestricted,
          disposablePath
        })
      : null
    return {
      launch: {
        pathToClaudeCodeExecutable: command,
        account,
        ...(!avatar && !hold && cliFlags
          ? {
              supportsPromptSuggestions: () =>
                cliFlags.supports(
                  CLAUDE_PROMPT_SUGGESTIONS,
                  probeLaunch,
                  CLAUDE_CLI_FLAG_RECHECK_BUDGET_MS,
                  false
                )
            }
          : {}),
        options: {
          ...CLAUDE_STRUCTURED_BASE_OPTIONS,
          ...permission,
          ...(hostServers.length > 0 ? { mcpServers: claudeMcpServers(hostServers) } : {}),
          ...(additionalDirectories.length && !hold ? { additionalDirectories } : {}),
          ...(pluginDirs.length && !hold
            ? { plugins: pluginDirs.map((path) => ({ type: 'local' as const, path })) }
            : {}),
          extraArgs: {
            ...configured.extraArgs,
            ...CLAUDE_STRUCTURED_BASE_OPTIONS.extraArgs,
            ...permission.extraArgs,
            ...thinkingDisplayArgs,
            // Claude runs its own commands without a tool call, and some write files or settings.
            ...(hold === 'read-only-chat' ? { 'disable-slash-commands': null } : {})
          },
          // Claude owns where a resumed conversation continues; the stored leaf is Quirky's bookkeeping.
          ...(resumesTranscript
            ? { resume: providerSessionId }
            : { sessionId: providerSessionId, ...(fork ? claudeRewindForkOptions(fork) : {}) }),
          ...isolated?.options,
          ...(hold ? claudeReadOnlyOptions() : {}),
          // last, so the avatar's empty setting sources replace the base's user, project and local
          ...avatar
        },
        ...(isolated ? { inheritsNoEnv: true as const } : {}),
        ...(isolated?.readOnlyCallRefusal
          ? { readOnlyCallRefusal: isolated.readOnlyCallRefusal }
          : {}),
        claudeConfigDir: launchHome,
        providerSessionId,
        resumeLeafUuid: resumesTranscript ? leafUuid : null,
        resumesTranscript,
        continuesChain,
        ...(fork && head && !continuesChain
          ? { forkedFromKey: agentSessionProviderHandleKey(head) }
          : {}),
        ...(active.handleChain[0]?.origin === 'adopted'
          ? { startedFromEarlierConversation: true as const }
          : {})
      },
      env: isolated?.env ?? env,
      // Every structured session speaks orchestration as itself; Claude strips no inherited key.
      inheritedEnvToDelete: [],
      // Its own runtime's directory goes ahead of this app's CLI directory on PATH.
      cliRuntimeCommand: command
    }
  }
}

/**
 * The chat's shared skills on the channel this Claude CLI takes. Skills are asked for through the
 * plugin channel first and dropped to pick-to-use when the CLI cannot load a plugin by path, which
 * is only asked once something would be delivered.
 */
async function resolveClaudeSharedSkills(
  basis: StructuredAgentLaunchBasis,
  supportsPluginDir: () => Promise<boolean>,
  launchHome: string
): Promise<SharedSkillLaunch | null> {
  const homes = { claude: launchHome }
  const optimistic = await basis.sharedSkills('claude', homes)
  const delivers = optimistic?.view.entries.some(({ state }) => state === 'delivered') ?? false
  return delivers && !(await supportsPluginDir())
    ? basis.sharedSkills('none', homes, 'cli-version')
    : optimistic
}

/** Until Claude writes the rewind's session, each launch forks it from the kept conversation. */
function claudeRewindForkOptions(
  fork: AgentSessionRewindFork
): Pick<ClaudeStructuredSdkOptions, 'resume' | 'resumeSessionAt' | 'forkSession'> {
  return fork.throughEntryId
    ? { resume: fork.sourceSessionId, resumeSessionAt: fork.throughEntryId, forkSession: true }
    : {}
}

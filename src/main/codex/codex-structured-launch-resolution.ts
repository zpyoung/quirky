// How a durable session record becomes a Codex process launch.
//
// The durable record supplies the working directory and resume thread. A start can
// carry the host-selected account; reads and pinned chats keep their last launch home.

import { requireLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { isAgentChatPermissionMode } from '../../shared/agent-chat-permission-mode'
import { selectedChatAccountHome } from '../../shared/agent-session-launched-account'
import { linkCodexChatAccountHistory } from './codex-chat-account-history'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import { resolveCodexCommand } from '../codex-cli/command'
import { resolveAgainAfterRefreshOnMissingProgram } from '../native-chat/structured-agent-command-resolution'
import type { StructuredAgentLaunchPartResolver } from '../runtime/structured-agent-launch-composition'
import type { CodexStructuredLaunch } from './codex-structured-session-adapter'
import {
  CODEX_PEER_READ_ONLY_POLICY,
  codexStructuredPermissionPolicy
} from './codex-structured-permission-policy'
import {
  consultPeerLaunchBasis,
  isConsultPeerRecord
} from '../native-chat/consult-peer-session-gate'
import { codexStructuredLaunchArgs } from './codex-structured-launch-args'
import { quirkySkillDelivery } from '../native-chat/shared-skills/shared-skill-quirky-delivery'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  withNativeChatVisualsEnv
} from '../native-chat/native-chat-visuals-delivery'
import { codexMcpConfigArgs, readDeliveredMcpServers } from '../mcp-servers/mcp-launch-servers'

export type CodexStructuredLaunchPartDeps = {
  resolveLaunchArgs: () => Promise<string[]> | string[]
  /** Overridden in tests; production scans the boot-cached PATH and version-manager dirs. */
  resolveCommand?: (options?: { pathEnv?: string | null; homePath?: string }) => string
}

export type CodexStructuredInvocationDeps = Pick<
  CodexStructuredLaunchPartDeps,
  'resolveCommand'
> & {
  /** Fresh shell/configured environment for this spawn; never written to the session record. */
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  /** Rereads that environment when Codex is not found in it; absent never retries. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Where the program starts, for a PATH entry relative to it; Quirky's own when absent. */
  resolveWorkingDirectory?: () => Promise<string> | string
}

export type CodexStructuredInvocation = {
  command: string
  environment: NodeJS.ProcessEnv | undefined
}

/**
 * The one place a structured Codex child's binary and environment are
 * resolved. The session launch and the session-less catalog probe both build
 * on it, so a probe can never list under a different binary or env than the
 * session it stands in for. Env VALUES stay out of the catalog fingerprint:
 * drift there heals on the next refresh.
 */
export function resolveCodexStructuredInvocation(
  deps: CodexStructuredInvocationDeps
): Promise<CodexStructuredInvocation> {
  return resolveAgainAfterRefreshOnMissingProgram(
    () => readCodexStructuredInvocation(deps),
    deps.refreshEnvironmentAfterMiss,
    { env: ({ environment }) => environment, cwd: deps.resolveWorkingDirectory }
  )
}

async function readCodexStructuredInvocation(
  deps: CodexStructuredInvocationDeps
): Promise<CodexStructuredInvocation> {
  const environment = await deps.resolveEnvironment?.()
  const pathEnv = environment?.PATH ?? environment?.Path ?? null
  const homePath = environment?.HOME ?? environment?.USERPROFILE
  const command = (deps.resolveCommand ?? resolveCodexCommand)({
    pathEnv,
    ...(homePath ? { homePath } : {})
  })
  return { command, environment }
}

/** Codex's part of a launch: its binary, thread arguments, account home and visuals. */
export function codexStructuredLaunchPart(
  deps: CodexStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<CodexStructuredLaunch> {
  return async (launchBasis) => {
    const basis = consultPeerLaunchBasis(launchBasis)
    const { record } = basis
    const previous =
      selectedChatAccountHome(record) ?? requireLegacyAgentSessionAccountHome(record.accountHome)
    const accountHome = basis.selectedAccountHome ?? previous
    const { command } = await resolveCodexStructuredInvocation({
      ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: basis.launchDirectory,
      resolveEnvironment: basis.environment
    })
    const environment = await basis.environment()
    const args = codexStructuredLaunchArgs(await deps.resolveLaunchArgs())
    const peer = isConsultPeerRecord(record.peerOf)
    if (!peer) {
      const servers = await readDeliveredMcpServers({
        agent: 'codex',
        worktreeId: record.location.workspaceId,
        env: { ...environment, CODEX_HOME: accountHome.path }
      })
      args.unshift(...codexMcpConfigArgs(servers))
    }
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    // A Codex record's chain holds only Codex handles; the launch admission refuses anything else.
    const resumeThreadId = head?.handle.nativeId ?? null
    // The same saved options every turn sends, so the thread and its turns name one model.
    const model = record.options?.model
    const shippedVisuals = await basis.visuals()
    await basis.launchDirectory()
    const moving = accountHome.path !== previous.path
    if (moving && resumeThreadId) {
      await linkCodexChatAccountHistory(resumeThreadId, previous.path, accountHome.path)
    }
    const shared = await basis.sharedSkills('codex-roots')
    // Codex's launch names one skill root for Quirky's own skills, so a chat that cannot be given
    // the owner's filtered set runs without visuals instead.
    const quirkySkills = shippedVisuals ? quirkySkillDelivery(shippedVisuals.skill, shared) : null
    const visuals =
      shippedVisuals && quirkySkills ? { ...shippedVisuals, skill: quirkySkills } : null
    return {
      launch: {
        command,
        args: [...args, 'app-server'],
        codexHome: accountHome.path,
        // An empty chain is a session that has never proved a thread, so it
        // starts one; anything else resumes the last link this session proved.
        resumeThreadId,
        // Only a thread this session created may still be one Codex never saved: a resumed,
        // forked or adopted head names a conversation Codex held.
        ...(resumeThreadId && !moving && head?.origin === 'created'
          ? { supersedeIfUnsaved: true }
          : {}),
        // States every posture outright: a resume inherits the last one for any field left absent.
        permissionPolicy: peer
          ? CODEX_PEER_READ_ONLY_POLICY
          : codexStructuredPermissionPolicy(
              basis.permissionMode ??
                (basis.readingExistingConversation &&
                isAgentChatPermissionMode(record.permissionMode)
                  ? record.permissionMode
                  : 'ask')
            ),
        ...(model ? { model } : {}),
        ...(visuals ? { visuals } : {}),
        ...(shared?.bundle ? { sharedSkillRoot: shared.bundle.skillRoot } : {}),
        ...(shared ? { onSkillRootsRefused: basis.markSharedSkillDeliveryRefused } : {})
      },
      env: withNativeChatVisualsEnv(
        { ...environment, ...(accountHome.path ? { CODEX_HOME: accountHome.path } : {}) },
        visuals
      ),
      // Without visuals, a folder Quirky itself inherited (started from a chat) names another chat's.
      inheritedEnvToDelete: [
        ...(visuals ? [] : [NATIVE_CHAT_SCRATCH_DIR_ENV]),
        LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
      ]
    }
  }
}

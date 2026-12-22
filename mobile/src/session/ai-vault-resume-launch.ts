import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import {
  buildAiVaultResumeCommand,
  buildAiVaultResumeShellCommand,
  realHomeCodexResumeEnvDeletion
} from '../../../src/shared/ai-vault-resume-command'
import { RESUME_RPC_TIMEOUT_MS } from './ai-vault-resume-preparation'
import { isResumableTuiAgent } from '../../../src/shared/agent-session-resume'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../src/shared/agent-session-resume'
import { getAiVaultAgentProviderSession } from '../../../src/shared/ai-vault-resume-startup'
import { buildAgentResumeStartupPlan } from '../../../src/shared/tui-agent-startup'
import {
  resolveTuiAgentLaunchArgs,
  resolveTuiAgentLaunchEnv
} from '../../../src/shared/tui-agent-launch-defaults'
import { managedDataAccountResumeEnv } from '../../../src/shared/managed-data-account-resume'
import type { TuiAgent } from '../../../src/shared/tui-agent'
import type { RpcOperationSender } from '../transport/rpc-operation-sender'
import { interpretOrThrowRefusalMessage } from '../transport/rpc-refusal-message'
import { reviewTerminalCreateRun, reviewTerminalSendRun } from './mobile-review-terminal-operations'
import type { MobileReviewTerminalTab } from './review-terminal-reply-schema'
import type { MobileAiVaultResumeTargetStatus } from '../agent-history/agent-history-resume-target'
import { QODER_OWNED_TERMINAL_CREATE_CAPABILITY } from '../../../src/shared/qoder-terminal-create-capability'
import { agentHistoryHostStatusSchema } from '../agent-history/agent-history-reply-schema'
import { readMobileRuntimeHostPlatform } from '../transport/mobile-runtime-host-platform'

export function readMobileAiVaultResumeHost(statusResult: unknown) {
  const status = agentHistoryHostStatusSchema.safeParse(statusResult)
  return {
    platform: readMobileRuntimeHostPlatform(statusResult),
    capabilities: status.success ? status.data.capabilities : undefined
  }
}

export function buildMobileAiVaultResumeCommand(args: {
  session: Pick<AiVaultSession, 'agent' | 'sessionId' | 'cwd' | 'codexHome'> &
    Partial<Pick<AiVaultSession, 'filePath'>>
  hostPlatform: NodeJS.Platform
  commandOverride?: string | null
}): string {
  return buildAiVaultResumeCommand({
    agent: args.session.agent,
    sessionId: args.session.sessionId,
    // Why: OMP resumes by absolute transcript path (a custom OMP dir misses on an id
    // lookup), so mobile forwards it like desktop does.
    resumeFilePath: args.session.filePath,
    cwd: args.session.cwd,
    platform: args.hostPlatform,
    commandOverride: args.commandOverride,
    codexHome: args.session.codexHome
  })
}

export type MobileAiVaultResumeSettings = {
  agentCmdOverrides?: Partial<Record<TuiAgent, string | null>>
  agentDefaultArgs?: Partial<Record<TuiAgent, string>>
  agentDefaultEnv?: Partial<Record<TuiAgent, Record<string, string>>>
}

export type MobileAiVaultResumeLaunch = {
  command: string
  env?: Record<string, string>
  envToDelete?: string[]
  launchConfig?: SleepingAgentLaunchConfig
  launchAgent?: TuiAgent
  /** The conversation the typed command resumes, so the host can name it before the agent does. */
  resumeProviderSession?: AgentProviderSessionMetadata
}

export function buildMobileAiVaultResumeLaunch(args: {
  session: Pick<AiVaultSession, 'agent' | 'sessionId' | 'cwd' | 'codexHome'> &
    Partial<Pick<AiVaultSession, 'filePath'>>
  hostPlatform: NodeJS.Platform
  settings?: MobileAiVaultResumeSettings | null
}): MobileAiVaultResumeLaunch {
  const cmdOverrides = normalizeMobileAiVaultResumeCommandOverrides(
    args.settings?.agentCmdOverrides
  )
  const commandOverride = cmdOverrides[args.session.agent] ?? null
  const resumeFilePath = args.session.filePath
  if (isResumableTuiAgent(args.session.agent)) {
    const startupPlan = buildAgentResumeStartupPlan({
      agent: args.session.agent,
      providerSession: { key: 'session_id', id: args.session.sessionId },
      cmdOverrides,
      platform: args.hostPlatform,
      agentArgs: resolveTuiAgentLaunchArgs(args.session.agent, args.settings?.agentDefaultArgs),
      agentEnv: {
        ...resolveTuiAgentLaunchEnv(args.session.agent, args.settings?.agentDefaultEnv),
        ...managedDataAccountResumeEnv(args.session)
      },
      ...(args.session.agent === 'omp' && resumeFilePath
        ? { ompResumeFilePath: resumeFilePath }
        : {})
    })
    if (startupPlan) {
      const resumeProviderSession = getAiVaultAgentProviderSession(args.session)
      return {
        command:
          args.session.agent === 'omp'
            ? buildMobileAiVaultResumeCommand({
                session: args.session,
                hostPlatform: args.hostPlatform,
                commandOverride: startupPlan.launchConfig.agentCommand
              })
            : buildAiVaultResumeShellCommand({
                resumeCommand: startupPlan.launchCommand,
                cwd: args.session.cwd,
                platform: args.hostPlatform,
                codexHome: args.session.codexHome
              }),
        ...(startupPlan.env ? { env: startupPlan.env } : {}),
        // Why: the resume command is typed into the created pane, so the bare
        // real-home override must strip Codex homes at pane spawn like desktop.
        ...realHomeCodexResumeEnvDeletion(args.session),
        launchConfig: startupPlan.launchConfig,
        launchAgent: startupPlan.agent,
        ...(resumeProviderSession ? { resumeProviderSession } : {})
      }
    }
  }
  return {
    command: buildMobileAiVaultResumeCommand({
      session: args.session,
      hostPlatform: args.hostPlatform,
      commandOverride
    }),
    ...realHomeCodexResumeEnvDeletion(args.session)
  }
}

function normalizeMobileAiVaultResumeCommandOverrides(
  overrides: Partial<Record<TuiAgent, string | null>> | null | undefined
): Partial<Record<TuiAgent, string>> {
  const normalized: Partial<Record<TuiAgent, string>> = {}
  if (!overrides) {
    return normalized
  }
  for (const [agent, command] of Object.entries(overrides) as [TuiAgent, string | null][]) {
    if (typeof command === 'string' && command.trim()) {
      normalized[agent] = command
    }
  }
  return normalized
}

export async function resumeAiVaultSessionInTerminal(
  client: RpcOperationSender,
  worktreeId: string,
  launch: MobileAiVaultResumeLaunch & {
    clientMutationId?: string
    hostCapabilities?: readonly string[]
  },
  assertCurrentOwner?: () => void
): Promise<MobileReviewTerminalTab> {
  assertCurrentOwner?.()
  // Qoder's execution host must select its installed executable before the resume starts.
  const launchAtCreate =
    launch.launchAgent === 'qoder' &&
    Boolean(launch.clientMutationId) &&
    launch.hostCapabilities?.includes(QODER_OWNED_TERMINAL_CREATE_CAPABILITY) === true
  // Each request is awaited outside its catch so a transport drop propagates as the original error
  // object; only a refusal is rewritten into this step's own copy.
  const created = await reviewTerminalCreateRun.request(
    client,
    {
      worktree: `id:${worktreeId}`,
      ...(launchAtCreate ? { command: launch.command } : {}),
      ...(launch.env ? { env: launch.env } : {}),
      ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {}),
      ...(launch.launchConfig ? { launchConfig: launch.launchConfig } : {}),
      ...(launch.launchAgent ? { launchAgent: launch.launchAgent } : {}),
      // Older hosts strip it and learn the session from the agent's first report instead.
      ...(launch.resumeProviderSession
        ? { resumeProviderSession: launch.resumeProviderSession }
        : {}),
      ...(launch.clientMutationId ? { clientMutationId: launch.clientMutationId } : {}),
      activate: false,
      select: true,
      navigation: 'caller'
    },
    { timeoutMs: RESUME_RPC_TIMEOUT_MS }
  )
  let terminalTab
  terminalTab = interpretOrThrowRefusalMessage(
    () => reviewTerminalCreateRun.interpret(created),
    'Failed to create terminal'
  )
  if (launchAtCreate) {
    return terminalTab
  }
  assertCurrentOwner?.()
  const sent = await reviewTerminalSendRun.request(
    client,
    {
      terminal: terminalTab.terminal,
      text: launch.command,
      enter: true
    },
    { timeoutMs: RESUME_RPC_TIMEOUT_MS }
  )
  let accepted
  accepted = interpretOrThrowRefusalMessage(
    () => reviewTerminalSendRun.interpret(sent),
    'Failed to send resume command'
  )
  if (!accepted) {
    throw new Error('Terminal input is locked')
  }
  return terminalTab
}

export type MobileAiVaultResumeMutationRegistry = {
  claim(sessionId: string): string
  releaseOnSuccess(sessionId: string): void
}

// Why: a retry after a failed/interrupted resume must reuse the same
// idempotency key so the host dedups the create, while a resume after success
// mints a fresh key so the user can intentionally fork the session.
export function createMobileAiVaultResumeMutationRegistry(
  mintId: (sessionId: string) => string
): MobileAiVaultResumeMutationRegistry {
  const bySessionId = new Map<string, string>()
  return {
    claim(sessionId: string): string {
      const existing = bySessionId.get(sessionId)
      if (existing) {
        return existing
      }
      const minted = mintId(sessionId)
      bySessionId.set(sessionId, minted)
      return minted
    },
    releaseOnSuccess(sessionId: string): void {
      bySessionId.delete(sessionId)
    }
  }
}

export function resolveMobileAiVaultResumePlatform(
  targetStatus: MobileAiVaultResumeTargetStatus,
  hostPlatform: NodeJS.Platform | null
): NodeJS.Platform | null {
  if (targetStatus === 'ssh') {
    // Why: desktop builds SSH resume commands for the remote POSIX execution
    // host instead of the phone or local desktop platform.
    return 'linux'
  }
  return targetStatus === 'local' ? hostPlatform : null
}

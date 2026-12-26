import { open, realpath } from 'node:fs/promises'
import { isAbsolute, normalize } from 'node:path'
import { z } from 'zod'
import { agentSessionRefusalError } from '../../shared/agent-session-wire-refusals'
import {
  agentSessionProviderHandleChainHead,
  agentSessionProviderHandleKey,
  type AgentSessionProviderHandleLink
} from '../../shared/agent-session-provider-handle'
import { requireLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import type { AgentSessionWorkspaceKind } from '../../shared/agent-session-record'
import type { resolveCliCommand } from '../../shared/node-cli-command-resolution'
import { runProcess } from '@quirky/process-host'
import type { ProcessSpec } from '@quirky/process-host/process-spec'
import { probeAgentCliVersion } from '../agent-cli-version-probe'
import {
  resolveAgainAfterRefreshOnMissingProgram,
  type StructuredAgentCommandSettings
} from '../native-chat/structured-agent-command-resolution'
import { withNativeChatVisualsEnv } from '../native-chat/native-chat-visuals-delivery'
import { quirkySkillDelivery } from '../native-chat/shared-skills/shared-skill-quirky-delivery'
import type { DeclaredProgramStart } from '../runtime/structured-agent-declared-launch-check'
import type { StructuredAgentLaunchPartResolver } from '../runtime/structured-agent-launch-composition'
import { delegatedTaskLaunch } from '../native-chat/delegation/delegated-task-guard'
import {
  planHarnessExtension,
  type HarnessExtensionPlan
} from './harness-bridge/harness-extension-plan'
import { trialLoadHarnessExtension } from './harness-bridge/harness-extension-trial'
import { sessionIdFromFileName } from '../ai-vault/session-scanner-accumulator'
import {
  builtInPiRpcProfile,
  resolvePiRpcCommand,
  type PiRpcAgentProfile
} from './rpc-agent-profile'
import {
  PI_RPC_SESSION_ENV_TO_DELETE,
  PI_RPC_VISUALS_SESSION_ENV_TO_DELETE,
  withoutPiCallerEnv,
  type PiRpcLaunchOptions
} from './rpc-launch'

export type PiRpcResolvedLaunch = PiRpcLaunchOptions & {
  previous: AgentSessionProviderHandleLink | null
  replacement?: 'unsaved' | 'restore-failed'
  /** A plugin program's gate, which the spawn of `command` goes through. */
  start?: DeclaredProgramStart
  /** What this start does with the agent's extension; absent, the agent can have none. */
  harness?: { plan: HarnessExtensionPlan; workspaceKind: AgentSessionWorkspaceKind }
}
export type PiRpcLaunchPartDeps = {
  resolveCommand?: typeof resolveCliCommand
  probeVersion?: typeof probeAgentCliVersion
  readVersionOutput?: typeof readPiRpcVersionOutput
  resolveFullAccess?: () => boolean
  /** A plugin agent's profile; absent, built-in Pi under its Command setting. */
  profile?: PiRpcAgentProfile
  /** Where this host keeps the extensions it approved; absent, none is loaded. */
  stateDirectory?: string
  harnessReports?: Parameters<typeof planHarnessExtension>[0]['reports']
}

/** What the program prints for its version arguments; null when it did not run cleanly. */
export async function readPiRpcVersionOutput(
  input: Pick<ProcessSpec, 'program' | 'cwd' | 'env'> & { args: readonly string[] }
): Promise<string | null> {
  try {
    const result = await runProcess({
      ...input,
      args: [...input.args],
      timeoutMs: 5_000,
      maxOutputBytes: 4_096
    })
    return result.timedOut || result.code !== 0 ? null : `${result.stdout}\n${result.stderr}`
  } catch {
    return null
  }
}

/** Whether the installed release runs a structured chat, and whether it takes `--skill`; both
 *  false when no version could be read. */
export async function probePiRpcRelease(
  launch: { command: string; cwd: string; env: Record<string, string> },
  profile: PiRpcAgentProfile,
  deps: Pick<PiRpcLaunchPartDeps, 'probeVersion' | 'readVersionOutput'> = {}
): Promise<{ supported: boolean; takesSkillFlag: boolean; output?: string }> {
  const spec = { program: launch.command, cwd: launch.cwd, env: launch.env }
  if (profile.versionArgs) {
    const read = deps.readVersionOutput ?? readPiRpcVersionOutput
    const args = profile.versionArgs
    const run = () => read({ ...spec, args })
    const start = profile.pinStart?.()
    const output = start ? await start(launch.command, run) : await run()
    const supported = output !== null && profile.checkVersion(output).supported
    return {
      supported,
      takesSkillFlag: supported && profile.supportsSkillFlag(output ?? ''),
      ...(output === null ? {} : { output })
    }
  }
  let takesSkillFlag = false
  const supported = await (deps.probeVersion ?? probeAgentCliVersion)(spec, (version) => {
    takesSkillFlag = profile.supportsSkillFlag(version)
    return profile.checkVersion(version).supported
  })
  return { supported, takesSkillFlag: supported && takesSkillFlag }
}

const headerSchema = z.object({
  type: z.literal('session'),
  cwd: z.string().min(1),
  id: z.string().optional()
})

export async function readPiSessionHeader(
  file: string
): Promise<{ cwd: string; id?: string } | null> {
  let descriptor
  try {
    descriptor = await open(file, 'r')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
  try {
    const buffer = Buffer.alloc(64 * 1024)
    const { bytesRead } = await descriptor.read(buffer, 0, buffer.length, 0)
    const data = buffer.subarray(0, bytesRead).toString('utf8')
    const lf = data.indexOf('\n')
    if (lf === -1) {
      throw new Error('Pi session header is incomplete or oversized')
    }
    return headerSchema.parse(JSON.parse(data.slice(0, lf)))
  } finally {
    await descriptor.close()
  }
}

export async function samePiDirectory(left: string, right: string): Promise<boolean> {
  const canonical = async (value: string): Promise<string> =>
    realpath(value).catch(() => normalize(value))
  const [a, b] = await Promise.all([canonical(left), canonical(right)])
  return a === b
}

/** The binary and environment a Pi child runs under for the account directory `accountDir`: a
 *  chat's launch and a catalog listing both resolve here, rereading the environment once when Pi
 *  is missing from it. */
export function resolvePiRpcInvocation(deps: {
  accountDir: string
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>
  commandSettings?: StructuredAgentCommandSettings
  resolveCommand?: typeof resolveCliCommand
  profile?: PiRpcAgentProfile
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Where the program starts, for a PATH entry relative to it; Quirky's own when absent. */
  resolveWorkingDirectory?: () => Promise<string> | string
}): Promise<{ command: string; env: Record<string, string> }> {
  return resolveAgainAfterRefreshOnMissingProgram(
    async () => {
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries(await deps.resolveEnvironment())) {
        if (value !== undefined) {
          env[key] = value
        }
      }
      env.PI_CODING_AGENT_DIR = deps.accountDir
      const command = deps.profile
        ? deps.profile.resolveCommand(env)
        : resolvePiRpcCommand(env, deps.commandSettings, deps.resolveCommand)
      return { env, command }
    },
    deps.refreshEnvironmentAfterMiss,
    { env: ({ env }) => env, cwd: deps.resolveWorkingDirectory }
  )
}

/** A Pi RPC agent's part of a launch: its account directory, session file or fork, binary and release check. */
export function piRpcLaunchPart(
  deps: PiRpcLaunchPartDeps
): StructuredAgentLaunchPartResolver<PiRpcResolvedLaunch> {
  return async (basis) => {
    const { record } = basis
    const accountHome = requireLegacyAgentSessionAccountHome(record.accountHome)
    const task = delegatedTaskLaunch(record.peerOf, deps.stateDirectory)
    const cwd = task?.directory ?? (await basis.launchDirectory())
    const profile =
      deps.profile ?? builtInPiRpcProfile(basis.commandSettings(), deps.resolveCommand)
    const { env, command } = await resolvePiRpcInvocation({
      accountDir: accountHome.path,
      resolveEnvironment: basis.environment,
      profile,
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: () => cwd
    })
    const previous = agentSessionProviderHandleChainHead(record.providerHandleChain)
    let sessionFile: string | undefined
    let forkFile: string | undefined
    let replacement: PiRpcResolvedLaunch['replacement']
    if (previous) {
      if (
        previous.handle.transport !== 'jsonl-rpc' ||
        previous.handle.agent !== profile.agent ||
        !isAbsolute(previous.handle.nativeId)
      ) {
        throw new Error(`${profile.displayName} resume handle is not a host session file`)
      }
      const source = previous.handle.nativeId
      const header = await readPiSessionHeader(source)
      if (
        previous.origin === 'adopted' &&
        (!header ||
          header.id !== sessionIdFromFileName(source) ||
          !(await samePiDirectory(header.cwd, cwd)))
      ) {
        throw agentSessionRefusalError('agent_session_identity_required', {
          reason: 'transcriptNotFound'
        })
      }
      if (header === null) {
        replacement = previous.origin === 'created' ? 'unsaved' : 'restore-failed'
      } else if (await samePiDirectory(header.cwd, cwd)) {
        sessionFile = source
      } else {
        forkFile = source
      }
    }
    // Again at every launch: the binary on PATH may have changed since the chat was created.
    const release = await probePiRpcRelease({ command, cwd, env }, profile, deps)
    if (!release.supported) {
      throw agentSessionRefusalError('structured_agent_session_unsupported', {
        reason: 'hostUnsupported'
      })
    }
    const visuals = await basis.visuals()
    const shared = release.takesSkillFlag
      ? await basis.sharedSkills('pi-skill')
      : await basis.sharedSkills('none', undefined, 'cli-version')
    const quirkySkills = visuals ? quirkySkillDelivery(visuals.skill, shared) : null
    const skillRoots = release.takesSkillFlag
      ? [
          ...(shared?.bundle ? [shared.bundle.skillRoot] : []),
          ...(quirkySkills ? [quirkySkills.skillsRoot] : [])
        ]
      : []
    const extraArgs = [
      ...profile.extraArgs,
      ...(task?.args ?? skillRoots.flatMap((root) => ['--skill', root]))
    ]
    const start = profile.pinStart?.()
    const { stateDirectory } = deps
    const plan =
      !task && profile.harnessExtension && stateDirectory && release.output !== undefined
        ? await planHarnessExtension({
            source: profile.harnessExtension,
            versionOutput: release.output,
            stateDirectory,
            loads: trialLoadHarnessExtension({
              command,
              cwd,
              env: withoutPiCallerEnv(env),
              versionOutput: release.output,
              start
            }),
            ...(deps.harnessReports ? { reports: deps.harnessReports } : {})
          })
        : undefined
    return {
      launch: {
        command,
        ...(deps.profile ? { displayName: profile.displayName } : {}),
        fullAccess: deps.resolveFullAccess?.() ?? true,
        ...(extraArgs.length ? { extraArgs } : {}),
        ...(start ? { start } : {}),
        ...(plan ? { harness: { plan, workspaceKind: record.location.workspaceKind } } : {}),
        previous,
        ...(sessionFile ? { sessionFile } : {}),
        ...(forkFile ? { forkFile } : {}),
        ...(replacement ? { replacement } : {})
      },
      directory: cwd,
      env: withNativeChatVisualsEnv(withoutPiCallerEnv(env), visuals),
      inheritedEnvToDelete: visuals
        ? PI_RPC_VISUALS_SESSION_ENV_TO_DELETE
        : PI_RPC_SESSION_ENV_TO_DELETE
    }
  }
}

export function piRpcProviderLink(
  launch: PiRpcResolvedLaunch,
  file: string,
  fence: number,
  linkId: string,
  at: number,
  agent = 'pi'
): AgentSessionProviderHandleLink {
  const name = launch.displayName ?? 'Pi'
  if (!isAbsolute(file)) {
    throw new Error(`${name} did not return an absolute session file`)
  }
  const previous = launch.previous
  if (launch.sessionFile && file !== launch.sessionFile) {
    throw new Error(`${name} resumed a different session file`)
  }
  if (launch.forkFile && file === launch.forkFile) {
    throw new Error(`${name} did not fork the session for its new directory`)
  }
  const key = previous ? agentSessionProviderHandleKey(previous.handle) : undefined
  return {
    linkId,
    handle: { transport: 'jsonl-rpc', agent, nativeId: file },
    origin: launch.forkFile ? 'forked' : launch.sessionFile ? 'resumed' : 'created',
    mintedAtFence: fence,
    observedAt: at,
    ...(launch.forkFile && key ? { forkedFromKey: key } : {}),
    ...(launch.replacement === 'unsaved' && key
      ? { supersedesKey: key, ...(previous?.replaces ? { replaces: previous.replaces } : {}) }
      : {}),
    ...(launch.replacement === 'restore-failed' && key
      ? { replaces: { key, reason: 'restore-failed', replacedAt: at } }
      : {})
  }
}

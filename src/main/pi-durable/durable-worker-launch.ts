import { runProcess } from '@quirky/process-host'
import type { z } from 'zod'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session-provider-handle'
import { requireLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import {
  BUN_STANDALONE_INTERPRETER_ARGS,
  isBunCompiledExecutable
} from '../../shared/bun-compiled-executable'
import { BUN_INTERPRETER_ENV } from '../daemon/daemon-child-environment'
import { buildPluginWorkerEnv } from '../plugins/plugin-worker-env'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import type { DeclaredProgramStart } from '../runtime/structured-agent-declared-launch-check'
import type {
  ComposedStructuredLaunch,
  StructuredAgentLaunchPartResolver
} from '../runtime/structured-agent-launch-composition'
import { piDurableRefusal, refuseOlderPiDurableWorker } from './durable-session-owner'
import {
  isPiDurableSessionSaved,
  piDurableSessionStorage,
  type PiDurableSessionStorage
} from './durable-session-storage'
import { piDurableReceiptsSchema } from './durable-worker-protocol'

export const PI_DURABLE_TRANSPORT = 'pi-durable'

const RECEIPTS_TIMEOUT_MS = 15_000
const RECEIPTS_OUTPUT_LIMIT = 16 * 1024 * 1024

/** The plugin's program, cleared against its approval and release for the starts that follow. */
export type PiDurableProgram = {
  path: string
  args: readonly string[]
  /** The release it reported just now; null when nothing read one. */
  version: string | null
  start: DeclaredProgramStart
}

export type PiDurableAgentProfile = {
  agent: string
  /** The plugin that declares this agent, which the tools' owner approvals are asked under. */
  pluginKey: string
  readonly displayName: string
  clearProgram: (launch: { env: Record<string, string>; cwd: string }) => Promise<PiDurableProgram>
}

/**
 * The bundle runs on the host's own runtime, so an agent needs no Node of its own installed. The
 * provider supervisor takes the run mode out of a child's environment, so the command names it.
 */
export function piDurableWorkerCommand(
  path: string,
  args: readonly string[]
): { program: string; args: string[] } {
  const [runMode, runtimeArgs] = isBunCompiledExecutable()
    ? [`${BUN_INTERPRETER_ENV}=1`, BUN_STANDALONE_INTERPRETER_ARGS]
    : ['ELECTRON_RUN_AS_NODE=1', []]
  return {
    program: '/usr/bin/env',
    args: [runMode, process.execPath, ...runtimeArgs, path, ...args]
  }
}

/** The same allowlist as a plugin's worker: no key or token the person has exported reaches it. */
export const piDurableWorkerEnvironment = buildPluginWorkerEnv

type PiDurableLaunchPart = {
  program: PiDurableProgram
  storage: PiDurableSessionStorage
  previous: AgentSessionProviderHandleLink | null
}
export type PiDurableResolvedLaunch = ComposedStructuredLaunch<PiDurableLaunchPart>

/** The database a chat's current conversation is in; null before its first worker opens. */
export function piDurableSavedConversation(
  link: AgentSessionProviderHandleLink | null
): string | null {
  if (link && link.handle.transport !== PI_DURABLE_TRANSPORT) {
    throw new Error('The chat belongs to an agent on another driver')
  }
  return link?.handle.nativeId ?? null
}

export function piDurableLaunchPart(
  profile: PiDurableAgentProfile
): StructuredAgentLaunchPartResolver<PiDurableLaunchPart> {
  return async (basis, { sessionId }) => {
    const { record } = basis
    const home = requireLegacyAgentSessionAccountHome(record.accountHome)
    const previous = agentSessionProviderHandleChainHead(record.providerHandleChain)
    const saved = piDurableSavedConversation(previous)
    const storage = piDurableSessionStorage(home.path, sessionId, saved)
    if (saved && !isPiDurableSessionSaved(storage)) {
      throw piDurableRefusal(
        'The saved session for this chat is missing, so it cannot go on. Its messages stay readable. Start a new chat to continue.'
      )
    }
    const cwd = await basis.launchDirectory()
    const env = piDurableWorkerEnvironment(await basis.environment())
    const program = await profile.clearProgram({ env, cwd })
    await refuseOlderPiDurableWorker(storage, program.version)
    return {
      launch: { program, storage, previous },
      env,
      inheritedEnvToDelete: Object.keys(process.env).filter((key) => !Object.hasOwn(env, key))
    }
  }
}

export function piDurableProcessLaunch(
  launch: PiDurableResolvedLaunch,
  owner: Record<string, string>
): ProviderProcessLaunch {
  const { path, args } = launch.program
  const worker = piDurableWorkerCommand(path, [...args, 'session', launch.storage.directory])
  return {
    command: worker.program,
    args: worker.args,
    cwd: launch.cwd,
    env: { ...launch.env, ...owner },
    envToDelete: launch.envToDelete
  }
}

export type PiDurableReceipts = Pick<
  z.infer<typeof piDurableReceiptsSchema>,
  'receipts' | 'position'
>

/** Every message the saved session holds, by the request id it was sent under. The worker reads
 *  them under its own lock and resumes nothing. */
export async function readPiDurableReceipts(
  profile: PiDurableAgentProfile,
  storage: PiDurableSessionStorage,
  owner: Record<string, string>
): Promise<PiDurableReceipts> {
  const { directory } = storage
  const env = { ...piDurableWorkerEnvironment(), ...owner }
  const { path, args, version, start } = await profile.clearProgram({ env, cwd: directory })
  await refuseOlderPiDurableWorker(storage, version)
  const result = await start(path, () =>
    runProcess({
      ...piDurableWorkerCommand(path, [...args, 'receipts', directory]),
      cwd: directory,
      env,
      timeoutMs: RECEIPTS_TIMEOUT_MS,
      maxOutputBytes: RECEIPTS_OUTPUT_LIMIT,
      killOnOutputLimit: true
    })
  )
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error(`${profile.displayName} could not read its saved session`)
  }
  return piDurableReceiptsSchema.parse(JSON.parse(result.stdout))
}

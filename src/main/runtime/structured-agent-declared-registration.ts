// A plugin's declared agent as the roster runs it, on any driver. Everything that can change with
// a new approval is read when it is used, so a running chat is never rebuilt for it.

import { basename } from 'node:path'
import { notePluginAgentPermissionDriver } from '../../shared/agent-chat-permission-mode'
import type { ApprovedPluginAgent } from '../../shared/plugins/plugin-approval'
import { declaredAcpLaunchSpec } from '../acp/acp-declared-launch-spec'
import { isStableCliVersionFrom } from '../agent-cli-version-probe'
import { piDurableRuntimeRegistration } from '../pi-durable/durable-runtime-registration'
import {
  piDurableWorkerCommand,
  piDurableWorkerEnvironment
} from '../pi-durable/durable-worker-launch'
import type { PiRpcAgentProfile } from '../pi/rpc-agent-profile'
import { readPluginExtensionFile } from '../plugins/plugin-approval-subjects'
import { pluginPiFolder, pluginPiSettingsEnv } from '../pi/rpc-plugin-agent-folder'
import {
  checkDeclaredAgentLaunch,
  checkDeclaredProgram,
  DeclaredLaunchRefusedError,
  declaredLaunchRefusalError,
  readDeclaredAgentVersion,
  satisfiesDeclaredVersionRange,
  type DeclaredProgramStart
} from './structured-agent-declared-launch-check'
import { pluginAgentSessionHistory } from './structured-agent-roster'
import { acpRuntimeRegistration } from './structured-agent-runtime-registrations'
import type {
  DeclaredAgentLaunchCheck,
  PluginAgentPresentation,
  StructuredAgentModelCatalogContext,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registration-types'

export type DeclaredAgentSource = {
  agent: string
  /** The approval that holds now, as last read; undefined once it no longer does. */
  approved(): ApprovedPluginAgent | undefined
  /** `approved` after reading the plugin's files again; rejects when they can't be read. */
  reread(): Promise<ApprovedPluginAgent | undefined>
  /** The last approval seen, for names that outlive it. */
  latest(): ApprovedPluginAgent
  /** Tells when an approval may have changed; returns how to stop. */
  onChanged(listener: () => void): () => void
}

// The first Pi release that takes `--skill`; a harness that names no Pi release gets no skills.
const PI_SKILL_FLAG_FIRST_VERSION = '0.50.0'

export function declaredAgentRegistration(
  source: DeclaredAgentSource,
  createPiRpcRegistration: (profile: PiRpcAgentProfile) => StructuredAgentRuntimeRegistration
): StructuredAgentRuntimeRegistration {
  const { agent } = source
  notePluginAgentPermissionDriver(agent, source.latest().harness.driver)
  const current = () => source.approved() ?? source.latest()
  const name = () => current().harness.title
  const presentation: PluginAgentPresentation = {
    get displayName() {
      return name()
    },
    get icon() {
      return current().iconDataUrl
    },
    get plugin() {
      const { pluginKey, pluginName } = current()
      return { key: pluginKey, name: pluginName }
    },
    driver: source.latest().harness.driver
  }
  // The approval that last cleared the program: what the program is run with comes from it too.
  let cleared: ApprovedPluginAgent | undefined
  const runs = () => (cleared ?? current()).harness
  const clearProgram = (approved: ApprovedPluginAgent | undefined) => {
    const declared = checkDeclaredProgram(approved)
    if ('refusal' in declared) {
      throw declaredLaunchRefusalError(name(), declared.refusal)
    }
    cleared = declared.approved
    return declared
  }
  // A start or resume never runs on the cached approval: the files may have changed since.
  const readApproval = async () => {
    try {
      return await source.reread()
    } catch (error) {
      console.warn(`[plugin-agents] ${agent} could not be checked against its approval`, error)
      throw new DeclaredLaunchRefusedError(
        'inconclusive',
        new Error(`${name()} could not be checked against its approval.`, { cause: error })
      )
    }
  }
  const clearStart = async () => clearProgram(await readApproval())
  // Every start of the program goes through here, held to the approval its arguments came from.
  const startUnder =
    ({ fingerprint }: ApprovedPluginAgent): DeclaredProgramStart =>
    async (program, start) => {
      await readApproval()
      const now = clearProgram(source.approved())
      if (now.program !== program || now.approved.fingerprint !== fingerprint) {
        throw declaredLaunchRefusalError(name(), { kind: 'approval-needed' })
      }
      return start()
    }
  const pinStart = () => startUnder(cleared ?? current())
  const checkDurable = (
    approved: ApprovedPluginAgent | undefined,
    launch: { env: Record<string, string>; cwd: string; onSupported?: (version: string) => void }
  ) =>
    checkDeclaredAgentLaunch({ ...launch, approved, startUnder, command: piDurableWorkerCommand })
  // It runs the program, so it never goes by the cached approval either.
  const declaredLaunchCheck: DeclaredAgentLaunchCheck = async ({ env, cwd }) => {
    let approved: ApprovedPluginAgent | undefined
    try {
      approved = await readApproval()
    } catch {
      return 'inconclusive'
    }
    if (presentation.driver === 'pi-durable') {
      return checkDurable(approved, { env: piDurableWorkerEnvironment(env), cwd })
    }
    return checkDeclaredAgentLaunch({
      approved,
      env:
        presentation.driver === 'pi-rpc'
          ? { ...env, PI_CODING_AGENT_DIR: pluginPiFolder(env, pluginPiSettingsEnv(agent)) }
          : env,
      cwd,
      startUnder
    })
  }

  if (presentation.driver === 'acp') {
    const spec = declaredAcpLaunchSpec({
      agent,
      displayName: name,
      command: () => source.approved()?.resolvedPath ?? current().harness.command,
      args: () => runs().args,
      pinStart,
      verifyLaunch: async ({ command, env, cwd }) => {
        const { approved } = await clearStart()
        const refusal = await checkDeclaredAgentLaunch({ approved, env, cwd, startUnder })
        if (refusal) {
          throw declaredLaunchRefusalError(name(), refusal)
        }
        // The files may have changed while the program reported its version.
        await startUnder(approved)(command, () => {})
      }
    })
    return { ...acpRuntimeRegistration(spec), presentation, declaredLaunchCheck }
  }

  if (presentation.driver === 'pi-durable') {
    const durable = piDurableRuntimeRegistration({
      agent,
      pluginKey: source.latest().pluginKey,
      get displayName() {
        return name()
      },
      clearProgram: async ({ env, cwd }) => {
        const { approved, program } = await clearStart()
        let version: string | null = null
        const onSupported = (found: string) => (version = found)
        const refusal = await checkDurable(approved, { env, cwd, onSupported })
        if (refusal) {
          throw declaredLaunchRefusalError(name(), refusal)
        }
        const { args } = approved.harness
        return { path: program, args, version, start: startUnder(approved) }
      }
    })
    return { ...durable, presentation, declaredLaunchCheck }
  }

  const profile: PiRpcAgentProfile = {
    agent,
    get displayName() {
      return name()
    },
    resolveCommand: () => clearProgram(source.approved()).program,
    get extraArgs() {
      return runs().args
    },
    get versionArgs() {
      return runs().version.args
    },
    pinStart,
    harnessExtension: {
      approved: () => source.approved()?.extension ?? null,
      read: ({ entry }) => readPluginExtensionFile(current().rootDir, entry),
      onChanged: source.onChanged
    },
    checkVersion: (output) => {
      const { label, supported } = current().harness.version
      const found = readDeclaredAgentVersion(output, label)
      return {
        supported: found !== null && satisfiesDeclaredVersionRange(found, supported),
        found
      }
    },
    supportsSkillFlag: (output) => {
      const pi = readDeclaredAgentVersion(output, 'Pi ')
      return pi !== null && isStableCliVersionFrom(pi, PI_SKILL_FLAG_FIRST_VERSION)
    }
  }
  const piRpc = createPiRpcRegistration(profile)
  // The driver names its program synchronously, right after it reads the environment: for a
  // chat's start and for a model listing alike.
  const clearedEnvironment = <Context extends StructuredAgentModelCatalogContext>(
    context: Context
  ): Context => ({
    ...context,
    environment: {
      ...context.environment,
      resolveAgentEnvironment: async (id: string) => {
        const env = await context.environment.resolveAgentEnvironment(id)
        await clearStart()
        return env
      }
    }
  })
  return {
    ...piRpc,
    createAdapter: (context) => piRpc.createAdapter(clearedEnvironment(context)),
    modelCatalog: (context) => piRpc.modelCatalog(clearedEnvironment(context)),
    presentation,
    declaredLaunchCheck,
    // Built-in Pi imports terminal sessions, so one never appears under two agents.
    transcriptImport: null,
    sessionHistory: pluginAgentSessionHistory('pi-rpc', () => [basename(current().harness.command)])
  }
}

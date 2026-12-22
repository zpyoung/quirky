import { homedir } from 'node:os'
import { requireLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { parsePiModels } from '../../shared/commit-message-model-parsers'
import type { resolveCliCommand } from '../../shared/node-cli-command-resolution'
import type { probeAgentCliVersion } from '../agent-cli-version-probe'
import type {
  AgentModelCatalogProbe,
  AgentModelCatalogSuccess
} from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { runAgentModelCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { AgentModelCatalogUnavailableError } from '../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import type { StructuredAgentCommandSettings } from '../native-chat/structured-agent-command-resolution'
import { buildPiRpcLaunch, piRpcSessionlessEnvironment } from './rpc-launch'
import { probePiRpcRelease, resolvePiRpcInvocation } from './rpc-launch-resolution'
import { builtInPiRpcProfile, type PiRpcAgentProfile } from './rpc-agent-profile'
import { PI_UNMAPPED_THINKING_LEVELS } from './rpc-options'

export type PiModelCatalogProbeDeps = {
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>
  /** Rereads that environment when Pi is not found in it; absent never retries. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  resolveCommand?: typeof resolveCliCommand
  /** A plugin agent's profile; absent, built-in Pi. */
  profile?: PiRpcAgentProfile
  /** Test seams; production runs the shared supervised listing. */
  probeVersion?: typeof probeAgentCliVersion
  runListing?: typeof runAgentModelCatalogListing
  homePath?: string
}

/** Pi's table names each model and whether it reasons; its live thinking menu is model-specific,
 *  so a reasoning model lists the levels every map keeps and names no default. */
export function piModelCatalogFromListing(stdout: string): AgentModelCatalogSuccess['models'] {
  return parsePiModels(stdout).map((model) => ({
    id: model.id,
    label: model.label,
    isDefault: false,
    efforts: model.thinkingLevels
      ? PI_UNMAPPED_THINKING_LEVELS.map((level) => ({ value: level, label: level }))
      : []
  }))
}

/** Where the model table's header begins; the end of `stdout` when it printed no table. */
function tableStart(stdout: string): number {
  const header = /^provider[ \t]+model[ \t]/m.exec(stdout)
  return header ? header.index : stdout.length
}

/** Lists an agent's models with `--list-models`, under the binary and environment its chats run. */
export function createPiModelCatalogProbe(deps: PiModelCatalogProbeDeps): AgentModelCatalogProbe {
  return async (accountHome, options): Promise<AgentModelCatalogSuccess> => {
    const cwd = deps.homePath ?? homedir()
    const profile =
      deps.profile ?? builtInPiRpcProfile(deps.resolveCommandSettings?.(), deps.resolveCommand)
    const { env, command } = await resolvePiRpcInvocation({
      accountDir: requireLegacyAgentSessionAccountHome(accountHome).path,
      resolveEnvironment: deps.resolveEnvironment,
      profile,
      refreshEnvironmentAfterMiss: deps.refreshEnvironmentAfterMiss,
      resolveWorkingDirectory: () => cwd
    })
    const name = profile.agent === 'pi' ? 'pi' : profile.displayName
    if (!(await probePiRpcRelease({ command, cwd, env }, profile, deps)).supported) {
      throw new Error(`${name} at ${command} does not run structured chats`)
    }
    // The chat launch's own env rules; only the arguments differ.
    const launch = buildPiRpcLaunch({
      command,
      cwd,
      ...piRpcSessionlessEnvironment(env),
      fullAccess: true,
      displayName: profile.displayName
    })
    const args = [...profile.extraArgs, '--list-models']
    const run = () =>
      (deps.runListing ?? runAgentModelCatalogListing)(
        { ...launch, args },
        { site: 'pi-model-catalog-probe', signal: options?.signal }
      )
    const start = profile.pinStart?.()
    const stdout = start ? await start(command, run) : await run()
    // Signed out, the program prints sentences, which the table reader would take for rows.
    const table = deps.profile ? stdout.slice(tableStart(stdout)) : stdout
    const models = piModelCatalogFromListing(table)
    if (models.length === 0) {
      // A plugin agent lists only signed-in providers, so the picker says how to sign in.
      if (deps.profile) {
        throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
      }
      throw new Error(`${name} listed no models`)
    }
    return { models, origin: 'probe' }
  }
}

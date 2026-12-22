import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { recordedOutcome } from '../recorded-sender'

const WORKSPACE = 'workspace-1'

/** Structured agent chat: a create that may have committed must stay `unknown`, not `failed`. */
export function structuredAgentLaunchMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'agentSession.structured-launch': ({ client }) => {
      const create = modules.load<
        typeof import('../../../session/mobile-structured-agent-session-launch')
      >(
        'mobile/src/session/mobile-structured-agent-session-launch.ts'
      ).createMobileStructuredAgentSession
      return recordedOutcome('launched', 'unlaunched', (args, name) =>
        create(client, WORKSPACE, name === 'codex' ? 'codex' : 'claude')
      )
    }
  }
}

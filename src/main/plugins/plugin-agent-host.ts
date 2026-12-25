// Runs a host's approved plugin agents, on the desktop and in quirkyd alike.

import { pluginPiRpcRuntimeRegistration } from '../pi/rpc-runtime-registration'
import { installPluginAgentDriverSource } from '../runtime/rpc/methods/structured-agent-session-policy'
import { structuredAgentDriver } from '../runtime/structured-agent-roster'
import { onPluginAgentDisposal } from './plugin-agent-disposal'
import {
  installPluginAgentRegistration,
  type PluginAgentRegistration
} from './plugin-agent-registration'
import { pluginHarnessCapabilities } from './plugin-harness-capabilities'
import type { PluginService } from './plugin-service'

/**
 * Keeps the chat agents equal to `plugins`' approved ones until that service is disposed. Chats of
 * an agent that has not joined yet stay readable, and become usable when it does.
 */
export function installPluginAgentHost(
  plugins: Pick<PluginService, 'approvals' | 'onChanged'> &
    Parameters<typeof pluginHarnessCapabilities>[0]
): PluginAgentRegistration {
  installPluginAgentDriverSource((agent) => structuredAgentDriver(agent) ?? undefined)
  const capabilities = { plugins: pluginHarnessCapabilities(plugins) }
  const registration = installPluginAgentRegistration({
    approvals: plugins.approvals,
    createPiRpcRegistration: (profile) => pluginPiRpcRuntimeRegistration(profile, capabilities)
  })
  // Approvals stay quiet about a plugin change that leaves what is approved alone.
  const unsubscribe = plugins.onChanged(() => void registration.reconcile())
  const dispose = () => {
    unsubscribe()
    registration.dispose()
  }
  onPluginAgentDisposal(plugins, dispose)
  return { reconcile: registration.reconcile, dispose }
}

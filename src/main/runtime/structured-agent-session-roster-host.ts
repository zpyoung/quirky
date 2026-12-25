// The installed session host's side of the roster: each agent's adapter is built here, entered in
// the registry the host reads, and closed before it leaves.

import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { PLUGIN_AGENT_DRIVERS } from '../../shared/plugins/plugin-agent-manifest'
import { isPluginAgentId } from '../../shared/plugins/plugin-agent-id'
import { bindAtRestCommandContexts } from '../native-chat/agent-session-wire/at-rest-command-context'
import type { StructuredAgentRegistry } from '../native-chat/agent-session-wire/structured-agent-registry'
import { stopAgentSessionProviderRoot } from '../native-chat/agent-session-wire/structured-agent-session-provider-exit-proof'
import { stopStructuredAgentChats } from './structured-agent-chat-stop'
import {
  structuredAgentDisplayName,
  type StructuredAgentRosterHost
} from './structured-agent-roster'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter
} from './structured-agent-runtime-registration-types'

export type StructuredAgentSessionRosterHost = StructuredAgentRosterHost & {
  closeAll(): Promise<void>
  drainObservedExits(): Promise<void>
  /** Retires every adapter's at-rest command reads. */
  stopAtRestCommands(): void
}

/** A Pi RPC adapter keeps a closed chat and reports its clean exit again here. A plugin agent's
 *  removal and teardown need only the exit, as a chat's own close does. */
async function closeAdapter(agent: string, adapter: StructuredAgentRuntimeAdapter): Promise<void> {
  if (!isPluginAgentId(agent)) {
    return adapter.closeAll()
  }
  await stopAgentSessionProviderRoot(
    async () => {
      await adapter.closeAll()
      return true
    },
    (error) => console.warn(`[plugin-agents] ${agent} exited before its close finished`, error)
  )
}

export function createStructuredAgentSessionRosterHost(input: {
  context: StructuredAgentAdapterContext
  agents: StructuredAgentRegistry
  listRecords: () => readonly AgentSessionRecord[]
}): StructuredAgentSessionRosterHost {
  const mounted = new Map<
    string,
    { adapter: StructuredAgentRuntimeAdapter; stopCommands: () => void }
  >()
  return {
    mount({ definition, createAdapter }) {
      const adapter = createAdapter(input.context)
      input.agents.add({ definition, adapter })
      mounted.set(definition.agent, {
        adapter,
        stopCommands: bindAtRestCommandContexts([adapter.atRestCommands])
      })
    },
    async unmount(agent) {
      const entry = mounted.get(agent)
      if (!entry) {
        return
      }
      await stopStructuredAgentChats(agent, structuredAgentDisplayName(agent) ?? agent)
      // While still registered, so a host teardown running now closes it too.
      await closeAdapter(agent, entry.adapter)
      input.agents.remove(agent)
      mounted.delete(agent)
      entry.stopCommands()
    },
    storedAgents: () => [...new Set(input.listRecords().map(({ provider }) => provider))],
    storedDriver(agent) {
      const transport = input
        .listRecords()
        .find((record) => record.provider === agent)
        ?.providerHandleChain.at(-1)?.handle.transport
      return transport === 'jsonl-rpc'
        ? 'pi-rpc'
        : (PLUGIN_AGENT_DRIVERS.find((driver) => driver === transport) ?? null)
    },
    async closeAll() {
      await Promise.all([...mounted].map(([agent, { adapter }]) => closeAdapter(agent, adapter)))
    },
    async drainObservedExits() {
      await Promise.all(
        [...mounted.values()].map(
          ({ adapter }) => adapter.drainObservedExits?.() ?? Promise.resolve()
        )
      )
    },
    stopAtRestCommands() {
      mounted.forEach(({ stopCommands }) => stopCommands())
    }
  }
}

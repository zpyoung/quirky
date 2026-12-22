import { useCallback, useEffect, useState } from 'react'
import {
  decodeAgentSessionAvailabilityFrame,
  type AgentSessionAgentAvailability
} from '../../../src/shared/agent-session-agent-availability'
import { decodeAgentSessionAgentsResult } from '../../../src/shared/agent-session-registered-agents'
import type { AgentSessionModelCatalogResult } from '../../../src/shared/agent-session-wire'
import type { RpcClient } from '../transport/rpc-client'
import { optionalSettingsRead } from '../transport/settings-read-operations'
import type {
  MobileHarnessRosterEntry,
  MobileHarnessRosterState
} from './mobile-native-chat-harness-switch'
import { callAgentSession } from './mobile-structured-agent-session-rpc'
import { readNativeChatProviders } from './mobile-new-tab-agent-options'

const AVAILABILITY_WAIT_MS = 4_000
const SETTINGS_WAIT_MS = 4_000

/** The host's Chat engines choices; a host that does not answer switches nothing off. */
async function readSwitchedOffEngines(
  client: RpcClient
): Promise<Partial<Record<string, boolean>>> {
  const reply = await optionalSettingsRead
    .request(client, undefined, { timeoutMs: SETTINGS_WAIT_MS })
    .catch(() => null)
  const result = reply ? optionalSettingsRead.interpret(reply) : null
  const settings: unknown = result?.accepted ? result.value : null
  return readNativeChatProviders(
    typeof settings === 'object' && settings !== null && 'nativeChatProviders' in settings
      ? settings.nativeChatProviders
      : null
  )
}

/** One availability snapshot, or null from a host that publishes none or never answers. */
function readAvailabilityOnce(
  client: RpcClient
): Promise<ReadonlyMap<string, AgentSessionAgentAvailability> | null> {
  return new Promise((resolve) => {
    let settled = false
    let dispose = (): void => {}
    const timer = setTimeout(() => settle(null), AVAILABILITY_WAIT_MS)
    function settle(value: ReadonlyMap<string, AgentSessionAgentAvailability> | null): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      dispose()
      resolve(value)
    }
    dispose = client.subscribe('agentSession.subscribeAvailability', {}, (frame) => {
      const decoded = decodeAgentSessionAvailabilityFrame(frame)
      if (decoded) {
        settle(decoded)
      } else if (typeof frame === 'object' && frame !== null && 'error' in frame) {
        settle(null)
      }
    })
    if (settled) {
      dispose()
    }
  })
}

async function readDefaultModelLabel(
  client: RpcClient,
  agent: string,
  sessionId: string
): Promise<string | null> {
  try {
    const catalog = await callAgentSession<AgentSessionModelCatalogResult>(
      client,
      'agentSession.modelCatalog',
      { agent, sessionId }
    )
    return catalog.origin === 'unknown'
      ? null
      : (catalog.models.find((model) => model.isDefault)?.label ?? null)
  } catch {
    return null
  }
}

async function loadRoster(
  client: RpcClient,
  sessionId: string
): Promise<MobileHarnessRosterEntry[]> {
  const registered = decodeAgentSessionAgentsResult(
    await callAgentSession<unknown>(client, 'agentSession.agents', {})
  )
  if (!registered) {
    throw new Error('agent_list_unreadable')
  }
  const [availability, switchedOff, defaults] = await Promise.all([
    readAvailabilityOnce(client).catch(() => null),
    readSwitchedOffEngines(client),
    Promise.all(registered.map((row) => readDefaultModelLabel(client, row.agent, sessionId)))
  ])
  return registered.map((row, index) => ({
    agent: row.agent,
    ...(row.displayName ? { displayName: row.displayName } : {}),
    availability: availability?.get(row.agent) ?? null,
    defaultModelLabel: defaults[index] ?? null,
    lastUsedModelLabel: null,
    switchedOffInChat: switchedOff[row.agent] === false
  }))
}

/**
 * The harnesses this chat's host lists, read each time the sheet opens its harness page. A phone with no
 * answer shows a failed roster rather than guessing which agents the host can run.
 */
export function useMobileHarnessSwitchRoster(args: {
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  /** The host's roster changes so far; each one reads an opened list again. */
  rosterChanges?: number
}): { roster: MobileHarnessRosterState; load: () => void } {
  const { client, sessionId, enabled, rosterChanges = 0 } = args
  const [requests, setRequests] = useState(0)
  const [roster, setRoster] = useState<{
    client: RpcClient
    sessionId: string
    state: MobileHarnessRosterState
  } | null>(null)
  useEffect(() => {
    if (requests === 0 || !enabled || !client || !sessionId) {
      return
    }
    let stale = false
    void loadRoster(client, sessionId).then(
      (entries) => {
        if (!stale) {
          setRoster({ client, sessionId, state: { status: 'ready', entries } })
        }
      },
      () => {
        if (!stale) {
          setRoster({ client, sessionId, state: { status: 'failed' } })
        }
      }
    )
    return () => {
      stale = true
    }
  }, [client, enabled, requests, rosterChanges, sessionId])
  const load = useCallback(() => setRequests((count) => count + 1), [])
  return {
    roster:
      roster && roster.client === client && roster.sessionId === sessionId
        ? roster.state
        : { status: 'loading' },
    load
  }
}

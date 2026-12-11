import { readInjectedAgentSessionId } from '../shared/agent-session-caller-env'
import { QUIRKY_SESSION_ADDRESS_PREFIX } from '../shared/quirky-session-address-prefix'
import type { OrchestrationPartyLocationResult } from '../shared/orchestration-caller-status'
import type {
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '../shared/runtime-terminal-contracts'
import { readRuntimeSourceStamp } from '../shared/runtime-source-env'
import { isSameUserDataPath } from '../shared/serve-user-data-path'
import { getCallerExecutionHostId } from './caller-host-worktree-selection'
import { RuntimeClientError, type RuntimeClient } from './runtime-client'
import { resolveCliStatusCaller } from './runtime/status-caller'

const unavailableCallerCodes = new Set([
  'method_not_found',
  'terminal_not_found',
  'terminal_handle_stale',
  'terminal_gone',
  'terminal_unsupported_for_agent_session',
  'session_caller_unknown',
  'session_caller_not_live'
])

export async function resolveNativeChatCallerWorkspace(
  client: RuntimeClient
): Promise<string | undefined> {
  const profile = readRuntimeSourceStamp(process.env)?.profilePath
  if (client.isRemote || (profile && !isSameUserDataPath(profile, client.userDataPath))) {
    return undefined
  }
  const caller = await resolveCliStatusCaller(client)
  if (!caller?.live || !('quirkySessionId' in caller)) {
    return undefined
  }
  if (caller.workspaceId) {
    return caller.workspaceId
  }
  // A previous host authenticates the caller but only reports location on the address read.
  try {
    const { result } = await client.call<OrchestrationPartyLocationResult>(
      'orchestration.partyLocation',
      {
        address: caller.quirkySessionId
      }
    )
    return result.location?.kind === 'chat' ? result.location.worktreeId : undefined
  } catch (error) {
    if (error instanceof RuntimeClientError && unavailableCallerCodes.has(error.code)) {
      return undefined
    }
    throw error
  }
}

export async function resolveLiveCallerWorkspace(client: RuntimeClient) {
  const profile = readRuntimeSourceStamp(process.env)?.profilePath
  if (client.isRemote || (profile && !isSameUserDataPath(profile, client.userDataPath))) {
    return undefined
  }
  const lookup = async <T>(method: string, params: object): Promise<T | undefined> => {
    try {
      return (await client.call<T>(method, params)).result
    } catch (error) {
      if (
        error instanceof RuntimeClientError &&
        (unavailableCallerCodes.has(error.code) || unavailableCallerCodes.has(error.message))
      ) {
        return undefined
      }
      throw error
    }
  }
  const sessionId = readInjectedAgentSessionId()
  if (sessionId) {
    const address = `${QUIRKY_SESSION_ADDRESS_PREFIX}${sessionId}`
    const response = await lookup<OrchestrationPartyLocationResult>('orchestration.partyLocation', {
      address
    })
    if (response?.location?.kind === 'chat') {
      return {
        worktreeId: response.location.worktreeId,
        hostId: getCallerExecutionHostId(),
        kind: 'session' as const,
        handle: address
      }
    }
  }
  const handle = process.env.QUIRKY_TERMINAL_HANDLE?.trim()
  const paneKey = process.env.QUIRKY_PANE_KEY?.trim()
  const shown = handle
    ? (await lookup<{ terminal: RuntimeTerminalShow }>('terminal.show', { terminal: handle }))
        ?.terminal
    : undefined
  const terminal =
    shown?.worktreeId && shown.connected !== false
      ? shown
      : paneKey
        ? (
            await lookup<{ terminal: RuntimeTerminalResolvePane }>('terminal.resolvePane', {
              paneKey
            })
          )?.terminal
        : undefined
  if (terminal?.worktreeId && terminal.connected !== false) {
    return {
      worktreeId: terminal.worktreeId,
      hostId: terminal.executionHostId ?? getCallerExecutionHostId(),
      kind: 'terminal' as const,
      handle: terminal.handle ?? handle
    }
  }
  return undefined
}

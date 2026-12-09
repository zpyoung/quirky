import type { RuntimeMobileSessionTabsResult } from '../shared/runtime-types'
import { RuntimeClientError, type RuntimeClient } from './runtime-client'
import { QUIRKY_SESSION_ADDRESS_PREFIX } from '../shared/quirky-session-address-prefix'

export function readCopiedTabField(value: string, field: string): string | undefined {
  const lines = value.trim().split(/\r?\n/)
  if (!lines[0]?.startsWith('quirkyTabId: ')) {
    return undefined
  }
  const prefix = `${field}: `
  return (
    lines
      .find((line) => line.startsWith(prefix))
      ?.slice(prefix.length)
      .trim() || undefined
  )
}

export async function resolveCopiedTerminalReference(
  client: RuntimeClient,
  value: string
): Promise<string> {
  const id = readCopiedTabField(value, 'terminalTabId') ?? readCopiedTabField(value, 'quirkyTabId')
  if (!id) {
    return value
  }
  let snapshots: RuntimeMobileSessionTabsResult[]
  try {
    const response = await client.call<{ snapshots: RuntimeMobileSessionTabsResult[] }>(
      'session.tabs.listAll'
    )
    snapshots = response.result.snapshots
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      return value
    }
    throw error
  }
  const handles = new Set<string>()
  for (const snapshot of snapshots) {
    for (const tab of snapshot.tabs) {
      if (tab.type === 'terminal' && (tab.id === id || tab.parentTabId === id) && tab.terminal) {
        handles.add(tab.terminal)
      }
    }
  }
  if (handles.size === 1) {
    return [...handles][0]
  }
  throw new RuntimeClientError(
    'invalid_argument',
    handles.size
      ? `Tab ${id} has multiple live panes. Pass a terminal handle instead.`
      : `Tab ${id} has no live terminal.`,
    { nextSteps: [...handles].map((handle) => `Use terminal handle ${handle}`) }
  )
}

export async function resolveCopiedRecipient(
  client: RuntimeClient,
  value: string
): Promise<string> {
  const sessionId = readCopiedTabField(value, 'quirkySessionId')
  return sessionId
    ? `${QUIRKY_SESSION_ADDRESS_PREFIX}${sessionId}`
    : resolveCopiedTerminalReference(client, value)
}

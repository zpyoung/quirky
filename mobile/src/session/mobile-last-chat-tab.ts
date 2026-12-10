import { z } from 'zod'
import { isStructuredAgentId } from '../../../src/shared/agent-session-provider-handle'
import { deviceRowKey } from '../device-store/device-rows'
import { readScreenSnapshot } from '../cache/screen-snapshot'
import type { MobileSessionTab } from './mobile-session-route-types'

const storedTabSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  sessionId: z.string().min(1),
  agent: z.string()
})

export function lastChatTabKey(worktreeId: string): string {
  return deviceRowKey('last-chat-tab-v1', worktreeId)
}

export async function readLastChatTab(
  hostId: string,
  worktreeId: string
): Promise<MobileSessionTab | null> {
  const snapshot = await readScreenSnapshot(hostId, lastChatTabKey(worktreeId))
  const tab = storedTabSchema.safeParse(snapshot?.data)
  return tab.success && isStructuredAgentId(tab.data.agent)
    ? { ...tab.data, agent: tab.data.agent, type: 'agent-session', isActive: true }
    : null
}

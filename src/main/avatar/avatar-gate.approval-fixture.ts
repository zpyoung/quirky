import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { BILLING_WORKTREE, type GateHarness } from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

export const CHAT_SESSION = 'chat-billing'
export const REQUEST_ID = 'req-1'

export type ApprovalWorld = {
  /** The pending request the fake host lists; change it to change what the host reads. */
  request: { itemId: string; revision: number; body: Record<string, unknown> }
  /** The chat's pending requests as the host lists them, or null when the read fails. */
  listed: boolean
  fence: number
}

/**
 * A chat running in the billing worktree with one tool request waiting. The host answers
 * `currentRequests` the way it does: a restart piece for an unknown version, then the rows.
 */
export function chatWithToolRequest(
  harness: GateHarness,
  tool: { title?: string; detail: string | null },
  worktreePath = '/work/billing'
): ApprovalWorld {
  const world: ApprovalWorld = {
    listed: true,
    fence: 7,
    request: {
      itemId: REQUEST_ID,
      revision: 2,
      body: {
        kind: 'approval',
        title: tool.title ?? 'Allow Bash?',
        detail: tool.detail,
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ],
        resolution: { state: 'pending' }
      }
    }
  }
  const paneKey = structuredAgentSessionPaneKey(
    structuredAgentSessionTabId(CHAT_SESSION),
    CHAT_SESSION
  )
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
    worktrees: [
      {
        worktreeId: BILLING_WORKTREE,
        path: worktreePath,
        agents: [{ paneKey }],
        linkedPR: null
      }
    ]
  }))
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agentSession.currentRequests', (params) => {
    if (!world.listed) {
      throw new Error('host cannot read requests')
    }
    const marker = { version: 'v1' }
    const version =
      typeof params === 'object' && params !== null && 'version' in params
        ? params.version
        : undefined
    return version === 'v1'
      ? { marker, json: JSON.stringify([world.request]), nextCursor: null }
      : { marker, json: '', nextCursor: 0, restart: true }
  })
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agentSession.history', () => ({
    page: { epoch: 'e1', fence: world.fence, items: [] }
  }))
  return world
}

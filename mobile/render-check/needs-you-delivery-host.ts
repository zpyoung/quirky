import type { InboxItem } from '../../src/shared/avatar/avatar-types'
import { NEEDS_YOU_CAPABILITY } from '../../src/shared/avatar/avatar-capability'
import type { RpcClient } from '../src/transport/rpc-client'
import type { ConnectionState, RpcResponse } from '../src/transport/types'

const NOW = Date.now()
const MINUTE = 60_000

function item(
  id: string,
  age: number,
  fields: Pick<InboxItem, 'kind' | 'originalText'> & Partial<InboxItem>
): InboxItem {
  return {
    id,
    hostId: 'local',
    remoteItemId: null,
    source: { kind: 'plugin-choice', id },
    floor: null,
    blocked: false,
    informational: false,
    holdKey: id,
    directNotice: null,
    origin: {
      projectLabel: 'digest',
      workspaceLabel: 'Workstreams',
      workspaceKind: 'folder-workspace',
      worktreeId: null,
      paneKey: null,
      workstreamId: null,
      workstreamLabel: null,
      loopLabel: null,
      agentLabel: null
    },
    summary: null,
    deadlineAt: NOW + 60 * MINUTE,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: NOW - age * MINUTE,
    updatedAt: NOW,
    ...fields
  }
}

const IRREVERSIBLE = item('itm_merge', 30, {
  kind: 'workstream-decision',
  floor: 'irreversible',
  originalText: 'Merge both pull requests?',
  context: 'The service merges first, then the web app. A merge is not undone for you.',
  answerOptions: [
    { id: 'merge', label: 'Merge' },
    { id: 'wait', label: 'Wait' }
  ]
})

const DISCOVERY = item('itm_discovery', 20, {
  kind: 'workstream-decision',
  originalText: 'Discovery is waiting for your approval',
  context: 'logic.md keeps one goal per week and shows it at the top of each day.',
  answerOptions: [
    { id: 'approve', label: 'Approve' },
    { id: 'reject', label: 'Reject' }
  ]
})

const DIGEST = item('itm_digest', 10, {
  kind: 'workstream-decision',
  originalText: 'Restart the digest after the merge?',
  context: 'The digest service is idle until Monday.',
  answerOptions: [
    { id: 'ship', label: 'Restart it' },
    { id: 'hold', label: 'Leave it' }
  ]
})

function answeredBy(open: InboxItem, surface: 'phone' | 'desktop', answerLabel: string) {
  return {
    ...open,
    state: 'resolved' as const,
    resolution: { by: 'you' as const, surface, answerLabel, at: Date.now() },
    answerDelivery: 'pending' as const
  }
}

function client(
  state: ConnectionState,
  capabilities: string[],
  items: readonly InboxItem[]
): RpcClient {
  let emit: (frame: unknown) => void = () => {}
  let sequence = 0
  const send = (changed: unknown): void =>
    emit({ type: 'item', item: changed, cursor: `c${++sequence}` })
  const answer = (params: unknown): RpcResponse => {
    const itemId =
      typeof params === 'object' && params !== null ? Reflect.get(params, 'itemId') : null
    if (itemId === DISCOVERY.id) {
      const answered = answeredBy(DISCOVERY, 'phone', 'Approve')
      send(answered)
      return { id: 'needsYou.answer', ok: true, result: { item: answered } }
    }
    // the desktop got there first
    const answered = answeredBy(DIGEST, 'desktop', 'Restart it')
    send(answered)
    return {
      id: 'needsYou.answer',
      ok: false,
      error: {
        code: 'item_already_resolved',
        message: 'Already answered.',
        data: { reason: 'item_already_resolved', item: answered }
      }
    }
  }
  return {
    sendRequest: async (method: string, params?: unknown): Promise<RpcResponse> => {
      switch (method) {
        case 'status.get':
          return { id: method, ok: true, result: { capabilities, appVersion: '2026.11.2' } }
        case 'needsYou.snapshot':
          return { id: method, ok: true, result: { items, hostLabel: 'build-box' } }
        case 'needsYou.answer':
          return answer(params)
        default:
          return {
            id: method,
            ok: false,
            error: { code: 'not_found', message: `${method} is not part of this check` }
          }
      }
    },
    subscribe: (_method, _params, onData) => {
      emit = onData
      setTimeout(() => {
        for (const open of items) {
          send(open)
        }
        emit({ type: 'ready', cursor: `c${sequence}` })
      }, 0)
      return () => {}
    },
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

/** A host with three decisions, one too old to keep a ledger, and one out of reach. */
export function createNeedsYouDeliveryHosts(): { id: string; name: string; client: RpcClient }[] {
  return [
    {
      id: 'render-check-ledger',
      name: 'build-box',
      client: client('connected', [NEEDS_YOU_CAPABILITY], [IRREVERSIBLE, DISCOVERY, DIGEST])
    },
    { id: 'render-check-older', name: 'ovh-1', client: client('connected', [], []) },
    { id: 'render-check-away', name: 'laptop', client: client('disconnected', [], []) }
  ]
}

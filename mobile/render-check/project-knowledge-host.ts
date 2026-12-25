import type {
  KnowledgeChangeResult,
  KnowledgeEntryView,
  ProjectKnowledgeInspection
} from '../../src/shared/project-knowledge/project-knowledge'
import {
  AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
  AGENT_SESSION_KNOWLEDGE_METHOD
} from '../../src/shared/rpc-contract/structured-agent-session-knowledge-params'
import type { RpcClient } from '../src/transport/rpc-client'
import type { RpcResponse } from '../src/transport/types'

const AT = Date.UTC(2026, 0, 2)

const entry = (
  id: string,
  text: string,
  more: Partial<KnowledgeEntryView>
): KnowledgeEntryView => ({
  id,
  revision: 1,
  kind: 'failure-mode',
  text,
  scope: { paths: ['src/retry.ts'], symbols: [] },
  confidence: 'medium',
  status: 'active',
  basis: 'approved',
  origin: { by: 'agent', at: AT, sessionId: 'chat-0', sameWorkspace: true },
  conditions: [],
  holds: [],
  use: 'sent-next',
  matched: [],
  sent: null,
  ...more
})

const OLD = entry('kn_old', 'Imports retry without a limit.', { sent: 1, matched: ['retry.ts'] })
const PROPOSED = entry('kn_proposed', 'Imports stop after three tries.', {
  status: 'provisional',
  basis: null,
  use: 'waiting',
  supersedes: OLD.id
})
const HELD = entry('kn_held', 'retryImport never throws.', {
  use: 'held',
  holds: [
    { reason: 'symbol-gone', path: 'src/retry.ts', symbol: 'retryImport' },
    { reason: 'conflicts', where: 'AGENTS.md', quote: 'let errors through' }
  ]
})
const NO_ROOM = entry('kn_no-room', 'Every importer logs how long it ran.', {
  kind: 'pattern',
  use: 'over-budget'
})

const inspection = (
  entries: KnowledgeEntryView[],
  standing: ProjectKnowledgeInspection['standing'] = { state: 'on' }
): ProjectKnowledgeInspection => ({
  project: { kind: 'project', name: 'Importer' },
  standing,
  pinnedContext: { state: 'on' },
  entries
})
/** Once the proposal is approved, the entry it replaces goes out of force. */
const AFTER_APPROVAL = inspection([
  { ...PROPOSED, revision: 2, status: 'active', basis: 'approved', use: 'sent-next' },
  { ...OLD, revision: 2, status: 'superseded', use: 'superseded', supersededBy: PROPOSED.id },
  HELD,
  NO_ROOM
])

function client(before: ProjectKnowledgeInspection): RpcClient {
  const answer = (method: string, params: unknown): RpcResponse => {
    if (method === AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD) {
      const result: KnowledgeChangeResult = { ok: true, knowledge: AFTER_APPROVAL }
      return { id: method, ok: true, result }
    }
    if (method === AGENT_SESSION_KNOWLEDGE_METHOD) {
      const id =
        typeof params === 'object' && params !== null ? Reflect.get(params, 'historyOf') : undefined
      const history = { id, events: [{ at: AT, by: 'agent', what: 'proposed', revision: 1 }] }
      return { id: method, ok: true, result: id ? { ...before, history } : before }
    }
    const message = `${method} is not part of this check`
    return { id: method, ok: false, error: { code: 'not_found', message } }
  }
  return {
    sendRequest: async (method: string, params?: unknown) => answer(method, params),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

/** Chats of a project with something to decide, of one whose module is off again, and of one where
 *  nobody turned it on, whose chat has no row. */
export function createProjectKnowledgeSources(): { client: RpcClient; sessionId: string }[] {
  const off = { state: 'off', reason: 'turned-off' } as const
  return [
    { client: client(inspection([PROPOSED, OLD, HELD, NO_ROOM])), sessionId: 'chat-on' },
    {
      client: client(inspection([{ ...OLD, use: 'off', sent: null }], off)),
      sessionId: 'chat-off'
    },
    { client: client(inspection([], off)), sessionId: 'chat-unused' }
  ]
}

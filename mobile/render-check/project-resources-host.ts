import { z } from 'zod'
import type { RpcClient } from '../src/transport/rpc-client'
import type { RpcResponse } from '../src/transport/types'

const PAGE = 2
const requestSchema = z.object({
  name: z.enum(['resources.summaries', 'resources.detail']),
  input: z.object({
    query: z.string().default(''),
    cursor: z.string().default('0'),
    id: z.string().optional()
  })
})

const RESOURCES = [
  {
    id: 'res_plan',
    title: 'The plan',
    source: { kind: 'project-path', item: 'file' },
    shelf: 'documentation',
    health: { state: 'changed', checkedAt: null },
    opens: 'desktop',
    text: 'Read before changing CI'
  },
  {
    id: 'res_guide',
    title: 'Runner guide',
    source: { kind: 'link' },
    shelf: null,
    health: { state: 'unknown', checkedAt: null },
    opens: 'web',
    text: null
  },
  {
    id: 'res_budget',
    title: 'Budget',
    source: { kind: 'external-item', item: 'folder' },
    shelf: null,
    health: { state: 'missing', checkedAt: null },
    opens: 'desktop',
    text: null
  }
]
const USES = [{ kind: 'collection', name: 'Costs', purpose: 'Why costs rose' }]

function answer(params: unknown): unknown {
  const { name, input } = requestSchema.parse(params)
  if (name === 'resources.detail') {
    const found = RESOURCES.find(({ id }) => id === input.id)
    return (
      found && {
        ...found,
        url: found.opens === 'web' ? 'https://example.com/runner-guide' : null,
        note: null,
        uses: USES,
        useCount: USES.length,
        nextCursor: null
      }
    )
  }
  const matches = RESOURCES.filter(({ title }) =>
    title.toLowerCase().includes(input.query.toLowerCase())
  )
  const from = Number(input.cursor)
  return {
    project: 'Release app',
    note: { lastOutcome: 'CI is green again.', nextStep: 'Move the runners.', editedAt: 1 },
    items: matches.slice(from, from + PAGE).map(({ text, ...summary }) => ({
      ...summary,
      excerpt: text,
      uses: USES,
      useCount: USES.length
    })),
    total: matches.length,
    nextCursor: from + PAGE < matches.length ? String(from + PAGE) : null
  }
}

/** A host with three resources, that answers the two reads until the phone's grant ends. */
export function createProjectResourcesRenderHost(isShared: () => boolean): RpcClient {
  return {
    sendRequest: async (method: string, params?: unknown): Promise<RpcResponse> =>
      method === 'plugins.readProvider' && isShared()
        ? {
            id: method,
            ok: true,
            result: { available: true, result: { ok: true, value: answer(params) } }
          }
        : { id: method, ok: false, error: { code: 'scope_denied', message: 'scope_denied' } },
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

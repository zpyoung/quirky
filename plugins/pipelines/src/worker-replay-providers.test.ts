import { describe, expect, it } from 'vitest'
import type { Context, Registry } from '@quirky/plugin-sdk'
import type { OpenedPluginContext } from './worker-providers'
import { registerReplayProviders } from './worker-replay-providers'

type Handler = (context: Context, input: unknown) => Promise<unknown>

function evidenceHandler(records: number) {
  const handlers = new Map<string, Handler>()
  const calls = { keys: 0, records: 0 }
  // SAFETY: fakes carry only the fields the evidence handler reads; the real context types the rest.
  const opened = {
    db: { close: () => {} },
    approved: new Set(['project:p1']),
    runs: {
      getRun: () => ({}),
      replay: {
        recordHistorical: () => {},
        ledger: {
          page: () => ({ records: [], cursor: null }),
          records: () => {
            calls.records += 1
            return []
          },
          keys: () => {
            calls.keys += 1
            return new Set(Array.from({ length: records }, (_, index) => `k${index}`))
          }
        }
      }
    }
  } as unknown as OpenedPluginContext
  const registry = {
    command: (name: string, handler: Handler) => {
      handlers.set(name, handler)
    }
  } as unknown as Registry
  registerReplayProviders(registry, {
    openContextDb: async () => opened,
    singleProject: () => 'project:p1',
    syncProjectUsage: async () => {}
  })
  const handler = handlers.get('provide.v2.runs.evidence')
  if (!handler) {
    throw new Error('evidence provider was not registered')
  }
  // SAFETY: the test context carries nothing the handler reads beyond the opened fake.
  const context = {} as unknown as Context
  return { handler, context, calls }
}

describe('provide.v2.runs.evidence correlation bounds', () => {
  it('loads history once inside the bound and answers correlation', async () => {
    const { handler, context, calls } = evidenceHandler(3)
    const result = (await handler(context, {
      runId: 'run-1',
      correlation: true,
      limit: 100
    })) as { correlation?: { attempts: unknown[]; truncated: boolean } }
    expect(calls).toEqual({ keys: 1, records: 1 })
    expect(result.correlation).toEqual({ attempts: [], unreadableKeys: [], truncated: false })
  })

  it('refuses to load an unbounded history and never presents a stale pass as current', async () => {
    const { handler, context, calls } = evidenceHandler(8193)
    const result = (await handler(context, {
      runId: 'run-1',
      correlation: true,
      limit: 100
    })) as { correlation?: { attempts: unknown[]; truncated: boolean } }
    expect(calls.records).toBe(0)
    expect(result.correlation).toEqual({ attempts: [], unreadableKeys: [], truncated: true })
  })

  it('answers exactly as before when correlation is not asked for', async () => {
    const { handler, context, calls } = evidenceHandler(99999)
    const result = (await handler(context, { runId: 'run-1', limit: 100 })) as {
      correlation?: unknown
    }
    expect(calls).toEqual({ keys: 0, records: 0 })
    expect(result.correlation).toBeUndefined()
  })
})

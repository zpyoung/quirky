import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { cancelChatSession } from './needs-you-chat-cancel'

type Row = {
  itemId: string
  revision: number
  body: { kind: string; resolution?: { state: string } }
}

const HISTORY_PARAMS = z.looseObject({
  direction: z.string().optional(),
  cursor: z.looseObject({ sequence: z.number() }).optional()
})

function historyRunner(rows: Row[], pageSize: number) {
  const calls: Record<string, unknown>[] = []
  const run = async (_host: string, method: string, params: unknown): Promise<unknown> => {
    const p = HISTORY_PARAMS.parse(params)
    if (method !== 'agentSession.history') {
      calls.push({ method })
      return { ok: true }
    }
    calls.push({ method, direction: p.direction })
    const end = p.direction === 'tail' ? rows.length : (p.cursor?.sequence ?? 0)
    const start = Math.max(0, end - pageSize)
    return {
      ok: true,
      page: {
        fence: 1,
        epoch: 'e',
        items: rows.slice(start, end),
        hasOlder: start > 0,
        window: { nextCursor: { epoch: 'e', sequence: start } }
      }
    }
  }
  return { run, calls }
}

describe('Needs you chat cancellation', () => {
  const pending: Row = {
    itemId: 'pending',
    revision: 3,
    body: { kind: 'approval', resolution: { state: 'pending' } }
  }
  const filler = Array.from({ length: 450 }, (_, i) => ({
    itemId: `row${i}`,
    revision: 1,
    body: { kind: 'text' }
  }))

  it('pages back past the newest page to find a pending prompt', async () => {
    const { run, calls } = historyRunner([pending, ...filler], 200)
    await cancelChatSession(run, 'local', 's1', {
      itemId: 'pending',
      kind: 'approval',
      epoch: 'e',
      revision: 3
    })
    expect(calls.map((call) => call.direction ?? call.method)).toEqual([
      'tail',
      'before',
      'before',
      'agentSession.cancel'
    ])
  })

  it('writes against the fence of the history result envelope', async () => {
    const { run, calls } = historyRunner(filler, 200)
    await cancelChatSession(run, 'local', 's1')
    expect(calls.map((call) => call.direction ?? call.method)).toEqual([
      'tail',
      'agentSession.cancel'
    ])
  })

  it('refuses a history reset as unreadable', async () => {
    const run = async (): Promise<unknown> => ({ ok: false, reset: 'epoch', page: { fence: 1 } })
    await expect(cancelChatSession(run, 'local', 's1')).rejects.toMatchObject({
      reason: 'chat-unreadable'
    })
  })

  it('does not stop a later revision of the same request', async () => {
    const { run, calls } = historyRunner([{ ...pending, revision: 4 }], 200)
    await expect(
      cancelChatSession(run, 'local', 's1', {
        itemId: pending.itemId,
        kind: 'approval',
        epoch: 'e',
        revision: pending.revision
      })
    ).rejects.toMatchObject({ reason: 'prompt-gone' })
    expect(calls).toEqual([{ method: 'agentSession.history', direction: 'tail' }])
  })

  it('reports the prompt gone once history is exhausted', async () => {
    const { run } = historyRunner(filler, 200)
    await expect(
      cancelChatSession(run, 'local', 's1', {
        itemId: 'pending',
        kind: 'approval',
        epoch: 'e',
        revision: 3
      })
    ).rejects.toMatchObject({ reason: 'prompt-gone' })
  })
})

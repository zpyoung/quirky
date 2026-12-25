import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import {
  assistantFrame,
  frame,
  journal,
  resultFrame,
  setup,
  userFrame
} from './claude-context-usage-test-support'
import {
  adapterFor,
  claudeFrame,
  fakeClaude,
  identityFor,
  USER_MESSAGE
} from './claude-structured-session-test-support'

const CapturedResult = z.object({
  frame: z.looseObject({ type: z.literal('result'), total_cost_usd: z.number() })
})

/** The CLI's own result frames from a recording of `name`. */
function capturedResults(name: string): Record<string, unknown>[] {
  return readFileSync(join(__dirname, '__fixtures__', `${name}.jsonl`), 'utf8')
    .trim()
    .split('\n')
    .flatMap((line) => {
      const event = CapturedResult.safeParse(JSON.parse(line))
      return event.success ? [event.data.frame] : []
    })
}

const costFrame = (at: number, usd: unknown, extra: Record<string, unknown> = {}) => {
  const result = resultFrame(at)
  return { ...result, message: { ...result.message, total_cost_usd: usd, ...extra } }
}

function costOf(t: Pick<ReturnType<typeof journal>, 'turnRow'>, turnId: string) {
  return readAgentJournalTurn(t.turnRow(turnId)?.body)?.contextUsage?.sessionCost
}

it('records on each turn the model that its own responses named', () => {
  const t = setup()
  t.handle(userFrame('turn-a', 1_000))
  t.handle(assistantFrame('reply-a', 1_500, 18_600))
  t.handle(costFrame(2_000, 0.25))
  t.handle(userFrame('turn-b', 3_000))
  t.handle(costFrame(4_000, 0.5))
  expect(readAgentJournalTurn(t.turnRow('turn-a')?.body)?.model).toBe('claude-fable-5-1')
  expect(readAgentJournalTurn(t.turnRow('turn-b')?.body)?.model).toBeUndefined()
  t.translator.dispose()
})

describe('what a Claude chat has cost', () => {
  it("records each recorded result's running total on its turn, as an estimate", () => {
    const t = setup()
    const [first, second] = capturedResults('claude-adapter-capture-miss')
    t.handle(userFrame('turn-a', 1_000))
    t.handle(frame({ ...first, session_id: 'claude-session' }, 2_000))
    t.handle(userFrame('turn-b', 3_000))
    t.handle(frame({ ...second, session_id: 'claude-session' }, 4_000))
    expect(costOf(t, 'turn-a')).toEqual({
      usd: 0.1262354,
      capturedAt: 2_000,
      quality: 'estimated'
    })
    expect(costOf(t, 'turn-b')).toEqual({
      usd: 0.1311984,
      capturedAt: 4_000,
      quality: 'estimated'
    })
    t.translator.dispose()
  })

  it('leaves the cost unknown when Claude counted nothing', () => {
    const t = setup()
    const [failedSignIn] = capturedResults('claude-lifecycle-capture-auth-failed')
    expect(failedSignIn?.total_cost_usd).toBe(0)
    t.handle(userFrame('turn-a', 1_000))
    t.handle(frame({ ...failedSignIn, session_id: 'claude-session' }, 2_000))
    expect(t.turnRow('turn-a')?.body).toMatchObject({ kind: 'turn', state: 'completed' })
    expect(costOf(t, 'turn-a')).toBeUndefined()
    t.translator.dispose()
  })

  it('gives a turn that ended without a result no cost, and the next one the new total', () => {
    const t = setup()
    t.handle(userFrame('turn-a', 1_000))
    t.handle(costFrame(2_000, 0.25))
    t.handle(userFrame('turn-b', 3_000))
    t.handle(assistantFrame('reply-b', 3_500, 20_000))
    t.handle(userFrame('turn-c', 4_000))
    t.handle(costFrame(5_000, 0.75))
    expect(costOf(t, 'turn-b')).toBeUndefined()
    expect(costOf(t, 'turn-c')?.usd).toBe(0.75)
    t.translator.dispose()
  })

  it("does not read a subagent's result as the chat's cost", () => {
    const t = setup()
    t.handle(userFrame('turn-a', 1_000))
    t.handle(costFrame(2_000, 0.25, { parent_tool_use_id: 'toolu_task' }))
    expect(costOf(t, 'turn-a')).toBeUndefined()
    t.handle(costFrame(3_000, 0.5))
    expect(costOf(t, 'turn-a')?.usd).toBe(0.5)
    t.translator.dispose()
  })

  it('records a cost without a window, and still holds estimates after a model change', () => {
    const t = setup()
    t.handle(userFrame('turn-a', 1_000))
    t.handle(assistantFrame('reply-a', 2_000, 18_600))
    t.translator.modelMayHaveChanged()
    t.handle(costFrame(3_000, 0.25))
    expect(costOf(t, 'turn-a')?.usd).toBe(0.25)
    t.handle(userFrame('turn-b', 4_000))
    t.handle(assistantFrame('reply-b', 5_000, 20_000))
    expect(readAgentJournalTurn(t.turnRow('turn-b')?.body)?.contextUsage?.used).toBeUndefined()
    t.translator.dispose()
  })

  it.each([
    ['a chat of its own', {}, 0.25],
    [
      'a chat that continues an earlier conversation',
      { startedFromEarlierConversation: true as const },
      undefined
    ]
  ])(
    'records a cost only when the running total is all its own: %s',
    async (_name, launch, usd) => {
      const claude = fakeClaude({ replayUuid: 'turn-a' })
      const adapter = adapterFor(claude, launch)
      const rows = journal()
      await adapter.acquire({
        identity: identityFor(),
        fence: 7,
        spawnToken: 'spawn-9',
        events: rows.sink
      })
      await adapter.dispatch({
        sessionId: 'session-1',
        clientMessageId: 'client-1',
        body: USER_MESSAGE,
        fence: 7
      })
      claudeFrame(claude.connections[0]!, {
        type: 'result',
        subtype: 'success',
        is_error: false,
        uuid: 'result-1',
        total_cost_usd: 0.25
      })
      const turns = rows.items().flatMap(({ body }) => readAgentJournalTurn(body) ?? [])
      expect(turns).toHaveLength(1)
      expect(turns[0]?.state).toBe('completed')
      expect(turns[0]?.contextUsage?.sessionCost?.usd).toBe(usd)
    }
  )
})

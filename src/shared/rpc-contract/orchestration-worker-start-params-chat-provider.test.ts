import { describe, expect, it } from 'vitest'
import { WorkerStartParams } from './orchestration-worker-start-params'

const BASE = { from: 'term_coord', task: 'task_1' }

describe('orchestration.workerStart with agent: chat', () => {
  it('normalizes a chat with an engine into the engine plus surface chat', () => {
    const parsed = WorkerStartParams.parse({ ...BASE, agent: 'chat', engine: 'claude' })
    expect(parsed).toMatchObject({ agent: 'claude', surface: 'chat' })
    expect(parsed).not.toHaveProperty('engine')
  })

  it('leaves a chat with no engine for the host to resolve', () => {
    expect(WorkerStartParams.parse({ ...BASE, agent: 'chat' })).toMatchObject({
      agent: 'chat',
      surface: 'chat'
    })
  })

  it('keeps a worker that names an agent a terminal worker', () => {
    const parsed = WorkerStartParams.parse({ ...BASE, agent: 'claude' })
    expect(parsed.agent).toBe('claude')
    expect(parsed).not.toHaveProperty('surface')
  })

  it('refuses an engine beside an agent that is not chat', () => {
    expect(WorkerStartParams.safeParse({ ...BASE, agent: 'claude', engine: 'codex' }).success).toBe(
      false
    )
    expect(WorkerStartParams.safeParse({ ...BASE, engine: 'codex' }).success).toBe(false)
  })
})

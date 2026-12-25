import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { readSessions } from './loop-agent-sessions'
import { adaptiveLoop } from './loop-budget.test-support'
import { isLoopsOwnAgent, type LoopCaller } from './loop-caller'
import { LoopDatabase } from './loop-database'
import {
  closeHarnessDatabases,
  createHarness,
  FAIL,
  PASS,
  type Harness
} from './loop-driver.test-support'
import { LoopStore } from './loop-store'

afterEach(closeHarnessDatabases)

function sessionsOf(h: Harness): string[] {
  return readSessions(h.database.connection(), 'loop-1').map(
    ({ seq, member, ptyId, state, detail }) =>
      `${seq} ${member} ${ptyId} ${state}${detail ? `: ${detail}` : ''}`
  )
}

function workedBy(h: Harness): (number | null)[] {
  return h.store.listIterations('loop-1').map(({ agentSession }) => agentSession)
}

describe('the sessions of a loop with an agent plan', () => {
  it('names the session behind each iteration when every iteration starts a new one', async () => {
    const h = createHarness({
      paid: true,
      tree: () => 'same',
      config: adaptiveLoop({ agents: TWO_AGENTS, sessionPolicy: 'fresh' }),
      checks: [FAIL, FAIL, PASS]
    })
    await h.run()

    expect(h.row().state).toBe('completed')
    expect(sessionsOf(h)).toEqual([
      '1 main pty-0 released: relaunched',
      '2 main pty-1 released: relaunched',
      '3 main pty-2 active'
    ])
    expect(workedBy(h)).toEqual([1, 2, 3])
  })

  it('names the new session behind a retry after a crash', async () => {
    const h = createHarness({
      paid: true,
      tree: () => 'same',
      config: adaptiveLoop({ agents: TWO_AGENTS }),
      checks: [PASS]
    })
    h.steps.push({ kind: 'crashed', exitCode: 1 })
    await h.run()

    expect(workedBy(h)).toEqual([1, 2])
  })

  it('counts the terminal a loop already runs in once it gets a plan', () => {
    const h = createHarness({ config: adaptiveLoop() })
    expect(sessionsOf(h)).toEqual([])
    h.store.updateLoop('loop-1', { config: { ...h.row().config, agents: TWO_AGENTS } })
    expect(sessionsOf(h)).toEqual(['1 main pty-0 active'])
  })

  it('keeps the session when its terminal only moves to another tab', () => {
    const h = createHarness({ config: adaptiveLoop({ agents: TWO_AGENTS }) })
    h.store.updateLoop('loop-1', { tabId: 'tab-9', paneKey: 'tab-9:leaf-9', detached: false })
    expect(readSessions(h.database.connection(), 'loop-1')).toMatchObject([
      { seq: 1, paneKey: 'tab-9:leaf-9', ptyId: 'pty-0', state: 'active' }
    ])
  })
})

describe('telling the agents of a loop apart from people', () => {
  it('still knows an agent it replaced, by its pane and by its terminal', () => {
    const h = createHarness({ config: adaptiveLoop({ agents: TWO_AGENTS }) })
    h.store.updateLoop('loop-1', { tabId: 'tab-1', paneKey: 'tab-1:leaf-1', ptyId: 'pty-1' })
    const isOwn = (named: Partial<LoopCaller>): boolean =>
      isLoopsOwnAgent(
        { kind: 'local-cli', paneKey: null, terminalHandle: null, ...named },
        h.row(),
        h.runtime
      )

    expect(isOwn({ paneKey: 'tab-0:leaf-0' })).toBe(true)
    expect(isOwn({ terminalHandle: 'term-0' })).toBe(true)
    expect(isOwn({ paneKey: 'tab-1:leaf-1' })).toBe(true)
    expect(isOwn({ paneKey: 'tab-5:leaf-5' })).toBe(false)
    expect(isOwn({ terminalHandle: 'term-5' })).toBe(false)
  })
})

describe('storing an agent plan', () => {
  it("keeps the plan's part of a decision out of the column older builds parse", async () => {
    const h = createHarness({
      paid: true,
      tree: () => 'same',
      config: adaptiveLoop(),
      checks: [PASS]
    })
    await h.run()
    const [last] = h.store.listDecisions('loop-1', 1)
    const agents = { settledInWindow: 2, critic: null }
    if (last) {
      h.store.recordDecision('loop-1', { ...last, basis: { ...last.basis, agents } })
    }

    expect(h.store.listDecisions('loop-1', 1)[0]?.basis.agents).toEqual(agents)
    const rows = h.database.connection().prepare('SELECT basis_json FROM objective_decisions').all()
    expect(JSON.stringify(rows)).not.toContain('settledInWindow')
  })

  it('survives a restart, outside the columns older builds parse', () => {
    const directory = mkdtempSync(join(tmpdir(), 'loop-agent-plan-'))
    try {
      const database = new LoopDatabase(directory)
      createHarness({ database, config: adaptiveLoop({ agents: TWO_AGENTS }) })
      const stored = database.connection().prepare('SELECT config_json FROM loops').get()
      expect(JSON.stringify(stored)).not.toContain('agents')
      database.close()

      const reopened = new LoopDatabase(directory)
      expect(new LoopStore(reopened).getLoop('loop-1')?.config.agents).toEqual(TWO_AGENTS)
      reopened.close()
    } finally {
      rmSync(directory, { recursive: true })
    }
  })
})

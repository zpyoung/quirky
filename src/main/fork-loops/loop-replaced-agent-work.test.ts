import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { createIterationObserver, type IterationHookRow } from './iteration-observer'
import { replaceAgent, TO_SECOND } from './loop-agent-change.test-support'
import { createLoopAgentOperations } from './loop-agent-operations'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { scriptTurns, TESTS_PASS } from './loop-budget.test-support'
import type { LoopCaller } from './loop-caller'
import {
  createCheckpointHarness,
  createWorkspace,
  improve,
  removeCheckpointDirectories
} from './loop-checkpoint.test-support'
import { createLoopDecisionOperations } from './loop-decision-operations'
import { closeHarnessDatabases, PASS } from './loop-driver.test-support'
import { createPlannedLoop, launchedAgents } from './loop-planned-driver.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const LOOP = 'loop-1'
const FIRST_PANE = 'tab-0:leaf-0'
const PERSON: LoopCaller = { kind: 'desktop', paneKey: null, terminalHandle: null }
const REPLACED: LoopCaller = { kind: 'local-cli', paneKey: FIRST_PANE, terminalHandle: null }
const PER_ITEM: Partial<LoopConfig> = {
  promptSource: { kind: 'queue', repeatQueue: false },
  adaptive: { ...TESTS_PASS, evidenceScope: 'queue-item' }
}

describe('a queue item whose agent is replaced', () => {
  it('goes to the new agent with its claim and evidence, and to nobody else', async () => {
    const h = createPlannedLoop({
      config: {
        ...PER_ITEM,
        caps: { maxIterations: 13 }
      },
      queue: ['first task', 'second task']
    })
    const send = h.runtime.sendTerminalAgentPrompt.getMockImplementation()
    const openWhenSent: number[] = []
    h.runtime.sendTerminalAgentPrompt.mockImplementation(async (...args) => {
      openWhenSent.push(h.panes.size)
      return send?.(...args) ?? {}
    })
    await h.run()

    expect(launchedAgents(h)).toEqual(['claude', 'codex'])
    const iterations = h.store.listIterations(LOOP)
    const memberOf = new Map(h.services.agents.sessions(LOOP).map((s) => [s.seq, s.member]))
    expect(iterations.map(({ agentSession }) => memberOf.get(agentSession ?? 0))).toEqual([
      ...Array(10).fill('main'),
      ...Array(3).fill('second')
    ])
    const [item, waiting] = h.store.listQueue(LOOP)
    expect(item).toMatchObject({ body: 'first task', state: 'in-flight' })
    expect(waiting).toMatchObject({ body: 'second task', state: 'pending', claim: 0 })
    expect(new Set(iterations.map(({ queueClaim }) => queueClaim))).toEqual(
      new Set([`item:${item?.id}#${item?.claim}`])
    )
    const seen = h.store.listObservations(LOOP)
    expect(new Set(seen.map(({ scope }) => scope)).size).toBe(1)
    expect(seen).toHaveLength(iterations.length)
    expect(new Set(openWhenSent)).toEqual(new Set([1]))
    expect(h.prompts.every(({ prompt }) => prompt.includes('first task'))).toBe(true)
  })
})

describe('an agent that was replaced', () => {
  const ON_CLAIM: AdaptiveLoopConfig = {
    version: 1,
    evidenceScope: 'queue-item',
    objective: {
      kind: 'complete',
      signals: [
        {
          id: 'tests',
          required: true,
          runWhen: 'on-claim',
          probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
        }
      ]
    }
  }

  it.each(['exited', 'confirmed-by-person'] as const)(
    'finishes and claims nothing with what it still reports (%s)',
    async (proof) => {
      const h = createPlannedLoop({
        config: {
          ...PER_ITEM,
          adaptive: ON_CLAIM,
          noProgress: false,
          caps: { maxIterations: 1 }
        },
        queue: ['first task', 'second task'],
        checks: Array(5).fill(PASS)
      })
      await replaceAgent(h, TO_SECOND, 0, proof)
      const reported = new Map<string, IterationHookRow[]>([[FIRST_PANE, []]])
      const reads = vi.fn((paneKey: string) => reported.get(paneKey) ?? [])
      h.deps.observer = createIterationObserver({
        runtime: h.runtime,
        hookSource: { getStatusSnapshotForPane: reads },
        inputAttribution: { userInputSince: () => false, userIdleFor: () => true },
        now: () => h.state.clock,
        pollMs: 1
      })
      const report = (paneKey: string, lastAssistantMessage: string): void => {
        const at = h.state.clock + 1
        reported.set(paneKey, [
          { state: 'done', receivedAt: at, turnStartedAt: at, lastAssistantMessage }
        ])
      }

      h.driver.start()
      await vi.waitFor(() => expect(h.prompts).toHaveLength(1))
      report(FIRST_PANE, 'All of it is finished.\nLOOP_DONE')
      reads.mockClear()
      await vi.waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(5))
      expect(h.row()).toMatchObject({ state: 'running', iterationsCompleted: 0 })

      report(h.row().paneKey ?? '', 'I am still at it.')
      await h.driver.whenIdle()
      expect(h.row()).toMatchObject({ iterationsCompleted: 1, pauseReason: 'cap-iterations' })
      expect(h.tools.runCheck).not.toHaveBeenCalled()
      expect(h.store.listQueue(LOOP).map(({ state }) => state)).toEqual(['in-flight', 'pending'])
      expect(reads.mock.calls.flat()).not.toContain(FIRST_PANE)
    }
  )

  it("can't dismiss a finding, and a person can", async () => {
    const h = createPlannedLoop({
      config: {
        agents: {
          ...TWO_AGENTS,
          critic: {
            agent: 'claude',
            model: 'opus',
            artifacts: [{ id: 'diff', kind: 'diff' }],
            maxRounds: 2
          }
        },
        caps: { maxIterations: 1 }
      }
    })
    await h.run()
    h.services.reviews.file(
      LOOP,
      {
        scope: 'loop',
        objectiveRevision: 1,
        iteration: { n: 1, attempt: 0 },
        builderSession: 1,
        input: 'tree:same',
        subject: 'digest',
        artifacts: [{ id: 'diff', kind: 'diff', text: 'total / count', unavailable: null }],
        critic: { agent: 'claude', model: 'opus', reportedModel: null },
        outcome: {
          answer: {
            objections: [
              {
                claim: 'It divides by zero.',
                requirement: 'an empty list has a mean of 0',
                artifact: 'diff',
                quote: 'total / count'
              }
            ]
          }
        }
      },
      { inputAfter: 'tree:same', restoreEpoch: 0 }
    )
    await replaceAgent(h)
    const { dismissFinding } = createLoopAgentOperations({
      service: { get: () => null, refresh: () => undefined },
      store: h.store,
      agentServices: h.services,
      races: { panesOf: () => [] },
      runtime: h.runtime
    })
    const [finding] = h.services.reviews.findings(LOOP)
    const params = { loopId: LOOP, findingId: finding?.id ?? '', reason: 'It never is empty' }
    await expect(dismissFinding(params, REPLACED)).rejects.toMatchObject({
      code: 'loop_limit_refused'
    })
    expect(h.services.reviews.findings(LOOP)).toMatchObject([{ closed: null }])
    expect((await dismissFinding(params, PERSON)).summary.openFindings).toBe(0)
  })

  it('leaves its goal, its open question and its checkpoints to the next one', async () => {
    const { write, read, ...workspace } = createWorkspace('git', {
      'score.txt': '100\n',
      'valid.txt': 'yes\n',
      'app.txt': 'start\n'
    })
    const adaptive: AdaptiveLoopConfig = {
      ...improve,
      constraints: [
        {
          id: 'valid',
          label: 'Still valid',
          probe: { kind: 'command', command: 'validate', timeoutSeconds: 60 }
        }
      ]
    }
    const works = (score: number, app: string) => (): void => {
      write('score.txt', `${score}\n`)
      write('app.txt', app)
    }
    const h = createCheckpointHarness({
      workspace: { ...workspace, write, read },
      paid: true,
      asksOwner: true,
      adaptive,
      config: { agents: TWO_AGENTS, sessionPolicy: 'continue', caps: { maxIterations: 3 } },
      work: [works(70, 'better\n'), works(90, 'worse\n'), works(60, 'best\n')]
    })
    await h.run()
    const pending = () => h.service.get(LOOP)?.ownerDecisions?.pending
    const asked = pending()
    const stored = (await h.checkpoints.list(LOOP)).checkpoints.map(({ reference }) => reference)
    expect(asked?.kind).toBe('restore')

    await replaceAgent(h, TO_SECOND, 2)
    expect(pending()).toEqual(asked)
    expect(h.row().config.adaptive).toEqual(adaptive)
    expect((await h.checkpoints.list(LOOP)).checkpoints.map(({ reference }) => reference)).toEqual(
      stored
    )

    const { decide } = createLoopDecisionOperations({
      ...h,
      races: { panesOf: () => [] }
    })
    const approval = { loopId: LOOP, decisionId: asked?.id ?? '', answer: 'approve' } as const
    await expect(decide(approval, REPLACED)).rejects.toMatchObject({ code: 'loop_limit_refused' })
    expect(pending()).toEqual(asked)
    await decide(approval, PERSON)
    expect([read('score.txt'), read('app.txt')]).toEqual(['70\n', 'better\n'])
    await expect(h.service.resume(LOOP, {}, REPLACED)).rejects.toMatchObject({
      code: 'loop_limit_refused'
    })

    await h.run()
    expect(h.prompts.at(-1)).toMatchObject({
      handle: 'term-1',
      prompt: expect.stringContaining('Goal: decrease the measured value')
    })
    expect(read('app.txt')).toBe('best\n')
  })
})

it('counts a new agent whose model is missing as failed, not as progress', async () => {
  const h = createPlannedLoop()
  const missingModel = { ending: { kind: 'crashed', exitCode: 1 } } as const
  // the loop's own agent has ten turns before every other step of the plan was tried
  scriptTurns(h, [...Array.from({ length: 10 }, () => ({})), missingModel, missingModel])
  await h.run()

  const attempts = h.attempts.report(h.row()).attempts
  expect(attempts.slice(-2).map(({ disposition }) => disposition)).toEqual(['crashed', 'crashed'])
  expect(attempts.some(({ disposition }) => disposition === 'advanced')).toBe(false)
  expect(h.row()).toMatchObject({
    state: 'paused',
    pauseReason: 'crashed',
    iterationsCompleted: 10
  })
  const { lastGainN, strategy } = h.services.standings.of(h.row())
  expect(lastGainN).toBeNull()
  expect(strategy.tried.map(({ step, to }) => `${step} ${to}`)).toEqual([
    'reset main',
    'new-approach main',
    'rotate second'
  ])
})

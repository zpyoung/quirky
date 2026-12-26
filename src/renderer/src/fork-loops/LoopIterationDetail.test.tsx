// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { completeObjective } from '../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { IterationDetail } from '../../../shared/fork-loops/api'
import type {
  LoopAgentSessionView,
  LoopAgentsReport
} from '../../../shared/fork-loops/loop-agent-report'
import type { IterationSummary } from '../../../shared/fork-loops/loop-types'
import { LOCAL_LOOP_HOST } from './loop-host'
import { LoopIterationDetail } from './LoopIterationDetail'

const readIterations = vi.fn<() => Promise<IterationDetail[]>>()
const readAgents = vi.fn<() => Promise<Pick<LoopAgentsReport, 'sessions'>>>()
let previousApi: unknown

const SECOND: IterationDetail = {
  n: 2,
  attempt: 0,
  startedAt: 1_000,
  endedAt: 66_000,
  endReason: 'settled',
  check: null,
  evaluator: null,
  diff: { added: 12, removed: 3, files: ['parser.ts'] },
  treeBefore: null,
  treeAfter: null,
  costUsd: null,
  markers: [],
  protectedPathHits: [],
  checkpointCommit: null,
  outputTail: 'agent edited parser.ts'
}

function session(overrides: Partial<LoopAgentSessionView>): LoopAgentSessionView {
  return {
    seq: 1,
    member: 'main',
    agent: 'claude',
    model: null,
    effort: null,
    permission: null,
    state: 'released',
    detail: null,
    startedAt: 0,
    endedAt: 1_000,
    ...overrides
  }
}

function open(recent: IterationSummary | undefined, namesAgents = false): void {
  render(
    <LoopIterationDetail
      loopId="loop-1"
      host={LOCAL_LOOP_HOST}
      iteration={{ n: 2, attempt: 0 }}
      recent={recent}
      namesAgents={namesAgents}
      adaptive={{ version: 1, evidenceScope: 'loop', objective: completeObjective }}
      goalRevision={1}
      onBack={vi.fn()}
    />
  )
}

beforeEach(() => {
  previousApi = window.api
  readIterations.mockReset().mockResolvedValue([SECOND])
  readAgents.mockReset().mockResolvedValue({ sessions: [] })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { loops: { iterations: readIterations, agents: readAgents } }
  })
})

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
})

it('loads an iteration that the loop no longer lists', async () => {
  open(undefined)
  expect(await screen.findByText('agent edited parser.ts')).toBeInTheDocument()
  expect(screen.getByText('Finished')).toBeInTheDocument()
  expect(screen.getByText('12 added')).toBeInTheDocument()
  expect(screen.queryByText('Older than the loaded history.')).not.toBeInTheDocument()
})

it('says so when the host has it no more', async () => {
  readIterations.mockResolvedValue([{ ...SECOND, n: 9 }])
  open(undefined)
  expect(await screen.findByText('Older than the loaded history.')).toBeInTheDocument()
  expect(screen.queryByText('Outcome')).not.toBeInTheDocument()
})

it('names the agent that made it, and the model it was asked for', async () => {
  readAgents.mockResolvedValue({
    sessions: [
      session({}),
      session({ seq: 2, member: 'fast', agent: 'codex', model: 'gpt-5', startedAt: 2_000 }),
      session({ seq: 3, member: 'other', agent: 'gemini', startedAt: 70_000 })
    ]
  })
  open(undefined, true)
  expect(await screen.findByText('Codex · gpt-5 requested')).toBeInTheDocument()
})

it('leaves the agent out when the host can not say who it was', async () => {
  readAgents.mockRejectedValue(new Error('no answer'))
  open(undefined, true)
  expect(await screen.findByText('Finished')).toBeInTheDocument()
  expect(screen.queryByText('Agent')).not.toBeInTheDocument()
})

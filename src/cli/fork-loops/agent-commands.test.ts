import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  completeObjective,
  makeAdaptiveLoop
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import { LOOPS_AGENTS_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type {
  LoopAgentMemberView,
  LoopAgentsReport,
  LoopAgentsSummary
} from '../../shared/fork-loops/loop-agent-report'
import type { LoopFinding } from '../../shared/fork-loops/loop-finding'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { HandlerContext } from '../dispatch'
import { HANDLER_GROUPS } from '../handler-group-manifest'
import { COMMAND_SPECS } from '../specs'
import { LOOP_AGENT_HANDLERS } from './agent-commands'
import { formatWorkingAgent } from './agent-format'
import { LOOP_AGENT_COMMAND_SPECS } from './agent-race-specs'
import { formatLoopDetail, formatLoopList } from './format'

const SECRET = 'API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'

const plan: LoopAgentPlan = {
  version: 1,
  exploration: 'other-agents',
  pool: [
    { id: 'fast', agent: 'codex', model: 'gpt-5' },
    { id: 'spare', agent: 'gemini' }
  ],
  maxChanges: 4,
  critic: {
    agent: 'claude',
    model: 'opus',
    artifacts: [{ id: 'diff', kind: 'diff' }],
    maxRounds: 3
  }
}
const summary: LoopAgentsSummary = {
  level: 'other-agents',
  builder: { member: 'fast', agent: 'codex', model: 'gpt-5', isMain: false, sinceIteration: 7 },
  changesUsed: 1,
  maxChanges: 4,
  changing: null,
  next: { kind: 'if-stalled', step: 'new-approach', to: 'fast', afterIterations: 2 },
  lastChange: null,
  openFindings: 1
}
const member = (
  id: string,
  agent: LoopAgentMemberView['agent'],
  eligibility: LoopAgentMemberView['eligibility']
): LoopAgentMemberView => ({
  id,
  agent,
  model: null,
  effort: null,
  permission: null,
  eligibility
})
const finding = (id: string, overrides: Partial<LoopFinding> = {}): LoopFinding => ({
  id,
  scope: 'loop',
  objectiveRevision: 1,
  raised: { review: 2, subject: 's', n: 6, attempt: 0, builderSession: 1 },
  claim: 'An empty file crashes the parser',
  requirement: '',
  artifact: 'diff',
  quote: 'lines[0].trim()',
  state: 'open',
  closed: null,
  ...overrides
})
const report: LoopAgentsReport = {
  plan,
  summary,
  members: [
    member('main', 'claude', { eligible: true, notes: [] }),
    {
      ...member('fast', 'codex', { eligible: true, notes: ['model-not-confirmed'] }),
      model: 'gpt-5'
    },
    member('spare', 'gemini', { eligible: false, reasons: ['not-installed', 'cost-unmeasured'] })
  ],
  sessions: [
    {
      seq: 1,
      member: 'main',
      agent: 'claude',
      model: null,
      effort: null,
      permission: null,
      state: 'failed',
      detail: `launch failed: ${SECRET}`,
      startedAt: 1,
      endedAt: 2
    }
  ],
  changes: [
    {
      seq: 1,
      step: 'rotate',
      from: 'main',
      to: 'fast',
      trigger: {
        kind: 'stalled',
        attempts: [
          { n: 5, attempt: 0 },
          { n: 6, attempt: 0 }
        ],
        signals: []
      },
      skipped: [{ step: 'rotate', member: 'spare', reason: 'not-installed' }],
      state: 'done',
      detail: 'host-went-to-sleep',
      outcome: 'not-measured',
      afterIteration: 6,
      at: 1,
      endedAt: 2
    }
  ],
  reviews: [
    {
      review: 2,
      n: 6,
      attempt: 0,
      result: 'unknown',
      reason: 'the diff is too large to review',
      critic: { agent: 'claude', model: 'opus', reportedModel: null },
      unsupported: [],
      at: 1
    }
  ],
  findings: [
    finding('r1-1', {
      state: 'dismissed',
      closed: { by: { person: true, reason: 'The old format is gone' }, at: 3 }
    }),
    finding('r2-1')
  ]
}

const callMock = vi.fn()
let printed: ReturnType<typeof vi.spyOn>

function run(
  command: string,
  flags: [string, string][],
  {
    capabilities = [LOOPS_AGENTS_RUNTIME_CAPABILITY],
    json = false,
    revision = 1
  }: { capabilities?: string[]; json?: boolean; revision?: number } = {}
): Promise<string> {
  callMock.mockImplementation(async (method: string) => ({
    id: 'rpc-1',
    ok: true,
    result:
      method === 'status.get'
        ? { capabilities }
        : method === 'loops:get'
          ? makeAdaptiveLoop(completeObjective, null, { objective: { revision } })
          : report
  }))
  return Promise.resolve(
    LOOP_AGENT_HANDLERS[command]?.({
      flags: new Map(flags),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
      client: { call: callMock } as unknown as HandlerContext['client'],
      cwd: '/repo',
      json
    })
  ).then(() => String(printed.mock.lastCall?.[0]))
}

const withAgents = (agents: LoopAgentsSummary, overrides: Partial<LoopSnapshot> = {}) =>
  makeAdaptiveLoop(completeObjective, null, { agents, ...overrides }, { config: { agents: plan } })

beforeEach(() => {
  callMock.mockReset()
  printed = vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('offers both commands, and refuses a host without them by name', async () => {
  const names = LOOP_AGENT_COMMAND_SPECS.map(({ path }) => path.join(' '))
  expect(Object.keys(LOOP_AGENT_HANDLERS)).toEqual(names)
  expect(HANDLER_GROUPS.find(({ keys }) => keys.includes('loop agents'))?.keys).toEqual(names)
  expect(COMMAND_SPECS).toEqual(expect.arrayContaining(LOOP_AGENT_COMMAND_SPECS))

  await expect(
    run('loop agents', [['loop-id', 'loop-1']], { capabilities: ['loops.v1'] })
  ).rejects.toMatchObject({
    code: 'incompatible_runtime',
    message: expect.stringContaining("can't show who works on a loop")
  })
  expect(callMock).toHaveBeenCalledTimes(1)
})

it('says who works, who else may, why, and what came of each change', async () => {
  const lines = (await run('loop agents', [['loop-id', 'loop-1']])).split('\n')
  expect(lines[0]).toBe(
    'Current agent: codex (gpt-5 requested), since iteration 7. Next: a new approach if 2 more iterations bring no improvement.'
  )
  expect(lines).toContain(
    "  codex (fast)  gpt-5  can take over, but its model hasn't been confirmed yet"
  )
  expect(lines).toContain(
    "  gemini (spare)  default model  can't take over: it isn't installed on this host; its cost can't be measured, and this loop has a cost cap"
  )
  expect(lines).toContain(
    '  After iteration 6: claude (main) to codex (fast)  result: not measured'
  )
  expect(lines).toContain('    Because: progress had stalled in attempts 5.0, 6.0')
  expect(lines).toContain('    host went to sleep')
  expect(lines).toContain("    Passed over gemini (spare): it isn't installed on this host")
  expect(lines).toContain(
    '  Review 2 after iteration 6: no usable answer (the diff is too large to review)  by claude, opus requested'
  )
})

it('puts open findings first, with the command that dismisses one', async () => {
  const output = await run('loop agents', [['loop-id', 'loop-1']])
  expect(output.indexOf('r2-1  open')).toBeLessThan(output.indexOf('r1-1  dismissed by a person'))
  expect(output).toContain('dismissed by a person: The old format is gone')
  expect(output.match(/quirky loop dismiss-finding loop-1 \S+/g)).toEqual([
    'quirky loop dismiss-finding loop-1 r2-1'
  ])
})

it('asks nobody to dismiss a finding about an earlier goal', async () => {
  const output = await run('loop agents', [['loop-id', 'loop-1']], { revision: 2 })
  expect(output).toContain('r2-1  about an earlier goal')
  expect(output).not.toContain('dismiss-finding')
})

it('names the command that shows why no agent can take over', () => {
  const shown = formatLoopDetail(
    withAgents(summary, {
      state: 'paused',
      pauseReason: 'no-progress',
      pauseDetail: 'no-eligible-agent'
    })
  )
  expect(shown).toContain(
    'None of the other agents can take over. See why with: quirky loop agents loop-1'
  )
})

it('never shows a credential that a failed start printed', async () => {
  const output = await run('loop agents', [['loop-id', 'loop-1']])
  expect(output).toContain('launch failed')
  expect(output).not.toContain('abcdefghijklmnopqrstuvwxyz')
})

it('prints what the host answered as JSON', async () => {
  const output = await run('loop agents', [['loop-id', 'loop-1']], { json: true })
  expect(JSON.parse(output)).toMatchObject({ ok: true, result: report })
})

it('dismisses a finding with its reason, and refuses an empty one first', async () => {
  const target: [string, string][] = [
    ['loop-id', 'loop-1'],
    ['finding-id', 'r2-1']
  ]
  await expect(run('loop dismiss-finding', [...target, ['reason', '  ']])).rejects.toMatchObject({
    code: 'invalid_argument'
  })
  expect(callMock).not.toHaveBeenCalled()
  const output = await run('loop dismiss-finding', [...target, ['reason', ' Not read any more ']])
  expect(callMock.mock.lastCall).toEqual([
    'loops:dismissFinding',
    { loopId: 'loop-1', findingId: 'r2-1', reason: 'Not read any more' }
  ])
  expect(output).toContain('Still open: 1')
})

it('names the agent that works now where the loop is listed and shown', () => {
  const loop = withAgents(summary)
  expect(formatLoopList([loop])).toContain('  codex  running')
  const shown = formatLoopDetail(loop).split('\n')
  const preset = shown.findIndex((line) => line.startsWith('Preset: until-done  Agent: claude'))
  expect(shown[preset + 1]).toBe(
    'Working now: codex (gpt-5 requested), since iteration 7. Next: a new approach if 2 more iterations bring no improvement.'
  )
  expect(shown[preset + 2]).toBe('The critic has 1 open finding: quirky loop agents loop-1')
  expect(formatLoopList([makeAdaptiveLoop(completeObjective, null)])).toContain('  claude  running')
})

it('does not say that the agent of a paused or ended loop works', () => {
  expect(formatWorkingAgent(withAgents(summary, { state: 'paused' }))[0]).toMatch(
    /^Current agent: .*Next: /
  )
  const ended = formatWorkingAgent(withAgents(summary, { state: 'completed' }))[0]
  expect(ended).toMatch(/^Last agent: /)
  expect(ended).not.toContain('Next')
})

it.each<[string, Partial<LoopAgentsSummary>, string]>([
  [
    'a hand-over that waits for a person',
    { changing: { step: 'rotate', to: 'spare', waitingFor: 'person' }, next: null },
    'Changing: gemini (spare) takes over; it needs an answer in its tab before it can start.'
  ],
  [
    'the end of the ladder',
    {
      next: { kind: 'pause', cause: 'if-stalled', detail: 'no-eligible-agent', afterIterations: 1 }
    },
    'Next: the loop pauses if 1 more iteration brings no improvement, because no other agent can take over.'
  ],
  [
    'a rotation',
    { next: { kind: 'scheduled', step: 'rotate', to: 'main', afterIterations: 3 } },
    'Next: claude (main) takes over after 3 more iterations.'
  ]
])('explains %s', (_name, overrides, text) => {
  const [line] = formatWorkingAgent(withAgents({ ...summary, ...overrides }))
  expect(line).toContain(text)
})

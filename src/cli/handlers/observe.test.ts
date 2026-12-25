import { afterEach, expect, it, vi } from 'vitest'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'
import type { TraceSpend } from '../../shared/trace-cost'
import { parseArgs } from '../args'
import { COMMAND_SPECS } from '../specs'
import { RuntimeClientError } from '../runtime-client'
import { OBSERVE_HANDLERS } from './observe'

const SCOPE = {
  project: 'project:alpha',
  agent: PI_BOLT_AGENT_ID,
  state: 'observing',
  limits: { maxAgeDays: 7, maxBytes: 1024 * 1024 },
  workspaces: null,
  branches: ['main', 'release'],
  holdouts: [],
  exportTo: [],
  collections: [],
  stored: null,
  deletions: [
    {
      id: 'purge-1',
      status: 'pending',
      requestedAt: '2026-12-24T12:00:00.000Z',
      stores: [{ id: 'fake.exporter', acknowledgedAt: null, attempts: 2, lastFailure: 'offline' }]
    }
  ]
}

async function run(line: string[], result: unknown = SCOPE) {
  const { commandPath, flags } = parseArgs(line, undefined, COMMAND_SPECS)
  const call = vi.fn(async (method: string, _params?: unknown) => ({
    result:
      method === 'project.list'
        ? { projects: [{ id: 'alpha', displayName: 'My App' }] }
        : typeof result === 'function'
          ? await result()
          : result
  }))
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const done = OBSERVE_HANDLERS[commandPath.join(' ')]!({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only call client.call.
    client: { call } as never,
    cwd: '/tmp',
    flags,
    json: false
  })
  return { call, output, done }
}

afterEach(() => vi.restoreAllMocks())

it('enables a project by name with every repeated flag, and prints a deletion that is waiting', async () => {
  const { call, output, done } = await run(
    'observe enable --branch main --branch release --max-days 7 --max-mb 1 --project'
      .split(' ')
      .concat('my app')
  )
  await done

  expect(call).toHaveBeenLastCalledWith('traceObservation.enable', {
    project: 'project:alpha',
    agent: PI_BOLT_AGENT_ID,
    branches: ['main', 'release'],
    holdouts: [],
    exportTo: [],
    maxAgeDays: 7,
    maxBytes: 1024 * 1024
  })
  expect(output.mock.calls.join('\n')).toContain('project:alpha  pi-bolt  observing')
  expect(output.mock.calls.join('\n')).toContain('fake.exporter  waiting (offline, 2 attempts)')
})

it('erases nothing without --yes', async () => {
  const { call, done } = await run(['observe', 'erase', '--project', 'folder:notes'])

  await expect(done).rejects.toMatchObject({ code: 'needs_confirmation' })
  expect(call).not.toHaveBeenCalled()
})

it('shows what an export still owes, what was lost, and bytes that outlive an erase', async () => {
  const copy = { store: 'trajectdb', waiting: 3, delivered: 40, refused: 1, unsent: 2 }
  const { output, done } = await run(['observe', 'stop', '--project', 'project:alpha'], {
    ...SCOPE,
    lost: { refused: 0, removed: 5, missing: 7 },
    exports: [{ ...copy, lastFailure: 'busy', retryAt: '2026-12-24T12:05:00.000Z' }],
    deletions: [
      {
        ...SCOPE.deletions[0],
        stores: [
          { id: 'trajectdb', acknowledgedAt: '2026-12-24T12:01:00.000Z', keepsDeletedBytes: true }
        ]
      }
    ]
  })
  await done

  const printed = output.mock.calls.join('\n')
  expect(printed).toContain('lost        5 past the limits, 7 never arrived')
  expect(printed).toContain(
    'trajectdb: 40 events sent, 3 waiting; busy, next try 2026-12-24T12:05:00.000Z'
  )
  expect(printed).toContain('missing there: 1 spans refused by it, 2 events never sent')
  expect(printed).toContain('its files keep the deleted bytes')
})

const spend = (more: Partial<TraceSpend> = {}): TraceSpend => {
  const sum = { tokens: null, unknownRequests: 1 }
  return {
    requests: 2,
    tokens: {
      input: { tokens: 1200, unknownRequests: 1 },
      output: sum,
      cacheRead: sum,
      cacheWrite: sum,
      reasoning: sum
    },
    prices: [],
    unpriced: { requests: 0, tokens: null },
    cacheReadRatio: { unknown: 'no_input' },
    ...more
  }
}
const nothing = { reads: 0, tokens: 0, unknownSize: 0 }
const change = { losses: 1, lostTokens: 900 }
const REPORT = {
  collection: 'collection-1',
  total: spend({
    prices: [
      { currency: 'USD', micros: 777, requests: 1, basis: { kind: 'charge' } },
      {
        currency: 'USD',
        micros: 4_360,
        requests: 1,
        basis: { kind: 'estimate', table: { name: 'quirky-claude-list', version: 'f96dedc47af9' } }
      }
    ],
    unpriced: { requests: 1, tokens: null }
  }),
  byModel: [],
  byActor: [{ actor: { kind: 'child', number: 1 }, spend: spend() }],
  largestIncreases: [],
  recentLosses: [],
  cache: {
    compared: 2,
    losses: 2,
    lostTokens: 1_800,
    unknown: 1,
    explanations: [
      { change: 'system_time', ...change },
      { change: null, ...change }
    ]
  },
  repeatedReads: {
    rule: 1,
    notRecorded: 0,
    avoidable: { reads: 2, tokens: 3_000, unknownSize: 0 },
    revised: nothing,
    afterCompaction: nothing,
    afterEviction: nothing,
    leftOut: nothing,
    recalled: nothing
  },
  childrenNotReported: 1,
  turnsPartlyCollected: 1,
  coverage: { refused: 0, removed: 0, missing: 0 }
}

it('tells charges, estimates and unknowns apart, and calls no coincidence a cause', async () => {
  const { call, output, done } = await run(['observe', 'cost', '--project', 'project:alpha'], {
    status: 'report',
    report: REPORT
  })
  await done

  expect(call).toHaveBeenLastCalledWith('traceObservation.cost', {
    project: 'project:alpha',
    agent: PI_BOLT_AGENT_ID
  })
  const printed = output.mock.calls.join('\n')
  for (const line of [
    'input        1,200 tokens, and 1 request didn’t report all of it',
    'cache read   unknown, unknown share of input',
    'child 1: 2 requests, input at least 1,200 tokens, output unknown',
    'cost         0.0008 USD charged by the provider, 1 request',
    'cost         0.0044 USD estimated from quirky-claude-list f96dedc47af9, 1 request',
    'cost         no price for 1 request, tokens unknown',
    'coincides with a loss is not proof of its cause',
    '1 time, 900 tokens: only a date or time in the system prompt changed',
    '1 time, 900 tokens: unknown',
    '(rule 1, an estimate and not a saving)',
    '1 child didn’t report any usage; the rest of 1 turn collected only in part'
  ]) {
    expect(printed).toContain(line)
  }
})

it('asks for an update once where the host has no costs yet', async () => {
  const { call, done } = await run(['observe', 'cost', '--project', 'folder:notes'], async () => {
    throw new RuntimeClientError('method_not_found', 'Unknown method')
  })

  await expect(done).rejects.toMatchObject({
    code: 'incompatible_runtime',
    message: expect.stringContaining('can’t report costs yet')
  })
  expect(call).toHaveBeenCalledTimes(1)
})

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

async function run(line: string[], result: unknown = SCOPE, json = false) {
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
    json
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

it.each([
  ['costs', ['cost'], 'can’t report costs yet'],
  ['pins', ['retention-inspect'], 'can’t pin or deny outputs yet'],
  ['pins to clear', ['retention-clear', '--revision', '1'], 'can’t pin or deny outputs yet']
])(
  'asks for an update once where the host has no %s yet',
  async (_name, [command, ...rest], message) => {
    const { call, done } = await run(
      ['observe', command, '--project', 'folder:notes', ...rest],
      async () => {
        throw new RuntimeClientError('method_not_found', 'Unknown method')
      }
    )

    await expect(done).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining(message)
    })
    expect(call).toHaveBeenCalledTimes(1)
  }
)

const HANDLES = {
  output: 'fp:0123456789abcdef0123456789abcdef',
  evicted: 'fp:89abcdef0123456789abcdef01234567',
  revision: 'fp:456789abcdef0123456789abcdef01',
  branch: 'fp:fedcba9876543210fedcba9876543210',
  session: 'fp:13579bdf02468ace13579bdf02468ace'
}

it('lists eligible redacted handles without event text', async () => {
  const { call, output, done } = await run(
    ['observe', 'retention-list', '--project', 'project:alpha'],
    {
      status: 'page',
      events: [{ id: 'e1', scope: { branch: HANDLES.branch, session: HANDLES.session } }],
      contexts: {
        e1: {
          result: {
            kind: 'read',
            output: HANDLES.output,
            source: 'fp:sourceonly',
            revision: HANDLES.revision,
            characters: 8000
          },
          request: { evicted: [HANDLES.evicted] }
        }
      },
      cursor: 'c1',
      more: false,
      coverage: { refused: 0, removed: 0, missing: 0 }
    }
  )
  await done

  expect(call).toHaveBeenLastCalledWith('traceObservation.read', {
    project: 'project:alpha',
    agent: PI_BOLT_AGENT_ID
  })
  const printed = output.mock.calls.join('\n')
  expect(printed).toContain(HANDLES.output)
  expect(printed).toContain(`rev ${HANDLES.revision}`)
  expect(printed).toContain('8000 chars')
  expect(printed).toContain(HANDLES.evicted)
  expect(printed).not.toContain('sourceonly')
})

it('inspects the current retention revision', async () => {
  const { call, output, done } = await run(
    ['observe', 'retention-inspect', '--project', 'project:alpha'],
    {
      revision: 2,
      asOfMs: Date.parse('2026-12-26T00:00:00.000Z'),
      active: false,
      branch: HANDLES.branch,
      session: HANDLES.session,
      pinnedOutputs: [HANDLES.output],
      deniedOutputs: []
    }
  )
  await done

  expect(call).toHaveBeenLastCalledWith('traceObservation.retentionControl', {
    project: 'project:alpha',
    agent: PI_BOLT_AGENT_ID
  })
  const printed = output.mock.calls.join('\n')
  expect(printed).toContain('revision  2 (cleared)')
  expect(printed).toContain(HANDLES.output)
})

it('sets pins and denials at the inspected revision', async () => {
  const { call, output, done } = await run(
    [
      'observe',
      'retention-set',
      '--project',
      'project:alpha',
      '--session',
      'chat-1',
      '--branch',
      'main',
      '--pin',
      HANDLES.output,
      '--pin',
      'plain-name',
      '--deny',
      'other-name',
      '--revision',
      '0'
    ],
    {
      revision: 1,
      asOfMs: Date.parse('2026-12-26T00:00:00.000Z'),
      active: true,
      branch: HANDLES.branch,
      session: HANDLES.session,
      pinnedOutputs: [HANDLES.output],
      deniedOutputs: []
    }
  )
  await done

  expect(call).toHaveBeenLastCalledWith('traceObservation.setRetentionControl', {
    project: 'project:alpha',
    agent: PI_BOLT_AGENT_ID,
    session: 'chat-1',
    branch: 'main',
    pinnedOutputs: [HANDLES.output, 'plain-name'],
    deniedOutputs: ['other-name'],
    expectedRevision: 0
  })
  expect(output.mock.calls.join('\n')).toContain('revision  1 (active)')
})

it('refuses to clear without naming the revision', async () => {
  const { call, done } = await run(['observe', 'retention-clear', '--project', 'project:alpha'])

  await expect(done).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(call).not.toHaveBeenCalled()
})

it('lists one bounded page per call and continues with --cursor', async () => {
  const first = await run(
    ['observe', 'retention-list', '--project', 'project:alpha', '--limit', '1'],
    {
      status: 'page',
      events: [{ id: 'e1', scope: { branch: HANDLES.branch, session: HANDLES.session } }],
      contexts: {
        e1: {
          result: {
            kind: 'read',
            output: HANDLES.output,
            revision: HANDLES.revision,
            characters: 8000
          }
        }
      },
      cursor: 'c1',
      more: true,
      coverage: { refused: 0, removed: 0, missing: 0 }
    }
  )
  await first.done

  expect(first.call).toHaveBeenCalledTimes(1)
  expect(first.call).toHaveBeenLastCalledWith('traceObservation.read', {
    project: 'project:alpha',
    agent: PI_BOLT_AGENT_ID,
    limit: 1
  })
  const firstPrinted = first.output.mock.calls.join('\n')
  expect(firstPrinted).toContain(HANDLES.output)
  expect(firstPrinted).toContain('More: --cursor c1')
  first.output.mockClear()

  const second = await run(
    ['observe', 'retention-list', '--project', 'project:alpha', '--cursor', 'c1'],
    {
      status: 'page',
      events: [{ id: 'e2', scope: { branch: HANDLES.branch, session: HANDLES.session } }],
      contexts: { e2: { request: { evicted: [HANDLES.evicted] } } },
      cursor: 'c2',
      more: false,
      coverage: { refused: 0, removed: 0, missing: 0 }
    }
  )
  await second.done

  expect(second.call).toHaveBeenCalledTimes(1)
  expect(second.call).toHaveBeenLastCalledWith('traceObservation.read', {
    project: 'project:alpha',
    agent: PI_BOLT_AGENT_ID,
    cursor: 'c1'
  })
  const secondPrinted = second.output.mock.calls.join('\n')
  expect(secondPrinted).toContain(HANDLES.evicted)
  expect(secondPrinted).not.toContain('More: --cursor')
})

it('never returns event text or context in --json retention-list', async () => {
  const { output, done } = await run(
    ['observe', 'retention-list', '--project', 'project:alpha'],
    {
      status: 'page',
      events: [
        {
          id: 'e1',
          text: 'CANARY-SECRET-TEXT',
          scope: { branch: HANDLES.branch, session: HANDLES.session }
        }
      ],
      contexts: {
        e1: {
          result: {
            kind: 'read',
            output: HANDLES.output,
            source: 'CANARY-SOURCE',
            revision: HANDLES.revision,
            characters: 8000
          }
        }
      },
      cursor: 'c1',
      more: false,
      coverage: { refused: 0, removed: 0, missing: 0 }
    },
    true
  )
  await done

  const printed = output.mock.calls.join('\n')
  expect(printed).not.toContain('CANARY')
  const parsed = JSON.parse(printed)
  expect(parsed.result.outputs).toEqual([expect.objectContaining({ output: HANDLES.output })])
  expect(parsed.result).not.toHaveProperty('events')
  expect(parsed.result.cursor).toBe('c1')
  expect(parsed.result.more).toBe(false)
  expect(parsed.result.coverage).toEqual({ refused: 0, removed: 0, missing: 0 })
})

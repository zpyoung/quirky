import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/liaison-capability'
import { WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/liaison-summary-capability'
import type {
  Decision,
  StandingRule
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { exitCodeFor } from '../public-cli/exit-codes'
import { COMMAND_SPECS } from '../specs'
import { HANDLER_GROUPS } from '../handler-group-manifest'
import type { HandlerContext } from '../dispatch'
import { WORKSTREAM_HANDLERS } from './handlers'

const callMock = vi.fn()

function workstream(overrides: Partial<Workstream> = {}): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'Billing revamp',
    slug: 'billing-revamp',
    ownerHostId: 'host-1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: {
      provider: 'jira',
      key: 'PRO-123',
      url: 'https://example.test/PRO-123',
      title: 'Billing revamp'
    },
    branchBase: 'zpyoung/pro-123',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: {
      hostId: 'host-1',
      workspaceKey: 'folder:home',
      folderPath: '/home'
    },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch-1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members: [
      {
        hostId: 'host-1',
        workspaceKey: 'folder:m1',
        ownership: 'owned',
        repoIdentity: 'quirky',
        branch: 'zpyoung/pro-123/api',
        addedAt: '2026-12-01T00:00:00.000Z',
        addedBy: 'orchestrator'
      }
    ],
    todos: [
      {
        id: 'todo-1',
        text: 'Write the API',
        state: 'in-progress',
        ownerSessionId: 'worker-1',
        createdBy: 'orchestrator',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 'todo-2',
        text: 'Ship the UI',
        state: 'open',
        ownerSessionId: null,
        createdBy: 'user',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 'todo-3',
        text: 'Plan the rollout',
        state: 'done',
        ownerSessionId: null,
        createdBy: 'user',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      }
    ],
    activity: Array.from({ length: 12 }, (_, index) => ({
      at: `2026-12-01T00:${String(index).padStart(2, '0')}:00.000Z`,
      kind: 'milestone' as const,
      summary: `event ${index}`,
      subject: null
    })),
    ...overrides
  }
}

function response<T>(result: T) {
  return { id: 'rpc-1', ok: true, result }
}

function context(
  flags: [string, string | boolean][],
  overrides: { json?: boolean } = {}
): HandlerContext {
  return {
    flags: new Map(flags),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
    client: { call: callMock } as unknown as HandlerContext['client'],
    cwd: '/repo',
    json: overrides.json ?? false
  }
}

function primeCapabilities(capabilities: string[] = [WORKSTREAMS_RUNTIME_CAPABILITY]): void {
  callMock.mockResolvedValueOnce(response({ capabilities }))
}

function rpcCalls(): [string, unknown][] {
  return callMock.mock.calls
    .filter(([method]) => typeof method === 'string' && method.startsWith('workstream.'))
    .map(([method, params]) => [method, params])
}

beforeEach(() => {
  callMock.mockReset()
  process.exitCode = undefined
})

afterEach(() => {
  vi.restoreAllMocks()
})

const ESCALATE_FLAGS: [string, string][] = [
  ['worker', 'worker-1'],
  ['question', 'Overwrite?'],
  ['option', ['a=Allow', 'd=Deny'].join('\u0000')]
]

describe('quirky workstream capability gate', () => {
  it.each<[string, [string, string][]]>([
    ['workstream show', []],
    ['workstream todo add', [['text', 'do it']]],
    [
      'workstream todo update',
      [
        ['todo-id', 'todo-1'],
        ['text', 'renamed']
      ]
    ],
    ['workstream todo done', [['todo-id', 'todo-1']]],
    ['workstream todo reorder', [['todo-id', 'todo-1']]],
    ['workstream log', [['text', 'decided']]],
    ['workstream escalate', ESCALATE_FLAGS],
    ['workstream milestone', [['text', 'halfway']]],
    [
      'workstream attach-file',
      [
        ['worker', 'worker-1'],
        ['path', 'notes.md']
      ]
    ],
    ['workstream list', []]
  ])('%s fails as unsupported when workstreams.v1 is missing', async (command, flags) => {
    primeCapabilities(['something.else'])

    await expect(WORKSTREAM_HANDLERS[command](context(flags))).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('does not support workstreams')
    })
    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('status.get')
    expect(rpcCalls()).toEqual([])
  })

  it('treats an absent capabilities list as unsupported', async () => {
    callMock.mockResolvedValueOnce(response({}))

    await expect(WORKSTREAM_HANDLERS['workstream list'](context([]))).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
  })
})

describe('quirky workstream RPC mapping', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('show forwards --id to workstream.get', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstream: workstream(), liveWorkerCount: 3 }))

    await WORKSTREAM_HANDLERS['workstream show'](context([['id', 'ws-1']]))

    expect(rpcCalls()).toEqual([['workstream.get', { id: 'ws-1' }]])
  })

  it('show omits id so the app resolves it from the calling session', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstream: workstream(), liveWorkerCount: 3 }))

    await WORKSTREAM_HANDLERS['workstream show'](context([]))

    expect(rpcCalls()).toEqual([['workstream.get', {}]])
  })

  it('todo add sends the text and optional id', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))

    await WORKSTREAM_HANDLERS['workstream todo add'](
      context([
        ['text', 'Write docs'],
        ['id', 'ws-1']
      ])
    )

    expect(rpcCalls()).toEqual([['workstream.todoAdd', { id: 'ws-1', text: 'Write docs' }]])
  })

  it('todo update maps text, state, and owner', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))

    await WORKSTREAM_HANDLERS['workstream todo update'](
      context([
        ['todo-id', 'todo-1'],
        ['text', 'Write the API v2'],
        ['state', 'in-progress'],
        ['owner', 'worker-2']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.todoUpdate',
        {
          todoId: 'todo-1',
          text: 'Write the API v2',
          state: 'in-progress',
          ownerSessionId: 'worker-2'
        }
      ]
    ])
  })

  it('todo done sends state done', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))

    await WORKSTREAM_HANDLERS['workstream todo done'](context([['todo-id', 'todo-1']]))

    expect(rpcCalls()).toEqual([['workstream.todoUpdate', { todoId: 'todo-1', state: 'done' }]])
  })

  it('todo reorder sends the ids in the order given', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))

    await WORKSTREAM_HANDLERS['workstream todo reorder'](
      context([
        ['todo-id', ['todo-2', 'todo-1', 'todo-3'].join('\u0000')],
        ['id', 'ws-1']
      ])
    )

    expect(rpcCalls()).toEqual([
      ['workstream.todoReorder', { id: 'ws-1', todoIds: ['todo-2', 'todo-1', 'todo-3'] }]
    ])
  })

  it('log and milestone send the text', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response(undefined))
    primeCapabilities()
    callMock.mockResolvedValueOnce(response(undefined))

    await WORKSTREAM_HANDLERS['workstream log'](context([['text', 'Chose option B']]))
    await WORKSTREAM_HANDLERS['workstream milestone'](
      context([
        ['text', 'API merged'],
        ['id', 'ws-1']
      ])
    )

    expect(rpcCalls()).toEqual([
      ['workstream.log', { text: 'Chose option B' }],
      ['workstream.milestone', { id: 'ws-1', text: 'API merged' }]
    ])
  })

  it('escalate parses --option id=label pairs and prints the escalation id', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ escalationId: 'esc-9' }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream escalate'](
      context([
        ...ESCALATE_FLAGS.filter(([name]) => name !== 'option'),
        ['option', ['a=Allow', 'd=Deny = for now'].join('\u0000')],
        ['request', 'req-1'],
        ['id', 'ws-1']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.escalate',
        {
          workstreamId: 'ws-1',
          workerSessionId: 'worker-1',
          requestId: 'req-1',
          question: 'Overwrite?',
          options: [
            { id: 'a', label: 'Allow' },
            { id: 'd', label: 'Deny = for now' }
          ]
        }
      ]
    ])
    expect(String(log.mock.calls[0]?.[0])).toContain('esc-9')
  })

  it('attach-file sends the worker and path and prints the destination', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ destinationPath: '/ws/attachments/notes.md' }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream attach-file'](
      context([
        ['worker', 'worker-1'],
        ['path', 'docs/notes.md']
      ])
    )

    expect(rpcCalls()).toEqual([
      ['workstream.attachFile', { workerSessionId: 'worker-1', path: 'docs/notes.md' }]
    ])
    expect(String(log.mock.calls[0]?.[0])).toContain('/ws/attachments/notes.md')
  })

  it('list maps --archived and --query', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstreams: [] }))

    await WORKSTREAM_HANDLERS['workstream list'](
      context([
        ['archived', true],
        ['query', 'billing']
      ])
    )

    expect(rpcCalls()).toEqual([['workstream.list', { archived: true, query: 'billing' }]])
  })

  it('list sends no filters by default', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstreams: [] }))

    await WORKSTREAM_HANDLERS['workstream list'](context([]))

    expect(rpcCalls()).toEqual([['workstream.list', {}]])
  })
})

const LIAISON_CAPABILITIES = [WORKSTREAMS_RUNTIME_CAPABILITY, WORKSTREAM_LIAISON_RUNTIME_CAPABILITY]
const SUMMARY_CAPABILITIES = [
  ...LIAISON_CAPABILITIES,
  WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY
]
const SUMMARY_FLAGS: [string, string][] = [
  ['stand', 'API merged (PR #801)'],
  ['next', 'Open the UI PR'],
  ['reason', 'report']
]

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    id: 'dec_1',
    number: 1,
    question: 'Use the v2 API?',
    options: [
      { id: 'yes', label: 'Use it' },
      { id: 'no', label: 'Keep v1' }
    ],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'awaiting-liaison',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    ...overrides
  }
}

function rule(overrides: Partial<StandingRule> = {}): StandingRule {
  return {
    id: 'rule_1',
    text: 'Prefer the existing endpoint',
    createdBy: 'user',
    fromDecisionId: null,
    createdAt: '2026-12-03T00:00:00.000Z',
    removedAt: null,
    ...overrides
  }
}

describe('quirky workstream liaison commands', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('decision request parses options, refs, and the floor, keeping --worker out of the escalation source', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ decision: decision() }))

    await WORKSTREAM_HANDLERS['workstream decision request'](
      context([
        ['question', 'Use the v2 API?'],
        ['option', ['yes=Use it', 'no=Keep v1'].join('\u0000')],
        ['todo', ['todo-1', 'todo-2'].join('\u0000')],
        ['worker', 'worker-1'],
        ['floor', 'scope-change'],
        ['why', 'The old API is due to be retired.'],
        ['evidence', 'The upgrade passed the integration checks.'],
        ['consequence', 'New requests use v2.'],
        ['recovery', 'Switch the version setting back to v1.'],
        ['request', 'req-1']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.decisionRequest',
        {
          question: 'Use the v2 API?',
          options: [
            { id: 'yes', label: 'Use it' },
            { id: 'no', label: 'Keep v1' }
          ],
          refs: { todoIds: ['todo-1', 'todo-2'], workerSessionIds: ['worker-1'] },
          floor: 'scope-change',
          floorDetails: {
            why: 'The old API is due to be retired.',
            evidence: 'The upgrade passed the integration checks.',
            consequence: 'New requests use v2.',
            recovery: 'Switch the version setting back to v1.'
          },
          requestId: 'req-1'
        }
      ]
    ])
  })

  it('decision request sends no options for a free-text question', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ decision: decision() }))

    await WORKSTREAM_HANDLERS['workstream decision request'](context([['question', 'Why?']]))

    expect(rpcCalls()).toEqual([['workstream.decisionRequest', { question: 'Why?', options: [] }]])
  })

  it('decision settle sends the option or text with its precedent', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ decision: decision({ state: 'settled' }) }))
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ decision: decision({ state: 'settled' }) }))

    await WORKSTREAM_HANDLERS['workstream decision settle'](
      context([
        ['decision-id', 'dec_1'],
        ['option', 'yes'],
        ['precedent', 'dec_0']
      ])
    )
    await WORKSTREAM_HANDLERS['workstream decision settle'](
      context([
        ['decision-id', 'dec_2'],
        ['text', 'Use v2'],
        ['precedent', 'rule_1'],
        ['id', 'ws-1']
      ])
    )

    expect(rpcCalls()).toEqual([
      ['workstream.decisionSettle', { decisionId: 'dec_1', optionId: 'yes', precedentId: 'dec_0' }],
      [
        'workstream.decisionSettle',
        { id: 'ws-1', decisionId: 'dec_2', text: 'Use v2', precedentId: 'rule_1' }
      ]
    ])
  })

  it('decision pass sends an optional rewrite', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ decision: decision({ state: 'waiting-on-you' }) }))

    await WORKSTREAM_HANDLERS['workstream decision pass'](
      context([
        ['decision-id', 'dec_1'],
        ['question', 'Ship v2 this week?'],
        ['option', ['y=Ship', 'n=Wait'].join('\u0000')]
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.decisionPass',
        {
          decisionId: 'dec_1',
          question: 'Ship v2 this week?',
          options: [
            { id: 'y', label: 'Ship' },
            { id: 'n', label: 'Wait' }
          ]
        }
      ]
    ])
  })

  it('decision pass without a rewrite sends only the decision id', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ decision: decision({ state: 'waiting-on-you' }) }))

    await WORKSTREAM_HANDLERS['workstream decision pass'](context([['decision-id', 'dec_1']]))

    expect(rpcCalls()).toEqual([['workstream.decisionPass', { decisionId: 'dec_1' }]])
  })

  it('decision list filters by state and prints a table of decisions and active rules', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(
      response({
        decisions: [
          decision({ floor: 'irreversible', state: 'waiting-on-you' }),
          decision({
            id: 'dec_2',
            number: 2,
            state: 'settled',
            settlement: {
              by: 'liaison',
              optionId: 'yes',
              text: null,
              precedentId: 'rule_1',
              reopened: false,
              at: '2026-12-03T00:00:00.000Z'
            }
          })
        ],
        rules: [rule(), rule({ id: 'rule_2', text: 'Gone', removedAt: '2026-12-03T01:00:00.000Z' })]
      })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream decision list'](context([['state', 'settled']]))

    expect(rpcCalls()).toEqual([['workstream.decisionList', { state: 'settled' }]])
    const output = String(log.mock.calls[0]?.[0])
    expect(output).toContain('#1  waiting-on-you  floor:irreversible  dec_1  Use the v2 API?')
    expect(output).toContain('answer: yes: Use it (liaison, citing rule_1)')
    expect(output).toContain('rule_1  Prefer the existing endpoint')
    expect(output).not.toContain('rule_2')
  })

  it('decision list shows the original and presented wording and labels the answer from the set the user saw', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(
      response({
        decisions: [
          decision({
            state: 'settled',
            presented: {
              question: 'Ship the new endpoint today?',
              options: [
                { id: 'go', label: 'Ship today' },
                { id: 'wait', label: 'Hold' }
              ]
            },
            settlement: {
              by: 'user',
              optionId: 'go',
              text: null,
              precedentId: null,
              reopened: false,
              at: '2026-12-03T00:00:00.000Z'
            }
          })
        ],
        rules: []
      })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream decision list'](context([]))

    const output = String(log.mock.calls[0]?.[0])
    expect(output).toContain('dec_1  Use the v2 API?')
    expect(output).toContain('presented as: Ship the new endpoint today?')
    expect(output).toContain('yes: Use it')
    expect(output).toContain('go: Ship today')
    expect(output).toContain('answer: go: Ship today (user)')
  })

  it('decision list prints the raw envelope with --json', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    const listed = response({ decisions: [decision()], rules: [] })
    callMock.mockResolvedValueOnce(listed)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream decision list'](context([], { json: true }))

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(listed)
  })

  it('report sends the milestone flag and todo refs', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response(undefined))
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response(undefined))

    await WORKSTREAM_HANDLERS['workstream report'](
      context([
        ['text', 'API merged'],
        ['milestone', true],
        ['todo', 'todo-1']
      ])
    )
    await WORKSTREAM_HANDLERS['workstream report'](context([['text', 'Still going']]))

    expect(rpcCalls()).toEqual([
      ['workstream.report', { text: 'API merged', milestone: true, refs: { todoIds: ['todo-1'] } }],
      ['workstream.report', { text: 'Still going' }]
    ])
  })

  it('directive sends the text and todo refs', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response(undefined))

    await WORKSTREAM_HANDLERS['workstream directive'](
      context([
        ['text', 'Hold the release'],
        ['todo', ['todo-1', 'todo-2'].join('\u0000')]
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.directive',
        { text: 'Hold the release', refs: { todoIds: ['todo-1', 'todo-2'] } }
      ]
    ])
  })

  it('summary set sends all three parts, the reason and the workstream id', async () => {
    primeCapabilities(SUMMARY_CAPABILITIES)
    callMock.mockResolvedValueOnce(
      response({
        workstream: workstream({
          liaisonSummaries: [
            {
              version: 2,
              whereThingsStand: 'API merged (PR #801)',
              next: 'Open the UI PR',
              risks: 'Ordering untested',
              reason: 'milestone',
              writtenAt: '2026-12-03T11:48:00.000Z'
            }
          ]
        }),
        stored: true
      })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream summary set'](
      context([
        ['stand', 'API merged (PR #801)'],
        ['next', 'Open the UI PR'],
        ['risks', 'Ordering untested'],
        ['reason', 'milestone'],
        ['id', 'ws-1']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.summarySet',
        {
          id: 'ws-1',
          whereThingsStand: 'API merged (PR #801)',
          next: 'Open the UI PR',
          risks: 'Ordering untested',
          reason: 'milestone'
        }
      ]
    ])
    expect(String(log.mock.calls[0]?.[0])).toContain('version 2')
  })

  it('summary set omits id and risks when they are not passed, and says when nothing was stored', async () => {
    primeCapabilities(SUMMARY_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ workstream: workstream(), stored: false }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream summary set'](context(SUMMARY_FLAGS))

    expect(rpcCalls()).toEqual([
      [
        'workstream.summarySet',
        { whereThingsStand: 'API merged (PR #801)', next: 'Open the UI PR', reason: 'report' }
      ]
    ])
    expect(String(log.mock.calls[0]?.[0])).toContain('unchanged')
  })

  it('summary set needs the summary capability on top of the liaison one', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)

    await expect(
      WORKSTREAM_HANDLERS['workstream summary set'](context(SUMMARY_FLAGS))
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('liaison summary')
    })
    expect(rpcCalls()).toEqual([])

    callMock.mockReset()
    primeCapabilities()
    await expect(
      WORKSTREAM_HANDLERS['workstream summary set'](context(SUMMARY_FLAGS))
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(rpcCalls()).toEqual([])
  })

  it('rule add and remove send the text, origin decision, and rule id', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ rule: rule() }))
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response(undefined))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream rule add'](
      context([
        ['text', 'Prefer the existing endpoint'],
        ['from', 'dec_1'],
        ['id', 'ws-1']
      ])
    )
    await WORKSTREAM_HANDLERS['workstream rule rm'](
      context([
        ['rule-id', 'rule_1'],
        ['id', 'ws-1']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.ruleAdd',
        { id: 'ws-1', text: 'Prefer the existing endpoint', fromDecisionId: 'dec_1' }
      ],
      ['workstream.ruleRemove', { id: 'ws-1', ruleId: 'rule_1' }]
    ])
    expect(String(log.mock.calls[0]?.[0])).toContain('rule_1')
  })

  it('escalate sends --floor and needs the liaison capability only when it is used', async () => {
    primeCapabilities(LIAISON_CAPABILITIES)
    callMock.mockResolvedValueOnce(response({ escalationId: 'esc-1' }))

    await WORKSTREAM_HANDLERS['workstream escalate'](
      context([...ESCALATE_FLAGS, ['floor', 'irreversible']])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.escalate',
        {
          workerSessionId: 'worker-1',
          question: 'Overwrite?',
          options: [
            { id: 'a', label: 'Allow' },
            { id: 'd', label: 'Deny' }
          ],
          floor: 'irreversible'
        }
      ]
    ])

    callMock.mockReset()
    primeCapabilities()
    await expect(
      WORKSTREAM_HANDLERS['workstream escalate'](
        context([...ESCALATE_FLAGS, ['floor', 'irreversible']])
      )
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('liaison')
    })
    expect(rpcCalls()).toEqual([])

    callMock.mockReset()
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ escalationId: 'esc-2' }))
    await WORKSTREAM_HANDLERS['workstream escalate'](context(ESCALATE_FLAGS))
    expect(rpcCalls()).toHaveLength(1)
  })

  it.each<[string, string, [string, string | boolean][]]>([
    ['decision request without a question', 'workstream decision request', []],
    [
      'decision request with a malformed option',
      'workstream decision request',
      [
        ['question', 'Use v2?'],
        ['option', 'yes']
      ]
    ],
    [
      'decision request with an unknown floor',
      'workstream decision request',
      [
        ['question', 'Use v2?'],
        ['floor', 'whenever']
      ]
    ],
    [
      'decision settle with neither option nor text',
      'workstream decision settle',
      [
        ['decision-id', 'dec_1'],
        ['precedent', 'dec_0']
      ]
    ],
    [
      'decision settle with both option and text',
      'workstream decision settle',
      [
        ['decision-id', 'dec_1'],
        ['option', 'yes'],
        ['text', 'Use v2'],
        ['precedent', 'dec_0']
      ]
    ],
    [
      'decision settle without a precedent',
      'workstream decision settle',
      [
        ['decision-id', 'dec_1'],
        ['option', 'yes']
      ]
    ],
    ['decision list with an unknown state', 'workstream decision list', [['state', 'open']]],
    ['report without text', 'workstream report', []],
    ['directive without text', 'workstream directive', []],
    [
      'summary set without the Where things stand part',
      'workstream summary set',
      [
        ['next', 'Open the UI PR'],
        ['reason', 'report']
      ]
    ],
    [
      'summary set without a next part',
      'workstream summary set',
      [
        ['stand', 'API merged'],
        ['reason', 'report']
      ]
    ],
    [
      'summary set with an unknown reason',
      'workstream summary set',
      [
        ['stand', 'API merged'],
        ['next', 'Open the UI PR'],
        ['reason', 'first-report']
      ]
    ],
    ['rule add without text', 'workstream rule add', []],
    ['rule rm without an id', 'workstream rule rm', []]
  ])('%s exits 2 without contacting the app', async (_name, command, flags) => {
    const failure = await WORKSTREAM_HANDLERS[command](context(flags)).catch(
      (error: unknown) => error
    )

    expect(failure).toMatchObject({ code: 'invalid_argument' })
    expect(exitCodeFor(failure)).toBe(2)
    expect(callMock).not.toHaveBeenCalled()
  })

  it('refuses every liaison command when the runtime has workstreams but no liaison', async () => {
    for (const command of ['workstream decision list', 'workstream report', 'workstream rule rm']) {
      callMock.mockReset()
      primeCapabilities()

      await expect(
        WORKSTREAM_HANDLERS[command](
          context([
            ['text', 'x'],
            ['rule-id', 'rule_1']
          ])
        )
      ).rejects.toMatchObject({ code: 'incompatible_runtime' })
      expect(rpcCalls()).toEqual([])
    }
  })
})

describe('quirky workstream usage errors', () => {
  it.each<[string, string, [string, string | boolean][]]>([
    [
      'escalate with a single option',
      'workstream escalate',
      [
        ['worker', 'worker-1'],
        ['question', 'Overwrite?'],
        ['option', 'a=Allow']
      ]
    ],
    [
      'escalate with no options',
      'workstream escalate',
      [
        ['worker', 'worker-1'],
        ['question', 'Overwrite?']
      ]
    ],
    [
      'escalate with a malformed option',
      'workstream escalate',
      [
        ['worker', 'worker-1'],
        ['question', 'Overwrite?'],
        ['option', ['a=Allow', 'deny'].join('\u0000')]
      ]
    ],
    [
      'escalate with duplicate option ids',
      'workstream escalate',
      [
        ['worker', 'worker-1'],
        ['question', 'Overwrite?'],
        ['option', ['a=Allow', 'a=Deny'].join('\u0000')]
      ]
    ],
    [
      'escalate without a worker',
      'workstream escalate',
      [
        ['question', 'Overwrite?'],
        ['option', ['a=Allow', 'd=Deny'].join('\u0000')]
      ]
    ],
    ['todo add without text', 'workstream todo add', []],
    [
      'todo update with an unknown state',
      'workstream todo update',
      [
        ['todo-id', 'todo-1'],
        ['state', 'blocked']
      ]
    ],
    ['todo update with nothing to change', 'workstream todo update', [['todo-id', 'todo-1']]],
    ['todo reorder with no ids', 'workstream todo reorder', []],
    ['attach-file without a worker', 'workstream attach-file', [['path', 'notes.md']]]
  ])('%s exits 2 without contacting the app', async (_name, command, flags) => {
    const failure = await WORKSTREAM_HANDLERS[command](context(flags)).catch(
      (error: unknown) => error
    )

    expect(failure).toMatchObject({ code: 'invalid_argument' })
    expect(exitCodeFor(failure)).toBe(2)
    expect(callMock).not.toHaveBeenCalled()
  })
})

describe('quirky workstream server errors', () => {
  it('lets a workstream error code and message reach the caller', async () => {
    primeCapabilities()
    const serverError = Object.assign(new Error('Todo todo-9 does not exist'), {
      code: 'todo_not_found'
    })
    callMock.mockRejectedValueOnce(serverError)

    await expect(
      WORKSTREAM_HANDLERS['workstream todo done'](context([['todo-id', 'todo-9']]))
    ).rejects.toMatchObject({ code: 'todo_not_found', message: 'Todo todo-9 does not exist' })
  })
})

describe('quirky workstream output', () => {
  it('show text includes the worker count, members, todos, and the last 10 activity entries', async () => {
    primeCapabilities()
    callMock.mockResolvedValueOnce(response({ workstream: workstream(), liveWorkerCount: 3 }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream show'](context([]))

    const output = String(log.mock.calls[0]?.[0])
    expect(output).toContain('Billing revamp')
    expect(output).toContain('PRO-123')
    expect(output).toContain('zpyoung/pro-123')
    expect(output).toContain('Workers 3 of 4')
    expect(output).toContain('running')
    expect(output).toContain('quirky  owned  zpyoung/pro-123/api')
    expect(output).toContain('[~] Write the API')
    expect(output).toContain('worker-1')
    expect(output).toContain('[ ] Ship the UI')
    expect(output).toContain('[x] Plan the rollout')
    expect(output).toContain('event 11')
    expect(output).toContain('event 2')
    expect(output).not.toContain('event 1\n')
    expect(output).not.toContain('event 0')
  })

  it('prints the raw response envelope with --json', async () => {
    primeCapabilities()
    const shown = response({ workstream: workstream(), liveWorkerCount: 3 })
    callMock.mockResolvedValueOnce(shown)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream show'](context([], { json: true }))

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(shown)
  })

  it('prints the raw envelope for list with --json', async () => {
    primeCapabilities()
    const listed = response({ workstreams: [] })
    callMock.mockResolvedValueOnce(listed)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await WORKSTREAM_HANDLERS['workstream list'](context([], { json: true }))

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual(listed)
  })
})

describe('quirky workstream registration', () => {
  it('declares a spec and a manifest key for every handler', () => {
    const specPaths = new Set(COMMAND_SPECS.map((spec) => spec.path.join(' ')))
    const manifestKeys = new Set(
      HANDLER_GROUPS.filter((group) => group.name === 'workstream').flatMap((group) => group.keys)
    )
    for (const key of Object.keys(WORKSTREAM_HANDLERS)) {
      expect(specPaths.has(key)).toBe(true)
      expect(manifestKeys.has(key)).toBe(true)
    }
    expect(manifestKeys.size).toBe(Object.keys(WORKSTREAM_HANDLERS).length)
  })
})

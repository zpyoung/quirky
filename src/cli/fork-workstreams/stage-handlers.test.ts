import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import { WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/pipeline-capability'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { HandlerContext } from '../dispatch'
import { exitCodeFor } from '../public-cli/exit-codes'
import { RuntimeClientError } from '../runtime/types'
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
    todos: [],
    activity: [],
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

describe('quirky workstream stage commands', () => {
  const PIPELINE_CAPS = [WORKSTREAMS_RUNTIME_CAPABILITY, WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY]

  it('reports an older owner host without falling back to a different file route', async () => {
    callMock.mockRejectedValueOnce(new RuntimeClientError('method_not_found', 'Unknown method'))
    await expect(
      WORKSTREAM_HANDLERS['workstream stage inspect'](context([['id', 'ws-1']]))
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(callMock).toHaveBeenCalledTimes(1)
  })

  it('gates pipeline control verbs on workstream-pipelines.v1', async () => {
    const cases: [string, [string, string | boolean][]][] = [
      ['workstream stage show', []],
      [
        'workstream stage launch',
        [
          ['role', 'work'],
          ['brief', 'go']
        ]
      ],
      ['workstream stage advance', []],
      ['workstream stage skip', [['reason', 'none']]],
      [
        'workstream stage verdict',
        [
          ['pass', true],
          ['summary', 'ok']
        ]
      ],
      ['workstream stage handoff', [['note', 'done']]]
    ]
    for (const [command, flags] of cases) {
      primeCapabilities([WORKSTREAMS_RUNTIME_CAPABILITY])
      await expect(WORKSTREAM_HANDLERS[command](context(flags))).rejects.toMatchObject({
        code: 'incompatible_runtime'
      })
    }
  })

  it('maps workstream stage show with optional stageId and --id', async () => {
    primeCapabilities(PIPELINE_CAPS)
    callMock.mockResolvedValueOnce(
      response({
        stage: {
          pipelineId: 'feature',
          pipelineName: 'Feature',
          stage: {
            id: 'review',
            name: 'Review',
            skill: null,
            prompt: 'Review',
            interactive: false,
            cast: null,
            continueSession: false,
            gate: { kind: 'reviewer' },
            rounds: null,
            inputs: [],
            outputs: [],
            handoffTemplate: null,
            handoffApproval: false,
            skipConditions: [],
            required: true,
            limits: {
              softMinutes: 30,
              hardMinutes: 60,
              idleMinutes: 10,
              noProgressMinutes: 20,
              relaunches: 2
            }
          },
          state: {
            stageId: 'review',
            status: 'open',
            round: 1,
            attempts: 0,
            relaunches: 0,
            consecutiveCheckErrors: 0,
            extraRounds: 0,
            extraAttempts: 0,
            extraRelaunches: 0,
            castOverrides: {},
            allowPromptOnly: false,
            startingCommitByMember: {},
            sessions: [],
            rounds: [],
            verdicts: [],
            gateResults: [],
            gateRun: null,
            checkWrittenPaths: {},
            declaredTest: null,
            lockedTest: null,
            reproTestModifiedByFix: false,
            outputs: {},
            handoffNote: null,
            passedBy: null,
            skippedBy: null,
            skipReason: null,
            openedAt: null,
            finishedAt: null
          },
          previousHandoff: null,
          resolvedInputs: {}
        }
      })
    )

    await WORKSTREAM_HANDLERS['workstream stage show'](
      context([
        ['id', 'ws_1'],
        ['stage', 'review']
      ])
    )

    expect(rpcCalls()).toEqual([['workstream.stageShow', { id: 'ws_1', stageId: 'review' }]])
  })

  it('maps workstream stage launch with all flags', async () => {
    primeCapabilities(PIPELINE_CAPS)
    callMock.mockResolvedValueOnce(
      response({
        ok: true,
        workstream: workstream(),
        binding: {
          sessionId: 'claude_check_1',
          role: 'check',
          memberKey: 'worktree:repo::/w/api',
          hostId: 'local',
          surface: 'chat',
          agent: 'claude',
          model: null,
          family: 'claude',
          castReason: 'rule',
          round: 1,
          relaunchOf: null,
          taintedAsAuthor: false,
          startedAt: '2026-12-07T00:00:00.000Z',
          endedAt: null
        }
      })
    )

    await WORKSTREAM_HANDLERS['workstream stage launch'](
      context([
        ['role', 'check'],
        ['stage', 'review'],
        ['member', 'worktree:repo::/w/api'],
        ['host', 'local'],
        ['relaunch', true],
        ['brief', 'Review changes']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.stageLaunch',
        {
          stageId: 'review',
          role: 'check',
          memberWorkspaceKey: 'worktree:repo::/w/api',
          memberHostId: 'local',
          relaunch: true,
          brief: 'Review changes'
        }
      ]
    ])
  })

  it('maps workstream stage advance and skip', async () => {
    primeCapabilities(PIPELINE_CAPS)
    callMock.mockResolvedValueOnce(response({ outcome: 'passed', workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage advance'](context([['stage', 'impl']]))

    primeCapabilities(PIPELINE_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage skip'](
      context([
        ['stage', 'simplify'],
        ['reason', 'Small diff']
      ])
    )

    expect(rpcCalls()).toEqual([
      ['workstream.stageAdvance', { stageId: 'impl' }],
      ['workstream.stageSkipRequest', { stageId: 'simplify', reason: 'Small diff' }]
    ])
  })

  it('maps workstream stage verdict for --pass and --fail with repeatable --finding-key and --relayed-from', async () => {
    primeCapabilities(PIPELINE_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage verdict'](
      context([
        ['fail', true],
        ['summary', 'Found 2 bugs'],
        ['finding-key', ['null-check', 'race'].join('\u0000')],
        ['relayed-from', 'term_remote_check']
      ])
    )

    primeCapabilities(PIPELINE_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage verdict'](
      context([
        ['pass', true],
        ['summary', 'LGTM'],
        ['stage', 'review']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.stageVerdict',
        {
          verdict: 'fail',
          summary: 'Found 2 bugs',
          findingKeys: ['null-check', 'race'],
          relayedFrom: 'term_remote_check'
        }
      ],
      [
        'workstream.stageVerdict',
        {
          stageId: 'review',
          verdict: 'pass',
          summary: 'LGTM',
          findingKeys: []
        }
      ]
    ])
  })

  it('maps workstream stage handoff with repeatable --output, --test-command, and --test-file', async () => {
    primeCapabilities(PIPELINE_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage handoff'](
      context([
        ['stage', 'reproduce'],
        ['note', 'Repro fails at base'],
        ['output', ['plan=docs/plan.md', 'notes=docs/notes.md'].join('\u0000')],
        ['test-command', 'vitest run tests/repro.test.ts'],
        ['test-file', 'tests/repro.test.ts']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.stageHandoff',
        {
          stageId: 'reproduce',
          note: 'Repro fails at base',
          outputs: { plan: 'docs/plan.md', notes: 'docs/notes.md' },
          testCommand: 'vitest run tests/repro.test.ts',
          testFile: 'tests/repro.test.ts'
        }
      ]
    ])
  })

  it.each<[string, string, [string, string | boolean][]]>([
    ['stage verdict without --pass or --fail', 'workstream stage verdict', [['summary', 'ok']]],
    [
      'stage verdict with both --pass and --fail',
      'workstream stage verdict',
      [
        ['pass', true],
        ['fail', true],
        ['summary', 'ok']
      ]
    ],
    [
      'stage verdict --fail without --finding-key',
      'workstream stage verdict',
      [
        ['fail', true],
        ['summary', 'bugs']
      ]
    ],
    [
      'stage handoff with malformed --output',
      'workstream stage handoff',
      [
        ['note', 'done'],
        ['output', 'missing-equals']
      ]
    ]
  ])('%s exits 2 without contacting the app', async (_name, command, flags) => {
    const failure = await WORKSTREAM_HANDLERS[command](context(flags)).catch(
      (error: unknown) => error
    )

    expect(failure).toMatchObject({ code: 'invalid_argument' })
    expect(exitCodeFor(failure)).toBe(2)
    expect(callMock).not.toHaveBeenCalled()
  })
})

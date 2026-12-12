import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import {
  WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY,
  WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY
} from '../../shared/fork-workstreams/pipeline-capability'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { HandlerContext } from '../dispatch'
import { exitCodeFor } from '../public-cli/exit-codes'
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

  it('gates all stage verbs on workstream-pipelines.v1', async () => {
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

describe('quirky workstream stage-kind verbs', () => {
  const KIND_CAPS = [
    WORKSTREAMS_RUNTIME_CAPABILITY,
    WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY,
    WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY
  ]
  const TASK = {
    id: 'T1',
    title: 'Add the endpoint',
    contract: 'Expose GET /x',
    acceptance: ['pnpm test'],
    scopeFiles: ['src/x.ts'],
    memberKey: 'worktree:repo::/w/api',
    dependsOn: [],
    orderAfter: []
  }
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'stage-kind-cli-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function fileWith(name: string, content: unknown): string {
    const path = join(dir, name)
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
    return path
  }

  it('sends the parsed tasks of tasks submit --file to workstream.stageTasksSubmit', async () => {
    primeCapabilities(KIND_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))

    await WORKSTREAM_HANDLERS['workstream stage tasks submit'](
      context([
        ['file', fileWith('tasks.json', [TASK])],
        ['stage', 'implement'],
        ['id', 'ws_1']
      ])
    )

    expect(rpcCalls()).toEqual([
      ['workstream.stageTasksSubmit', { id: 'ws_1', stageId: 'implement', tasks: [TASK] }]
    ])
  })

  it('accepts an object with a tasks array and sends amend bodies as given', async () => {
    primeCapabilities(KIND_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage tasks submit'](
      context([['file', fileWith('tasks.json', { tasks: [TASK] })]])
    )
    primeCapabilities(KIND_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage tasks amend'](
      context([
        [
          'file',
          fileWith('amend.json', {
            add: [{ ...TASK, id: 'T2' }],
            reclassify: [{ from: 'T2', to: 'T1', as: 'ordering' }]
          })
        ]
      ])
    )

    expect(rpcCalls()).toEqual([
      ['workstream.stageTasksSubmit', { tasks: [TASK] }],
      [
        'workstream.stageTasksAmend',
        {
          add: [{ ...TASK, id: 'T2' }],
          reclassify: [{ from: 'T2', to: 'T1', as: 'ordering' }]
        }
      ]
    ])
  })

  it.each<[string, string, string | undefined]>([
    ['invalid JSON', '{not json', '--file is not valid JSON'],
    ['a task missing required fields', JSON.stringify([{ id: 'T1' }]), '0.title'],
    ['a missing file', '', 'Could not read --file']
  ])(
    'tasks submit --file with %s exits 2 without contacting the app',
    async (_name, body, issue) => {
      const path = body === '' ? join(dir, 'absent.json') : fileWith('bad.json', body)

      const failure = await WORKSTREAM_HANDLERS['workstream stage tasks submit'](
        context([['file', path]])
      ).catch((error: unknown) => error)

      expect(failure).toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining(issue ?? '')
      })
      expect(exitCodeFor(failure)).toBe(2)
      expect(callMock).not.toHaveBeenCalled()
    }
  )

  it('refuses every stage-kind verb on a runtime without workstream-pipelines-stage-kinds.v1', async () => {
    const cases: [string, [string, string | boolean][]][] = [
      ['workstream stage tasks submit', [['file', fileWith('t.json', [TASK])]]],
      ['workstream stage tasks amend', [['file', fileWith('a.json', {})]]],
      [
        'workstream stage task',
        [
          ['action', 'drop'],
          ['task', 'T1'],
          ['reason', 'obsolete']
        ]
      ],
      [
        'workstream stage rework',
        [
          ['checkpoint', 'cp1'],
          ['task', 'T1'],
          ['reason', 'stale']
        ]
      ],
      ['workstream stage lens-relaunch', [['lens', 'correctness']]],
      ['workstream stage rulings', [['file', fileWith('r.json', [])]]],
      ['workstream stage fix-packets', [['file', fileWith('p.json', [])]]]
    ]
    for (const [command, flags] of cases) {
      primeCapabilities([WORKSTREAMS_RUNTIME_CAPABILITY, WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY])
      await expect(WORKSTREAM_HANDLERS[command](context(flags)), command).rejects.toMatchObject({
        code: 'incompatible_runtime'
      })
    }
    expect(rpcCalls()).toEqual([])
  })

  it('maps stage task with its action, repeatable --add-scope, contract file and head', async () => {
    primeCapabilities(KIND_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage task'](
      context([
        ['action', 'widen'],
        ['task', 'T3'],
        ['add-scope', ['src/a.ts', 'src/b.ts'].join('\u0000')],
        ['contract-file', fileWith('contract.md', 'New contract')],
        ['reason', 'shared type lives here']
      ])
    )
    primeCapabilities(KIND_CAPS)
    callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
    await WORKSTREAM_HANDLERS['workstream stage task'](
      context([
        ['action', 'complete'],
        ['task', 'T3'],
        ['head', 'abc123'],
        ['reason', 'finished by hand']
      ])
    )

    expect(rpcCalls()).toEqual([
      [
        'workstream.stageTaskAction',
        {
          taskId: 'T3',
          action: 'widen',
          addScope: ['src/a.ts', 'src/b.ts'],
          contract: 'New contract',
          reason: 'shared type lives here'
        }
      ],
      [
        'workstream.stageTaskAction',
        { taskId: 'T3', action: 'complete', head: 'abc123', reason: 'finished by hand' }
      ]
    ])
  })

  it('rejects an unknown stage task action before contacting the app', async () => {
    const failure = await WORKSTREAM_HANDLERS['workstream stage task'](
      context([
        ['action', 'explode'],
        ['task', 'T1'],
        ['reason', 'x']
      ])
    ).catch((error: unknown) => error)

    expect(failure).toMatchObject({ code: 'invalid_argument' })
    expect(callMock).not.toHaveBeenCalled()
  })

  it('maps rework, lens-relaunch, lens-report, rulings and fix-packets to their methods', async () => {
    const report = {
      lensId: 'correctness',
      sessionId: 'claude_lens_1',
      status: 'reported',
      findings: [],
      suppressedCount: 0,
      contestedCount: 0,
      advisoryCount: 0
    }
    const ruling = {
      findingId: 'COR-1',
      decision: 'accept',
      effectiveSeverity: null,
      reason: 'real bug',
      by: 'orchestrator',
      at: '2026-12-01T00:00:00.000Z'
    }
    const packet = {
      id: 'P1',
      findingIds: ['COR-1'],
      scopeFiles: ['src/x.ts'],
      acceptance: ['pnpm test'],
      brief: 'Fix it',
      memberKey: 'worktree:repo::/w/api'
    }
    const steps: [string, [string, string | boolean][]][] = [
      [
        'workstream stage rework',
        [
          ['checkpoint', 'cp1'],
          ['task', 'T4'],
          ['reason', 'builds on T2']
        ]
      ],
      ['workstream stage lens-relaunch', [['lens', 'security-failure-modes']]],
      ['workstream stage lens-report', [['file', fileWith('report.json', report)]]],
      ['workstream stage rulings', [['file', fileWith('rulings.json', [ruling])]]],
      ['workstream stage fix-packets', [['file', fileWith('packets.json', { packets: [packet] })]]]
    ]
    for (const [command, flags] of steps) {
      primeCapabilities(KIND_CAPS)
      callMock.mockResolvedValueOnce(response({ workstream: workstream() }))
      await WORKSTREAM_HANDLERS[command](context(flags))
    }

    expect(rpcCalls()).toEqual([
      ['workstream.stageRework', { checkpointId: 'cp1', taskId: 'T4', reason: 'builds on T2' }],
      ['workstream.stageLensRelaunch', { lensId: 'security-failure-modes' }],
      ['workstream.stageLensReport', { report }],
      ['workstream.stageRulings', { rulings: [ruling] }],
      ['workstream.stageFixPackets', { packets: [packet] }]
    ])
  })
})

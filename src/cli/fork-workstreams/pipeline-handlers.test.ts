import { afterEach, describe, expect, it, vi } from 'vitest'
import { WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/one-off-run'
import type { OneOffOutcome, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { HandlerContext } from '../dispatch'
import { exitCodeFor } from '../public-cli/exit-codes'
import { RuntimeClientError } from '../runtime/types'
import {
  PIPELINE_HANDLERS,
  buildStartParams,
  oneOffWaitExitCode,
  parseIssueRef,
  waitForRunToSettle
} from './pipeline-handlers'

function ok(result: unknown) {
  return { id: '1', ok: true, result, _meta: { runtimeId: 'r' } }
}

const STATUS_OK = ok({ capabilities: [WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY] })

type RunState = Pick<Workstream, 'oneOff' | 'decisions'>

function run(outcome: OneOffOutcome | null, decisions: RunState['decisions'] = []): RunState {
  return {
    oneOff: {
      workspaceKey: 'worktree:repo::/tmp/wt',
      hostId: 'local',
      workspaceLabel: 'wt',
      goal: 'goal',
      startedBy: { kind: 'user' },
      startedAt: '2026-12-10T00:00:00.000Z',
      outcome,
      prUrl: null
    },
    decisions
  }
}

function openDecision(): NonNullable<RunState['decisions']>[number] {
  // SAFETY: only the fields the waiting predicate reads are populated
  return { state: 'waiting-on-you', retired: false, batchId: null, sentAt: null } as never
}

describe('oneOffWaitExitCode', () => {
  it('exits 0 when the run finished', () => {
    expect(oneOffWaitExitCode(run('finished'))).toBe(0)
  })

  it('exits 1 when the run was stopped or its worktree removed', () => {
    expect(oneOffWaitExitCode(run('stopped'))).toBe(1)
    expect(oneOffWaitExitCode(run('worktree-removed'))).toBe(1)
  })

  it('keeps waiting while the run is active with no decision waiting', () => {
    expect(oneOffWaitExitCode(run(null))).toBeNull()
  })

  it('exits 3 while a decision is waiting on the user', () => {
    expect(oneOffWaitExitCode(run(null, [openDecision()]))).toBe(3)
  })
})

describe('waitForRunToSettle', () => {
  it('polls until the outcome is set', async () => {
    const states = [run(null), run(null), run('finished')]
    const fetchRun = vi.fn(async () => {
      // SAFETY: the wait only reads oneOff, decisions and id
      return { id: 'run-1', ...states.shift() } as Workstream
    })
    const sleep = vi.fn(async () => {})
    const settled = await waitForRunToSettle(fetchRun, sleep)
    expect(settled.exitCode).toBe(0)
    expect(fetchRun).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(5_000)
  })

  it('rejects a record that is not a pipeline run', async () => {
    // SAFETY: only id and oneOff are read before the rejection
    const notOneOff = { id: 'ws-1', oneOff: null } as Workstream
    await expect(
      waitForRunToSettle(
        async () => notOneOff,
        async () => {}
      )
    ).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  })
})

describe('parseIssueRef', () => {
  it('reads GitHub shorthand and URLs', () => {
    expect(parseIssueRef('acme/app#12')).toMatchObject({ provider: 'github', key: 'acme/app#12' })
    expect(parseIssueRef('https://github.com/acme/app/issues/12')).toMatchObject({
      provider: 'github',
      key: 'acme/app#12'
    })
  })

  it('reads Quirky keys, Linear and Jira URLs', () => {
    expect(parseIssueRef('qrk-41')).toMatchObject({ provider: 'quirky', key: 'QRK-41', url: '' })
    expect(parseIssueRef('https://linear.app/acme/issue/ENG-7/fix-login')).toMatchObject({
      provider: 'linear',
      key: 'ENG-7'
    })
    expect(parseIssueRef('https://acme.atlassian.net/browse/PRO-9')).toMatchObject({
      provider: 'jira',
      key: 'PRO-9'
    })
  })

  it('rejects anything else with exit code 2', () => {
    let error: unknown
    try {
      parseIssueRef('nonsense')
    } catch (caught) {
      error = caught
    }
    expect(exitCodeFor(error)).toBe(2)
  })
})

describe('buildStartParams', () => {
  const workspace = { workspaceKey: 'worktree:repo::/tmp/wt', hostId: 'local' }

  it('maps flags to start params', () => {
    const flags = new Map<string, string | boolean>([
      ['pipeline', 'feature'],
      ['goal', 'Add CSV export'],
      ['issue', 'QRK-12'],
      ['start-stage', 'spec'],
      ['orchestrator', 'claude']
    ])
    expect(buildStartParams(flags, workspace)).toEqual({
      workspaceKey: 'worktree:repo::/tmp/wt',
      hostId: 'local',
      pipelineId: 'feature',
      goal: 'Add CSV export',
      tracker: { provider: 'quirky', key: 'QRK-12', url: '', title: 'QRK-12' },
      startStageId: 'spec',
      orchestratorAgent: 'claude'
    })
  })

  it('omits optional params that were not passed', () => {
    const flags = new Map<string, string | boolean>([['pipeline', 'bug']])
    expect(buildStartParams(flags, { workspaceKey: 'folder:abc' })).toEqual({
      workspaceKey: 'folder:abc',
      pipelineId: 'bug'
    })
  })

  it('requires --pipeline', () => {
    expect(() => buildStartParams(new Map(), workspace)).toThrow('Missing required --pipeline')
  })
})

describe('pipeline run refusals', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('exits 2 and keeps the server reason for a refused start', async () => {
    const reason = 'Bug pipeline is running here (Review, 2 of 4)'
    const call = vi.fn(async (method: string) => {
      if (method === 'status.get') {
        return {
          id: '1',
          ok: true,
          result: { capabilities: [WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY] },
          _meta: { runtimeId: 'r' }
        }
      }
      if (method === 'worktree.show') {
        return ok({ worktree: { id: 'repo::/tmp/wt', path: '/tmp/wt' } })
      }
      throw new RuntimeClientError('one_off_run_active', reason)
    })
    const context: HandlerContext = {
      flags: new Map<string, string | boolean>([
        ['pipeline', 'bug'],
        ['goal', 'fix it'],
        ['worktree', 'worktree:repo::/tmp/wt']
      ]),
      // SAFETY: the handler only calls client.call
      client: { call } as never,
      cwd: '/tmp',
      json: true
    }
    const handler = PIPELINE_HANDLERS['pipeline run']
    const error = await handler(context).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'invalid_argument', message: reason })
    expect(exitCodeFor(error)).toBe(2)
  })
})

describe('pipeline run host resolution', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  function contextWith(
    call: (method: string, params?: unknown) => unknown,
    flags: [string, string | boolean][],
    json = true
  ): HandlerContext {
    return {
      flags: new Map<string, string | boolean>([['pipeline', 'bug'], ...flags]),
      // SAFETY: the handler only calls client.call
      client: { call } as never,
      cwd: '/remote/wt/src',
      json
    }
  }

  const startResult = ok({ workstream: { id: 'run-1', pipelineRun: null }, warnings: [] })

  it('sends the host of the enclosing worktree when --worktree is omitted', async () => {
    vi.stubEnv('QUIRKY_ORCHESTRATION_COMPATIBILITY_HOST_KIND', 'ssh')
    vi.stubEnv('QUIRKY_ORCHESTRATION_COMPATIBILITY_HOST_ID', 'box')
    vi.stubEnv('QUIRKY_ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION', 'inc')
    vi.stubEnv('QUIRKY_ORCHESTRATION_COMPATIBILITY_ATTACHMENT', 'att')
    const hostId = 'ssh:box'
    const call = vi.fn(async (method: string) => {
      if (method === 'status.get') {
        return STATUS_OK
      }
      if (method === 'worktree.list') {
        return ok({ worktrees: [{ id: 'repo::/remote/wt', path: '/remote/wt', hostId }] })
      }
      return startResult
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await PIPELINE_HANDLERS['pipeline run'](contextWith(call, []))
    expect(call).toHaveBeenCalledWith(
      'workstream.oneOffStart',
      expect.objectContaining({ hostId, workspaceKey: 'worktree:repo::/remote/wt' })
    )
  })

  it('resolves a worktree workspace key to its host', async () => {
    const call = vi.fn(async (method: string) => {
      if (method === 'status.get') {
        return STATUS_OK
      }
      if (method === 'worktree.show') {
        return ok({ worktree: { id: 'repo::/remote/wt', path: '/remote/wt', hostId: 'ssh:box' } })
      }
      return startResult
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await PIPELINE_HANDLERS['pipeline run'](
      contextWith(call, [['worktree', 'worktree:repo::/remote/wt']])
    )
    expect(call).toHaveBeenCalledWith('worktree.show', { worktree: 'id:repo::/remote/wt' })
    expect(call).toHaveBeenCalledWith(
      'workstream.oneOffStart',
      expect.objectContaining({ hostId: 'ssh:box', workspaceKey: 'worktree:repo::/remote/wt' })
    )
  })

  it('resolves a folder workspace key to its execution host', async () => {
    const call = vi.fn(async (method: string) => {
      if (method === 'status.get') {
        return STATUS_OK
      }
      if (method === 'folderWorkspace.list') {
        return ok({ folderWorkspaces: [{ id: 'abc', executionHostId: 'ssh:box' }] })
      }
      return startResult
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await PIPELINE_HANDLERS['pipeline run'](contextWith(call, [['worktree', 'folder:abc']]))
    expect(call).toHaveBeenCalledWith(
      'workstream.oneOffStart',
      expect.objectContaining({ hostId: 'ssh:box', workspaceKey: 'folder:abc' })
    )
  })

  it('prints one JSON document with the start summary and the wait result for --wait --json', async () => {
    const finished = {
      id: 'run-1',
      ...run('finished'),
      pipelineRun: null
    }
    const call = vi.fn(async (method: string) => {
      if (method === 'status.get') {
        return STATUS_OK
      }
      if (method === 'worktree.show') {
        return ok({ worktree: { id: 'repo::/tmp/wt', path: '/tmp/wt' } })
      }
      if (method === 'workstream.get') {
        return ok({ workstream: finished })
      }
      return ok({
        workstream: { id: 'run-1', pipelineRun: null },
        warnings: [{ kind: 'dirty-files', count: 2 }]
      })
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await PIPELINE_HANDLERS['pipeline run'](
      contextWith(call, [
        ['worktree', 'worktree:repo::/tmp/wt'],
        ['wait', true]
      ])
    )
    expect(log).toHaveBeenCalledTimes(1)
    const printed = JSON.parse(String(log.mock.calls[0]?.[0]))
    expect(printed.result).toMatchObject({
      runId: 'run-1',
      stage: null,
      stageIndex: 0,
      stageCount: 0,
      warnings: [{ kind: 'dirty-files', count: 2 }],
      outcome: 'finished',
      waitingDecisions: 0,
      prUrl: null
    })
  })
})

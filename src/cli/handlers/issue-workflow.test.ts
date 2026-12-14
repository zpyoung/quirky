import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callMock = vi.fn()

vi.mock('../runtime-client', () => {
  class RuntimeClient {
    readonly isRemote = false
    call = callMock
    getCliStatus = vi.fn()
    openQuirky = vi.fn()
  }

  class RuntimeClientError extends Error {
    readonly code: string
    readonly data?: unknown

    constructor(code: string, message: string, data?: unknown) {
      super(message)
      this.code = code
      this.data = data
    }
  }

  class RuntimeRpcFailureError extends RuntimeClientError {
    readonly response: unknown

    constructor(response: unknown) {
      super('runtime_error', 'runtime_error')
      this.response = response
    }
  }

  return { RuntimeClient, RuntimeClientError, RuntimeRpcFailureError }
})

import { main } from '../index'
import { okFixture } from '../test-fixtures'
import { RuntimeClientError } from '../runtime-client'
import type {
  PinnedPlan,
  WorkflowDetail,
  WorkflowRunPreview,
  WorkflowRunSummary,
  WorkflowSummary
} from '../../shared/issues/workflows/workflow-run-types'
import { workflowStarterById } from '../../shared/issues/workflows/workflow-starters'

const WORKSPACE = ['--workspace', 'repo::/tmp/repo']
const TARGET = { workspace: 'repo::/tmp/repo' }
const CAPABILITY = 'issue-workflows.v1'

type Route = (params: Record<string, unknown>) => unknown

/** Answers each runtime call from `routes`; a route may return an Error to fail the call. */
function host(routes: Record<string, Route>, capabilities: string[] = [CAPABILITY]): void {
  callMock.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === 'status.get') {
      return okFixture('status', { capabilities })
    }
    const route = routes[method]
    if (!route) {
      throw new Error(`unexpected call ${method}`)
    }
    const outcome = route(params)
    if (outcome instanceof Error) {
      throw outcome
    }
    return okFixture(method, outcome)
  })
}

function summary(overrides: Partial<WorkflowSummary> = {}): WorkflowSummary {
  return {
    uid: 'wf_1',
    slug: 'hot-bugs',
    name: 'Hot bugs',
    position: 1,
    enabled: false,
    archivedAt: null,
    pausedReason: null,
    claimsIssue: true,
    approval: 'ask',
    maxActive: 1,
    active: 0,
    liveRev: 1,
    proposedRev: null,
    fileState: 'ok',
    matchesToday: 0,
    triggerSummary: 'bug · high or urgent',
    ...overrides
  }
}

function starterDetail(): WorkflowDetail {
  const starter = workflowStarterById('fix-a-bug')
  if (!starter) {
    throw new Error('the fix-a-bug starter is missing')
  }
  return {
    ...summary({ slug: starter.definition.id, name: starter.definition.name }),
    yaml: starter.yaml,
    definition: starter.definition,
    problems: [],
    proposed: null
  }
}

function plan(summaryText: string, hash: string): PinnedPlan {
  return {
    action: 'worktree_run',
    pipelineId: 'bug-fix',
    pipelineRev: 1,
    pipelineHash: 'pipeline-hash',
    pipelineName: 'bug-fix',
    repoId: 'repo',
    baseRef: 'main',
    workspaceKey: null,
    orchestratorAgent: 'claude',
    orchestratorModel: 'opus',
    workstreamId: null,
    botId: null,
    summary: summaryText,
    hash
  }
}

function previewItem(
  issueId: string,
  overrides: Partial<WorkflowRunPreview> = {}
): WorkflowRunPreview {
  return {
    issueId,
    title: `Issue ${issueId}`,
    priority: 'medium',
    matchesNow: false,
    startable: true,
    blockedBy: null,
    heldBy: null,
    branch: null,
    stepId: 'fix',
    plan: plan('Worktree run · bug-fix · quirky/main', `hash-${issueId}`),
    ...overrides
  }
}

function runSummary(overrides: Partial<WorkflowRunSummary> = {}): WorkflowRunSummary {
  return {
    id: 'wfr_1',
    workflowUid: 'wf_1',
    workflowName: 'Hot bugs',
    workflowRev: 1,
    issueId: 'QRK-1',
    issueTitle: 'Lock leak',
    origin: 'manual',
    claiming: true,
    state: 'pending',
    holds: [],
    stateReason: null,
    cursorStepId: 'fix',
    stepIndex: 1,
    stepCount: 1,
    queuePosition: null,
    offer: null,
    needsAttention: null,
    failure: null,
    resource: null,
    guard: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function printed(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls.map((call) => String(call[0])).join('\n')
}

function callsTo(method: string): unknown[][] {
  return callMock.mock.calls.filter((call) => call[0] === method)
}

const tempDirectories: string[] = []

async function fileWith(text: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'issue-workflow-cli-'))
  tempDirectories.push(directory)
  const path = join(directory, 'workflow.yaml')
  await writeFile(path, text, 'utf8')
  return path
}

describe('quirky issue workflow', () => {
  let log: ReturnType<typeof vi.spyOn>
  let error: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.restoreAllMocks()
    callMock.mockReset()
    process.exitCode = undefined
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(async () => {
    await Promise.all(tempDirectories.splice(0).map((dir) => rm(dir, { recursive: true })))
    process.exitCode = undefined
  })

  describe('exit codes', () => {
    it('exits 6 with the update message when the host has no issue workflows', async () => {
      host({}, ['issues.v1'])

      await main(['issue', 'workflow', 'list', ...WORKSPACE], '/tmp/repo')

      expect(callMock).toHaveBeenCalledTimes(1)
      expect(printed(error)).toContain('Update Quirky on this host to use issue workflows')
      expect(process.exitCode).toBe(6)
    })

    it('exits 0 for a proposal and says it waits for review', async () => {
      host({
        'issues.workflows.setEnabled': () => ({
          status: 'proposed',
          proposedRev: 3,
          workflow: summary({ proposedRev: 3 })
        })
      })

      await main(['issue', 'workflow', 'enable', 'hot-bugs', ...WORKSPACE], '/tmp/repo')

      expect(callMock).toHaveBeenCalledWith(
        'issues.workflows.setEnabled',
        { target: TARGET, workflow: 'hot-bugs', enabled: true },
        expect.anything()
      )
      expect(printed(error)).toContain(
        'Saved as rev 3. It waits for review in Quirky and does not run yet.'
      )
      expect(printed(log)).toContain('(rev 3 waiting for review)')
      expect(process.exitCode).toBeUndefined()
    })

    it('keeps the proposal in the --json result', async () => {
      host({
        'issues.workflows.setEnabled': () => ({
          status: 'proposed',
          proposedRev: 3,
          workflow: summary({ proposedRev: 3 })
        })
      })

      await main(['issue', 'workflow', 'enable', 'hot-bugs', '--json', ...WORKSPACE], '/tmp/repo')

      expect(JSON.parse(printed(log))).toMatchObject({ result: { status: 'proposed' } })
      expect(process.exitCode).toBeUndefined()
    })

    it('exits 2 and lists each problem as line:column message', async () => {
      const path = await fileWith('steps: nope\n')
      host({
        'issues.workflows.save': () =>
          new RuntimeClientError('invalid_argument', 'The workflow has problems', {
            problems: [
              { code: 'schema', message: 'steps must be a mapping', line: 1, column: 8 },
              { code: 'unknown_step', message: 'No step named "fix"' }
            ]
          })
      })

      await main(
        ['issue', 'workflow', 'edit', 'hot-bugs', '--file', path, ...WORKSPACE],
        '/tmp/repo'
      )

      expect(printed(error)).toContain('1:8 steps must be a mapping')
      expect(printed(error)).toContain('No step named "fix"')
      expect(process.exitCode).toBe(2)
    })

    it('exits 5 when the edit is based on a revision that is no longer live', async () => {
      const path = await fileWith('id: hot-bugs\n')
      host({
        'issues.workflows.save': () =>
          new RuntimeClientError('conflict', 'The workflow changed since you opened it', {
            reason: 'stale_revision'
          })
      })

      await main(
        [
          'issue',
          'workflow',
          'edit',
          'hot-bugs',
          '--file',
          path,
          '--if-revision',
          '2',
          ...WORKSPACE
        ],
        '/tmp/repo'
      )

      expect(callMock).toHaveBeenCalledWith(
        'issues.workflows.save',
        expect.objectContaining({ workflow: 'hot-bugs', ifRevision: 2 }),
        expect.anything()
      )
      expect(process.exitCode).toBe(5)
    })
  })

  describe('approve', () => {
    const run = runSummary({
      offer: {
        id: 'wfo_7',
        kind: 'start-work',
        workflowRev: 1,
        plan: plan('Worktree run · bug-fix · quirky/main', 'hash-1'),
        status: 'open',
        createdAt: 1,
        replaces: null
      }
    })

    it('approves the offer id it printed', async () => {
      host({
        'issues.workflows.runs.get': () => ({ run: { ...run, steps: [], events: [] } }),
        'issues.workflows.runs.approve': () => ({ run: { ...run, state: 'queued' } })
      })

      await main(['issue', 'workflow', 'approve', 'wfr_1', ...WORKSPACE], '/tmp/repo')

      expect(printed(log)).toContain('wfo_7')
      expect(printed(log)).toContain('Worktree run · bug-fix · quirky/main')
      expect(callMock).toHaveBeenCalledWith(
        'issues.workflows.runs.approve',
        { offerId: 'wfo_7' },
        expect.anything()
      )
    })

    it('approves exactly the offer it was told, and exits 5 when that plan was replaced', async () => {
      host({
        'issues.workflows.runs.approve': () =>
          new RuntimeClientError('conflict', 'This plan was replaced', {
            reason: 'offer_superseded'
          })
      })

      await main(
        ['issue', 'workflow', 'approve', 'wfr_1', '--offer', 'wfo_3', ...WORKSPACE],
        '/tmp/repo'
      )

      expect(callsTo('issues.workflows.runs.get')).toEqual([])
      expect(callMock).toHaveBeenCalledWith(
        'issues.workflows.runs.approve',
        { offerId: 'wfo_3' },
        expect.anything()
      )
      expect(process.exitCode).toBe(5)
    })
  })

  describe('run', () => {
    it('previews the named issues, matching or not, and sends back what it was shown', async () => {
      host({
        'issues.workflows.preview': () => ({
          workflowRev: 4,
          items: [previewItem('QRK-9')],
          capSummary: { workflowActive: 0, workflowMax: 1, hostActive: 0, hostMax: 3 }
        }),
        'issues.workflows.runs.start': () => ({ runs: [runSummary({ issueId: 'QRK-9' })] })
      })

      await main(
        ['issue', 'workflow', 'run', 'hot-bugs', '--issue', 'QRK-9', ...WORKSPACE],
        '/tmp/repo'
      )

      expect(callsTo('issues.workflows.matches')).toEqual([])
      expect(callMock).toHaveBeenCalledWith(
        'issues.workflows.preview',
        { target: TARGET, workflow: 'hot-bugs', issues: ['QRK-9'] },
        expect.anything()
      )
      expect(callMock).toHaveBeenCalledWith(
        'issues.workflows.runs.start',
        {
          target: TARGET,
          workflow: 'hot-bugs',
          workflowRev: 4,
          items: [{ issue: 'QRK-9', stepId: 'fix', planHash: 'hash-QRK-9' }]
        },
        expect.anything()
      )
      expect(printed(log)).toContain('Plan: Worktree run · bug-fix · quirky/main (QRK-9)')
      expect(process.exitCode).toBeUndefined()
    })

    it('starts what matches and can start, skips an unmerged branch, and exits 5 naming the rest', async () => {
      host({
        'issues.workflows.matches': () => ({
          workflowRev: 4,
          issues: ['QRK-1', 'QRK-2', 'QRK-3']
        }),
        'issues.workflows.preview': () => ({
          workflowRev: 4,
          items: [
            previewItem('QRK-1', { matchesNow: true }),
            previewItem('QRK-2', { matchesNow: true, heldBy: 'branch', branch: 'zp/qrk-0' }),
            previewItem('QRK-3', {
              matchesNow: true,
              startable: false,
              blockedBy: 'it is already being worked',
              plan: null,
              stepId: null
            })
          ],
          capSummary: { workflowActive: 0, workflowMax: 1, hostActive: 0, hostMax: 3 }
        }),
        'issues.workflows.runs.start': () => ({ runs: [runSummary({ issueId: 'QRK-1' })] })
      })

      await main(['issue', 'workflow', 'run', 'hot-bugs', '--matches', ...WORKSPACE], '/tmp/repo')

      expect(callMock).toHaveBeenCalledWith(
        'issues.workflows.runs.start',
        expect.objectContaining({
          items: [{ issue: 'QRK-1', stepId: 'fix', planHash: 'hash-QRK-1' }]
        }),
        expect.anything()
      )
      expect(printed(error)).toContain('QRK-3 cannot start: it is already being worked')
      expect(printed(error)).toContain('Skipped QRK-2')
      expect(process.exitCode).toBe(5)
    })

    it('asks for exactly one of --issue and --matches', async () => {
      host({})

      await main(['issue', 'workflow', 'run', 'hot-bugs', ...WORKSPACE], '/tmp/repo')

      expect(process.exitCode).toBe(2)
    })
  })

  describe('create and edit', () => {
    it('creates from a starter under a slug that is not taken', async () => {
      host({
        'issues.workflows.list': () => ({
          workflows: [summary({ slug: 'fix-a-bug' })],
          settings: { paused: false, hostMaxActive: 3, activeOnHost: 0, heldByPause: 0 }
        }),
        'issues.workflows.save': () => ({ status: 'saved', workflow: summary() })
      })

      await main(
        ['issue', 'workflow', 'create', '--template', 'fix-a-bug', ...WORKSPACE],
        '/tmp/repo'
      )

      const [, params] = callsTo('issues.workflows.save')[0]
      expect(params).toMatchObject({
        target: TARGET,
        yaml: expect.stringContaining('id: fix-a-bug-2')
      })
    })

    it('refuses a file whose slug belongs to a workflow, which would edit it', async () => {
      const path = await fileWith('id: hot-bugs\nname: Hot bugs\n')
      host({
        'issues.workflows.list': () => ({
          workflows: [summary()],
          settings: { paused: false, hostMaxActive: 3, activeOnHost: 0, heldByPause: 0 }
        })
      })

      await main(['issue', 'workflow', 'create', '--file', path, ...WORKSPACE], '/tmp/repo')

      expect(callsTo('issues.workflows.save')).toEqual([])
      expect(process.exitCode).toBe(5)
    })

    it('changes a field in the text it read and saves against the live revision it read', async () => {
      const detail = { ...starterDetail(), liveRev: 6 }
      host({
        'issues.workflows.get': () => ({ workflow: detail }),
        'issues.workflows.save': () => ({ status: 'saved', workflow: summary() })
      })

      await main(
        [
          'issue',
          'workflow',
          'edit',
          detail.slug,
          '--max-active',
          '3',
          '--also-runs',
          'false',
          ...WORKSPACE
        ],
        '/tmp/repo'
      )

      const [, params] = callsTo('issues.workflows.save')[0]
      expect(params).toMatchObject({
        target: TARGET,
        workflow: detail.slug,
        ifRevision: 6,
        yaml: expect.stringContaining('max_active: 3')
      })
    })
  })

  describe('reading', () => {
    it('lists one line per workflow with its review note', async () => {
      host({
        'issues.workflows.list': () => ({
          workflows: [
            summary({ enabled: true, active: 1, proposedRev: 2 }),
            summary({ slug: 'notify', name: 'Notify', position: 2, approval: 'auto', maxActive: 3 })
          ],
          settings: { paused: false, hostMaxActive: 3, activeOnHost: 1, heldByPause: 0 }
        })
      })

      await main(['issue', 'workflow', 'list', ...WORKSPACE], '/tmp/repo')

      expect(printed(log)).toBe(
        [
          '1  hot-bugs  on  ask  1/1  Hot bugs  (rev 2 waiting for review)',
          '2  notify  off  auto  0/3  Notify'
        ].join('\n')
      )
    })

    it('lists runs with needs attention in place of the state and every hold', async () => {
      host({
        'issues.workflows.runs.list': () => ({
          runs: [
            runSummary({ state: 'active', needsAttention: 'stuck-pipeline' }),
            runSummary({
              id: 'wfr_2',
              issueId: 'QRK-2',
              state: 'held',
              holds: [
                { reason: 'branch', detail: 'zp/qrk-0' },
                { reason: 'paused', detail: null }
              ]
            })
          ],
          recent: []
        })
      })

      await main(['issue', 'workflow', 'runs', '--state', 'active,held', ...WORKSPACE], '/tmp/repo')

      const output = printed(log)
      expect(output).toContain('wfr_1  QRK-1  Hot bugs  needs attention  stuck-pipeline')
      expect(output).toContain('wfr_2  QRK-2  Hot bugs  held')
      expect(output).toContain('held: branch (zp/qrk-0)')
      expect(output).toContain('held: paused')
      expect(callMock).toHaveBeenCalledWith(
        'issues.workflows.runs.list',
        { target: TARGET, states: ['active', 'held'] },
        expect.anything()
      )
    })

    it('lists what a canceled run left running', async () => {
      host({
        'issues.workflows.runs.cancel': () => ({
          run: runSummary({ state: 'canceled' }),
          continuing: [{ label: 'Fix lock leak', stop: { kind: 'one-off', id: 'ws_1' } }]
        })
      })

      await main(['issue', 'workflow', 'cancel', 'wfr_1', ...WORKSPACE], '/tmp/repo')

      expect(printed(log)).toContain('Still running:')
      expect(printed(log)).toContain('Fix lock leak')
    })
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { CiGateSpec } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { dispatchCiRun, type CiGateDeps, type DispatchCiRunInput } from './pipeline-ci-gate'

const HEAD = 'a'.repeat(40)
const OTHER_HEAD = 'b'.repeat(40)
const START_MS = Date.parse('2026-12-10T12:00:00.000Z')

type GhRun = {
  databaseId: number
  headSha: string
  createdAt: string
  status: string
  conclusion: string | null
  url: string
}

function ghRun(overrides: Partial<GhRun> = {}): GhRun {
  return {
    databaseId: 1,
    headSha: HEAD,
    createdAt: new Date(START_MS + 1000).toISOString(),
    status: 'completed',
    conclusion: 'success',
    url: 'https://github.com/o/r/actions/runs/1',
    ...overrides
  }
}

function fakeClock() {
  let nowMs = START_MS
  return {
    now: () => nowMs,
    sleep: async (ms: number) => {
      nowMs += ms
    }
  }
}

function setup(options: {
  ci?: CiGateSpec
  timeoutSeconds?: number
  ghList?: (poll: number) => GhRun[]
  glabGet?: (poll: number) => unknown
}) {
  const clock = fakeClock()
  let ghPolls = 0
  let glabPolls = 0
  const deps = {
    pushBranch: vi.fn().mockResolvedValue(undefined),
    ghExec: vi.fn(async (args: string[]) => {
      if (args[0] === 'run' && args[1] === 'list') {
        ghPolls += 1
        return { stdout: JSON.stringify(options.ghList?.(ghPolls) ?? []), stderr: '' }
      }
      return { stdout: '', stderr: '' }
    }),
    glabExec: vi.fn(async (args: string[]) => {
      if (args[1] === 'get') {
        glabPolls += 1
        return { stdout: JSON.stringify(options.glabGet?.(glabPolls) ?? {}), stderr: '' }
      }
      return { stdout: '', stderr: '' }
    })
  } satisfies CiGateDeps
  const input: DispatchCiRunInput = {
    repoPath: '/repo',
    remote: 'origin',
    branch: 'feature',
    head: HEAD,
    ci: options.ci ?? { provider: 'github', workflow: 'gate.yml', inputs: { suite: 'full' } },
    timeoutSeconds: options.timeoutSeconds ?? 120,
    pollIntervalMs: 1000,
    ...clock
  }
  return { deps, input }
}

describe('dispatchCiRun on GitHub', () => {
  it('pushes, dispatches with the inputs, and passes on a matching successful run', async () => {
    const { deps, input } = setup({ ghList: () => [ghRun()] })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome).toEqual({
      result: 'passed',
      runUrl: 'https://github.com/o/r/actions/runs/1',
      outputTail: null
    })
    expect(deps.pushBranch).toHaveBeenCalledWith('/repo', 'origin', 'feature')
    expect(deps.ghExec).toHaveBeenCalledWith(
      ['workflow', 'run', 'gate.yml', '--ref', 'feature', '-f', 'suite=full'],
      { cwd: '/repo' }
    )
    expect(deps.ghExec).toHaveBeenCalledWith(
      [
        'run',
        'list',
        '--workflow',
        'gate.yml',
        '--branch',
        'feature',
        '--event',
        'workflow_dispatch',
        '--json',
        'databaseId,headSha,createdAt,status,conclusion,url',
        '--limit',
        '20'
      ],
      { cwd: '/repo' }
    )
  })

  it('keeps polling until the matching run completes', async () => {
    const { deps, input } = setup({
      ghList: (poll) => [ghRun(poll < 3 ? { status: 'in_progress', conclusion: null } : {})]
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('passed')
  })

  it('ignores a newer run for a different head', async () => {
    const { deps, input } = setup({
      ghList: () => [
        ghRun({
          databaseId: 2,
          headSha: OTHER_HEAD,
          createdAt: new Date(START_MS + 5000).toISOString(),
          conclusion: 'success',
          url: 'https://github.com/o/r/actions/runs/2'
        }),
        ghRun({ conclusion: 'failure' })
      ]
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('failed')
    expect(outcome.runUrl).toBe('https://github.com/o/r/actions/runs/1')
  })

  it('never accepts a successful run for a different head and times out instead', async () => {
    const { deps, input } = setup({
      timeoutSeconds: 5,
      ghList: () => [ghRun({ headSha: OTHER_HEAD })]
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
  })

  it('ignores a run created more than 60s before the dispatch', async () => {
    const { deps, input } = setup({
      timeoutSeconds: 5,
      ghList: () => [ghRun({ createdAt: new Date(START_MS - 120_000).toISOString() })]
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
  })

  it('maps a failure conclusion to failed', async () => {
    const { deps, input } = setup({ ghList: () => [ghRun({ conclusion: 'failure' })] })
    expect((await dispatchCiRun(input, deps)).result).toBe('failed')
  })

  it.each(['cancelled', 'timed_out', 'skipped'])('maps %s to check-error', async (conclusion) => {
    const { deps, input } = setup({ ghList: () => [ghRun({ conclusion })] })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain(conclusion)
  })

  it('returns check-error with a clear tail when the run never completes in time', async () => {
    const { deps, input } = setup({
      timeoutSeconds: 5,
      ghList: () => [ghRun({ status: 'in_progress', conclusion: null })]
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('Timed out after 5s')
    expect(outcome.runUrl).toBe('https://github.com/o/r/actions/runs/1')
  })

  it('returns check-error without polling when the push fails', async () => {
    const { deps, input } = setup({})
    deps.pushBranch.mockRejectedValueOnce(new Error('remote rejected'))
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('remote rejected')
    expect(deps.ghExec).not.toHaveBeenCalled()
  })

  it('returns check-error when the dispatch command fails', async () => {
    const { deps, input } = setup({})
    deps.ghExec.mockRejectedValueOnce(new Error('workflow not found'))
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('workflow not found')
  })
})

describe('dispatchCiRun on GitLab', () => {
  const ci: CiGateSpec = { provider: 'gitlab', workflow: 'unused', inputs: { SUITE: 'full' } }

  function pipeline(overrides: Record<string, unknown> = {}) {
    return {
      id: 7,
      sha: HEAD,
      status: 'success',
      created_at: new Date(START_MS + 1000).toISOString(),
      web_url: 'https://gitlab.example.com/o/r/-/pipelines/7',
      ...overrides
    }
  }

  it('dispatches with variables and passes on a matching successful pipeline', async () => {
    const { deps, input } = setup({ ci, glabGet: () => pipeline() })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome).toEqual({
      result: 'passed',
      runUrl: 'https://gitlab.example.com/o/r/-/pipelines/7',
      outputTail: null
    })
    expect(deps.glabExec).toHaveBeenCalledWith(
      ['ci', 'run', '--branch', 'feature', '--variables', 'SUITE:full'],
      { cwd: '/repo' }
    )
    expect(deps.glabExec).toHaveBeenCalledWith(['ci', 'get', '--branch', 'feature', '-F', 'json'], {
      cwd: '/repo'
    })
  })

  it('waits through running status and ignores a pipeline whose sha differs', async () => {
    const { deps, input } = setup({
      ci,
      glabGet: (poll) =>
        poll === 1
          ? pipeline({ sha: OTHER_HEAD, status: 'success' })
          : poll === 2
            ? pipeline({ status: 'running' })
            : pipeline({ status: 'failed' })
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('failed')
  })

  it('never accepts a successful pipeline for a different head', async () => {
    const { deps, input } = setup({
      ci,
      timeoutSeconds: 5,
      glabGet: () => pipeline({ sha: OTHER_HEAD })
    })
    expect((await dispatchCiRun(input, deps)).result).toBe('check-error')
  })

  it('maps canceled to check-error', async () => {
    const { deps, input } = setup({ ci, glabGet: () => pipeline({ status: 'canceled' }) })
    expect((await dispatchCiRun(input, deps)).result).toBe('check-error')
  })

  it('times out to check-error while the pipeline stays pending', async () => {
    const { deps, input } = setup({
      ci,
      timeoutSeconds: 3,
      glabGet: () => pipeline({ status: 'pending' })
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('Timed out after 3s')
  })
})

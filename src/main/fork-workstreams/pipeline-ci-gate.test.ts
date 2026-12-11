import { describe, expect, it, vi } from 'vitest'
import type { CiGateSpec } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { dispatchCiRun, type CiGateDeps, type DispatchCiRunInput } from './pipeline-ci-gate'

const HEAD = 'a'.repeat(40)
const OTHER_HEAD = 'b'.repeat(40)
const START_MS = Date.parse('2026-12-10T12:00:00.000Z')

type GhRun = {
  databaseId: number
  event: string
  headSha: string
  createdAt: string
  status: string
  conclusion: string | null
  url: string
}

function ghRun(overrides: Partial<GhRun> = {}): GhRun {
  return {
    databaseId: 1,
    event: 'workflow_dispatch',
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
  const timers = new Set<() => void>()
  return {
    now: () => nowMs,
    sleep: async (ms: number) => {
      nowMs += ms
    },
    startTimer: (ms: number, onFire: () => void) => {
      const fire = () => {
        nowMs += ms
        onFire()
      }
      timers.add(fire)
      return () => timers.delete(fire)
    },
    fireDeadline: () => {
      for (const fire of Array.from(timers)) {
        fire()
      }
    }
  }
}

function setup(options: {
  ci?: CiGateSpec
  timeoutSeconds?: number
  ghBefore?: GhRun[]
  ghList?: (poll: number) => GhRun[]
  glabBefore?: unknown
  glabGet?: (poll: number) => unknown
  hangPush?: boolean
  hangPoll?: boolean
  failBefore?: boolean
}) {
  const { fireDeadline, ...clock } = fakeClock()
  const hang = () => {
    queueMicrotask(fireDeadline)
    return new Promise<never>(() => {})
  }
  let dispatched = false
  let ghPolls = 0
  let glabPolls = 0
  const deps = {
    pushBranch: vi.fn(async () => {
      if (options.hangPush) {
        return hang()
      }
    }),
    ghExec: vi.fn(async (args: string[]) => {
      if (args[0] === 'workflow') {
        dispatched = true
      }
      if (args[0] === 'run' && args[1] === 'list') {
        if (!dispatched) {
          if (options.failBefore) {
            throw new Error('gh listing unavailable')
          }
          return { stdout: JSON.stringify(options.ghBefore ?? []), stderr: '' }
        }
        if (options.hangPoll) {
          return hang()
        }
        ghPolls += 1
        return { stdout: JSON.stringify(options.ghList?.(ghPolls) ?? []), stderr: '' }
      }
      return { stdout: '', stderr: '' }
    }),
    glabExec: vi.fn(async (args: string[]) => {
      if (args[1] === 'run') {
        dispatched = true
      }
      if (args[1] === 'get') {
        if (!dispatched) {
          if (options.failBefore) {
            throw new Error('glab listing unavailable')
          }
          return { stdout: JSON.stringify(options.glabBefore ?? { id: 6 }), stderr: '' }
        }
        if (options.hangPoll) {
          return hang()
        }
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
      { cwd: '/repo', timeout: expect.any(Number) }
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
        'databaseId,headSha,createdAt,status,conclusion,url,event',
        '--limit',
        '20'
      ],
      { cwd: '/repo', timeout: expect.any(Number) }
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

  it('ignores a completed same-sha run that existed before the dispatch and waits for the new one', async () => {
    const before = ghRun({ databaseId: 1, conclusion: 'success' })
    const { deps, input } = setup({
      ghBefore: [before],
      ghList: (poll) =>
        poll < 3
          ? [before]
          : [
              before,
              ghRun({
                databaseId: 2,
                conclusion: 'failure',
                url: 'https://github.com/o/r/actions/runs/2'
              })
            ]
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('failed')
    expect(outcome.runUrl).toBe('https://github.com/o/r/actions/runs/2')
  })

  it('times out instead of passing on a pre-existing same-sha run', async () => {
    const before = ghRun()
    const { deps, input } = setup({
      timeoutSeconds: 5,
      ghBefore: [before],
      ghList: () => [before]
    })
    expect((await dispatchCiRun(input, deps)).result).toBe('check-error')
  })

  it('ignores a new run whose event is not workflow_dispatch', async () => {
    const { deps, input } = setup({
      timeoutSeconds: 5,
      ghList: () => [ghRun({ databaseId: 2, event: 'push' })]
    })
    expect((await dispatchCiRun(input, deps)).result).toBe('check-error')
  })

  it('returns check-error without dispatching when the pre-dispatch listing fails', async () => {
    const { deps, input } = setup({ failBefore: true })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('gh listing unavailable')
    expect(deps.ghExec).not.toHaveBeenCalledWith(
      expect.arrayContaining(['workflow']),
      expect.anything()
    )
  })

  it('returns check-error at the deadline when the push never resolves', async () => {
    const { deps, input } = setup({ hangPush: true, timeoutSeconds: 30 })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('30s deadline')
    expect(deps.ghExec).not.toHaveBeenCalled()
  })

  it('returns check-error at the deadline when a poll never resolves', async () => {
    const { deps, input } = setup({ hangPoll: true, timeoutSeconds: 30 })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('Timed out after 30s')
    expect(outcome.outputTail).toContain('30s deadline')
  })

  it('returns check-error when the dispatch command fails', async () => {
    const { deps, input } = setup({})
    deps.ghExec.mockImplementation(async (args: string[]) => {
      if (args[0] === 'workflow') {
        throw new Error('workflow not found')
      }
      return { stdout: '[]', stderr: '' }
    })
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
      { cwd: '/repo', timeout: expect.any(Number) }
    )
    expect(deps.glabExec).toHaveBeenCalledWith(['ci', 'get', '--branch', 'feature', '-F', 'json'], {
      cwd: '/repo',
      timeout: expect.any(Number)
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

  it('ignores a pre-existing same-sha pipeline and waits for the new one', async () => {
    const { deps, input } = setup({
      ci,
      glabBefore: pipeline({ id: 7 }),
      glabGet: (poll) =>
        poll < 3
          ? pipeline({ id: 7, status: 'success' })
          : pipeline({
              id: 8,
              status: 'failed',
              web_url: 'https://gitlab.example.com/o/r/-/pipelines/8'
            })
    })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('failed')
    expect(outcome.runUrl).toBe('https://gitlab.example.com/o/r/-/pipelines/8')
  })

  it('returns check-error without dispatching when the pre-dispatch lookup fails', async () => {
    const { deps, input } = setup({ ci, failBefore: true })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('glab listing unavailable')
    expect(deps.glabExec).not.toHaveBeenCalledWith(
      expect.arrayContaining(['run']),
      expect.anything()
    )
  })

  it('returns check-error at the deadline when a poll never resolves', async () => {
    const { deps, input } = setup({ ci, hangPoll: true, timeoutSeconds: 30 })
    const outcome = await dispatchCiRun(input, deps)
    expect(outcome.result).toBe('check-error')
    expect(outcome.outputTail).toContain('30s deadline')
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

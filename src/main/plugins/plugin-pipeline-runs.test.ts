import { expect, it, vi } from 'vitest'
import { PluginPipelineRuns, type CurrentRun } from './plugin-pipeline-runs'
import { runListParams, runListResult, runGetResult } from '../../shared/plugins/plugin-host-api'

function current(id: string): CurrentRun {
  return {
    workstreamId: id,
    run: {
      id,
      appliedAt: '2026-01-01',
      updatedAt: '2026-01-02',
      status: 'running',
      stages: {
        test: {
          stageId: 'test',
          status: 'checking-gate',
          attempts: 2,
          round: 3,
          gateResults: [
            {
              memberKey: 'secret',
              hostId: 'private',
              status: 'passed',
              outputTail: 'private logs',
              summary: 'internal'
            }
          ]
        }
      }
    }
  }
}

it('scopes pages to a project and a snapshot, excluding raw output and host identifiers', () => {
  const records = [current('b'), current('a')]
  const get = vi.fn((project: string) => (project === 'alpha' ? records : []))
  const source = new PluginPipelineRuns('alpha', get)
  expect(runListParams.safeParse({ projectId: 'beta' }).success).toBe(false)
  const first = runListResult.parse(source.list({ limit: 1 }))
  expect(first.coverage).toBe('current')
  expect(first.runs.map((run) => run.runId)).toEqual(['a'])
  const next = { limit: 1, cursor: first.cursor! }
  expect(source.list(next).runs.map((run) => run.runId)).toEqual(['b'])
  const detail = runGetResult.parse(source.get({ runId: 'b' }))
  expect(detail.stages).toEqual([
    {
      stageId: 'test',
      status: 'checking-gate',
      attempts: 2,
      round: 3,
      gates: ['passed'],
      moreGates: false
    }
  ])
  expect(get).toHaveBeenLastCalledWith('alpha')
  const other = new PluginPipelineRuns('beta', get)
  expect(() => other.list(next)).toThrow('cursor_expired')
  expect(() => other.get({ runId: 'b' })).toThrow('run unavailable')
  records[0]!.run.updatedAt = '2026-01-03'
  expect(() => source.list(next)).toThrow('cursor_expired')
})

it('invalidates only changed runs, including replacement and removal', () => {
  const record = current('a')
  const rows = [record]
  const source = new PluginPipelineRuns('alpha', () => rows)
  const listeners = new Set<(id: string) => void>()
  const changes = vi.fn()
  const stop = source.subscribe((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, changes)
  const update = (id: string) => listeners.forEach((listener) => listener(id))
  update('other-project')
  update('a')
  expect(changes).not.toHaveBeenCalled()
  record.run.id = 'next'
  update('a')
  rows.pop()
  update('a')
  stop()
  expect(listeners.size).toBe(0)
  expect(changes.mock.calls).toEqual([
    [{ runId: 'a', revision: 'removed' }],
    [{ runId: 'next', revision: '2026-01-02' }],
    [{ runId: 'next', revision: 'removed' }]
  ])
})

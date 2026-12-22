import { expect, test } from 'vitest'
import {
  admitProcessTreeKill,
  setProcessTreeKillGate,
  type ProcessTreeKill,
  type ProcessTreeKillScope
} from '../../process-tree-kill-gate'

test('applies the current policy to each request and admits again after clearing it', () => {
  const allowedScope: ProcessTreeKillScope = 'posix-process-group'
  const group: ProcessTreeKill = { pid: 1, site: '', scope: allowedScope }
  const tree: ProcessTreeKill = { pid: 42, site: 'shutdown', scope: 'posix-process-group' }
  const requests: ProcessTreeKill[] = []

  try {
    expect(admitProcessTreeKill(tree)).toBe(true)

    setProcessTreeKillGate((request) => {
      requests.push({ ...request })
      return request.scope === allowedScope
    })
    expect(admitProcessTreeKill(tree)).toBe(false)
    expect(admitProcessTreeKill(group)).toBe(true)
    expect(admitProcessTreeKill(tree)).toBe(false)

    setProcessTreeKillGate(() => false)
    expect(admitProcessTreeKill(group)).toBe(false)

    setProcessTreeKillGate(null)
    expect(admitProcessTreeKill(tree)).toBe(true)
    expect(requests).toEqual([
      { pid: 42, site: 'shutdown', scope: 'posix-process-group' },
      { pid: 1, site: '', scope: 'posix-process-group' },
      { pid: 42, site: 'shutdown', scope: 'posix-process-group' }
    ])
  } finally {
    setProcessTreeKillGate(null)
  }
})

test('admits when a policy throws and consults that policy again on the next call', () => {
  const request: ProcessTreeKill = { pid: 42, site: 'shutdown', scope: 'posix-process-group' }
  let calls = 0

  try {
    setProcessTreeKillGate(() => {
      calls += 1
      if (calls === 1) {
        throw new Error('Policy unavailable')
      }
      return false
    })

    expect(admitProcessTreeKill(request)).toBe(true)
    expect(admitProcessTreeKill(request)).toBe(false)
    expect(calls).toBe(2)
  } finally {
    setProcessTreeKillGate(null)
  }
})
